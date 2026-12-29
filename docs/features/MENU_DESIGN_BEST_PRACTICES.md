# Design a DVD menu

Start with the decision someone will make from the couch. A single travel film might need **Play movie** and **Chapters**. A collection of performances might need **Play all** and **Choose a film**. Put the most likely action first.

![Main menu and scene page for Island days in Media Workshop](../images/designs.webp)

## Build a first pass

1. In **Content**, name the films in playback order. In **Chapters**, give scene markers short labels that make sense without a timecode.
2. Open **Menu → Designs**. Try **Audition** to compare looks using your own footage. **Show original** lets you check what would change. Cancel to keep the current design.
3. Pick a background in **Background → Find more frames**. Look for open space behind the title and buttons. Try a frame from a different moment if a face or a bright horizon cuts through the text.
4. Double-click text on the canvas to edit it. Select a button and check its destination. After splitting, combining or removing films, revisit any links that need attention.
5. Keep essential text and controls inside the safe area. Try longer names and a second page. A short list with a clear return route is easier to navigate than a wall of chapter buttons.

## Give the viewer time to choose

Use **Motion → Presets** for a starting point. For a montage, choose up to six shots. Leave the text readable through the brightest and busiest frames. Scrub the loop boundary and watch it twice. Use keyframes for a slow move, a short entrance or a change in emphasis. Keep the choices in predictable positions.

Use your own audio or audio you have permission to use. If you sync to beats, listen through the loop. A cut that removes a shot’s source frame needs a new start or restored footage.

## Keep pages related

In **Audition**, use **All pages** and select the parts of the style you want to carry across. Compare every page before applying a layout. **My designs** stores reusable styling locally. It leaves the original project’s media, titles and navigation behind. To move the whole project, [export a package](../guides/PROJECT_PACKAGES.md).

## Check the result

- In **Test on TV**, use only the remote controls. Find the first selection, reach every button and get back from each submenu. Check focus contrast against both light and dark frames.
- In **Preview**, try Play All, a chapter in the middle and the end of a film. Check subtitles and display ratio.
- **Compile DVD proof** encodes the films too. Inspect the encoded menu for thin type, cropped edges, poor contrast and unexpected motion. Multi-page proofs need [DVD-capable FFmpeg](../guides/DEVELOPMENT.md).
- Save a DVD folder or ISO and check it in a player before committing to physical media. Printed artwork and digital exports have their own [output options](../guides/USING_MEDIA_WORKSHOP.md).
