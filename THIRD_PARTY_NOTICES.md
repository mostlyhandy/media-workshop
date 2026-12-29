# Third-party notices

The [MIT license](LICENSE) covers Media Workshop’s own source and original example artwork. Subtitle Studio incorporates our former Subtitle Toolkit, including its optional Python worker, under the same terms. The Island days screenshots show generated illustrations in the desktop app. No sample footage or user projects are included.

## Application dependencies

The [package manifest](package.json) and [Bun lockfile](bun.lock) identify the dependency graph. Keep the notices from the exact packages used when assembling a build. This inventory describes the principal components and does not replace their license files.

| Component | Terms and included notices |
| --- | --- |
| Electron | MIT. Preserve Electron’s LICENSE and LICENSES.chromium.html, which covers Chromium and bundled components. |
| React, React DOM, Scheduler, Effect, fflate, Koffi, pngjs, yauzl and yazl | MIT. The native Koffi binding uses the parent package notice. Subtitle Studio uses SQLite supplied by Electron. The [libSQL client](https://github.com/tursodatabase/libsql-client-ts/blob/9496c782af413f6380235c7f5d0c97b5371f49b7/LICENSE) is used only to test existing databases. |
| sharp | Apache-2.0. The pinned Apple Silicon libvips package declares LGPL-3.0-or-later. Check each platform package and its bundled library notices separately. |
| opentype.js and woff2-encoder | MIT. Build tools for menu lettering. |

For local Mac packages, see Contents/Resources/Notices for the packaged module inventory, licenses, Electron and Chromium notices and [native component terms](packaging/notices/sharp-libvips.md). The stock image library uses libvips and other libraries under the GNU Lesser General Public License. See [replacement instructions](docs/release/REDISTRIBUTION.md). This software is based in part on the work of the Independent JPEG Group. Portions of this software are copyright © 2026 The FreeType Project (https://freetype.org). All rights reserved.

## Fonts

The build reads Fontsource packages and emits the installed copyright and license texts as `font-licenses.txt` in both renderer outputs. The menu renderer also generates glyph outlines and spacing data from these fonts. Retain those notices with the generated data.

- Geist and Geist Mono, copyright 2024 The Geist Project Authors, SIL Open Font License 1.1.
- Playfair Display, copyright 2017 The Playfair Display Project Authors, SIL Open Font License 1.1. Reserved Font Name “Playfair Display”.
- Yellowtail, Apache License 2.0.

## External executables

The [librsvg notices](packaging/notices/librsvg-components.txt) include the complete Apple Silicon compilation list and two additional build dependencies. For block 0.1.6, objc-foundation 0.1.1 and objc_id 0.1.1, the release manifests declare MIT. The notices include the manifest declarations, source revisions, contributor credits and the full MIT terms with the origin of that text identified.

Standard and Extended include libvpx in their media helpers. Keep its BSD license in MediaToolLicenses/libvpx and its [additional patent grant](packaging/notices/libvpx-PATENTS) in Notices. The Opus notice in MediaToolLicenses/opus includes the [patent license references](https://opus-codec.org/license/).

A source checkout contains build instructions for optional macOS helpers. It includes no FFmpeg, FFprobe, dvdauthor, spumux, genisoimage or cdrecord executables. Standard and Extended enable GPL components. Extended also includes x264. Standard builds the original VideoToolbox adapters inside FFmpeg and ships the adapter source alongside its build recipe. See [media tool details](packaging/MEDIA-TOOLS.md), [FFmpeg’s licensing page](https://ffmpeg.org/legal.html) and the [distribution checklist](docs/release/RELEASE_READINESS.md) before distributing binaries. Keep license texts, corresponding source, configuration, patches and build instructions matched to the exact artifacts.

External includes the platform helper and its toolchain notices. Users supply the command-line media and DVD programs separately. Electron’s playback library, the image libraries and their notices remain part of this build.

The Extended Mac subtitle build adds Tesseract and English tessdata_fast language data (Apache-2.0), Leptonica (BSD-2-Clause), libpng and dvdauthor’s spuunmux. See the [subtitle helper recipe](scripts/build-mac-subtitles.ts) for exact inputs. Retain the runtime licenses and source notices alongside the media tool notices. The optional Python development worker uses the separately installed packages in [requirements](ml-workers/requirements.txt). No Python runtime or neural model weights are included in the Mac build.
