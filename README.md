# Media Workshop

Turn a folder of home movies into a DVD with chapter menus, a single MP4, or an offline collection you can open in a browser. Media Workshop runs on your computer and keeps your edits separate from the original files.

**[Download for Mac · 0.0.1 Alpha](https://github.com/mostlyhandy/media-workshop/releases/download/v0.0.1-alpha/Media-Workshop-0.0.1-alpha-arm64.dmg)** · Apple Silicon · macOS 27 or later · 166 MiB

[Release notes](https://github.com/mostlyhandy/media-workshop/releases/tag/v0.0.1-alpha) · [ZIP](https://github.com/mostlyhandy/media-workshop/releases/download/v0.0.1-alpha/Media-Workshop-0.0.1-alpha-arm64.zip) · [Checksums](https://github.com/mostlyhandy/media-workshop/releases/download/v0.0.1-alpha/SHA256SUMS) · [Source and licenses](https://github.com/mostlyhandy/media-workshop/releases/download/v0.0.1-alpha/Media-Workshop-0.0.1-alpha-source.zip)

We tested this alpha on development Macs. Installation and first launch on a clean Mac, physical DVD writing and standalone player playback remain untested. Save a DVD folder or ISO first.

![Media Workshop showing the Island days disc, three films, an estimated size and the option to save a DVD folder](docs/images/burn.webp)

[Build from source](#run-from-source) · [User guide](docs/guides/USING_MEDIA_WORKSHOP.md) · [Contributing](https://github.com/mostlyhandy/.github/blob/main/CONTRIBUTING.md) · [MIT](LICENSE)

## Make a first project

1. Drop a few videos onto the home screen and choose **Make a video DVD**.
2. Pick **One movie** to join them with chapters, or **Separate films** to give each one a menu entry. Choose a frame for the cover.
3. **Preview DVD** tries the suggested setup. **Open editor** lets you trim, arrange chapters, change the design or make a motion menu.
4. In **Burn**, save a DVD folder or ISO before trying physical media. For an MP4, a digital collection, a printable cover or a portable project, use **Export**.

![The menu editor with a sunset over the water, editable buttons, pages and design choices](docs/images/designs.webp)

You can also open just one tool. **Media Inspector** shows tracks and codecs. **Subtitle Studio** extracts tracks from videos or folders, reads image subtitles, adjusts timing, checks captions and embeds them in a new MKV. **Media Converter** saves selected tracks to MKV. **Disc Extractor** reads titles from unencrypted DVD folders and ISOs.

## Run from source

To run the development version, use Git, [Bun](https://bun.sh/) 1.5.0 and Node.js 22.12 or newer. Development mode looks for FFmpeg and FFprobe on your PATH. From the repository root, run

```sh
bun install --frozen-lockfile
bun run dev
```

The first install downloads Electron. For DVD work, run `bun run doctor` to see which media tools and codecs are available. See [development](docs/guides/DEVELOPMENT.md) for prerequisites, testing and the browser workspace.

### Build a standalone Mac app

On Apple Silicon with macOS 27 or later, install the [Standard build prerequisites](docs/release/RELEASE_READINESS.md#standard) first. After the frozen install, run

```sh
bun run prepare:mac:standard
bun run package:mac:standard
bun run verify:mac:standard
```

Open `dist/standard/mac-arm64/Media Workshop.app` in Finder. Standard uses Apple media services and includes its own media tools. For more formats, you can [choose a trusted FFmpeg and FFprobe pair](docs/guides/USING_MEDIA_WORKSHOP.md#choosing-media-tools-on-a-mac) in **Activity → Advanced media tools**. Restart to switch. The [Extended build](docs/release/RELEASE_READINESS.md#extended) also offers software H.264 encoding and Tesseract for English subtitles.

Already have FFmpeg? The [External edition](docs/release/RELEASE_READINESS.md#external) uses tools you install separately. Build it with `bun run package:mac:external` and open the app in `dist/external/mac-arm64`. Choose **Find on this Mac** to review local programs. DVD tools are optional for movie work.

### Tools by task

| Goal | What you need |
| --- | --- |
| Edit a menu or try the interface | Desktop build, or `bun run dev:web` for the browser subset |
| Export a movie or collection | SDR video and FFmpeg with H.264 and AAC. Standard uses VideoToolbox and AudioToolbox. Extended also includes x264 fallback. |
| Recognize PGS or VobSub images | Vision for English in Standard and External or Tesseract with the source language installed in Extended, plus spuunmux for VobSub |
| Author DVD files | FFmpeg, FFprobe and dvdauthor. Extended also uses spumux. |
| Read DVD titles or check a multi-page menu | FFmpeg and FFprobe with the `dvdvideo` demuxer |
| Create a DVD-Video ISO | Built into Standard and External. Extended uses genisoimage or mkisofs. |
| Write a physical disc | macOS, a compatible writer and suitable media |

We test the desktop app on macOS. Physical disc and player compatibility depend on your equipment. This source tree includes no installer or media tool binaries.

## Updates and feedback

On a Mac, choose **Media Workshop → Check for Updates…** to check GitHub for published Mac builds. The check is manual. It sends no project information and never interrupts a job to install an update. See the [Mac release guide](docs/release/MAC_RELEASE.md) for compatibility and installation details.

Other Mostly Handy projects include [Dictate](https://github.com/mostlyhandy/Dictate) for speech on Mac and [Pack Mate](https://pack-mate.mostlyhandy.workers.dev/) for offline packing lists.

## Your files

No account is required. Project data, recent file paths, generated frames and job history stay in your local profile. Keep your originals and backups. A [project package](docs/guides/PROJECT_PACKAGES.md) includes copies of linked media, even footage you trimmed out. Check its contents before sharing it. Use only material you have permission to copy.

## Get involved

[Ask a question](https://github.com/orgs/mostlyhandy/discussions/categories/q-a) or [discuss a feature](https://github.com/orgs/mostlyhandy/discussions/categories/ideas). For a bug, use **Issues → New issue → Bug report**. Include your OS, app revision and steps with a synthetic clip. Remove private paths, filenames and identifying frames from logs and screenshots. Never attach a real project package.

For a focused fix, start with [development and tests](docs/guides/DEVELOPMENT.md). The application and original example artwork are [MIT licensed](LICENSE). Dependencies and media helpers retain their own terms. See [redistribution and local rebuilds](docs/release/REDISTRIBUTION.md) before sharing a binary.

[Documentation](docs/README.md) · [Change log](CHANGELOG.md) · [Private security reporting](https://github.com/mostlyhandy/.github/blob/main/SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
