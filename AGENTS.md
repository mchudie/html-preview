# Development

- Use PowerShell 7 on Windows and npm with the committed package-lock.json.
- App sources live in src/main, src/preload, src/renderer, and src/shared.
- Run npm run typecheck for type checks, npm test for the real Electron integration suite, and npm run pack for an unpacked application.
- Keep the renderer lightweight: TypeScript, HTML, CSS, and CodeMirror; do not add a UI framework without a concrete need.
- Preserve the original URL and origin. Only the target main-frame GET should receive editor HTML; other resources and requests must retain normal browser behavior.
- Never expose Node, filesystem APIs, or the workspace preload bridge to the preview page. Validate IPC senders against the trusted workspace main frame.
- Keep private HTML, network captures, screenshots of private pages, user data, and local experiments inside ignored .local/ or artifacts/ directories.
- The UI uses native WebContentsView overlays. Verify resize, splitters, and DevTools visibility in an actual Electron window after layout changes.
- Keep text files UTF-8 with LF line endings. Do not commit node_modules, out, release, or test artifacts.
