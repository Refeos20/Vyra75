use rodio::{Decoder, Source};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub struct Library(pub PathBuf);

#[derive(Default, Serialize, Deserialize, Debug)]
pub struct Tags {
    pub title: String,
    pub artist: String,
    pub year: String,
    pub genre: String,
    pub bpm: Option<f32>,
}

#[derive(Serialize, Debug)]
pub struct Track {
    pub id: i64,
    pub tags: Tags,
    pub duration: f64,
    pub cover: bool,
    pub mix: Option<[i16; 2]>,
    pub banner: bool,
}

impl Library {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(&root)?;
        let library = Self(root);
        library.db()?.execute_batch(
            "CREATE TABLE IF NOT EXISTS tracks(
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL DEFAULT '',
            year TEXT NOT NULL DEFAULT '', genre TEXT NOT NULL DEFAULT '',
            duration REAL NOT NULL DEFAULT 0, cover BLOB
        )",
        )?;
        crate::playlists::setup(&library.db()?)?;
        crate::lyrics::setup(&library.db()?)?;
        crate::stats::setup(&library.db()?)?;
        crate::arrange::setup(&library.db()?)?;
        Ok(library)
    }

    pub(crate) fn db(&self) -> Result<Connection> {
        let db = Connection::open(self.0.join("library.sqlite"))?;
        db.pragma_update(None, "foreign_keys", "ON")?;
        Ok(db)
    }

    pub fn audio(&self, id: i64) -> PathBuf {
        self.0.join(format!("{id}.audio"))
    }

    pub fn list(&self) -> Result<Vec<Track>> {
        let db = self.db()?;
        let mut query = db.prepare(
            "SELECT id,title,artist,year,genre,duration+coalesce((SELECT sum((b-a)*(passes-1)) FROM regions WHERE track=tracks.id),0)/1000.0,cover IS NOT NULL,song_volume,song_pan,banner IS NOT NULL,bpm FROM tracks ORDER BY ordinal IS NULL,ordinal,id",
        )?;
        let rows = query.query_map([], |r| {
            Ok(Track {
                id: r.get(0)?,
                tags: Tags {
                    title: r.get(1)?,
                    artist: r.get(2)?,
                    year: r.get(3)?,
                    genre: r.get(4)?,
                    bpm: r.get(10)?,
                },
                duration: r.get(5)?,
                cover: r.get(6)?,
                mix: r
                    .get::<_, Option<i16>>(7)?
                    .map(|v| [v, r.get(8).unwrap_or(0)]),
                banner: r.get(9)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn cover(&self, id: i64) -> Result<Vec<u8>> {
        Ok(self
            .db()?
            .query_row("SELECT cover FROM tracks WHERE id=?", [id], |r| r.get(0))?)
    }

    pub fn reorder(&self, ids: Vec<i64>) -> Result<()> {
        let mut db = self.db()?;
        let tx = db.transaction()?;
        let n: usize = tx.query_row("SELECT COUNT(*) FROM tracks", [], |row| row.get(0))?;
        if ids.len() != n || ids.iter().collect::<std::collections::HashSet<_>>().len() != n {
            return Err("Library changed. Refresh the list.".into());
        }
        {
            let mut stmt = tx.prepare("UPDATE tracks SET ordinal=? WHERE id=?")?;
            for (pos, id) in ids.into_iter().enumerate() {
                if stmt.execute(params![pos as i64, id])? != 1 {
                    return Err("Track unavailable".into());
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete(&self, id: i64) -> Result<()> {
        let mut db = self.db()?;
        let tx = db.transaction()?;
        tx.execute("DELETE FROM membership WHERE track=?", [id])?;
        if tx.execute("DELETE FROM tracks WHERE id=?", [id])? != 1 {
            return Err("Track unavailable".into());
        }
        // Only a managed numeric filename can reach the filesystem.
        let path = self.audio(id);
        let staging = self.0.join(format!("{id}.deleting"));
        let moved = match fs::rename(&path, &staging) {
            Ok(()) => true,
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return Err(e.into()),
        };
        if let Err(e) = tx.commit() {
            if moved {
                fs::rename(staging, path)?;
            }
            return Err(e.into());
        }
        if moved {
            fs::remove_file(staging)?;
        }
        Ok(())
    }
    pub(crate) fn validate_cover(cover: &Option<Vec<u8>>) -> Result<()> {
        if cover
            .as_ref()
            .is_some_and(|v| v.len() > 1_000_000 || !v.starts_with(&[255, 216, 255]))
        {
            return Err("Invalid cover".into());
        }
        Ok(())
    }
    // Omitted artwork keeps the previous cover. An empty buffer clears it.
    pub fn edit(
        &self,
        id: i64,
        tags: Tags,
        cover: Option<Vec<u8>>,
        mix: Option<[i16; 2]>,
        banner: Option<Vec<u8>>,
    ) -> Result<()> {
        if mix.is_some_and(|[v, p]| !(0..=500).contains(&v) || !(-100..=100).contains(&p)) {
            return Err("Invalid song mix".into());
        }
        let update_banner = banner.is_some();
        let banner = banner.filter(|v| !v.is_empty());
        Self::validate_cover(&banner)?;
        if tags.bpm.is_some_and(|v| !(30.0..=300.0).contains(&v)) {
            return Err("Use 30–300 BPM.".into());
        }
        if tags.title.trim().is_empty() {
            return Err("Enter a title".into());
        }
        let change = cover.is_some();
        let cover = cover.filter(|bytes| !bytes.is_empty());
        Self::validate_cover(&cover)?;
        if self.db()?.execute(
            "UPDATE tracks SET title=?,artist=?,year=?,genre=?,bpm=?,cover=CASE WHEN ? THEN ? ELSE cover END,song_volume=?,song_pan=?,banner=CASE WHEN ? THEN ? ELSE banner END WHERE id=?",
            params![tags.title.trim(), tags.artist, tags.year, tags.genre,tags.bpm,change,cover,mix.map(|v|v[0]),mix.map(|v|v[1]),update_banner,banner,id],
        )? != 1
        {
            return Err("Track unavailable".into());
        }
        Ok(())
    }

    pub fn import(
        &self,
        path: &Path,
        cover: Option<Vec<u8>>,
        banner: Option<Vec<u8>>,
        read_tags: bool,
    ) -> Result<Track> {
        Self::validate_cover(&banner)?;
        Self::validate_cover(&cover)?;
        if !path.is_file() {
            return Err("Select an audio file".into());
        }
        #[cfg(windows)]
        let extracted = crate::video::extract(&self.0, path)
            .map_err(|e| format!("Unable to extract video audio. {e}"))?;
        #[cfg(windows)]
        let mut input = match &extracted {
            Some(temp) => temp.open()?,
            None => File::open(path)?,
        };
        #[cfg(not(windows))]
        let mut input = File::open(path)?;
        let mut tags = if read_tags {
            crate::metadata::inspect(path, false)
                .unwrap_or_default()
                .tags
        } else {
            Tags::default()
        };
        if tags.title.is_empty() {
            tags.title = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
        }
        let mut db = self.db()?;
        let tx = db.transaction()?;
        tx.execute(
            "INSERT INTO tracks(title,artist,genre,year,bpm,cover,banner) VALUES(?,?,?,?,?,?,?)",
            params![
                tags.title,
                tags.artist,
                tags.genre,
                tags.year,
                tags.bpm,
                cover,
                banner
            ],
        )?;
        let mut id = tx.last_insert_rowid();
        // Skip orphaned copies left by a previous interrupted import.
        let mut out = loop {
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(self.audio(id))
            {
                Ok(file) => break file,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => id += 1,
                Err(e) => return Err(e.into()),
            }
        };
        let target = self.audio(id);
        let result = (|| -> Result<Track> {
            io::copy(&mut input, &mut out)?;
            out.sync_all()?;
            drop(out);
            let mut decoder = Decoder::try_from(File::open(&target)?)
                .map_err(|_| "Unsupported or damaged audio")?;
            if decoder.next().is_none() {
                return Err("No playable audio".into());
            }
            let duration = decoder.total_duration().unwrap_or_default().as_secs_f64();
            tx.execute(
                "UPDATE tracks SET id=?,duration=? WHERE id=?",
                params![id, duration, tx.last_insert_rowid()],
            )?;
            tx.commit()?;
            Ok(Track {
                id,
                tags,
                duration,
                cover: cover.is_some(),
                mix: None,
                banner: banner.is_some(),
            })
        })();
        if result.is_err() {
            let _ = fs::remove_file(target);
        }
        result
    }
}

#[cfg(test)]
pub(crate) fn silent_fixture() -> Vec<u8> {
    // Silent PCM fixture, never sent to any audio device.
    let mut wav=b"RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x04\0\0\0".to_vec();
    wav[4..8].copy_from_slice(&16036_u32.to_le_bytes());
    wav[40..44].copy_from_slice(&16000_u32.to_le_bytes());
    wav.resize(16044, 0);

    wav
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn managed_copy_survives_restart() -> Result<()> {
        let root = std::env::temp_dir().join(format!(
            "vyra-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        let lib = Library::open(root.join("library"))?;
        let source = root.join("sample.wav");
        fs::write(&source, b"broken")?;
        assert!(lib.import(&source, None, None, true).is_err());
        assert_eq!(fs::read(&source)?, b"broken");
        assert!(lib.list()?.is_empty());
        assert!(!lib.audio(1).exists());
        let wav = silent_fixture();
        fs::write(&source, &wav)?;
        let art = vec![255, 216, 255, 217];
        let id = lib
            .import(&source, Some(art.clone()), Some(art.clone()), true)?
            .id;
        assert_eq!(fs::read(&source)?, wav);
        fs::remove_file(&source)?;
        lib.edit(
            id,
            Tags {
                title: "Edited".into(),
                artist: "A".into(),
                year: "2020".into(),
                genre: "Jazz".into(),
                bpm: Some(126.5),
            },
            None,
            Some([88, -20]),
            Some(art.clone()),
        )?;
        let cuts = [[100, 200, 0], [400, 600, 3]];
        crate::arrange::save(&mut lib.db()?, id, &cuts)?;
        let reopened = Library::open(lib.0)?;
        assert_eq!(reopened.list()?[0].duration, 1.3);
        assert_eq!(reopened.list()?[0].mix, Some([88, -20]));
        assert!(reopened.list()?[0].banner);
        assert_eq!(reopened.list()?[0].tags.bpm, Some(126.5));
        let edits = crate::arrange::read(&reopened.db()?, id)?;
        assert_eq!(edits, cuts);
        let decoder = Decoder::try_from(File::open(reopened.audio(id))?)?;
        assert_eq!(
            crate::arrange::Arrangement::new(decoder, &edits)?.count(),
            10400
        );
        crate::arrange::save(&mut reopened.db()?, id, &[])?;
        assert_eq!(reopened.list()?[0].duration, 1.);
        assert_eq!(reopened.list()?[0].tags.title, "Edited");
        assert_eq!(reopened.cover(id)?, art);
        let replacement = vec![255, 216, 255, 1, 217];
        reopened.edit(
            id,
            reopened.list()?.remove(0).tags,
            Some(replacement.clone()),
            None,
            None,
        )?;
        assert_eq!(Library::open(reopened.0.clone())?.cover(id)?, replacement);
        reopened.edit(
            id,
            reopened.list()?.remove(0).tags,
            Some(vec![]),
            None,
            Some(vec![]),
        )?;
        assert!(!reopened.list()?[0].cover);
        assert_eq!(fs::read(reopened.audio(id))?, wav);
        let mut decoder = Decoder::try_from(File::open(reopened.audio(id))?)?;
        assert_eq!(
            decoder.total_duration(),
            Some(std::time::Duration::from_secs(1))
        );
        decoder.try_seek(std::time::Duration::from_millis(500))?;
        assert_eq!(decoder.next(), Some(0.0));
        drop(decoder);
        fs::write(&source, &wav)?;
        let other = reopened.import(&source, None, None, true)?.id;
        reopened.reorder(vec![other, id])?;
        assert_eq!(Library::open(reopened.0.clone())?.list()?[0].id, other);
        reopened.delete(other)?;
        assert!(!reopened.audio(other).exists());
        assert_eq!(fs::read(&source)?, wav);
        assert_eq!(reopened.list()?.len(), 1);
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
