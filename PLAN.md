# Vyra75 0.1
1. Scaffold a Tauri 2 desktop window, strict TypeScript build and repeatable checks. Verify Windows linkage.
2. Build the SQLite library. Validate and copy local audio into managed storage, persist square artwork and editable metadata. Test failure cleanup, restart and independence from originals.
3. Stream a single managed track through Rodio. Add transport, seeking, stereo balance and linked peak limiting. Test gain limits and channel behavior.
4. Connect native file picking and drop events, optional crop editor, song list and playback controls. Verify the complete build and test interaction.

## Windows setup
Use stable Rust MSVC with rustfmt and Clippy, Visual Studio C++ build tools, Windows SDK, WebView2, Git and Node with npm. Run `npm ci`, then `npm run verify`. Launch with `npm run tauri dev`. Dependency installation requires network access. Playback does not. On Windows, Paste link uses the built-in System32 curl.exe. Only explicit Import actions request public metadata and artwork or download user-created or public-domain audio from direct HTTPS file URLs. The offline suite skips the live metadata test. Run it separately with `cargo test --manifest-path src-tauri/Cargo.toml links::tests::public_metadata -- --ignored`.

## Manual acceptance
Use disposable copies of local MP3, Vorbis, WAV and FLAC files. Try both import methods, corrupt files and mixed batches. Check crop edges at both zoom limits and skipped covers. Edit all four fields, move the disposable sources away, restart and play each track. Check pause, seek, end of track, device errors and narrow windows. At low speaker volume check hard pans, center, mute and disabling boost above 100%.
