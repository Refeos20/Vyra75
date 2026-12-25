# Vyra75 development
- Keep playback and the library offline. Only explicit Import actions may use HTTPS for public metadata, cover images or user-authorized direct audio files. Do not fetch streams or extract audio from service pages. Never write to or delete a source file.
- Keep file access, SQLite and Rodio in safe Rust. Stream audio, bound image sizes and keep long operations off the UI thread.
- Use strict TypeScript and CSS with no frontend framework. Keep IPC narrowly scoped. Avoid unrelated features.
- Work in small Git checkpoints. Run npm run verify after each milestone, record any failures and review git status before committing. Never commit media, app data or build artifacts.
- Use the x64 MSVC Rust toolchain on Windows. See PLAN.md for acceptance checks.

