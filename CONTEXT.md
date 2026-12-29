# Disc authoring

Disc Composer turns linked original media into an ordered film composition and a reproducible DVD authoring plan.

## Language

**Authoring title**: The compiled, read-only projection of one film consumed by disc planning and DVD authoring.
_Avoid_: film, original

**Chapter anchor**: A source-anchored point in a clip whose authored film time is derived from retained segments and which becomes parked when editing removes its source point.
_Avoid_: chapter timestamp

**Clip**: A film-owned use of one original, including the chosen audio and the retained source ranges used by that film.

**Compiled menu**: The DVD-ready artwork, button overlays, navigation, and authoring instructions produced from a menu document.
_Avoid_: menu preview, menu document

**Disc plan**: The persisted final choice of DVD standard, aspect ratio, audio, menu, capacity, and output kind shared by Preview and Burn.

**Film**: One ordered program on the finished DVD, potentially composed from retained material in several originals.
_Avoid_: video, title, file

**Menu document**: The editable DVD navigation document containing pages, elements, media, focus, and transitions.
_Avoid_: menu config

**Original**: A source media file linked into a project whose fingerprint and availability may change without changing the authored composition.
_Avoid_: video, title, source clip

**Persisted menu config**: The storage projection of the menu document saved with its project.
_Avoid_: menu document

**Poster anchor**: A source-anchored frame representing a film that remains attached to retained source time as the film changes.
_Avoid_: thumbnail timestamp

**Project**: The durable authoring unit that owns a composition, menu, disc settings, and references to originals.

**Retained segment**: One kept, half-open source interval in a clip; trimming changes these intervals without modifying the original.
_Avoid_: trim range, cut

**Workspace**: The hydrated, editable view of one project, including its unsaved changes.
