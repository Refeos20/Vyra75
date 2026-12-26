# Vyra75 development
- Keep playback offline. Only explicit Song info lookups may use HTTPS for public metadata and artwork. Use only local files supplied by the user. Never write to or delete a source file.
- Keep file access, SQLite and Rodio in safe Rust. Stream audio, bound image sizes and keep long operations off the UI thread.
- Use strict TypeScript and CSS with no frontend framework. Keep IPC narrowly scoped. Avoid unrelated features.
- Work in small Git checkpoints. Run npm run verify after each milestone, record any failures and review git status before committing. Never commit media, app data or build artifacts.
- Use the x64 MSVC Rust toolchain on Windows. See PLAN.md for acceptance checks.

