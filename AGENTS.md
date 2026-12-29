# Media Workshop

Media Workshop includes a converter, extractor, inspector and subtitle editor. Disc Composer authors DVD-Video on a six-stage workspace. Use [CONTEXT.md](CONTEXT.md) for domain terms.

- Use Bun with the committed lockfile. Run `bun run typecheck`, `bun run test`, and `bun run build` before publishing changes. See [development](docs/guides/DEVELOPMENT.md) for the installed-tool and Electron gates.
- Keep project and authoring rules in `src/shared`. Keep the filesystem, subprocesses, tool discovery, native dialogs, and optical operations in `src/main`. The renderer receives only the operations declared in `src/shared/bridge.ts`.
- Treat originals as read-only. Clip edits change retained segments. Project and package changes must preserve source anchors, stable film targets, and the user's current content.
- Run external tools with argument arrays through `src/main/tools.ts`. Validate input paths and interpolated filter or XML values before building arguments. Use job-scoped staging and publish only completed outputs.
- Optical operations are available on macOS. [Release readiness](docs/release/RELEASE_READINESS.md) names the platform and hardware checks separate from local builds.
