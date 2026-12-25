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

## Window startup check

After building, run this from the repository root in PowerShell to check the actual WebView2 page. The debug-only smoke test exits after the library loads, drag-and-drop registers, WebView2 reports a styled first paint, and the five main controls pass hit testing. An ordinary launch stays open.

```powershell
$p = Start-Process .\src-tauri\target\debug\vyra75.exe -ArgumentList '--smoke-test' -RedirectStandardError "$PWD\paint.log" -PassThru
if (!$p.WaitForExit(90000)) { throw "No render acknowledgement within 90 seconds. Inspect paint.log and the window." }
if ($p.ExitCode -ne 0 -or !(Select-String -Quiet -Path paint.log -Pattern 'Vyra75 painted:')) { throw "Render check failed. Inspect paint.log." }
Get-Content paint.log
```

## Playlists and appearance

Use **All songs** to open the playlist switcher. It always includes every import. **New playlist** opens the color, name and track editor. Select a custom playlist and use the pencil button to update it. Changing membership or deleting a playlist leaves the library and audio intact. Imports into a custom playlist also appear in All songs.

During import, drop one JPEG, PNG or WebP into the cover editor, then zoom and drag to adjust the crop. You can still use the image picker or skip the cover.

Open **Theme** in the top bar and drag the spectrum to change the accent and galaxy hue. The reset arrow restores purple. The hue is saved locally in WebView2. Playlist colors are stored independently in SQLite.

## Repeat and motion

The button beside Play cycles through off, repeat song once, repeat song forever, repeat playlist once and repeat playlist forever. Hover or focus it with Tab to see the current mode. Once means one extra play. Playlist once finishes the current pass before playing the list from the beginning one more time. Off stops at the end of the current song.

Selecting a track captures its playlist in display order. Browsing another playlist leaves that playback queue intact. Select a track again to pick up playlist edits. The audio worker handles repeat even while minimized.

The build generates the spiral texture locally using Node.js (tested with Node 26). The background follows the theme hue and respects reduced-motion preferences.
