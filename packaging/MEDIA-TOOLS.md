# Media Workshop media tools

Local build for unencrypted media. The executables in Contents/Helpers run as separate processes. Apple supplies tar, hdiutil, drutil and diskutil. No copy of those macOS programs is included.

Check the adjacent manifest for the installed profile. Both profiles include dvdauthor and spuunmux from DVDAuthor 0.7.2. Standard uses libpng with spuunmux, Vision for English OCR, AVFoundation for inspection and thumbnails, and Media Workshop code for DVD subpictures and ISO/UDF images. It writes navigation directly for compatible menu-free films and keeps dvdauthor for more complex projects. It uses stereo LPCM for DVD audio.

Standard enables the workshop AVC and HEVC adapters for VideoToolbox and the AudioToolbox AAC codec. See build/apple-decoders.ts and changes.txt for local modifications. The packaged command line programs exclude software H.264, HEVC and AAC decoders, x264, Dolby and DTS codecs. This description covers the media helpers. Review Electron, image libraries and other bundled components separately.

- FFmpeg and FFprobe 9.0.2 use the GPL configuration with libvpx, Opus, libdvdnav 7.0.0 and libdvdread 7.1.1. See [FFmpeg licensing](https://ffmpeg.org/legal.html) and COPYING.GPLv2. The recipe builds the navigator against the same reader and disables the optional CSS loader.
- Both profiles limit CLI protocols to local files, descriptors and pipes and disable network access and VVC. The fixture tools are excluded from packaging.

## Additional Extended components

- The Extended CLI allows 22 encoders and 18 muxers. It retains broad decoding for local imports, including AVC, HEVC, AAC and AC-3. VideoToolbox supplies progressive H.264 and HEVC encoding. AudioToolbox supplies AAC encoding. x264 handles software H.264, interlaced MKV exports and fallback. The separately built test tools also generate legacy footage. They are excluded from the app.
- [DVDAuthor](https://dvdauthor.sourceforge.net/) 0.7.2 supplies dvdauthor and spumux. These tools use the GPL. The subtitle renderer includes libpng, FreeType (GPL option) and Brotli. Portions of this software are copyright the FreeType Project (www.freetype.org).
- [Debian cdrkit](https://packages.debian.org/source/sid/cdrkit) 1.1.11-5 supplies genisoimage under GPLv2. On December 27, 2026 Media Workshop applied the Debian series, selected the file writer without SCSI access and adapted its build for macOS. The exact changes are in build/build-mac-media.ts. The app uses this helper for DVD-Video file ordering and UDF images.
- [cdrtools](https://cdrtools.sourceforge.net/private/cdrecord.html) 3.02a09 supplies only the separate cdrecord fallback. See cdrtools/COPYING, cdrecord-COPYING and CDDL.Schily.txt. The build does not include the cdrtools mkisofs executable.

The adjacent manifest records source archives, Homebrew versions, static library inputs and executable hashes before distribution signing. Build recipes, Homebrew formulae and upstream notices accompany it. These records alone do not provide complete corresponding source. Do not distribute until the source, licensing and release checks in the project's release guide are complete.
