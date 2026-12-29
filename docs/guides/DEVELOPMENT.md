# Development

Media Workshop uses Electron, React 19, strict TypeScript, Effect, Tailwind CSS 4, electron-vite, and Vitest. Bun manages dependencies and scripts. Use the pinned Bun 1.5.0, Git and Node.js 22.12 or later. The first frozen install downloads Electron. Run these commands from a Git checkout.

- `src/shared` owns project types, composition, chapter scheduling, subtitle projection, menu layout, and DVD XML.
- `src/main` owns the project store, portable archives, tool runner, media protocol, job history, and DVD publishing.
- `src/preload` exposes the typed desktop API to the sandboxed renderer.
- `src/renderer` owns the project library and six workspace stages.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test:core
bun run build
bun run build:web
```

The core suite runs the renderer and shared logic tests without system media tools. Start Electron with `bun run dev`. Unset `ELECTRON_RUN_AS_NODE` if your terminal sets it. For a disposable project library, use a separate OS account or the automated smoke tests. Development runs can share an existing app profile.

## Send a fix

Follow the [Mostly Handy contribution guide](https://github.com/mostlyhandy/.github/blob/main/CONTRIBUTING.md). Reproduce the problem using generated media and add a regression test. Run the core checks above and the full checks for any affected desktop workflows. Include what you could not run. For UI changes, check both a small window and a larger one. Use a throwaway project and redact file paths from evidence.

## Menu lettering and build tools

Use the Bun version in `package.json`. The native TypeScript 7 checker handles `typecheck`. The Effect boundary check uses the TypeScript 6 compiler API. Node declarations follow Electron's embedded Node major.

Development, test and production builds run `bun run prepare:menu`. Bun compiles the artwork generator and the Effect boundary checker as separate shared-runtime AOT programs under `out/aot`. The key includes the Bun revision, OS, architecture, tool sources, TypeScript configuration and lockfile. Custom Bun runtime options or an unavailable compiler select source execution. A failed generator or check fails the command in either mode. The boundary check always examines the current tree and loads the installed TypeScript declarations.

The generator compiles five WOFF2 faces from four font families, spacing, Latin ligatures and SVG designs. Colors and shade stay editable. The desktop and web builds carry the font licenses. A warm run verifies both the input font and license bytes and all generated outputs before reusing them. Include new generator imports in the source list in `scripts/aot.ts`. Removing the generated `out/aot` directory forces a cold build.

The installed app uses Electron's own runtime. A DVD job reuses the preflight timelines and staged backgrounds only within that job. Static menu pages repeat the composited frame. Motion pages keep the original timing and overlay the still artwork. The two DVD button states share one indexed image with separate palettes. The mask tests compare decoded pixels at both raster heights.

## Full DVD verification

Run the full check from a frozen install on a machine you control. It runs type checking, the Effect boundary check, the tests with DVD decoding required, both production builds and the Electron smoke. The ordinary test command can skip real DVD navigation when prerequisites are missing.

Use `bun run doctor` to check the DVD prerequisites without touching media or a drive. A missing DVD prerequisite does not block the core suite. `bun run test` runs the full unit and integration suite and needs FFmpeg with libx264 even when DVD checks are skipped. For the optional headless collection test, install Chromium with `bunx playwright install chromium`. Without it Vitest reports a skip.

Install FFmpeg and FFprobe, dvdauthor, spumux, mkisofs or genisoimage, and 7-Zip (`7zz` or `7z`) for ISO verification. On macOS, the system bsdtar can verify the image instead. Use an FFmpeg build with libdvdnav, libdvdread, libvpx, libopus and libx264. For subtitle authoring install Liberation Sans, or point `NVC_SPUMUX_FONT` to a readable TrueType font. Put the FFmpeg bin directory first on the command's PATH and check that the demuxer list includes `dvdvideo` and the encoder list includes `libx264`.

```sh
ffmpeg -hide_banner -demuxers | grep -w dvdvideo
ffmpeg -hide_banner -encoders | grep -w libx264
bun run verify:dvd
```

If your FFmpeg or FFprobe lacks `dvdvideo`, installing a newer version alone may not help. On Apple Silicon with macOS 27 or newer, install the [local media build prerequisites](../release/RELEASE_READINESS.md), then run

```sh
bun run prepare:mac:fixtures
PATH="$PWD/out/mac-fixtures/bin:$PATH" bun run doctor
PATH="$PWD/out/mac-fixtures/bin:$PATH" bun run verify:dvd
```

This builds local test helpers without signing or installing an app. The tests generate DV, MPEG-4, AAC and transport stream inputs. Only the fixture build includes these extra encoders and muxers.

Keep fixtures separate from the [Mac app builds](../release/RELEASE_READINESS.md). Standard packages helpers from `out/mac-standard` and writes DVD images internally. Extended packages helpers from `out/mac-media` and `out/mac-subtitles`. Development and Extended use genisoimage or mkisofs for DVD sector ordering, including the temporary image for a direct burn. A generic UDF image can mount and still fail on a player.

The smoke opens the production Electron build under a desktop session or Xvfb. It uses an isolated profile and creates its media with FFmpeg. The smoke supplies native dialog answers. On Linux it also exercises the macOS burn fallback with stand-in optical tools.

The smoke checks six window sizes from the native 760 × 565 minimum through a 1440 × 900 content area. It checks the library, media tools, all six DVD stages, menu controls and both DVD display ratios. With libx264, the smoke also creates a two-film motion menu, checks the organizer, design audition and local style library, renders a wrap and insert to PDF in memory, attaches corrected captions, saves MP4 and offline collection outputs, and reopens the project. Geometry and hit tests catch hidden controls. Screenshot samples check active navigation, trim handles and Alpine artwork in sRGB. To keep the images, set `DISC_COMPOSER_LAYOUT_DIR` to an absolute output directory before running `bun run verify:dvd`.

On a logged-in Mac, run `bun run smoke:fullscreen` after `bun run build` to check the toolbar. The test opens an isolated window, briefly switches Spaces, reloads in native fullscreen and checks the traffic light margin after returning to windowed mode. It uses the same optional screenshot directory.

Record the revision, host, test and skip counts, and smoke result with the change. Keep the [macOS distribution and optical checks](../release/RELEASE_READINESS.md) separate.

`bun run dev:web` uses browser-local storage and can edit supported video files. Authoring, package transfer, native probes, and optical operations are available in the desktop build.

## Performance checks

Run `bun run benchmark:aot` for five warm trials of the Effect checker with and without Bun AOT and the cached artwork check. The command fails if the compiler falls back to source or the artwork cache misses. Run `bun run benchmark` with the full DVD prerequisites on an idle machine. The suite measures 90 parked markers over 256 segments, 10,000 seeks, subtitle paging and export, 36 PAL button masks, and two five-second menu cells in NTSC and PAL. Each proof uses the same synthetic four-second film. It checks decoded frame hashes, including motion. Use the same machine, runtime and media tools for both runs.

```sh
WORKSHOP_BENCH_OUT="$PWD/dist/before.json" bun run benchmark
WORKSHOP_BENCH_BASE="$PWD/dist/before.json" WORKSHOP_BENCH_OUT="$PWD/dist/after.json" bun run benchmark
```

Choose new output filenames for each run. The comparison requires matching output hashes and flags a median above 135% of baseline plus 0.15 ms. Repeat a noisy run before diagnosing a regression. Inspect intended visual changes before recording a new baseline. The editing tests use nine measured samples after three warm-ups. DVD proofs use three builds per format. This measures short, synthetic projects and excludes physical drive time.

## Subtitle Studio

Desktop jobs run in an Effect scope on first use. The local SQLite database, probe cache, OCR checkpoints and frames live under the Media Workshop profile in `subtitle-studio`. Electron opens the existing database in place. Tests use the former libSQL client to check compatibility. The previous standalone profile is untouched. The browser workspace keeps Quick edit.

Install FFmpeg and FFprobe for video workflows. For OCR, install Tesseract with the desired languages. VobSub also needs spuunmux from dvdauthor. Run `bun run doctor` to check tool discovery. The default path needs no Python environment or model downloads.

```sh
bun run test:subtitles
bun run build
REQUIRE_SUBTITLE_OCR=1 bun run smoke:subtitles
```

The smoke uses a temporary profile and generated files. The OCR gate requires English Tesseract data. The full Electron smoke also runs these checks and reports when English OCR was unavailable.

For the optional Python worker, create an isolated environment with `python3 -m venv ml-workers/venv`, install `ml-workers/requirements.txt` with that environment's pip, then run `bun run verify:python`. Set `NVC_PYTHON` to that environment's absolute Python path to exercise the worker instead of the native CLI in development. The optional neural adapters require local assets and verified checksums in `ocr_model_assets.v1.json`. They stay unavailable until that evidence exists. No model is downloaded on first use.
