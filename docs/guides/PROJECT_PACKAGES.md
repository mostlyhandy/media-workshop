# Portable project packages

**Export → Save as package** writes a version-1 `.nvcproject` ZIP. It contains a workspace manifest and copies of referenced originals, subtitles, thumbnails, and menu media. The open workspace continues to use its current paths.

**Import package** verifies the archive inventory, sizes, and SHA-256 checksums before creating a new project. The importer assigns new project, film, clip, segment, and subtitle identities. Chapter, poster, and menu references follow the imported identities. Imported media lives under the app's profile, so the archive can be moved independently.

Disc Composer reads version-1 packages created by the previous desktop app. Export any projects you want to move before replacing that app. Keep the previous profile until you confirm those projects open.

Use **Projects → More → Import workspace database** to copy current projects directly from a previous profile's `nvc-projects.db`. The importer reads the database in place and leaves the originals linked where they were. It skips projects already present in the new profile.

The importer checks the linked files and preserves single-page still menus as well as paged menus. If a file has moved, use **Relink** or **Relink folder** in Content before authoring. Keep the previous profile until you have checked the films, menus and thumbnails.
