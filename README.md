# Vyra75

**A Windows music player for people who like to take a song apart, put it back together and keep their own library.**

Vyra75 plays your local music and remembers how you like to hear it. You can give a quiet track its own volume setting, skip a long intro, repeat a favorite passage or slow down a difficult section while keeping the pitch steady. The next time you open that song, its saved edits are still there. Your original file stays untouched.

**Version 1.0 · Windows x64 · Offline playback · No account required**

## Download and start listening

1. Open **Releases** on the right side of the GitHub repository. Under **Assets**, download **Vyra75-1.0-Windows-x64.zip**.
2. Extract the whole ZIP and open **Vyra75.exe**. The player runs directly from its folder and requires Microsoft Edge WebView2 Runtime.
3. Drop a song into the library or click **Import media**. Choose a cover, adjust its crop or skip this step.
4. Click the cover to play immediately. In list view, click the title to select the song first.

The Windows build is unsigned. The ZIP includes a quick-start guide and third-party notices. A separate SHA-256 checksum is provided alongside the download. GitHub's automatic source archives are for building the project yourself.

## A library that looks like your collection

Switch between a detailed song list and a grid of square covers with titles and artists underneath. Search by song or artist, including while building a playlist. Tracks you already checked stay selected when you change the search.

- Import MP3, Ogg Vorbis, WAV and FLAC files. Vyra75 can also extract audio from compatible local videos.
- Edit the title, artist, year, genre and BPM. Crop cover art, create banners and give each playlist its own color.
- Keep everything in **All songs**, then arrange tracks in as many custom playlists as you like. Drag rows to reorder them.
- Right-click a cover in grid view to edit, queue or delete a song. Removing a song from a playlist keeps it in the library.
- Use **Song info** to look up details or artwork from a public YouTube, YouTube Music, SoundCloud, Spotify, Apple Music or Deezer link. Review the result before applying it to a local song. Available fields depend on the provider.

## Choose what plays next

Queue individual songs, play a playlist in either direction, shuffle or set a repeat mode. Adjust how long two songs overlap during a crossfade. Ranked shuffle can favor your most-played tracks or bring less-heard songs back into rotation.

Listening statistics count a play once you have heard at least 65% of a song. Playing the same short section repeatedly only counts that section once toward the threshold.

## Work with a song

Imagine learning a guitar part by ear. Open the waveform editor, zoom in with the mouse wheel and drag with the middle button to find the start of the phrase. Set the passage to repeat, slow down playback and adjust pitch independently. Use the tempo estimate to set a metronome, or enter and save your own BPM.

- **Cuts and loops** save playback instructions for each song. You can skip sections or repeat them a set number of times without rewriting the audio.
- **Speed and pitch** let you move from 0.1× to 10× speed. Link pitch to speed or adjust it separately.
- **Tempo** estimates BPM and musical key. Use the built-in click or choose a local sound for a custom metronome with its own volume, rate and pitch.
- **Lyrics** lets you write and rearrange titled blocks, stamp them with the current playback time and follow the highlighted lines as the song plays.

## Shape the sound

Use **Contour**, a seven-band parametric equalizer, to adjust individual frequency ranges and save presets. **Timegrid** applies repeating time and volume patterns. In the effects rack, combine distortion, lo-fi, delay, reverb, flanger, phaser, stereo shaping, chorus and transient shaping. Save combinations you want to use again.

The player includes stereo balance, a peak limiter and optional gain up to 500%. Set volume and balance for an individual song or keep the global settings. **Auto volume** can lower playback while a chosen Windows application is in focus or when microphone input crosses a threshold. Microphone monitoring is optional. Loud background sounds can trigger it too.

## Make the window your own

Pick a theme color and choose which parts of the animated galaxy stay active. The visualizer can grow from the center, floor, ceiling or a circle. Put the current cover inside the circle and choose whether it spins.

**Gallery** displays local GIFs and converts short videos into animations. Save favorites, adjust their speed or restart the animation on each beat. Hide the controls for a cleaner view.

## Where your music lives

Vyra75 stores its own copies of imported audio under `%LOCALAPPDATA%\local.vyra75.player\Library`. Moving the original file later will not break playback. Deleting a song through Vyra75 removes the managed copy and its library entries. Your original stays where you put it.

To back up the library and local preferences, close Vyra75 and copy the entire `%LOCALAPPDATA%\local.vyra75.player` folder. You can paste that path into **Win + R**.

Playback, editing and audio analysis work locally. The optional **Song info** lookup uses HTTPS for public metadata and artwork. It does not import streaming audio. There is no account or cloud sync.

## How Vyra75 was made

Refeos20 started with a sketch of a desktop player. The library and transport controls would stay together on the left, leaving space on the right for tools. That layout grew into a set of interchangeable panels, so you can switch from the queue to the equalizer or lyrics without losing your place in the library.

Development happened in small, tested steps. The first version focused on copying audio safely and playing it back. Playlists, the waveform editor, visualizers and sound processing followed. Hands-on testing shaped details such as dragging a song by its row, keeping covers square in narrow windows and separating metronome volume from song volume.

| Component | Role |
| --- | --- |
| Tauri 2 and WebView2 | Host the desktop interface and connect it to native Windows functions. |
| Rust | Handles file access, library operations, audio processing and playback control. |
| Rodio, Symphonia and CPAL | Decode and play audio, with CPAL also providing optional microphone input. |
| SQLite | Stores library records, artwork, playlists and other persistent song data. |
| Strict TypeScript, HTML and CSS | Render the interface without a frontend framework. |
| Node.js | Builds the frontend and generates the galaxy texture and application icon. |

## Build from source

Use Windows x64 with stable Rust MSVC, rustfmt, Clippy, Visual Studio C++ Build Tools, the Windows SDK, WebView2, Git and Node.js with npm. From the project root in PowerShell, run the following commands.

```powershell
npm.cmd ci
npm.cmd run verify
npm.cmd run tauri dev
```

For the optimized executable, close the development player and run the following commands.

```powershell
npm.cmd run build
cargo build --manifest-path src-tauri/Cargo.toml --release --locked --features tauri/custom-protocol
```

The executable is written to `src-tauri\target\release\vyra75.exe`. The verification script runs the TypeScript build, Biome checks, frontend tests, Rust formatting checks, compilation, Clippy and Rust tests.

## Credits

- **Refeos20** — original concept, interface design, feature direction and hands-on testing.
- **Codex** — AI-assisted development, implementation, debugging and automated tests.
