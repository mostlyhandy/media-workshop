# Using Media Workshop

## Choosing media tools on a Mac

Standard uses Apple video and audio services for supported H.264, HEVC and AAC footage. Try MP4, MOV or MKV with progressive 4:2:0 video. Raw Annex B streams, some camera formats and Dolby or DTS soundtracks may need another tool. Copy original preserves an existing video track without re-encoding. For DVDs choose PCM in Burn settings. This uses more space than AC3. Check the capacity estimate before writing. Existing projects keep their previous settings until you edit them.

Standard reads English subtitle images with Apple Vision. First use may take several minutes. Plain DVD subtitles need supported glyphs and up to four lines. Extended provides Tesseract, broader input formats, software H.264 and additional DVD audio choices.

In Standard or Extended, to use an installed FFmpeg pair, open **Advanced media tools** from Activity or the command palette. Select a trusted native ffmpeg executable alongside its matching ffprobe. Review both paths before choosing **Trust and check**. These programs run with your permissions. The app checks capabilities and records their identities locally. Quit and reopen to switch, or choose **Use built-in tools** and restart to revert. After an update, review the pair again. No download is required. External tools replace only FFmpeg and FFprobe. DVD authoring and OCR still follow the build profile.

### External edition

Open **Set up media tools** on first launch or use **⌘ K → Advanced media tools** later. You can close setup to browse projects or edit a subtitle file.

1. Choose **Find on this Mac** to look in the Homebrew and MacPorts bin folders. You can also choose **FFmpeg only** for movies or **FFmpeg + DVD** for the full set. In the file picker use **⇧⌘G** to enter a folder.
2. Use FFmpeg 8 or later with matching ffprobe, software H.264, VideoToolbox, AAC, VP8 and Opus support. For DVD authoring and VobSub images, also select dvdauthor 0.7.x with its matching spuunmux. The two pairs can live in separate folders.
3. Check every resolved path before approving. Local programs have your permissions and may support network access. The app checks versions and capabilities. A missing `dvdvideo` reader limits DVD title extraction and complex menu previews. You can still export movies.
4. Quit and reopen after a change. Replacing a selected executable blocks the set until you review it again. If a package manager keeps an older installation, your selection still points to that version. Choose **Find on this Mac** again after an upgrade. **Clear selection** forgets these paths on restart and leaves your files and other editions’ settings intact.

Drop videos anywhere in Media Workshop to inspect tracks, convert to MKV, extract embedded text or start a DVD. **Recent videos** keeps the last 12 video paths in your profile. **Clear list** leaves the originals alone. Projects appear in last-opened order and an open project resumes at launch. In Content, **Use in workshop** opens an original in another tool without closing the project. Use the search button or **⌘ K** (**Ctrl K** on other platforms) to find tools, project stages, recent projects and export actions. Conversion and extraction selections stay open when switching tools. Activity shows current progress in the toolbar and keeps job history. Right-click a project to jump directly to an editing stage.

- **Media Converter** saves video files as MKV. Keep the original picture, encode H.264 or choose HEVC on Apple Silicon.
- **Disc Extractor** saves selected titles from a local, unprotected DVD folder or DVD ISO to MKV.
- **Media Inspector** reads local video files with FFprobe and lists duration, size, video, audio and subtitle tracks. Choose **Open in Subtitle Studio** on an embedded text track to extract a working copy with FFmpeg. Extraction converts the track to SRT, so review styling and placement. For image tracks, choose **Extract image subtitles**, select a track and use **OCR** on the result. Text baked into video pixels cannot be extracted this way.
- **Subtitle Studio → Quick edit** opens UTF-8 SRT and WebVTT files up to 8 MiB. Enter a whole number of milliseconds to move subtitles earlier or later. Long files preview 100 cues at a time. Jump to a range or choose **Show all**. **Save copy** always includes the entire file. A negative shift that moves a cue before zero is refused. Shifting keeps cue metadata within the same format. Conversion can lose identifiers, styles, speaker labels, notes and positioning. WebVTT to SRT removes voice, class and language tags and decodes character references. Empty timed cues are retained. The desktop app saves a new file with an exclusive copy fallback on volumes without hard links. The browser build downloads the copy.
- **Disc Composer** uses the existing project library, settings, theme, package format and app identifier. No migration is needed for current projects. To bring a shifted text track back, choose **Save copy** and add the subtitles to the project. Pick the matching video or film when prompted. The new track is selectable during playback and leaves the existing default unchanged.

## Subtitle Studio on the desktop

Choose **Subtitle Studio** from the toolbar or search for it with ⌘ K. You can work without a DVD project. **Quick edit** takes you back to the cue preview. Choose **All subtitle tools** to return to your other drafts.

- **Extract** a track from one video, or use **Batch** on a folder. Filter by language, codec or forced status. Check the queue for skipped tracks and individual failures. Image tracks stay in SUP or IDX/SUB format.
- **OCR** turns PGS or DVD subtitle images into SRT. Keep the IDX and SUB files together. Choose a language listed under **Engine availability**. Review empty and low-confidence frames before using the text. If an interrupted job offers **Resume OCR**, leave the source and engine settings unchanged to reuse its progress.
- **Convert** between SRT, WebVTT and ASS. **Timing** moves captions by an offset, matches two cue times or corrects a frame-rate mismatch. **Scan** checks timing, readability and encoding and can export a JSON report. **Clean SDH** removes common sound descriptions and selected speaker labels. Keep an accessible copy with those cues.
- **Embed** adds selectable subtitle tracks to a new MKV. Set the language, title and default or forced flags for each track. For a DVD, open a text result in **Outputs** and add it to the current project.

Jobs run locally. **Queue** shows progress, cancellation and up to 250 recent jobs. **File settings** controls parallelism, naming, the output folder and completion sounds. By default files go beside their source and a name collision stops the write. **Back up existing** places the old file in the named subfolder before replacing it. Choose a different output name if another project uses that path. On drives without hard links, the app uses an exclusive copy to avoid overwriting a file that appeared during the job.

The queue and settings are separate from old Subtitle Toolkit profiles. No previous jobs run automatically from those profiles. The local database contains paths, reports and recognized text. Cached OCR images older than 30 days are pruned on a later OCR session. Review exported reports and diagnostics for private filenames before sharing.

## Save an MKV on the desktop

1. Choose **Media Converter → Open video**. Select up to 100 videos, or choose **Disc Extractor** and open a folder containing `VIDEO_TS` or a DVD ISO. Check titles using the preview frames and durations. Click a frame to choose tracks for that title. Both FFmpeg and FFprobe need the `dvdvideo` demuxer for DVD reads.
2. Select one video track and check the audio and subtitle tracks you want. **Copy original** avoids recompressing the picture. In Extended, **Encode H.264 automatically** tests a hardware encoder for progressive video and falls back to libx264 if needed. **H.264 software** uses libx264 at CRF 20. On Apple Silicon, **HEVC (H.265) · Apple hardware** encodes progressive SDR video with VideoToolbox. Choose H.264 or copy for interlaced files. An HEVC failure stops the export. All three encoders are lossy. Leave HDR video in copy mode. MP4 timed text becomes SubRip and disc LPCM becomes unpacked PCM. The output column shows the conversion for each selected track.
3. Choose **Save MKV** with a new name. For a batch, name a new folder. The whole folder appears only after every file passes verification. **Cancel export** stops an active job and discards staging. Video and disc exports run one at a time. Subtitle Studio has a separate queue. The app checks output packets, stream details, duration and chapter markers before publishing. Existing files are never replaced.

Extraction uses the default DVD angle. Menus, attachments, cover art and data streams are excluded. Only the default and forced track flags are preserved. Unsupported codecs, empty selected tracks, unreadable titles or verification mismatches stop the export. This workflow does not read physical drives, encrypted media or Blu-ray structures. Advanced HDR metadata and presentation fidelity are not verified. Check playback before relying on a copy.

Before encoding, Media Workshop checks whether the destination supports publishing a completed MKV without overwriting an existing file. If the drive rejects this check, choose another drive and copy the finished file across afterward. DVD indexing can take up to an hour. If an omitted track extends the title, verification may read the source again to measure the selected tracks.

H.264 and HEVC conversion reads every video frame before encoding and again during verification. This takes extra time. For mixed progressive and interlaced footage, changes in field order or an unknown frame scan order, choose **Copy original**.

## Start with your footage

![Choosing the cover frame, chapter behavior and menu for three short films](../images/playback.webp)

Drop videos on the home screen and choose **Make a video DVD**. The preview uses your own footage. Choose **One movie** for chapters at the joins or **Separate films** for individual titles. Expand **Playback order** to move clips. A single long movie can have chapters every five minutes. Select a frame, try a menu design, or turn the menu off to play immediately. Motion montage uses up to six shots from your videos.

The starting standard and aspect ratio follow the footage. Check your player's standard under disc settings. Quality is estimated for a single-layer disc. **Preview DVD** takes you directly to playback. **Open editor** opens the film organizer. Both save the project. Closing the setup first leaves the project library unchanged.

## Export a project

Open **Export** in Content or use the toolbar export button from any DVD stage.

- **Save a movie** joins the edited films into one H.264 MP4 with stereo AAC, chapter markers and enabled text subtitle tracks. It uses the largest source canvas and highest source frame rate. Subtitle tracks match across films by language, role and order. Check the result when films have different subtitle defaults.
- **Save a digital collection** creates a new folder. Open `index.html` in a browser to watch the individual films, navigate chapters and turn on captions. Copy the entire folder when sharing. Neither digital format includes DVD menus. Digital exports require SDR footage. Mac packages use Apple H.264 and AAC encoding with a software H.264 fallback. They do not overwrite existing destinations.
- **Print cover or insert** previews a 273 × 183 mm case wrap with a 14 mm spine or 120 × 180 mm inserts. Edit titles and notes, check the preview for clipped text, and print at actual size or save a PDF. Print edits last until the window closes.
- **Save as package** archives the editable project, linked originals, artwork and subtitles together. Use **Import package** to open a separate copy.

## Disc Composer

Disc Composer turns original video files into playable DVD-Video folders, ISO images, and physical discs on macOS. Projects link to originals and keep trims, cuts, chapters, subtitle assembly, and menus editable.

1. **Content** shows the films in playback order. Drag to reorder or use Alt and the arrow keys. Combine selected films or scrub to choose a poster or split a film. Expand clips, subtitles and originals to manage tracks, linked files and relinking. After changing the lineup, review the menu links. **Rebuild menu from films** in the warning area replaces the existing design after confirmation. Undo restores it.
2. **Trim** plays the assembled film. Drag an edge to shorten or extend a piece, use Cut to split it, or Arrange to reorder it. Review and restore removed footage without changing the originals.
3. **Chapters** places frame-aware markers. **Find scene changes** scans the originals for hard cuts. Preview each suggestion and add the selected chapters in one undoable edit. Existing markers stay intact. Follow a parked marker to its cut in Trim, restore the footage, or move the marker to retained footage.
4. **Menu** opens a canvas with page previews and layers on the left. On smaller windows, open **Pages** to reach both. Choose a design, click the background to change the frame, or select a button to set its destination. Double-click text to edit it in place. **Artwork** adds an image, film still, poster, clip or shape. **Motion** controls camera moves, light and entrances. Use **Test on TV** to try the remote and overscan.
5. **Preview** follows the disc's menu and film sequence, including chapters, subtitles and aspect ratio. Compile a DVD proof to inspect encoded menus without leaving Preview. This also encodes the films.
6. **Burn** previews your films on a flippable disc and estimates the space they need. Case color and cover film preferences are local. The cover selection can also be used in Print Studio. These preferences leave playback order unchanged and stay on this device. Save a DVD folder or create an ISO image. On macOS, insert a blank DVD and choose **Burn to disc**. Check the proposed video quality, writer and free space, then confirm the write. A temporary image is removed after the job. **Burn or check an existing ISO** accepts a previously saved image. Check the result in Activity.

### Make a motion menu

![Editing the Island days main menu, with a separate scene selection page](../images/designs.webp)

1. In **Designs → Collections**, choose a starting point for the project. **Blank** removes template styling and keeps the text, artwork and DVD links.
2. On desktop, open **Background → Find more frames**. Scene picks sample up to 12 sections of retained footage locally, skipping dark, soft and repeated frames. You can also choose embedded cover art, scrub the full film or step one frame at a time. Saving creates a project copy. Use the same finder under **Artwork → Still** to add a separate image.
3. In **Motion → Presets**, choose the current backdrop or a film montage, then try a direction. It replaces the title, camera, button fades, entrance, light, cut style and duration. Undo restores the previous settings. In **Montage**, pick up to six shots, adjust their starts, reorder them and choose a transition. A shot follows its source frame through edits. If a cut removes that frame, restore it or pick a new start.
4. Pause or scrub, then adjust a layer in **Keyframes**. Drag a diamond to retime it. Each page has up to six tracks with eight keys each. Animate the camera, title, text, shapes and stills. Buttons fade together so their remote targets stay fixed. Movie layers have their own start and loop length. On a generated chapter page, select **Animate chapter thumbnails** to loop up to four seconds per tile. Tiles with their own animation track retain their still.
5. Add your own audio in **Sound**. Turn on **Snap to beats**, tap the tempo and place the first beat on the timeline to align keys. Use **Test on TV** for navigation and **Compile DVD proof** in Preview to see the encoded result. The motion is part of the DVD menu.

Keep a backup of your profile before switching versions. Older builds can also reject job history containing MP4 or collection exports. Older builds can reject new designs or omit animation settings when saving.

**Audition** lets you compare against the original before applying a look. **Surprise me** tries a variation using the current project. Apply colors, typography or layout across all pages while keeping individual motion on the other pages. **My designs** saves reusable styling on this device. Project text, footage and links stay with the original project.
