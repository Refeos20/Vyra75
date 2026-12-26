use crate::{audio::Player, library::Library, message};
use rodio::{Decoder, Source};
use rusqlite::{params, OptionalExtension};
use std::{
    io::{Cursor, Read},
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex,
    },
};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

struct Sound {
    hz: u32,
    pcm: Vec<f32>,
}
fn decode(data: Arc<[u8]>) -> Result<Sound, String> {
    let source =
        Decoder::try_from(Cursor::new(data)).map_err(|_| "Unsupported metronome sound.")?;
    let hz = source.sample_rate();
    let channels = usize::from(source.channels());
    if !(8000..=192000).contains(&hz) || !(1..=8).contains(&channels) {
        return Err("Unsupported sound format.".into());
    }
    let mut pcm = Vec::new();
    let mut sum = 0.;
    for (i, v) in source.take(hz as usize * channels * 5).enumerate() {
        sum += if v.is_finite() { v.clamp(-1., 1.) } else { 0. };
        if (i + 1) % channels == 0 {
            pcm.push(sum / channels as f32);
            sum = 0.;
        }
    }
    if pcm.is_empty() {
        return Err("Empty metronome sound.".into());
    }
    Ok(Sound { hz, pcm })
}
#[derive(Default)]
pub struct Kit {
    sound: Mutex<Option<Arc<Sound>>>,
    settings: AtomicU32,
}
impl Kit {
    pub fn set(&self, volume: u8, speed: u8, pitch: i8) {
        let bits = u32::from_le_bytes([
            volume.min(100),
            speed.clamp(1, 16),
            pitch.clamp(-24, 24) as u8,
            0,
        ]);
        self.settings.store(bits, Ordering::Relaxed);
    }
}
#[derive(Default)]
pub struct Voice {
    sound: Option<Arc<Sound>>,
    last: Option<i64>,
    position: f64,
    step: f64,
    settings: u32,
}
impl Voice {
    pub fn sample(&mut self, kit: &Kit, grid: &crate::tempo::Grid, seconds: f64, hz: u32) -> f32 {
        let bits = kit.settings.load(Ordering::Relaxed);
        let [volume, speed, pitch, _] = bits.to_le_bytes();
        if volume == 0 {
            self.last = None;
            self.sound = None;
            return 0.;
        }
        let Some(beat) = grid.beat(seconds) else {
            self.last = None;
            self.sound = None;
            return 0.;
        };
        let pulse = beat * f64::from(speed) / 4.;
        let index = pulse.floor() as i64;
        let hit = self
            .last
            .replace(index)
            .map_or(pulse.rem_euclid(1.) < 0.003, |last| last != index);
        if hit {
            if let Ok(sound) = kit.sound.try_lock() {
                self.sound = sound.clone();
            }
            self.position = 0.;
        }
        let Some(sound) = &self.sound else { return 0. };
        if hit || bits != self.settings {
            self.step =
                f64::from(sound.hz) / f64::from(hz) * 2f64.powf(f64::from(pitch as i8) / 12.);
            self.settings = bits;
        }
        let i = self.position as usize;
        let Some(&a) = sound.pcm.get(i) else {
            self.sound = None;
            return 0.;
        };
        let b = sound.pcm.get(i + 1).copied().unwrap_or(0.);
        let v = a + (b - a) * self.position.fract() as f32;
        self.position += self.step;
        v * f32::from(volume) / 100.
    }
}
fn clear_sample(db: &rusqlite::Connection, kit: &Kit) -> Result<(), String> {
    let mut sample = kit.sound.lock().map_err(message)?;
    db.execute("DELETE FROM click_sample WHERE id=1", [])
        .map_err(message)?;
    kit.set(0, 4, 0);
    *sample = None;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SampleAction {
    Load,
    Choose,
    Clear,
}

#[tauri::command]
pub async fn click_sound(
    app: tauri::AppHandle,
    library: State<'_, Library>,
    player: State<'_, Player>,
    action: SampleAction,
) -> Result<Option<String>, String> {
    let choose = matches!(action, SampleAction::Choose);
    let path = if choose {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("Metronome sound", &["wav", "ogg", "mp3", "flac", "oga"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        Some(file.into_path().map_err(message)?)
    } else {
        None
    };
    let db = library.db().map_err(message)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS click_sample(id INTEGER PRIMARY KEY CHECK(id=1),name TEXT NOT NULL,bytes BLOB NOT NULL)").map_err(message)?;
    if matches!(action, SampleAction::Clear) {
        clear_sample(&db, &player.levels.9)?;
        return Ok(None);
    }
    let (name, data) = if let Some(path) = path {
        let mut data = Vec::new();
        const LIMIT: u64 = 12 * 1024 * 1024;
        std::fs::File::open(&path)
            .map_err(message)?
            .take(LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(message)?;
        if data.len() as u64 > LIMIT {
            return Err("Choose a sound up to 12 MB.".into());
        }
        (
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string(),
            data,
        )
    } else {
        let Some(saved) = db
            .query_row(
                "SELECT name,bytes FROM click_sample WHERE id=1",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
            .map_err(message)?
        else {
            return Ok(None);
        };
        saved
    };
    let data: Arc<[u8]> = data.into();
    let sound = decode(data.clone())?;
    if choose {
        db.execute(
            "INSERT OR REPLACE INTO click_sample VALUES(1,?,?)",
            params![name, data.as_ref()],
        )
        .map_err(message)?;
    }
    *player.levels.9.sound.lock().map_err(message)? = Some(Arc::new(sound));
    Ok(Some(name))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clears_only_saved_sample() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE click_sample(id INTEGER PRIMARY KEY); INSERT INTO click_sample VALUES(1);").unwrap();
        let kit = Kit::default();
        *kit.sound.lock().unwrap() = Some(Arc::new(Sound {
            hz: 8000,
            pcm: vec![1.],
        }));
        kit.set(50, 4, 0);
        clear_sample(&db, &kit).unwrap();
        assert!(kit.sound.lock().unwrap().is_none());
        assert_eq!(kit.settings.load(Ordering::Relaxed) as u8, 0);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM click_sample", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn independent_rate_pitch_and_gain() {
        let kit = Kit::default();
        let grid = crate::tempo::Grid::default();
        grid.set(120., 0.);
        let mut voice = Voice::default();
        assert!(decode(Vec::from(b"bad").into()).is_err());
        assert_eq!(
            decode(crate::library::silent_fixture().into())
                .unwrap()
                .pcm
                .len(),
            8000
        );
        *kit.sound.lock().unwrap() = Some(Arc::new(Sound {
            hz: 8000,
            pcm: vec![1., 0.3, 0.5],
        }));
        kit.set(50, 8, 12);
        assert_eq!(voice.sample(&kit, &grid, 0., 8000), 0.5);
        assert_eq!(voice.sample(&kit, &grid, 0.000125, 8000), 0.25);
        assert_eq!(voice.sample(&kit, &grid, 0.2, 8000), 0.);
        assert_eq!(voice.sample(&kit, &grid, 0.25, 8000), 0.5);
        kit.set(0, 4, 0);
        assert_eq!(voice.sample(&kit, &grid, 0.5, 8000), 0.);
    }
}
