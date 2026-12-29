# Redistribution and local rebuilds

Media Workshop's [MIT license](../../LICENSE) covers the application, including the former Subtitle Toolkit and original artwork. Keep the copyright and permission notice with copies. Third-party components retain their own terms. Publishing a source tree and distributing a prebuilt app are separate decisions.

## What a Mac package contains

In Contents/Resources, start with Notices/THIRD_PARTY_NOTICES.md and Notices/packages.json. The latter inventories installed production packages from app.asar, including nested versions. It does not enumerate code inside native binaries. The lockfile also includes development dependencies that are absent from the app.

| Location | Components and obligations to check |
| --- | --- |
| Notices | App MIT text, Electron and Chromium licenses, npm notices, fonts and native image libraries. Preserve the font notices with generated outlines and with the web build. |
| MediaToolLicenses | Separate executable helpers. Standard and Extended include GPL code in FFmpeg and FFprobe. Standard adds the VideoToolbox adapters, a platform helper and spuunmux with libpng. Extended adds x264, spumux, genisoimage and cdrecord. Preserve GPL source for those builds, their linked inputs, dvdauthor, spumux and cdrkit's genisoimage. Include the CDDL source for the separate cdrecord fallback. See [media tool details](../../packaging/MEDIA-TOOLS.md). |
| MediaToolLicenses in External | The Apple helper, its build recipe, sources and toolchain notices only. Preserve Electron playback, image and application notices and sources. Local FFmpeg, FFprobe, dvdauthor and spuunmux are separate user installations. |
| runtime/licenses | Extended only. spuunmux (GPL), Tesseract (Apache-2.0), Leptonica (BSD) and libpng. English language data is covered by Notices/tessdata-LICENSE. The optional Python environment and neural weights are outside this package. |

The Mac package uses the official [Electron 45.8.2 Chromium playback archive](https://github.com/electron/electron/releases/download/v45.8.2/ffmpeg-v45.8.2-darwin-arm64.zip) for the separate LGPL FFmpeg library. The package test checks for absent H.264 and AAC decoders in that library. Local video previews use WebM and soundtrack previews use Ogg Opus. The separate CLI uses Apple decoders in Standard and supports software decoding in Extended. Its [DEPS](https://github.com/electron/electron/blob/v45.8.2/DEPS) pins Chromium 156.0.8078.159. Chromium's [DEPS](https://chromium.googlesource.com/chromium/src/+/156.0.8078.159/DEPS) selects [FFmpeg 9db86ce5](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f/). Include the [Electron patches](https://github.com/electron/electron/tree/v45.8.2/patches/ffmpeg) in their listed order and the Electron build configuration. To change that library use a [source build of Electron](https://www.electronjs.org/docs/latest/development/build-instructions-gn), then update the local archive, hashes and dependency checks in scripts/electron-media.ts for your rebuilt library. Packaging replaces the stock copy after assembling the app. Preserve required notices. Changing the command-line encoder alone leaves Electron playback unchanged.

## What the Standard checks establish

The Mac verifier compares both FFmpeg and FFprobe with an independent [inventory](../../scripts/codec-inventory.ts) of 19 encoders and 69 decoders. It checks the build options and enumerates every registered codec in the pinned Electron playback library. That library exposes 13 audio decoders and no encoders. Other Chromium components and macOS services have separate capabilities. A codec list does not describe every parser, container operation or patent claim.

For sharp-libvips 1.3.5, the [producer job](https://github.com/lovell/sharp-libvips/actions/runs/46152652527/job/141002614073) and our offline resolution removed the same four packages. The [notices](../../packaging/notices/librsvg-components.txt) cover all 164 package and version pairs in the librsvg compile output, including its two workspace members. They also cover two extra build dependencies, rustc_version and semver. The producer compiled all three packages with manifest-only MIT declarations. Retain their credits even if a linker discards some code. The compiler log establishes neither the exact linked subset nor a byte-identical upstream lockfile.

## Replacing libvips on Apple Silicon

Media Workshop uses sharp with a dynamically loaded libvips and other LGPL components. The stock package is @img/sharp-libvips-darwin-arm64 1.3.5. See Notices/sharp-versions.json, native-components.txt, libvips-LICENSE, LGPL-3.0-only.txt and GPL-3.0-only.txt. You may modify these libraries, recombine them with the application and reverse engineer the combined work to debug those modifications. No Media Workshop terms restrict those rights.

Use a fresh source checkout without spaces, the matching lockfile and the [local build prerequisites](RELEASE_READINESS.md). Build an ABI-compatible arm64 replacement using the [sharp-libvips v1.3.5 recipe](https://github.com/lovell/sharp-libvips/tree/v1.3.5) for darwin-arm64, including its libvips-cpp version patch and static C library inside the shared C++ library. Keep the loader name and all required dependencies available. Use the source and patch set accompanying your version. Set REPLACEMENT to the absolute path to your rebuilt dylib. Work on the new build only. The original app's signature and any installed copy stay intact.

When using dynamic GLib instead of the upstream static build, sharp also needs GLib and GObject symbols exported through libvips-cpp. For Homebrew on Apple Silicon, pass the following single argument to Meson when configuring libvips. Keep the linked libraries installed on the test Mac.

```sh
"-Dcpp_link_args=-Wl,-reexport_library,/opt/homebrew/opt/glib/lib/libglib-2.0.dylib -Wl,-reexport_library,/opt/homebrew/opt/glib/lib/libgobject-2.0.dylib"
```

In the application checkout, run the following after building the replacement.

```sh
set -eu
bun install --frozen-lockfile
bun run prepare:mac
name=libvips-cpp.8.18.8.dylib
lib=node_modules/@img/sharp-libvips-darwin-arm64/lib
lipo -verify_arch arm64 "${REPLACEMENT:?Set REPLACEMENT to your local build}"
tmp=$(mktemp "$lib/relinked.XXXXXX")
cp "$REPLACEMENT" "$tmp"
install_name_tool -id "@rpath/$name" "$tmp"
codesign --force --sign - "$tmp"
mv "$tmp" "$lib/$name"
bun run package:mac:local
app="dist/mac-arm64/Media Workshop.app"
cmp "$lib/$name" "$app/Contents/Resources/app.asar.unpacked/$lib/$name"
unset ELECTRON_RUN_AS_NODE
PATH="$PWD/out/mac-media/bin:$PATH" WORKSHOP_TEST_APP="$PWD/$app" REQUIRE_SUBTITLE_OCR=1 bun run smoke:electron
```

Replacing by rename avoids writing through a package-manager hard link. Reinstalling dependencies may restore the stock library. The local ad hoc signature uses no distribution key. This creates a personal build with no publisher signature or notarization. Run the tests on a logged-in Mac. For changes to libraries inside libvips, rebuild the containing dylib first.

## Before sharing binaries

1. Freeze the unsigned inputs and record the app version, architecture, archive digests and exact dependency builds. Check licenses and source for each native library, including Electron's own Chromium media library, separately from the FFmpeg command-line tools. Preserve applicable authorship, changes, dates, patent files and notices. Compare actual upstream build inputs with the source set, including the resolved transitive dependencies for librsvg. Repeat the release-tag and manifest comparisons in the notices after upgrades.
2. Prepare the matching application source and all required corresponding source in the preferred form for editing. Include linked libraries, local and upstream patches, configuration, build and installation scripts and the material needed to relink. Verify extracted checksums, rebuild from the download in a clean directory and exercise a modified library. Compare against [GPLv2 §3](https://opensource.org/license/gpl-2.0), [LGPLv3 §4](https://opensource.org/license/lgpl-3-0), [CDDL §3](https://opensource.org/license/CDDL-1.0) and each applicable component license.
3. Resolve codec, patent, branding and format permissions for the distributor, countries and delivery model. Check the whole enabled codec list, including decoding and hardware-assisted paths. Use the [Standard distribution review](STANDARD_RIGHTS.md) to distinguish implementation evidence, program terms and unresolved questions. A zero royalty tier alone cannot establish permission.
4. For any authorized binary download, provide the matching source beside it at the same location with equivalent access and no additional fee. Tell recipients where to find it. Keep immutable copies, hashes and rebuild instructions for every version and verify access from outside the maintainer account. A link to a moving upstream branch or a package manifest alone is insufficient.
5. Complete [release qualification](RELEASE_READINESS.md) for those exact artifacts. Local packaging and verification do not authorize redistribution or grant any third-party rights.

## Trying a replacement playback library

Use a fresh, unsigned development build of the same version and a separate copy of that app. Keep the publisher's app intact. The following is a shorter compatibility experiment for the arm64 Chromium configuration in Electron 45.8.2. It uses the patched source directly and a separate static Opus build. Its compiler flags and exported symbols can differ from an official Electron build. Use the full upstream build for production.

Use the archived Chromium fork. Its configure script disables the upstream Opus package lookup. The include path and final link below use the local Opus tree directly. Check the resulting dylib with `otool -L`. Expect only its own loader-relative name and the system library libSystem.B.dylib.

Start in a new working directory with the three verified archives from the matching source download. Use the Mac compiler tools and a checkout path without spaces.

```sh
set -eu
tar -xf electron-v45.8.2.tar.gz electron-45.8.2/patches/ffmpeg
tar -xf opus-1.6.1.tar.gz
mkdir lib
tar -xf chromium-ffmpeg.tar.gz -C lib
cd lib
patches=../electron-45.8.2/patches/ffmpeg
while read -r name || test -n "$name"; do
  git apply "$patches/$name"
done < "$patches/.patches"
cd ../opus-1.6.1
./configure --disable-shared --enable-static --disable-extra-programs --disable-doc
make -j3
cd ../lib
./configure --disable-everything --disable-all --disable-doc --enable-avcodec --enable-avformat --enable-avutil --enable-static --enable-libopus --disable-debug --disable-bzlib --disable-error-resilience --disable-iconv \
  --disable-network --disable-schannel --disable-sdl2 --disable-symver --disable-xlib --disable-zlib --disable-securetransport --disable-faan --disable-alsa --disable-iamf --disable-checkasm --disable-autodetect \
  --enable-decoder=vorbis,libopus,flac,pcm_u8,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,mp3,pcm_s16be,pcm_s24be,pcm_mulaw,pcm_alaw \
  --enable-demuxer=ogg,matroska,wav,flac,mp3,mov --enable-parser=opus,vorbis,flac,mpegaudio,vp9 \
  --extra-cflags=-I"$PWD/../opus-1.6.1/include" --enable-pic --cc=clang --cxx=clang++ --ld=clang
make -j3
clang -dynamiclib -Wl,-install_name,@loader_path/libffmpeg.dylib -Wl,-all_load \
  libavformat/libavformat.a libavcodec/libavcodec.a libavutil/libavutil.a ../opus-1.6.1/.libs/libopus.a -o ../libffmpeg.dylib
cd ..
otool -L libffmpeg.dylib
codesign --verify libffmpeg.dylib
mkdir personal
ditto "${UNSIGNED_APP:?Set the path to your own development app}" "personal/Media Workshop.app"
target="personal/Media Workshop.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib"
cp libffmpeg.dylib "$target"
cmp libffmpeg.dylib "$target"
```

Set WORKSHOP_TEST_APP to the absolute path of the personal copy. From the matching application checkout run `bun run smoke:electron` with the fixture tools on PATH. Exercise audio playback, seeking and video previews. Preserve the changed sources and build instructions for any further distribution. Neither the private signing workflow nor a publisher key is needed for this local test.
