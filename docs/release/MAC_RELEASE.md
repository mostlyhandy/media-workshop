# Media Workshop for Mac · 0.0.1 Alpha

[Download 0.0.1 Alpha for Mac](https://github.com/mostlyhandy/media-workshop/releases/download/v0.0.1-alpha/Media-Workshop-0.0.1-alpha-arm64.dmg) or [read the release notes](https://github.com/mostlyhandy/media-workshop/releases/tag/v0.0.1-alpha). The DMG and ZIP are signed and notarized. Both require Apple Silicon and macOS 27 or later.

This alpha shipped with a one-time exception for two checks. We tested installation on development Macs and verified PAL and NTSC images in software. Installation and first launch on a clean Mac, physical writing, verification, erasing, ejection and standalone player playback remain untested. Both checklist items still apply to future releases.

## What to try

Start with a short progressive H.264 clip with AAC sound on Apple Silicon, macOS 27 or later. In Disc Composer, make a project with a chapter and a motion menu. Save a DVD folder or ISO, preview it and export an MP4. Try Subtitle Studio with a local caption file. Keep originals and back up the project before trying a different build.

Standard uses Apple services for H.264, HEVC, AAC and English image recognition. DVD audio uses stereo PCM. It takes more space than AC3. Some inputs, especially surround sound, need other tools. See [choosing media tools](../guides/USING_MEDIA_WORKSHOP.md#choosing-media-tools-on-a-mac). Check a saved image before using physical media. Disc writing and playback on standalone hardware still need qualification.

## Installing a tested download

Check the publisher, version and SHA-256 against the release before opening the file. Quit any running copy. Open the disk image and drag Media Workshop into Applications, then eject the image. For the ZIP, expand it and move the app to Applications. Open it from Finder. If macOS rejects it, stop and report the version and warning. Do not disable Gatekeeper. Both formats contain the same app. Install one.

**Media Workshop → Check for Updates…** makes a manual request to the public GitHub releases API. GitHub sees connection information including your IP address. No account, footage, filenames, project data or system profile is sent. There are no startup checks, automatic downloads, installations or restarts. Alphas see newer alphas, betas and stable versions. Betas see newer betas and stable versions. Stable builds see stable versions only. Links open the release page in your browser. Finish jobs, save and quit before updating. Keep a backup of the original app and profile. Restoring an older build can leave newer projects unreadable.

## Maintainer checklist

Follow [release readiness](RELEASE_READINESS.md) and the [Mostly Handy maintainer guide](https://github.com/mostlyhandy/.github/blob/main/MAINTAINERS.md). Keep the same app identifier and profile across upgrades. For this candidate the package version is 0.0.1-alpha, the Mac short version is 0.0.1 and the build number is 2. Increment the numeric build with every release. Use v0.0.1-alpha as the GitHub prerelease tag on the exact signed revision. Never move a tag or overwrite published downloads.

- Package Standard alone from reviewed main. Record the source commit and tree, tool manifests, unsigned hashes and test results. Run the packaged app and subtitle walkthroughs with generated media. Inspect every bundled executable and library for its deployment target. The current media tools and static libvpx and libpng inputs require macOS 27. To lower the target, rebuild these dependencies and the media tools, inspect their linked code and repeat the install and playback tests on the proposed oldest system.
- Verify corresponding source, patches, third-party notices and library replacement rights before signing off on distribution. Keep private signing infrastructure outside this repository and GitHub Actions disabled. Require accepted notarization tickets and test the signed, stapled files. Record hashes of the final files, separate from unsigned inputs.
- Use a clean Mac without a development environment and the actual downloaded files. Verify the image, application signature and Gatekeeper, install from the DMG, open from Finder and repeat the same steps with the ZIP. Use a synthetic profile. Confirm the app works offline, test the update command on a live connection, then disconnect and check that a failed request is distinguishable from no updates. Repeat the project, export, cancel, reopen and subtitle tests. Confirm the application quits without leaving helper processes.
- With a separate writer and disposable media, test write, verification and eject. Only erase a known expendable rewritable disc. Check Play All, chapters, subtitles, motion menus, aspect ratio and return to menu on a standalone player. Record media type, region, player and writer models, and failures.
- Build the product page with `bun run build:site` and check it with `bun run smoke:site` using Playwright Chromium. The default page links to the last verified release. The separate `bun run build:site --local` rehearsal writes to dist/preview and expects the files below in its downloads folder. Keep it private.
- Run `bun run smoke:site:release` to preview the GitHub links in dist/release-site. Check the DMG, ZIP, checksums, source and release notes. After anonymous downloads pass, update the pinned links in site/index.html, the published version in scripts/check-site.ts, the README and the changelog.
- After launch approval, create a prerelease titled **Media Workshop 0.0.1 Alpha**. Attach the four verified files below. Keep the installer, corresponding source and notices equally accessible worldwide. Never attach internal receipts, test data or credentials. Download the files without authentication, check the tag and repeat verification before promoting links. If a release fails, stop promotion, keep recovery evidence and fix forward.

## Verify the Standard downloads

Use a checkout containing the signed source commit in its Git history. Supply the protected signing receipt from outside the download directory and the independently reviewed source digest. Never take that digest from the downloads themselves. The first three arguments check the staged set. After verifying and copying the apps from each installer, pass both app paths to compare the installed notices as well.

```sh
bun run verify:mac:downloads "$DOWNLOADS" "$SIGNING_RECEIPT" "$REVIEWED_SOURCE_SHA256" \
  "$DMG_COPY/Media Workshop.app" "$ZIP_COPY/Media Workshop.app"
```

The verifier checks both acceptance records, the exact file set and hashes. It streams the source ZIP, checks its internal inventory and compares the tracked file bytes against Git. It checks the unsigned input reference, media manifest, helper recipes, package inventory, dependency archives, both librsvg resolutions, producer coverage and reviewed notices. Preserve the notices in both installers and include the same files in the corresponding source.

These checks do not validate Apple signatures, rebuild the software or decide whether the source is legally sufficient. Separately verify Gatekeeper and stapling, clone from the embedded Git bundle, compare the resulting tree and repeat the [rebuild and replacement checks](REDISTRIBUTION.md). Review changed dependencies before updating the verifier.

Expected files for this candidate

```text
Media-Workshop-0.0.1-alpha-arm64.dmg
Media-Workshop-0.0.1-alpha-arm64.zip
Media-Workshop-0.0.1-alpha-source.zip
SHA256SUMS
```

## Offline testing

The legacy US pilot kit is for private testing only. The public channel is [GitHub Releases](https://github.com/mostlyhandy/media-workshop/releases). Never upload the pilot archive. To assemble a private copy from verified files, run `bun run package:mac:pilot "$DOWNLOADS" "$SIGNING_RECEIPT" "$REVIEWED_SOURCE_SHA256"`. It verifies the inputs and creates a new ZIP in dist/pilot without replacing an existing file.
