# DVD authoring pipeline

The persisted project owns a composition, a menu, and a disc plan. Preview and Burn read the same plan. The timeline compiles ordered half-open retained source ranges into joint video and audio spans. Playback positions and subtitle cues project onto those spans.

Chapter anchors store a clip identity and a source position. A cut can park a chapter without deleting it. Active chapters map to the exact NTSC or PAL output frame clock. DVD muxing requires 12 NTSC frames or 10 PAL frames between chapter starts, including Start. The encoder forces a keyframe at each authored chapter and resets GOP cadence where needed. Cut and scene-change keyframes cannot compete with those chapter starts.

Main rechecks source fingerprints, plans capacity, and encodes each film as one DVD program. Standard encodes text and highlight subpictures and multiplexes them into program streams. It writes VOB navigation, IFOs and backups for supported menu-free projects without subtitle streams. Other projects use escaped XML and dvdauthor. Extended also uses spumux. Both validate the resulting navigation and backups before publication. Standard streams an ISO 9660 and UDF 1.02 bridge image with shared file extents. Extended uses the installed image writer. Titles with incompatible audio or subtitle declarations use separate title sets. The menu routes to films and chapters by their stable IDs. The compiled proof uses FFmpeg’s dvdvideo demuxer to decode each menu program chain from the finished VIDEO_TS folder.

When FFmpeg lacks `dvdvideo`, the compiled preview can decode the whole menu video only for a single page without first-play video or transitions. More complex proofs stop before encoding because the menu video contains multiple programs.

Jobs save progress and logs to the local profile. Cancellation stops active tools and cleans staging. The app publishes a completed DVD folder or a verified-size ISO at its chosen destination. The optical adapter uses macOS system tools and requests burn verification.
