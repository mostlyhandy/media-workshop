// Media Workshop — Apple platform decoders for length-prefixed AVC and HEVC.
// Built inside libavcodec. FFmpeg parses headers, VideoToolbox decodes pictures.
#include <VideoToolbox/VideoToolbox.h>

#include "libavutil/hwcontext_videotoolbox.h"
#include "libavutil/imgutils.h"
#include "codec_internal.h"
#include "decode.h"
#include "h264_parse.h"
#include "hevc/parse.h"

typedef struct WorkshopDecoder {
    CMVideoFormatDescriptionRef format;
    VTDecompressionSessionRef session;
    OSType pixel_type;
    AVFrame *frames[17]; // Up to 16 reordered pictures, plus the incoming picture.
    int count, reorder;
    int64_t sync_pts;
    int64_t last_pts;
} WorkshopDecoder;

static int set_picture(AVCodecContext *avctx, int width, int height, int depth,
                       int reorder, const H2645VUI *vui)
{
    WorkshopDecoder *d = avctx->priv_data;
    if ((width | height) & 1 || (depth != 8 && depth != 10) ||
        (unsigned)reorder >= FF_ARRAY_ELEMS(d->frames))
        return AVERROR_INVALIDDATA;
    if (ff_set_dimensions(avctx, width, height) < 0)
        return AVERROR_INVALIDDATA;

    d->reorder = avctx->has_b_frames = reorder;
    avctx->pix_fmt = depth == 10 ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12;
    if (vui->video_signal_type_present_flag)
        avctx->color_range = vui->video_full_range_flag ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG;
    if (avctx->color_range == AVCOL_RANGE_UNSPECIFIED)
        avctx->color_range = AVCOL_RANGE_MPEG;
    if (vui->colour_description_present_flag) {
        if (vui->colour_primaries != AVCOL_PRI_UNSPECIFIED)
            avctx->color_primaries = vui->colour_primaries;
        if (vui->transfer_characteristics != AVCOL_TRC_UNSPECIFIED)
            avctx->color_trc = vui->transfer_characteristics;
        if (vui->matrix_coeffs != AVCOL_SPC_UNSPECIFIED)
            avctx->colorspace = vui->matrix_coeffs;
    }
    if (vui->chroma_loc_info_present_flag)
        avctx->chroma_sample_location = vui->chroma_location;
    else if (avctx->chroma_sample_location == AVCHROMA_LOC_UNSPECIFIED)
        avctx->chroma_sample_location = AVCHROMA_LOC_LEFT;
    if (!avctx->sample_aspect_ratio.num && vui->sar.num)
        ff_set_sar(avctx, vui->sar);

    d->pixel_type = av_map_videotoolbox_format_from_pixfmt2(
        avctx->pix_fmt, avctx->color_range == AVCOL_RANGE_JPEG);
    return d->pixel_type ? 0 : AVERROR(ENOSYS);
}

static int read_avcc(AVCodecContext *avctx)
{
    H264ParamSets ps = { 0 };
    int nalff, len, found = 0;
    int ret = ff_h264_decode_extradata(avctx->extradata, avctx->extradata_size, &ps,
                                       &nalff, &len, AV_EF_EXPLODE, avctx);
    if (ret >= 0) {
        for (int i = 0; i < FF_ARRAY_ELEMS(ps.sps_list); i++) {
            const SPS *s = ps.sps_list[i];
            if (!s)
                continue;
            if (found || !s->frame_mbs_only_flag || s->chroma_format_idc != 1 ||
                s->crop_left || s->crop_top || s->bit_depth_luma != 8 || s->bit_depth_chroma != 8) {
                ret = AVERROR(ENOSYS);
                break;
            }
            found = 1;
            avctx->profile = ff_h264_get_profile(s);
            avctx->level = s->level_idc;
            ret = set_picture(avctx, 16 * s->mb_width - s->crop_right,
                              16 * s->mb_height - s->crop_bottom, 8, s->num_reorder_frames, &s->vui);
        }
    }
    ff_h264_ps_uninit(&ps);
    return ret < 0 || found ? ret : AVERROR_INVALIDDATA;
}

static int read_hvcc(AVCodecContext *avctx)
{
    HEVCParamSets ps = { 0 };
    HEVCSEI sei = { 0 };
    int nalff, len, found = 0;
    int ret = ff_hevc_decode_extradata(avctx->extradata, avctx->extradata_size, &ps, &sei,
                                       &nalff, &len, AV_EF_EXPLODE, 0, avctx);
    if (ret >= 0) {
        for (int i = 0; i < FF_ARRAY_ELEMS(ps.sps_list); i++) {
            const HEVCSPS *s = ps.sps_list[i];
            if (!s)
                continue;
            if (found || s->vui.field_seq_flag || s->chroma_format_idc != 1 ||
                s->output_window.left_offset || s->output_window.top_offset ||
                s->bit_depth != s->bit_depth_chroma || s->max_sub_layers < 1) {
                ret = AVERROR(ENOSYS);
                break;
            }
            found = 1;
            avctx->profile = s->ptl.general_ptl.profile_idc;
            avctx->level = s->ptl.general_ptl.level_idc;
            ret = set_picture(avctx, s->width - s->output_window.right_offset,
                              s->height - s->output_window.bottom_offset, s->bit_depth,
                              s->temporal_layer[s->max_sub_layers - 1].num_reorder_pics, &s->vui.common);
        }
    }
    ff_hevc_reset_sei(&sei);
    ff_hevc_ps_uninit(&ps);
    return ret < 0 || found ? ret : AVERROR_INVALIDDATA;
}

static CFDictionaryRef entry(CFStringRef key, CFTypeRef value)
{
    return CFDictionaryCreate(NULL, (const void *[]){ key }, &value, 1,
                              &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
}

static int workshop_init(AVCodecContext *avctx)
{
    WorkshopDecoder *d = avctx->priv_data;
    int hevc = avctx->codec_id == AV_CODEC_ID_HEVC;
    CFDataRef data;
    CFDictionaryRef atoms, extensions;
    OSStatus status;
    int ret = AVERROR_INVALIDDATA;

    d->last_pts = AV_NOPTS_VALUE;
    if (avctx->extradata && avctx->extradata_size >= (hevc ? 23 : 7) && avctx->extradata[0] == 1)
        ret = hevc ? read_hvcc(avctx) : read_avcc(avctx);
    if (ret < 0) {
        av_log(avctx, AV_LOG_ERROR, "Expected progressive 4:2:0 with one %s sequence configuration.\n",
               hevc ? "hvcC (8/10-bit)" : "avcC (8-bit)");
        return ret;
    }

    data = CFDataCreate(NULL, avctx->extradata, avctx->extradata_size);
    atoms = data ? entry(hevc ? CFSTR("hvcC") : CFSTR("avcC"), data) : NULL;
    if (data)
        CFRelease(data);
    if (!atoms)
        return AVERROR(ENOMEM);
    extensions = entry(kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms, atoms);
    CFRelease(atoms);
    if (!extensions)
        return AVERROR(ENOMEM);
    status = CMVideoFormatDescriptionCreate(NULL, hevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264,
                                            avctx->width, avctx->height, extensions, &d->format);
    CFRelease(extensions);
    if (status) {
        av_log(avctx, AV_LOG_ERROR, "CoreMedia rejected the video format (%d).\n", (int)status);
        return AVERROR_INVALIDDATA;
    }
    return 0;
}

typedef struct WorkshopPicture {
    CVPixelBufferRef image;
    VTDecodeInfoFlags flags;
    OSStatus status;
} WorkshopPicture;

static void receive_picture(void *context, void *source, OSStatus status, VTDecodeInfoFlags flags,
                            CVImageBufferRef image, CMTime pts, CMTime duration)
{
    WorkshopPicture *picture = source;
    picture->status = status;
    picture->flags = flags;
    if (image)
        picture->image = CVPixelBufferRetain(image);
}

static int start_session(AVCodecContext *avctx)
{
    WorkshopDecoder *d = avctx->priv_data;
    VTDecompressionOutputCallbackRecord callback = { receive_picture, NULL };
    CFNumberRef type = CFNumberCreate(NULL, kCFNumberSInt32Type, &d->pixel_type);
    CFDictionaryRef attributes = type ? entry(kCVPixelBufferPixelFormatTypeKey, type) : NULL;
    OSStatus status;
    if (type)
        CFRelease(type);
    if (!attributes)
        return AVERROR(ENOMEM);
    status = VTDecompressionSessionCreate(NULL, d->format, NULL, attributes, &callback, &d->session);
    CFRelease(attributes);
    if (status) {
        av_log(avctx, AV_LOG_ERROR, "VideoToolbox could not open the decoder (%d).\n", (int)status);
        return AVERROR_EXTERNAL;
    }
    return 0;
}

static int copy_picture(AVCodecContext *avctx, CVPixelBufferRef image, AVFrame *frame)
{
    WorkshopDecoder *d = avctx->priv_data;
    int bytes, ret;
    if (avctx->pix_fmt != av_map_videotoolbox_format_to_pixfmt(d->pixel_type) ||
        CVPixelBufferGetPixelFormatType(image) != d->pixel_type ||
        CVPixelBufferGetPlaneCount(image) != 2 ||
        CVPixelBufferGetWidth(image) < avctx->width || CVPixelBufferGetHeight(image) < avctx->height ||
        CVPixelBufferGetWidth(image) > FFALIGN(avctx->width, 16) ||
        CVPixelBufferGetHeight(image) > FFALIGN(avctx->height, 16)) {
        av_log(avctx, AV_LOG_ERROR, "Unexpected VideoToolbox output dimensions or pixel format.\n");
        return AVERROR_INVALIDDATA;
    }
    bytes = avctx->width * (avctx->pix_fmt == AV_PIX_FMT_P010 ? 2 : 1);

    // Attach the current packet's timestamps and side data (including display matrix)
    // before queuing. Release Apple surfaces promptly so the decoder pool can recycle.
    ret = ff_get_buffer(avctx, frame, 0);
    if (ret < 0)
        return ret;
    if (CVPixelBufferLockBaseAddress(image, kCVPixelBufferLock_ReadOnly))
        return AVERROR_EXTERNAL;
    for (int plane = 0; plane < 2; plane++) {
        const uint8_t *src = CVPixelBufferGetBaseAddressOfPlane(image, plane);
        size_t stride = CVPixelBufferGetBytesPerRowOfPlane(image, plane);
        int height = avctx->height >> plane;
        if (!src || stride < bytes || stride > INT_MAX || frame->linesize[plane] < bytes ||
            CVPixelBufferGetHeightOfPlane(image, plane) < height) {
            ret = AVERROR_INVALIDDATA;
            break;
        }
        av_image_copy_plane(frame->data[plane], frame->linesize[plane], src, stride, bytes, height);
    }
    CVPixelBufferUnlockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
    return ret;
}

static CMTime sample_time(AVRational tb, int64_t value)
{
    if (value == AV_NOPTS_VALUE || tb.num <= 0 || tb.den <= 0)
        return kCMTimeInvalid;
    return CMTimeMake(av_rescale_q(value, tb, AV_TIME_BASE_Q), AV_TIME_BASE);
}

static int decode_picture(AVCodecContext *avctx, AVPacket *pkt, AVFrame *frame)
{
    WorkshopDecoder *d = avctx->priv_data;
    CMBlockBufferRef block = NULL;
    CMSampleBufferRef sample = NULL;
    WorkshopPicture picture = { 0 };
    size_t size = pkt->size;
    CMSampleTimingInfo timing = {
        pkt->duration > 0 ? sample_time(avctx->pkt_timebase, pkt->duration) : kCMTimeInvalid,
        sample_time(avctx->pkt_timebase, pkt->pts), sample_time(avctx->pkt_timebase, pkt->dts)
    };
    OSStatus status;
    int ret;

    if (!d->session) {
        ret = start_session(avctx);
        if (ret < 0)
            return ret;
        d->sync_pts = (pkt->flags & AV_PKT_FLAG_KEY) ? pkt->pts : AV_NOPTS_VALUE;
    }
    status = CMBlockBufferCreateWithMemoryBlock(NULL, NULL, size, NULL, NULL, 0, size, 0, &block);
    if (!status)
        status = CMBlockBufferReplaceDataBytes(pkt->data, block, 0, size);
    if (!status)
        status = CMSampleBufferCreateReady(NULL, block, d->format, 1, 1, &timing, 1, &size, &sample);
    if (block)
        CFRelease(block);
    if (!status) {
        // Neither asynchronous nor temporal processing is enabled. The callback
        // completes before return and refers only to this one access unit.
        status = VTDecompressionSessionDecodeFrame(d->session, sample, 0, &picture, NULL);
        CFRelease(sample);
    }
    // After an open-GOP seek, leading pictures precede the first sync point
    // and reference an earlier GOP that was deliberately not submitted.
    if (!status && (!picture.status || picture.status == kVTVideoDecoderReferenceMissingErr) &&
        (picture.flags & kVTDecodeInfo_SkippedLeadingFrameDropped) && pkt->pts < d->sync_pts) {
        av_log(avctx, AV_LOG_VERBOSE, "Skipping pre-roll before the initial sync picture.\n");
        ret = AVERROR(EAGAIN);
    } else if (status || picture.status || !picture.image ||
               (picture.flags & (kVTDecodeInfo_FrameDropped | kVTDecodeInfo_FrameInterrupted))) {
        av_log(avctx, AV_LOG_ERROR, "VideoToolbox decode failed at pts=%"PRId64" (%d, flags=%u).\n",
               pkt->pts, (int)(status ? status : picture.status), (unsigned)picture.flags);
        ret = AVERROR_INVALIDDATA;
    } else {
        ret = copy_picture(avctx, picture.image, frame);
    }
    if (picture.image)
        CVPixelBufferRelease(picture.image);
    return ret;
}

static int workshop_decode(AVCodecContext *avctx, AVFrame *out, int *got_frame, AVPacket *pkt)
{
    WorkshopDecoder *d = avctx->priv_data;
    if (pkt->size) {
        const AVPacketSideData *extra = av_packet_side_data_get(pkt->side_data, pkt->side_data_elems,
                                                                AV_PKT_DATA_NEW_EXTRADATA);
        AVFrame *frame;
        int ret, i;
        if (pkt->pts == AV_NOPTS_VALUE || (pkt->flags & AV_PKT_FLAG_CORRUPT) ||
            (extra && (extra->size != avctx->extradata_size ||
                       memcmp(extra->data, avctx->extradata, extra->size)))) {
            av_log(avctx, AV_LOG_ERROR, "Missing video PTS, corrupt packet or changed configuration.\n");
            return AVERROR_INVALIDDATA;
        }
        frame = av_frame_alloc();
        if (!frame)
            return AVERROR(ENOMEM);
        ret = decode_picture(avctx, pkt, frame);
        if (ret < 0) {
            av_frame_free(&frame);
            return ret == AVERROR(EAGAIN) ? pkt->size : ret;
        }
        if (pkt->flags & AV_PKT_FLAG_KEY)
            frame->flags |= AV_FRAME_FLAG_KEY;
        for (i = d->count; i && d->frames[i - 1]->pts > frame->pts; i--)
            d->frames[i] = d->frames[i - 1];
        d->frames[i] = frame;
        d->count++;
        if (d->count <= d->reorder)
            return pkt->size;
    }

    if (d->count) {
        AVFrame *first = d->frames[0];
        memmove(d->frames, d->frames + 1, --d->count * sizeof(*d->frames));
        if (first->pts < d->last_pts) {
            av_frame_free(&first);
            av_log(avctx, AV_LOG_ERROR, "Video exceeds its declared frame reorder depth.\n");
            return AVERROR_INVALIDDATA;
        }
        d->last_pts = first->pts;
        av_frame_move_ref(out, first);
        av_frame_free(&first);
        *got_frame = 1;
    }
    return pkt->size;
}

static void workshop_flush(AVCodecContext *avctx)
{
    WorkshopDecoder *d = avctx->priv_data;
    while (d->count)
        av_frame_free(&d->frames[--d->count]);
    d->last_pts = AV_NOPTS_VALUE;
    if (d->session) {
        VTDecompressionSessionInvalidate(d->session);
        CFRelease(d->session);
        d->session = NULL;
    }
}

static int workshop_close(AVCodecContext *avctx)
{
    WorkshopDecoder *d = avctx->priv_data;
    workshop_flush(avctx);
    if (d->format)
        CFRelease(d->format);
    return 0;
}

#define WORKSHOP_DECODER(name_, id_, title_)                 \
    const FFCodec ff_##name_##_workshop_decoder = {          \
        .p.name = #name_ "_workshop",                        \
        CODEC_LONG_NAME(title_ " (Apple VideoToolbox)"),     \
        .p.type = AVMEDIA_TYPE_VIDEO,                        \
        .p.id = id_,                                         \
        .p.wrapper_name = "workshop",                        \
        .p.capabilities = AV_CODEC_CAP_DELAY | AV_CODEC_CAP_DR1, \
        .priv_data_size = sizeof(WorkshopDecoder),            \
        .init = workshop_init,                               \
        .flush = workshop_flush,                             \
        .close = workshop_close,                             \
        FF_CODEC_DECODE_CB(workshop_decode),                 \
    }

WORKSHOP_DECODER(h264, AV_CODEC_ID_H264, "H.264");
WORKSHOP_DECODER(hevc, AV_CODEC_ID_HEVC, "HEVC");
