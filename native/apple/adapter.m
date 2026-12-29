#import <AVFoundation/AVFoundation.h>
#import <CoreImage/CoreImage.h>
#import <ImageIO/ImageIO.h>
#import <Metal/Metal.h>
#import <Vision/Vision.h>

static bool fail(NSString *message, NSError *error) {
    fprintf(stderr, "%s%s%s\n", message.UTF8String, error ? ": " : "",
            error ? error.localizedDescription.UTF8String : "");
    return false;
}

static bool reply(NSDictionary *values) {
    NSError *error = nil;
    NSData *json = [NSJSONSerialization dataWithJSONObject:values options:0 error:&error];
    if (!json) return fail(@"Unable to encode media result", error);
    return fwrite(json.bytes, 1, json.length, stdout) == json.length && putchar('\n') != EOF;
}

static AVURLAsset *media(const char *input) {
    NSURL *file = [NSURL fileURLWithPath:@(input) isDirectory:NO];
    return [AVURLAsset URLAssetWithURL:file options:@{
        AVURLAssetPreferPreciseDurationAndTimingKey: @YES,
        AVURLAssetReferenceRestrictionsKey: @(AVAssetReferenceRestrictionForbidAll),
    }];
}

static CMTime microseconds(CMTime time) {
    return CMTimeConvertScale(time, 1000000, kCMTimeRoundingMethod_RoundHalfAwayFromZero);
}

bool apple_inspect(const char *input) {
    @autoreleasepool {
        AVURLAsset *asset = media(input);
        CMTime duration = microseconds(asset.duration);
        if (!CMTIME_IS_NUMERIC(duration) || duration.value <= 0)
            return fail(@"No usable duration", nil);
        for (AVAssetTrack *track in asset.tracks) {
            if (![track.mediaType isEqualToString:AVMediaTypeVideo]) continue;
            CGRect bounds = CGRectApplyAffineTransform((CGRect){CGPointZero, track.naturalSize},
                                                       track.preferredTransform);
            double width = round(bounds.size.width), height = round(bounds.size.height);
            float rate = track.nominalFrameRate;
            if (!(width >= 1 && width <= INT32_MAX && height >= 1 && height <= INT32_MAX)
                || !isfinite(rate) || rate < 0)
                return fail(@"Invalid video track dimensions or frame rate", nil);
            return reply(@{@"durationUs": @(duration.value), @"width": @(width),
                           @"height": @(height), @"frameRate": @(rate)});
        }
        return fail(@"No video track", nil);
    }
}

static NSData *jpeg(CGImageRef image, uint32_t width, double height, CIContext *context) {
    CIImage *source = [CIImage imageWithCGImage:image];
    CGAffineTransform scale = CGAffineTransformMakeScale(width / source.extent.size.width,
                                                        height / source.extent.size.height);
    CIImage *scaled = [source imageByApplyingTransform:scale highQualityDownsample:YES];
    CIImage *cropped = [scaled imageByCroppingToRect:CGRectMake(0, 0, width, height)];
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    NSData *data = [context JPEGRepresentationOfImage:cropped colorSpace:rgb
                          options:@{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @0.9}];
    CGColorSpaceRelease(rgb);
    return data;
}

bool apple_frame(const char *input, int64_t timeUs, uint32_t width, const char *output) {
    @autoreleasepool {
        AVURLAsset *asset = media(input);
        CMTime requested = CMTimeMake(timeUs, 1000000);
        if (!CMTIME_IS_NUMERIC(asset.duration) || CMTimeCompare(requested, asset.duration) >= 0)
            return fail(@"Time is outside the media duration", nil);
        AVAssetImageGenerator *generator __attribute__((objc_precise_lifetime)) = [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
        generator.appliesPreferredTrackTransform = YES;
        generator.requestedTimeToleranceBefore = kCMTimeZero;
        generator.requestedTimeToleranceAfter = kCMTimeZero;

        // The parent process supervises the timeout. Keep the image alive across
        // the asynchronous callback until Core Image owns the rendered data.
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        __block CGImageRef image = NULL;
        __block CMTime actual = kCMTimeInvalid;
        __block NSError *error = nil;
        [generator generateCGImageAsynchronouslyForTime:requested
            completionHandler:^(CGImageRef result, CMTime time, NSError *cause) {
                if (result) image = CGImageRetain(result);
                actual = microseconds(time);
                error = cause;
                dispatch_semaphore_signal(ready);
            }];
        dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
        if (!image) return fail(@"Could not decode video frame", error);
        double height = round((double)width * CGImageGetHeight(image) / CGImageGetWidth(image));
        if (!(height >= 1 && height <= 8192) || !CMTIME_IS_NUMERIC(actual)) {
            CGImageRelease(image);
            return fail(@"Invalid frame dimensions or timestamp", nil);
        }
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        NSData *data = device ? jpeg(image, width, height, [CIContext contextWithMTLDevice:device]) : nil;
        if (!data) data = jpeg(image, width, height, [CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer: @YES}]);
        CGImageRelease(image);
        if (!data.length) return fail(@"Could not render JPEG", nil);
        if (![data writeToFile:@(output) options:NSDataWritingWithoutOverwriting error:&error])
            return fail(@"Could not create thumbnail", error);
        return reply(@{@"width": @(width), @"height": @(height), @"actualUs": @(actual.value)});
    }
}

static VNRecognizeTextRequest *recognizer(void) {
    VNRecognizeTextRequest *request = [VNRecognizeTextRequest new];
    request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    request.recognitionLanguages = @[@"en-US"];
    request.usesLanguageCorrection = YES;
    return request;
}

bool apple_capabilities(void) {
    @autoreleasepool {
        NSError *error = nil;
        NSArray *languages = [recognizer() supportedRecognitionLanguagesAndReturnError:&error];
        if (!languages) return fail(@"Could not query Vision languages", error);
        return reply(@{@"visionEnglish": @([languages containsObject:@"en-US"]),
                       @"metal": MTLCreateSystemDefaultDevice() ? @YES : @NO});
    }
}

bool apple_ocr(const uint8_t *png, size_t length) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)png length:length freeWhenDone:NO];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (!source) return fail(@"Invalid subtitle image", nil);
        CGImageRef image = NULL;
        if (CGImageSourceGetCount(source) == 1 && CGImageSourceGetStatus(source) == kCGImageStatusComplete)
            image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
        CFRelease(source);
        if (!image) return fail(@"Could not decode subtitle PNG", nil);

        VNRecognizeTextRequest *request = recognizer();
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        CGImageRelease(image);
        NSError *error = nil;
        if (![handler performRequests:@[request] error:&error]) return fail(@"Vision OCR failed", error);
        NSMutableArray<NSString *> *lines = [NSMutableArray array];
        double weighted = 0;
        NSUInteger count = 0;
        for (VNRecognizedTextObservation *observation in request.results) {
            VNRecognizedText *candidate = [observation topCandidates:1].firstObject;
            NSString *line = [candidate.string stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
            if (!line.length) continue;
            [lines addObject:line];
            weighted += (double)candidate.confidence * line.length;
            count += line.length;
        }
        return reply(@{@"text": [lines componentsJoinedByString:@"\n"],
                       @"confidence": @(count ? weighted / count : 0)});
    }
}
