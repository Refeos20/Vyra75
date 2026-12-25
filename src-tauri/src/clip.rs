use crate::{library::Library, message, playlists::DropPath};
use rusqlite::{Connection, OptionalExtension};
use std::{io::Read, path::PathBuf};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    State,
};
use tauri_plugin_dialog::DialogExt;

const MAX_FILE: usize = 20 * 1024 * 1024;
const MAX_GIF: usize = 8 * 1024 * 1024;
type Result<T> = std::result::Result<T, String>;

// Inspect frame blocks before handing a compressed animation to WebView2.
fn check_gif(data: &[u8]) -> Result<()> {
    let bad = "Invalid or incomplete GIF";
    if data.len() > MAX_GIF {
        return Err("GIF exceeds 8 MB.".into());
    }
    if !data.starts_with(b"GIF89a") && !data.starts_with(b"GIF87a") {
        return Err(bad.into());
    }
    let word = |i: usize| -> Result<usize> {
        Ok(u16::from_le_bytes([*data.get(i).ok_or(bad)?, *data.get(i + 1).ok_or(bad)?]) as usize)
    };
    let table = |packed: u8| {
        if packed & 128 == 0 {
            0
        } else {
            6usize << (packed & 7)
        }
    };
    let (w, h) = (word(6)?, word(8)?);
    if w == 0 || h == 0 || w > 960 || h > 960 {
        return Err("Choose a GIF up to 960 px on each side.".into());
    }
    let mut i = 13 + table(*data.get(10).ok_or(bad)?);
    let (mut frames, mut duration, mut delay) = (0, 0, 10);
    loop {
        match data.get(i).ok_or(bad)? {
            0x3b if frames > 0 => return Ok(()),
            0x21 => {
                if data.get(i + 1) == Some(&0xf9) {
                    delay = word(i + 4)?;
                    if delay < 2 {
                        delay = 10
                    }
                }
                i += 2;
            }
            0x2c => {
                let (fw, fh) = (word(i + 5)?, word(i + 7)?);
                if fw == 0 || fh == 0 || word(i + 1)? + fw > w || word(i + 3)? + fh > h {
                    return Err(bad.into());
                }
                frames += 1;
                duration += delay;
                delay = 10;
                if frames > 200 || duration > 1000 || frames * w * h > 16_000_000 {
                    return Err("GIF too long or complex. Use up to 10 seconds, 200 frames and 16 megapixels total.".into());
                }
                i += 10 + table(*data.get(i + 9).ok_or(bad)?);
                if !(2..=8).contains(data.get(i).ok_or(bad)?) {
                    return Err(bad.into());
                }
                i += 1;
            }
            _ => return Err(bad.into()),
        }
        loop {
            let size = *data.get(i).ok_or(bad)? as usize;
            i += 1 + size;
            if size == 0 {
                break;
            }
        }
    }
}
#[tauri::command]
pub async fn pick_clip(
    app: tauri::AppHandle,
    drop_path: State<'_, DropPath>,
    path: Option<PathBuf>,
) -> Result<Response> {
    let path = if let Some(path) = path {
        if drop_path.0.lock().map_err(message)?.take().as_ref() != Some(&path) {
            return Err("Drop one GIF or video.".into());
        }
        path
    } else {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("GIF or video", &["gif", "mp4", "webm", "m4v", "mov"])
            .blocking_pick_file()
        else {
            return Ok(Response::new(Vec::<u8>::new()));
        };
        file.into_path().map_err(message)?
    };
    tauri::async_runtime::spawn_blocking(move || {
        let file = std::fs::File::open(path).map_err(message)?;
        let meta = file.metadata().map_err(message)?;
        if !meta.is_file() || meta.len() > MAX_FILE as u64 {
            return Err("Choose a local file up to 20 MB.".into());
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.take(MAX_FILE as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(message)?;
        if bytes.len() > MAX_FILE {
            return Err("Video exceeds 20 MB.".into());
        }
        if bytes.starts_with(b"GIF") {
            check_gif(&bytes)?
        } else if !bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) && bytes.get(4..8) != Some(b"ftyp")
        {
            return Err("Choose a GIF, MP4, MOV or WebM file.".into());
        }
        Ok::<_, String>(Response::new(bytes))
    })
    .await
    .map_err(message)?
}
fn setup(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS motion(id INTEGER PRIMARY KEY CHECK(id=1),gif BLOB NOT NULL)",
    )
    .map_err(message)
}
fn save(db: &Connection, bytes: &[u8]) -> Result<()> {
    setup(db)?;
    if bytes.is_empty() {
        db.execute("DELETE FROM motion WHERE id=1", [])
            .map_err(message)?;
    } else {
        check_gif(bytes)?;
        db.execute("INSERT OR REPLACE INTO motion VALUES(1,?)", [bytes])
            .map_err(message)?;
    }
    Ok(())
}
#[tauri::command]
pub async fn store_clip(library: State<'_, Library>, request: Request<'_>) -> Result<()> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected GIF data".into());
    };
    if crate::smoke_mode() {
        return save(&Connection::open_in_memory().map_err(message)?, data);
    }
    save(&library.db().map_err(message)?, data)
}
#[tauri::command]
pub async fn load_clip(library: State<'_, Library>) -> Result<Response> {
    let db = library.db().map_err(message)?;
    setup(&db)?;
    let data: Vec<u8> = db
        .query_row("SELECT gif FROM motion WHERE id=1", [], |row| row.get(0))
        .optional()
        .map_err(message)?
        .unwrap_or_default();
    if !data.is_empty() {
        check_gif(&data)?
    }
    Ok(Response::new(data))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_before_replacing() -> Result<()> {
        let db = Connection::open_in_memory().map_err(message)?;
        let mut gif=b"GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff\x2c\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02\x44\x01\x00\x3b".to_vec();
        save(&db, &gif)?;
        for n in 0..gif.len() {
            assert!(check_gif(&gif[..n]).is_err())
        }
        gif[7] = 255;
        assert!(save(&db, &gif).is_err());
        let count = || {
            db.query_row("SELECT count(*) FROM motion", [], |r| r.get::<_, usize>(0))
                .unwrap()
        };
        assert_eq!(count(), 1);
        save(&db, &[])?;
        assert_eq!(count(), 0);
        Ok(())
    }
}
