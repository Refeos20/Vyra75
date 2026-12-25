use crate::{library::Library, message};
use rusqlite::{params, Connection};
use tauri::State;
type Blocks = Vec<(String, String, Option<u64>)>;
pub fn setup(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS lyric_blocks(track INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE, pos INTEGER NOT NULL, heading TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(track,pos))")?;
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('lyric_blocks') WHERE name='start_ms')",
        [],
        |row| row.get(0),
    )?;
    if !exists {
        db.execute_batch("ALTER TABLE lyric_blocks ADD COLUMN start_ms INTEGER")?;
    }
    Ok(())
}
fn read(db: &Connection, id: i64) -> rusqlite::Result<Blocks> {
    let mut stmt =
        db.prepare("SELECT heading,body,start_ms FROM lyric_blocks WHERE track=? ORDER BY pos")?;
    let rows = stmt.query_map([id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
    rows.collect()
}
fn write(db: &mut Connection, id: i64, blocks: Blocks) -> Result<(), String> {
    if blocks.len() > 256
        || blocks
            .iter()
            .any(|(title, body, _)| title.len() > 400 || body.len() > 80000)
    {
        return Err("Lyrics are too long.".into());
    }
    let tx = db.transaction().map_err(message)?;
    tx.execute("DELETE FROM lyric_blocks WHERE track=?", [id])
        .map_err(message)?;
    {
        let mut insert = tx
            .prepare("INSERT INTO lyric_blocks(track,pos,heading,body,start_ms) VALUES(?,?,?,?,?)")
            .map_err(message)?;
        for (pos, (title, body, start)) in blocks.into_iter().enumerate() {
            insert
                .execute(params![id, pos, title, body, start])
                .map_err(message)?;
        }
    }
    tx.commit().map_err(message)
}
#[tauri::command]
pub async fn lyrics(library: State<'_, Library>, id: i64) -> Result<Blocks, String> {
    read(&library.db().map_err(message)?, id).map_err(message)
}
#[tauri::command]
pub async fn save_lyrics(
    library: State<'_, Library>,
    id: i64,
    blocks: Blocks,
) -> Result<(), String> {
    write(&mut library.db().map_err(message)?, id, blocks)
}
#[tauri::command]
pub async fn save_bpm(library: State<'_, Library>, id: i64, bpm: f32) -> Result<(), String> {
    if !(30.0..=300.0).contains(&bpm) {
        return Err("Choose 30–300 BPM.".into());
    }
    if library
        .db()
        .map_err(message)?
        .execute("UPDATE tracks SET bpm=? WHERE id=?", params![bpm, id])
        .map_err(message)?
        != 1
    {
        return Err("Song unavailable".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blocks_follow_their_song() -> Result<(), String> {
        let mut db = Connection::open_in_memory().map_err(message)?;
        db.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE tracks(id INTEGER PRIMARY KEY);INSERT INTO tracks VALUES(1),(2)").map_err(message)?;
        setup(&db).map_err(message)?;
        setup(&db).map_err(message)?;
        let blocks = vec![
            ("A".into(), "one\ntwo".into(), Some(0)),
            ("B".into(), "three".into(), Some(12345)),
        ];
        write(&mut db, 1, blocks.clone())?;
        assert_eq!(read(&db, 1).map_err(message)?, blocks);
        assert!(read(&db, 2).map_err(message)?.is_empty());
        db.execute("DELETE FROM tracks WHERE id=1", [])
            .map_err(message)?;
        assert!(read(&db, 1).map_err(message)?.is_empty());
        Ok(())
    }
}
