# Testing the Apple video decoders

Use the Standard build's own binaries for these checks. Run `ffmpeg -decoders`
and verify that `h264_workshop` and `hevc_workshop` are available and the
standalone `h264` and `hevc` decoders are absent. The codec IDs reported for
streams remain `h264` and `hevc`. Leave decoder selection automatic.

Use progressive 4:2:0 clips with one length-prefixed access unit per packet and
an avcC or hvcC configuration. Include reordered H.264 MP4, rotated MOV, full
range AVC, 10-bit HLG HEVC, Matroska and a clip shorter than the reorder queue.
Set `clip` to a fixture path.

```sh
ffprobe -v error -select_streams v:0 -count_frames -show_streams "$clip"
ffprobe -v error -select_streams v:0 -show_frames -show_entries frame=pts,duration,key_frame "$clip"
ffmpeg -xerror -i "$clip" -map 0:v:0 -fps_mode passthrough -f framemd5 -
ffmpeg -xerror -ss 1.3 -i "$clip" -map 0:v:0 -frames:v 4 -fps_mode passthrough -f framemd5 -
```

Compare frame counts, presentation order, durations and the last frame with
the fixture reference. Check that a 90-degree rotation swaps the output
dimensions once. Compare raw pixels in the same format (NV12 or P010LE) and
verify range, primaries, transfer and matrix separately. For the seek, use a
clip with an open GOP at one second. Compare the four hashes against the same
positions in a full decode. Repeat with `-ss` after `-i`.

Raw Annex B and 4:4:4 inputs should fail explicitly. Use `-xerror` in transcode
checks so FFmpeg stops on the first rejected packet. The adapter decodes the
base video picture and preserves stream and packet metadata exposed through
FFmpeg. It does not interpret Dolby Vision enhancement data or tone-map HDR.
