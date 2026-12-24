# Vyra75

A single-window offline Windows player built with Tauri, Rodio and SQLite.

## Local development

Install the tools in [PLAN.md](PLAN.md). From a PowerShell session in this checkout, these lines select the installed toolchain and reuse the project-local caches used during development.

```powershell
$env:Path = "$HOME\.cargo\bin;C:\Program Files\nodejs;$env:Path"
$env:CARGO_HOME = "$PWD\.cargo-cache"
$env:npm_config_cache = "$PWD\.npm-cache"
npm.cmd ci
npm.cmd run verify
npm.cmd run tauri dev
```

For a standalone executable run `npm.cmd run tauri build -- --no-bundle`. The output is `src-tauri\target\release\vyra75.exe`. WebView2 must be installed. The app itself uses no network services.

## Playback

Drop files into the window or use **Import audio**. Choose an image, drag to frame it, and adjust zoom or skip the cover. Each file gets its own choice. Cancel stops the remaining batch. Select a row, then press Play. Use Edit to change the title, artist, year and genre.

Audio copies live under `%LOCALAPPDATA%\local.vyra75.player\Library`. The SQLite database in the same folder holds metadata and 512 × 512 JPEG covers. Back up the entire folder with Vyra75 closed. Imported titles start from filenames. Edits stay inside Vyra75.

Boost starts off. Disabling it caps the level at 100%. The stereo limiter reacts immediately to sample peaks and releases over approximately 80 ms. The Center button resets balance. Seek is disabled when the decoder reports no duration.

## Windows build notes

On this workstation, Visual Studio 2019 produced an intermittent LNK1000 error. The successful development build used `$env:_LINK_ = "/DEBUG:NONE /INCREMENTAL:NO"` in the build shell. This disables linker debugging information and incremental linking for that session.

If Git flags the sandbox-created repository owner, use `git -c safe.directory=D:/Vyra75 status` in this checkout. This applies only to that command.

The integrated development build passed TypeScript, Biome, rustfmt, Clippy, two frontend tests and two Rust tests. A startup check confirmed SQLite initialization. Desktop interaction and listening checks in PLAN.md remain manual.
