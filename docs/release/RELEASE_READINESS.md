# Release readiness

Run the [development gates](../guides/DEVELOPMENT.md), including the installed-tool test suite and Electron smoke, on the candidate revision.

## Local macOS builds

Local packages are development builds. Use a separate output for each. Their shared app identifier means you should quit one before testing the other. Keep older projects intact. Standard and External require an explicit change to PCM for projects saved with another DVD audio format.

### Standard

Use an Apple Silicon Mac with macOS 27 or later, Xcode command line tools, rustc with edition 2024 support and its standard library documentation (including COPYRIGHT-library.html), the pinned Bun, pkgconf, libvpx, Opus, libpng and FreeType headers in the Homebrew opt layout. Use a checkout path without spaces. The native adapter build reads only the checked-in sources and the local toolchain.

```sh
bun install --frozen-lockfile
bun run prepare:mac:standard
bun run package:mac:standard
bun run verify:mac:standard
```

The app is in dist/standard/mac-arm64. Check the manifest, expected helper set, absent software decoders, seek results and DVD image extraction. Use the fixture tools on the test host for the same two Electron walkthroughs described below. Point WORKSHOP_TEST_APP at the Standard app. Run `WORKSHOP_TEST_EXTERNAL=1 bun run test src/main/externalMedia.test.ts` with freshly prepared fixture tools to exercise a real external pair.

Standard retains GPL media helpers, MPEG-2, playback and image libraries. Review the exact build and corresponding source, including the adapter patches. Verify platform codec coverage, patent territories, DVD compatibility terms and trademarks independently. The former Extended workflow cannot qualify Standard. Use a separate protected Standard signing workflow with the reviewed helper inventory and [Mac release checks](MAC_RELEASE.md). Keep distribution on hold until all applicable gates pass.

### External

On the same Mac platform, use the pinned Bun, Xcode command line tools and the compiler and standard library documentation listed above. No FFmpeg build or DVD tools are needed to package. Keep the output unsigned for local use.

```sh
bun install --frozen-lockfile
bun run package:mac:external
bun run verify:mac:external
```

The app is in dist/external/mac-arm64. Verify the platform helper, its sources and notices, Vision OCR, the Electron playback inventory and the absence of a bundled media runtime. Start with a fresh profile and [choose local tools](../guides/USING_MEDIA_WORKSHOP.md#external-edition). Test first launch and restart with real, trusted tools. The opt-in test below executes the prepared fixture binaries after simulating approval. Use a fresh test directory containing just copies of dvdauthor from out/mac-fixtures/bin and spuunmux from out/mac-subtitles/tools. Keep the fixture programs out of the application.

```sh
PATH="$PWD/out/mac-fixtures/bin:$PWD/out/mac-subtitles/tools:$PATH" \
  WORKSHOP_TEST_DVD_DIR="${DVD_FIXTURES:?Set the absolute fixture directory}" \
  WORKSHOP_TEST_APP="$PWD/dist/external/mac-arm64/Media Workshop.app" \
  REQUIRE_SUBTITLE_OCR=1 bun run smoke:electron
```

For a separate check of a trusted Homebrew installation, `WORKSHOP_TEST_HOMEBREW=1 bun run test src/main/externalMedia.test.ts` executes the four local programs. Review them first. The app never grants this permission automatically. External downloads must use their own approved build, source archive and signing record. Manual checks look for Media-Workshop-External-VERSION-arm64.dmg or .zip.

### Extended

For a separate app in dist/extended/mac-arm64 use `bun run prepare:mac:extended`, `bun run package:mac:extended` and `bun run verify:mac:extended`. The original commands below keep the local output path.

Use Apple Silicon on macOS 27 or newer, Xcode command line tools, the pinned Bun and a checkout path without spaces. The installed app may be moved to a path containing spaces. The build Mac needs Homebrew in /opt/homebrew with CMake, pkgconf, autoconf, automake, libtool, tesseract with English data, libvpx, opus, x264, freetype, libpng, brotli and cdrtools 3.02a09. Current static archives set the macOS 27 floor.

```sh
bun install --frozen-lockfile
bun run prepare:mac
bun run package:mac:local
bun run verify:mac "dist/mac-arm64/Media Workshop.app"
```

Preparation takes several minutes. It downloads nine upstream archives into dist/media-prep, checks their SHA-256 values and builds FFmpeg, FFprobe, dvdauthor, spumux, genisoimage, spuunmux, Leptonica and Tesseract. It adds the installed cdrecord binary. Set WORKSHOP_MEDIA_PREFIX to an absolute directory structured like Homebrew’s opt directory to use a saved dependency set. Packaging also downloads the versioned Electron playback archive and checks both the compressed and extracted digests. Reuse out/mac-media and out/mac-subtitles between app builds, including across checkouts of the same recipe. Run preparation again when inputs change. The local command skips signing, notarization and publication and produces only the app. Launch it from Finder using a fresh account before accepting it for private use.

Run verification before signing, since a signature changes executable digests. The local packaging command checks the staged executable hashes, inventories the actual ASAR dependencies, stages and verifies their notices and verifies the six media helpers and both subtitle helpers on a system-only PATH. The smoke generates synthetic video and subtitles, authors a disc, builds a UDF image, checks sector ordering, extracts a navigation header using Apple's bsdtar, probes the streams and decodes a frame. It only requests cdrecord's version. The installed app ignores PATH for tool discovery. It uses Contents/Helpers for media programs, Contents/Resources/runtime for local English OCR and DVD subtitle decoding, and fixed Apple paths for tar, hdiutil, drutil and diskutil. Only unencrypted DVD input is supported.

For the full Mac walkthrough, run `PATH="$PWD/out/mac-media/bin:$PATH" WORKSHOP_TEST_APP="$PWD/dist/mac-arm64/Media Workshop.app" REQUIRE_SUBTITLE_OCR=1 bun run smoke:electron`. This exercises Apple HEVC with captions, playback and seeking of proxies made from H.264/AAC, and the installed helpers. Run `WORKSHOP_TEST_APP="$PWD/dist/mac-arm64/Media Workshop.app" bun run smoke:subtitles` to exercise all eight workflows against the packaged app on a system-only PATH. Rebuild only the subtitle helpers with `bun run prepare:mac:subtitles` when the main media recipe has not changed. The English OCR data comes from the installed Tesseract formula and must match the pinned digest. The development-only Python worker and unverified model assets are excluded.

## Distribution gates

1. Follow the [redistribution and rebuild guide](REDISTRIBUTION.md). Review Contents/Resources/MediaToolLicenses, including the manifest, upstream notices, Homebrew recipes and the local reader change. The Extended [FFmpeg configuration](https://ffmpeg.org/legal.html) uses GPL features and x264. Review the [GPLv2 source terms](https://www.gnu.org/licenses/old-licenses/gpl-2.0.html), the [cdrtools project](https://cdrtools.sourceforge.net/private/cdrecord.html) component licenses, applicable patents and redistribution rights. Assemble and verify complete matching source, patches and build instructions for the binaries and their linked components before distribution. The archive cache and manifest alone are insufficient. Keep the source available with the release.
2. Signing and notarization are separate maintainer operations. Keep signing infrastructure and credentials out of source builds. Require a verified Developer ID signature on the app and its helpers, an accepted notarization submission and successful Gatekeeper checks. Verify both downloads on a clean Mac without developer tools. Open the app from Finder, check the app ticket after ZIP extraction and DMG installation, and repeat authoring, subtitle rendering, conversion and ISO verification. Record evidence against the exact artifacts. Updates are manual.

## Hardware qualification

Use physical media to qualify burning, verification, erasing, and ejecting. Check the disc on an independent player, including chapter entry, menu navigation, subtitles, aspect ratio, and Play All. A Linux DVD folder or ISO test does not qualify those macOS operations.
