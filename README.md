# Vyra75

A single-window offline Windows player built with Tauri, Rodio and SQLite.

## Windows x64 release

Download the Vyra75-1.0-Windows-x64.zip asset from Releases, extract it, and open **Vyra75.exe**. Microsoft Edge WebView2 Runtime is required. Song info can look up public metadata and artwork on request. Playback uses local files.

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

For a standalone executable run `npm.cmd run build` and then `cargo build --manifest-path src-tauri/Cargo.toml --release --locked --features tauri/custom-protocol`. The output is `src-tauri\target\release\vyra75.exe`.

## Playback

Drop files into the window or use **Import audio**. Choose an image, drag to frame it, and adjust zoom or skip the cover. Each file gets its own choice. Cancel stops the remaining batch. Select a row, then press Play. Use Edit to change the title, artist, year and genre.

Audio copies live under `%LOCALAPPDATA%\local.vyra75.player\Library`. The SQLite database in the same folder holds metadata and 512 × 512 JPEG covers. Back up the entire folder with Vyra75 closed. Imported titles start from filenames. Edits stay inside Vyra75.

Boost starts off. Disabling it caps the level at 100%. The stereo limiter reacts immediately to sample peaks and releases over approximately 80 ms. The Center button resets balance. Seek is disabled when the decoder reports no duration.

## Windows build notes

On this workstation, Visual Studio 2019 produced an intermittent LNK1000 error. The successful development build used `$env:_LINK_ = "/DEBUG:NONE /INCREMENTAL:NO"` in the build shell. This disables linker debugging information and incremental linking for that session.

If Git flags the sandbox-created repository owner, use `git -c safe.directory=D:/Vyra75 status` in this checkout. This applies only to that command.

The integrated development build passed TypeScript, Biome, rustfmt, Clippy, three frontend tests and fourteen Rust tests. A startup check confirmed SQLite initialization. Desktop interaction and listening checks in PLAN.md remain manual.

## Window startup check

After building, run this from the repository root in PowerShell to check the actual WebView2 page. The debug-only smoke test exits after the library loads, drag-and-drop registers, WebView2 reports a styled first paint, and the main controls pass hit testing. An ordinary launch stays open.

```powershell
$p = Start-Process .\src-tauri\target\debug\vyra75.exe -ArgumentList '--smoke-test' -RedirectStandardError "$PWD\paint.log" -PassThru
if (!$p.WaitForExit(90000)) { throw "No render acknowledgement within 90 seconds. Inspect paint.log and the window." }
if ($p.ExitCode -ne 0 -or !(Select-String -Quiet -Path paint.log -Pattern 'Vyra75 painted:')) { throw "Render check failed. Inspect paint.log." }
Get-Content paint.log
```

## Playlists and appearance

Use **All songs** to open the playlist switcher. It always includes every import. **New playlist** opens the color, name and track editor. Select a custom playlist and use the pencil button to update it. Changing membership or deleting a playlist leaves the library and audio intact. Imports into a custom playlist also appear in All songs.

During import, drop one JPEG, PNG or WebP into the cover editor, then zoom and drag to adjust the crop. You can still use the image picker or skip the cover. For existing songs, open **Edit → Change cover**, then use the same crop tool or **Remove cover**. Choose **Save changes** in the details window to commit the edit.

Open **Theme** in the top bar and drag the spectrum to change the accent and galaxy hue. The reset arrow restores purple. The hue is saved locally in WebView2. Playlist colors are stored independently in SQLite.

## Repeat and motion

The button beside Play cycles through off, repeat song once, repeat song forever, repeat playlist once and repeat playlist forever. Hover or focus it with Tab to see the current mode. Once means one extra play. Playlist once finishes the current pass before playing the list from the beginning one more time. Off follows your playback direction and stops at the end of the list.

Selecting a track captures its playlist in display order. Browsing another playlist leaves that playback queue intact. Dragging tracks in the playing list updates its order immediately. Select a track again to pick up playlist membership edits. The audio worker handles repeat even while minimized.

The build generates the spiral texture locally using Node.js (tested with Node 26). The background follows the theme hue and respects reduced-motion preferences.

## Queue, order and playback

Use **+** on a song to put it in the session queue. Queued songs play in insertion order, then playback resumes from the playlist position you left. Use **Play next now** to skip to the first queued song. Song repeat takes priority until it finishes or you skip. The queue resets on exit.

Drag the title, cover, empty space or dotted handle on a song. The row follows the pointer while nearby rows slide aside. A short click still selects the track. For keyboard ordering, focus the handle and press ↑ or ↓. All songs and each custom playlist save their own order. A trash button opens a confirmation before removing the managed audio, cover, metadata and playlist entries. To keep the song in the library, uncheck it in the playlist editor instead.

The right panel opens on the stereo visualizer. Choose **Center** for left and right levels around the middle, or **Ground** for bars rising from the bottom. **Power** controls bar contrast from 0% to 100%. Low settings keep active bars near the middle. Higher settings exaggerate differences in recent sound energy. Silence stays flat and playback volume stays unchanged. Both settings persist locally. **Playback** lets you move down (default), move up, or stop after each song. Optional crossfade overlaps tracks for up to one second, shortened for short tracks and skipped when duration is unknown.

The second row starts with **Speed**. Adjust playback live from 0.1× to 10.0× in 0.1× steps. Pitch changes with speed. The rate applies across songs until reset or restart. The playhead shows your position in the original audio.

**Effects** in the top bar saves individual display preferences locally. Turning off Animations stops galaxy rotation, twinkling and level-history animation. Turning off Galaxy background hides the entire star field. The visualizer stops sampling whenever hidden. The background runs at a capped rate, slows down when unfocused and stops when the document is hidden. Playback and queue transitions stay on the native worker.
