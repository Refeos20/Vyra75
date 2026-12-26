#![windows_subsystem = "windows"]
#![forbid(unsafe_code)]

mod arrange;
mod audio;
mod clip;
mod contour;
mod custom;
mod dsp;
mod duck;
mod info;
mod key;
mod library;
mod lyrics;
mod metadata;
mod pitch;
mod playlists;
mod queue;
mod rate;
mod spectrum;
mod stats;
mod tempo;
mod timegrid;
#[cfg(windows)]
mod video;
use audio::{Action, Player, Status};
use library::{Library, Tags, Track};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

fn message(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
async fn pick(app: tauri::AppHandle) -> Vec<std::path::PathBuf> {
    app.dialog()
        .file()
        .add_filter(
            "Music and video",
            &[
                "mp3", "ogg", "oga", "wav", "flac", "wave", "mp4", "m4v", "mov", "mkv", "webm",
                "avi", "wmv", "mpg", "mpeg",
            ],
        )
        .add_filter("All files", &["*"])
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .collect()
}

#[tauri::command]
async fn import(
    library: State<'_, Library>,
    path: std::path::PathBuf,
    cover: Option<Vec<u8>>,
    banner: Option<Vec<u8>>,
    read_tags: bool,
) -> Result<Track, String> {
    let lib = Library(library.0.clone());
    tauri::async_runtime::spawn_blocking(move || {
        lib.import(&path, cover, banner, read_tags).map_err(message)
    })
    .await
    .map_err(message)?
}

#[tauri::command]
fn list(library: State<Library>) -> Result<Vec<Track>, String> {
    library.list().map_err(message)
}

#[tauri::command]
fn artwork(library: State<Library>, id: i64) -> Result<tauri::ipc::Response, String> {
    library
        .cover(id)
        .map(tauri::ipc::Response::new)
        .map_err(message)
}

#[tauri::command]
async fn banner(
    library: State<'_, Library>,
    playlist: bool,
    id: i64,
) -> Result<tauri::ipc::Response, String> {
    let sql = if playlist {
        "SELECT banner FROM playlists WHERE id=?"
    } else {
        "SELECT banner FROM tracks WHERE id=?"
    };
    let data: Vec<u8> = library
        .db()
        .map_err(message)?
        .query_row(sql, [id], |row| row.get(0))
        .map_err(message)?;
    Ok(tauri::ipc::Response::new(data))
}
#[tauri::command]
fn edit(
    player: State<Player>,
    mix: Option<[i16; 2]>,
    banner: Option<Vec<u8>>,
    library: State<Library>,
    id: i64,
    tags: Tags,
    cover: Option<Vec<u8>>,
) -> Result<(), String> {
    library
        .edit(id, tags, cover, mix, banner)
        .map_err(message)?;
    player.send(Action::RefreshMix(id, mix)).map(|_| ())
}

#[tauri::command]
async fn mix(
    player: State<'_, Player>,
    volume: u16,
    boost: bool,
    balance: i16,
    id: Option<i64>,
) -> Result<(), String> {
    player
        .send(Action::Mix(id, volume, boost, balance))
        .map(|_| ())
}

#[tauri::command]
async fn transport(
    player: State<'_, Player>,
    library: State<'_, Library>,
    action: String,
    id: Option<i64>,
    seconds: Option<f64>,
    tracks: Option<Vec<i64>>,
    mode: Option<queue::Repeat>,
) -> Result<Status, String> {
    let request = match action.as_str() {
        "load" => Action::Load(
            Library(library.0.clone()),
            id.ok_or("Missing track")?,
            tracks.unwrap_or_default(),
        ),
        "repeat" => Action::Repeat(mode.ok_or("Missing repeat mode")?),
        "toggle" => Action::Toggle,
        "seek" => Action::Seek(seconds.ok_or("Missing position")?),
        "status" => Action::Status,
        _ => return Err("Unknown playback action".into()),
    };
    player.send(request)
}

#[tauri::command]
fn control(
    library: State<Library>,
    player: State<Player>,
    command: queue::Control,
) -> Result<Status, String> {
    player.send(Action::Control(Library(library.0.clone()), command))
}

#[tauri::command]
fn meter(player: State<Player>, enabled: bool) -> [f32; 2] {
    player.levels.meter(enabled)
}

#[tauri::command]
fn reorder(library: State<Library>, ids: Vec<i64>) -> Result<(), String> {
    library.reorder(ids).map_err(message)
}

#[tauri::command]
async fn delete_track(
    library: State<'_, Library>,
    player: State<'_, Player>,
    id: i64,
) -> Result<Status, String> {
    let status = player.send(Action::Control(
        Library(library.0.clone()),
        queue::Control::Forget { id },
    ))?;
    library.delete(id).map_err(message)?;
    Ok(status)
}
#[tauri::command]
fn smoke_mode() -> bool {
    cfg!(debug_assertions) && std::env::args_os().any(|arg| arg == "--smoke-test")
}
#[tauri::command]
fn rendered(app: tauri::AppHandle, detail: String) {
    eprintln!("Vyra75 painted: {detail}");
    if smoke_mode() {
        app.exit(i32::from(detail.contains(r#""checks":{"error":"#)));
    }
}

fn main() {
    let start = std::time::Instant::now();
    eprintln!("Starting Vyra75");
    tauri::Builder::default()
        .manage(Player::start())
        .manage(duck::Monitor::default())
        .manage(playlists::DropPath::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if let Ok(mut path) = window.state::<playlists::DropPath>().0.lock() {
                    *path = paths.first().cloned();
                }
            }
        })
        .on_page_load(move |webview, page| {
            if matches!(page.event(), tauri::webview::PageLoadEvent::Finished) {
                // Wait for the embedded document and stylesheet before exposing WebView2.
                if let Err(error) = webview.window().show() {
                    eprintln!("Could not show Vyra75: {error}");
                } else {
                    eprintln!("Page loaded, window shown at {:?}", start.elapsed());
                }
            }
        })
        .setup(move |app| {
            eprintln!("WebView initialized at {:?}", start.elapsed());
            app.manage(
                Library::open(app.path().app_local_data_dir()?.join("Library")).map_err(message)?,
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            duck::app_rules,
            duck::applications,
            duck::microphones,
            duck::mic_rule,
            duck::reductions,
            info::check_link,
            info::link_art,
            custom::click_sound,
            metadata::embedded_art,
            lyrics::lyrics,
            lyrics::save_lyrics,
            lyrics::save_bpm,
            pick,
            import,
            list,
            artwork,
            banner,
            edit,
            mix,
            control,
            meter,
            reorder,
            delete_track,
            transport,
            rendered,
            smoke_mode,
            dsp::set_fx,
            dsp::presets,
            stats::statistics,
            spectrum::spectrum,
            tempo::analyze_bpm,
            clip::pick_clip,
            clip::load_clip,
            clip::gallery,
            clip::store_clip,
            arrange::edit_ranges,
            arrange::save_ranges,
            arrange::waveform,
            arrange::audition,
            contour::contour,
            timegrid::timegrid,
            playlists::playlists,
            playlists::save_playlist,
            playlists::delete_playlist,
            playlists::dropped_cover
        ])
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("Unable to start Vyra75");
}
