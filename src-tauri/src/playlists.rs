use crate::library::Library;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::io::Read;
use tauri::State;

#[derive(Debug, Serialize, Deserialize)]
pub struct Playlist {
    id: Option<i64>,
    name: String,
    color: String,
    tracks: Vec<i64>,
    #[serde(default)]
    banner: bool,
    #[serde(skip_serializing, default)]
    image: Option<Vec<u8>>,
}

pub fn setup(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS playlists(
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,color TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS membership(
        playlist INTEGER REFERENCES playlists(id) ON DELETE CASCADE,
        track INTEGER REFERENCES tracks(id),PRIMARY KEY(playlist,track));")?;
    for table in ["tracks", "membership"] {
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name='ordinal')",
            [table],
            |row| row.get(0),
        )?;
        if !exists {
            db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN ordinal INTEGER"))?;
        }
    }
    for (table, col, kind) in [
        ("tracks", "bpm", "REAL"),
        ("tracks", "song_volume", "INTEGER"),
        ("tracks", "song_pan", "INTEGER"),
        ("tracks", "banner", "BLOB"),
        ("playlists", "banner", "BLOB"),
    ] {
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name=?)",
            [table, col],
            |r| r.get(0),
        )?;
        if !exists {
            db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {kind}"))?;
        }
    }
    Ok(())
}

fn read_all(db: &Connection) -> rusqlite::Result<Vec<Playlist>> {
    let mut stmt=db.prepare("SELECT p.id,p.name,p.color,m.track,p.banner IS NOT NULL FROM playlists p LEFT JOIN membership m ON p.id=m.playlist ORDER BY p.id,m.ordinal IS NULL,m.ordinal,m.track")?;
    let mut rows = stmt.query([])?;
    let mut result = Vec::<Playlist>::new();
    while let Some(row) = rows.next()? {
        let id = Some(row.get(0)?);
        if result.last().is_none_or(|p| p.id != id) {
            result.push(Playlist {
                id,
                name: row.get(1)?,
                color: row.get(2)?,
                tracks: vec![],
                banner: row.get(4)?,
                image: None,
            });
        }
        if let (Some(p), Some(track)) = (result.last_mut(), row.get::<_, Option<i64>>(3)?) {
            p.tracks.push(track);
        }
    }
    Ok(result)
}

fn save(db: &mut Connection, p: Playlist) -> crate::library::Result<i64> {
    let name = p.name.trim();
    if name.is_empty() || name.chars().count() > 60 || name.eq_ignore_ascii_case("All songs") {
        return Err("Choose a playlist name other than All songs (1–60 characters).".into());
    }
    if p.color.len() != 7
        || !p.color.starts_with('#')
        || !p.color[1..].bytes().all(|v| v.is_ascii_hexdigit())
    {
        return Err("Invalid playlist color".into());
    }
    let tx = db.transaction()?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM playlists WHERE name=?1 AND id!=coalesce(?2,0))",
        params![name, p.id],
        |r| r.get::<_, bool>(0),
    )? {
        return Err("A playlist with that name already exists.".into());
    }
    let id = if let Some(id) = p.id {
        if tx.execute(
            "UPDATE playlists SET name=?,color=? WHERE id=?",
            params![name, p.color, id],
        )? != 1
        {
            return Err("Playlist no longer exists".into());
        }
        tx.execute("DELETE FROM membership WHERE playlist=?", [id])?;
        id
    } else {
        tx.execute(
            "INSERT INTO playlists(name,color) VALUES(?,?)",
            params![name, p.color],
        )?;
        tx.last_insert_rowid()
    };
    if let Some(data) = p.image {
        let image = (!data.is_empty()).then_some(data);
        Library::validate_cover(&image)?;
        tx.execute(
            "UPDATE playlists SET banner=? WHERE id=?",
            params![image, id],
        )?;
    }
    {
        let mut stmt =
            tx.prepare("INSERT OR IGNORE INTO membership(playlist,track,ordinal) VALUES(?,?,?)")?;
        for (i, track) in p.tracks.into_iter().enumerate() {
            stmt.execute([id, track, i as i64])?;
        }
    }
    tx.commit()?;
    Ok(id)
}

#[tauri::command]
pub fn playlists(library: State<Library>) -> Result<Vec<Playlist>, String> {
    let db = library.db().map_err(crate::message)?;
    read_all(&db).map_err(crate::message)
}
#[tauri::command]
pub fn save_playlist(library: State<Library>, playlist: Playlist) -> Result<i64, String> {
    let mut db = library.db().map_err(crate::message)?;
    save(&mut db, playlist).map_err(crate::message)
}

#[tauri::command]
pub fn delete_playlist(library: State<Library>, id: i64) -> Result<(), String> {
    let db = library.db().map_err(crate::message)?;
    db.execute("DELETE FROM playlists WHERE id=?", [id])
        .map_err(crate::message)?;
    Ok(())
}

#[derive(Default)]
pub struct DropPath(pub std::sync::Mutex<Option<std::path::PathBuf>>);

fn image_bytes(file: impl Read) -> crate::library::Result<Vec<u8>> {
    const LIMIT: u64 = 20 * 1024 * 1024;
    let mut data = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut data)?;
    if data.len() as u64 > LIMIT {
        return Err("Choose an image under 20 MB".into());
    }
    if !(data.starts_with(&[255, 216, 255])
        || data.starts_with(b"\x89PNG\r\n\x1a\n")
        || (data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP")))
    {
        return Err("Drop a PNG, JPEG or WebP image".into());
    }
    Ok(data)
}

#[tauri::command]
pub async fn dropped_cover(
    drop_path: State<'_, DropPath>,
    path: std::path::PathBuf,
) -> Result<tauri::ipc::Response, String> {
    let dropped = drop_path.0.lock().map_err(crate::message)?.take();
    if dropped.as_ref() != Some(&path) || !path.is_file() {
        return Err("Drop one image file".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let file = std::fs::File::open(path).map_err(crate::message)?;
        image_bytes(file)
            .map(tauri::ipc::Response::new)
            .map_err(crate::message)
    })
    .await
    .map_err(crate::message)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn playlists_leave_the_library_intact() -> crate::library::Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE tracks(id INTEGER PRIMARY KEY); INSERT INTO tracks VALUES(1),(2)")?;
        setup(&db)?;
        let make = |id, name: &str, tracks| Playlist {
            id,
            name: name.into(),
            color: "#be81ff".into(),
            banner: false,
            image: None,
            tracks,
        };
        let mut night = make(None, "Night", vec![1, 1, 2]);
        night.image = Some(vec![255, 216, 255, 217]);
        let id = save(&mut db, night)?;
        assert!(read_all(&db)?[0].banner);
        save(&mut db, make(None, "Dream", vec![1]))?;
        assert!(save(&mut db, make(None, "all songs", vec![])).is_err());
        assert!(save(&mut db, make(Some(id), "Failed", vec![99])).is_err());
        assert_eq!(read_all(&db)?[0].tracks, [1, 2]);
        save(&mut db, make(Some(id), "Dawn", vec![2]))?;
        setup(&db)?;
        let lists = read_all(&db)?;
        assert_eq!(lists[0].name, "Dawn");
        assert!(lists[0].banner);
        assert_eq!(lists[0].tracks, [2]);
        db.execute("DELETE FROM playlists WHERE id=?", [id])?;
        assert_eq!(read_all(&db)?[0].tracks, [1]);
        assert_eq!(
            db.query_row("SELECT count(*) FROM tracks", [], |r| r.get::<_, i64>(0))?,
            2
        );
        Ok(())
    }
    #[test]
    fn only_images_for_covers() {
        assert!(image_bytes(&b"RIFFxxxxWAVE"[..]).is_err());
        assert!(image_bytes(&b"RIFFxxxxWEBP"[..]).is_ok());
        assert!(image_bytes(&b"\x89PNG\r\n\x1a\n"[..]).is_ok());
        assert!(image_bytes(&[255, 216, 255][..]).is_ok());
    }
}
