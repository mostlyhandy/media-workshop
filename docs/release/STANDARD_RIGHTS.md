# Standard Mac distribution review

Reviewed December 29, 2026 for the free Apple Silicon application, downloadable directly from Mostly Handy. This is an engineering record. The repository is public. Binary distribution remains on hold. No fee has been established for this app.

## What ships

The 0.1.0 beta 1 Standard package includes separate GPL media programs, an Electron playback library, an image library and our adapters for macOS services. It does not include Extended, the development fixture tools, x264 or the optional Python environment. Keep the scope tied to the actual build. Choosing a different output or hiding a button leaves the shipped code in place.

| Path | Evidence from the build | Distribution question |
| --- | --- | --- |
| DVD folders and images | FFmpeg contains MPEG-2 video encoding and decoding. The app also creates program streams and DVD navigation. DVD audio is stereo PCM. | Via reports that the last US portfolio patent expired February 13, 2018. The January 2026 [MPEG-2](https://www.via-la.com/wp-content/uploads/2026/01/Final-January-1-2026-MPEG-2-Attachment-1.pdf) and [Systems](https://www.via-la.com/wp-content/uploads/2026/01/Final-January-1-2026-MPEG-2-Systems-Attachment-1.pdf) lists both identify MY 163465-A and MY 177139-A in Malaysia. Check the current [video](https://www.via-la.com/licensing-programs/mpeg-2/) and [systems](https://www.via-la.com/licensing-programs/mpeg-2-systems/) lists and intended manufacturing and distribution countries. A worldwide download has a different scope from US distribution. |
| AVC / H.264 | VideoToolbox through h264_workshop and h264_videotoolbox. The app supplies adapter code. | The [macOS agreement, page 13](https://www.apple.com/legal/sla/docs/macOS27.pdf#page=13) limits the AVC use it describes and flags commercial use. It does not establish downstream distribution rights for this application. [Via's AVC schedule](https://via-la.com/licensing-programs/avc-h-264/) has a conditional zero-rate tier for the first 100,000 units per year for one entity in an affiliated group. Determine whether this product falls within that program and whether a separate agreement is needed. |
| HEVC / H.265 | VideoToolbox through hevc_workshop and hevc_videotoolbox. The stock libheif 1.23.7 reported no HEVC or AVC decoder or encoder at runtime. | The [VCL program](https://www.via-la.com/licensing-programs/hevc-vvc/) also lists a conditional zero-rate tier. The [HEVC Advance FAQ](https://accessadvance.com/faq/) explicitly discusses free downloads and exceptions. Determine which terms cover a separate app using system services. Do not assume the same agreement covers both programs. |
| AAC audio | AudioToolbox through aac_at in both directions. No native FFmpeg AAC codec in the Standard inventory. | [Via's AAC FAQ](https://www.via-la.com/licensing-programs/aac/) distinguishes encoded files from end-user codec products and describes separate approval for PC software pricing. The unresolved question is whether calling an existing system service puts this free app in that product category. A rate table alone cannot establish this. |
| Local previews | WebM and Opus. The separate Electron FFmpeg library exposes 13 audio decoders and zero encoders. | Preserve the [WebM grant](https://www.webmproject.org/license/additional/) with the reviewed implementation and the [Opus notices](https://opus-codec.org/license/). Those grants have their own scope. Check other Chromium, image, parser and format functionality separately. |

The [DVD format and logo program](https://www.global.toshiba/ww/news/corporate/2000/04/pr1401.html) is a separate consideration. Keep compatibility descriptions factual. Do not claim certification, use a DVD logo or claim support for encrypted discs. Confirm the applicable format terms for authoring software before release.

## Apple services and a free download

[Apple’s SDK agreement §2.4](https://www.apple.com/legal/sla/docs/xcode.pdf#page=4) allows a compliant macOS app to be distributed directly without another written distribution agreement with Apple. [Section 2.11(E)](https://www.apple.com/legal/sla/docs/xcode.pdf#page=9) and the [Developer Program agreement §3.2](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) still address third-party rights, including patents. I found no provision in those sections extending an Apple codec license to this distributor.

The [decoder adapter](../../native/video/workshopdec.c) parses headers with FFmpeg and reorders pictures. VideoToolbox decodes them. The [export settings](../../src/main/conversion-encoder.ts) disable software fallback. Keep both details in the product description when checking whether a separate download supplies a codec product.

- **AVC.** The [current schedules](https://www.via-la.com/licensing-programs/avc-h-264/) distinguish software incorporated into the operating system at sale. Users install this app later. Determine whether the app contains a functioning codec under the applicable definition.
- **HEVC.** [HEVC Advance](https://accessadvance.com/topic-what-do-we-license/) discusses software incorporating an encoder or decoder. The [2016 initiative](https://www.prnewswire.com/news-releases/hevc-advance-announces-royalty-free-hevc-software-300367212.html) described an exception for general-purpose CPU processing. A hardware-required export falls outside that example. Confirm applicability of any device payment or post-sale waiver and check VCL separately.
- **AAC.** [Via](https://www.via-la.com/licensing-programs/aac/) describes an execution fee for a new license. Determine first whether the application is a separate covered product. Pricing for encoded content does not answer that question.

No fee specific to this package was identified. No general exemption was established either. Neither notarization nor the price of the app resolves these questions.

## Decision for Standard

Keep the full feature set and the restricted FFmpeg build. Use Apple’s installed implementations for H.264, HEVC and AAC. Keep the DVD programs separate and deliver their sources with the app. The initial channel we are preparing is a free, in-person US pilot. No worldwide binary release is planned for this candidate.

| Comparable project | What we can learn |
| --- | --- |
| [Firefox](https://support.mozilla.org/en-US/kb/open-h264-plugin-firefox) | Mozilla cites licensing restrictions as a reason for using OS playback. Its [Mac decoder](https://github.com/mozilla-firefox/firefox/blob/main/dom/media/platforms/apple/AppleVTDecoder.cpp) handles frame order around VideoToolbox calls. This is a close comparison for decoding. |
| [OBS](https://obsproject.com/kb/hardware-encoding/) and [HandBrake](https://handbrake.fr/docs/en/latest/technical/audio-codecs.html) | OBS documents VideoToolbox recording in H.264 and HEVC on Apple silicon. HandBrake documents Apple AAC encoding. |
| [Burn](https://burn-osx.sourceforge.io/Pages/English/home.html) | A free Mac DVD authoring app offers interactive menus and uses FFmpeg and DVDAuthor. |
| [OpenAVC](https://github.com/open-avc/ffmpeg-macos) | Its Mac FFmpeg builds use VideoToolbox for H.264, omit x264, x265 and OpenH264 and offer matching source. Its LGPL configuration differs from Standard’s GPL helpers. |

These examples support the engineering choice. They reveal neither the projects’ private agreements nor the rights of Mostly Handy. In particular, [HEVC Advance](https://accessadvance.com/faq/) says free downloads can require licensing and describes exceptions. Do not infer an exemption from free distribution, hardware acceleration or similar apps. Keep the review tied to this build and delivery scope. Revisit it for a changed codec inventory, territory, delivery model or new terms.

## A limited US pilot

A restricted channel could narrow our own initial delivery while the [MPEG-2 video](https://www.via-la.com/licensing-programs/mpeg-2/) and [systems](https://www.via-la.com/licensing-programs/mpeg-2-systems/) programs list only Malaysia. Review where the product is made, hosted and supplied. An IP country identifies a connection, which can differ from the recipient’s location. This control cannot establish legal coverage, prevent forwarding or settle the other codecs and DVD format.

1. Keep the origin private. A [public GitHub release](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) exposes assets to repository readers even if the product page checks location. A prerelease flag does not restrict access. The app’s public update check would miss private pilot versions. Give pilot users manual replacement instructions through the approved channel.
2. For online delivery, verify eligible recipients and check [request country at the edge](https://developers.cloudflare.com/workers/runtime-apis/request/) before serving any installer bytes, including ranges. Deny unknown countries, direct origin access, cache reuse and alternate hosts. Avoid public redirects. Check the file hashes from an allowed location and confirm denied requests receive no installer bytes.
3. Supply the matching source and notices with equivalent access. Preserve access for existing recipients when installer distribution stops. Do not impose restrictions on recipients’ redistribution rights.
4. With a strict zero-spend budget, prefer an approved direct handoff of all four [verified files](MAC_BETA.md) to an eligible tester. Each archive exceeds the [25 MiB static asset limit](https://developers.cloudflare.com/workers/platform/limits/). Private object storage such as R2 requires a [subscription](https://developers.cloudflare.com/r2/get-started/) and has [metered usage](https://developers.cloudflare.com/r2/pricing/) above the allowance. No pilot is open.

## What would close the review

1. Record the distributor, countries, use cases, related products, unit counts, applicable terms and reasoning for each conclusion. Resolve whether the app supplies a codec product when the implementation is already on the device. A free price, a signed build and a successful test do not answer that question.
2. Check each grant against the actual distribution model. [GPLv2 sections 2, 3 and 7](https://opensource.org/license/gpl-2-0) address aggregation, source and conflicting obligations. Keep the helpers separate and provide matching source, including changes, linked inputs and build scripts, with each binary. Do not impose extra restrictions on recipients to solve a patent question. Review [LGPLv3 section 4](https://opensource.org/license/lgpl-3-0) and [replacement instructions](REDISTRIBUTION.md) for the image stack. Retain the playback library's applicable license, source and patches separately.
3. Recheck the exact artifacts. Run the [Standard package checks](RELEASE_READINESS.md), compare the two command-line inventories and confirm the native notices, hashes and library capabilities after signing. Keep the source archive, build records, final hashes and release decision together. Confirm that a recipient can build a modified copy without publisher credentials.
4. If an unresolved path is removed, verify the new package and all fallback paths again. In particular, removing HEVC output alone leaves HEVC input, and removing AAC from DVD settings leaves AAC movie export. Keep source builds available while distribution questions remain open.

## Release routes

- **Public source.** Keep the source, build recipes and documentation available. The default Mostly Handy page offers a source build. Building locally leaves the choice of additional media tools with the user.
- **Standard.** Keep the Apple-backed paths and DVD features. The [developer agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) and the operating system terms above do not give this review an explicit determination covering this application's API use. Document the downstream scope for each of AVC, HEVC and AAC before deciding on distribution. Neither a charge nor an exemption is established here.
- **US pilot.** Follow the [limited pilot plan](#a-limited-us-pilot) after review of all applicable paths.
- **External.** This package omits the command-line FFmpeg, FFprobe, DVDAuthor and subtitle programs. It keeps Electron playback, sharp, the platform helper and original DVD navigation, subpicture and image writers. Review those components and their use of system services. A user's local FFmpeg may include software codecs or network protocols that Standard omits. Never market this edition as codec-free or bundle a separate installer for the missing tools without a new review.

Record the approved edition, territories, channel and exact artifact hashes before launch. The [download checks](MAC_BETA.md) establish file identity. They cannot establish legal clearance.
