use crate::{
    audio::{Action, Player},
    library::{Library, Result},
    message,
};
use rodio::{source::SeekError, Decoder, Source};
use rusqlite::Connection;
use std::{fs::File, time::Duration};
use tauri::State;

// Original milliseconds, half-open end, number of total passes (zero cuts).
pub type Region = [u64; 3];
type Response<T> = std::result::Result<T, String>;
pub fn setup(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS regions(track INTEGER REFERENCES tracks(id) ON DELETE CASCADE, a INTEGER NOT NULL, b INTEGER NOT NULL, passes INTEGER NOT NULL,PRIMARY KEY(track,a))")
}
pub fn read(db: &Connection, id: i64) -> rusqlite::Result<Vec<Region>> {
    let mut stmt = db.prepare("SELECT a,b,passes FROM regions WHERE track=? ORDER BY a")?;
    let rows = stmt.query_map([id], |r| Ok([r.get(0)?, r.get(1)?, r.get(2)?]))?;
    rows.collect()
}
fn validate(length: u64, regions: &[Region]) -> Result<u64> {
    if regions.len() > 128 {
        return Err("Use up to 128 edits.".into());
    }
    let mut previous = 0;
    let mut total = length;
    for &[a, b, n] in regions {
        if a < previous || b <= a || b > length || b - a < 50 || n == 1 || n > 99 {
            return Err(
                "Choose separate ranges of at least 0.05 seconds and up to 99 plays.".into(),
            );
        }
        previous = b;
        total = total - (b - a) + (b - a) * n;
    }
    if total < 50 {
        return Err("Keep at least 0.05 seconds of audio.".into());
    }
    Ok(total)
}
pub(crate) fn save(db: &mut Connection, id: i64, regions: &[Region]) -> Result<f64> {
    let tx = db.transaction()?;
    let duration: f64 =
        tx.query_row("SELECT duration FROM tracks WHERE id=?", [id], |r| r.get(0))?;
    let length = (duration * 1000.).round() as u64;
    let total = validate(length, regions)?;
    tx.execute("DELETE FROM regions WHERE track=?", [id])?;
    for &[a, b, n] in regions {
        tx.execute(
            "INSERT INTO regions VALUES(?,?,?,?)",
            rusqlite::params![id, a, b, n],
        )?;
    }
    tx.commit()?;
    Ok(duration + (total as f64 - length as f64) / 1000.)
}
#[tauri::command]
pub async fn edit_ranges(library: State<'_, Library>, id: i64) -> Response<(u64, Vec<Region>)> {
    let db = library.db().map_err(message)?;
    let duration: f64 = db
        .query_row("SELECT duration FROM tracks WHERE id=?", [id], |r| r.get(0))
        .map_err(message)?;
    if duration < 0.05 {
        return Err("This track has no usable duration.".into());
    }
    Ok((
        (duration * 1000.).round() as u64,
        read(&db, id).map_err(message)?,
    ))
}
#[tauri::command]
pub async fn save_ranges(
    library: State<'_, Library>,
    id: i64,
    regions: Vec<Region>,
) -> Response<f64> {
    save(&mut library.db().map_err(message)?, id, &regions).map_err(message)
}
#[tauri::command]
pub async fn waveform(library: State<'_, Library>, id: i64) -> Response<Vec<f32>> {
    let path = library.audio(id);
    tauri::async_runtime::spawn_blocking(move || {
        let source = Decoder::try_from(File::open(path).map_err(message)?).map_err(message)?;
        let count = (source.total_duration().unwrap_or_default().as_secs_f64()
            * source.sample_rate() as f64
            * source.channels() as f64)
            .max(1.) as u64;
        let mut bins = vec![0f32; 2048];
        for (i, s) in source.enumerate() {
            let j = ((i as u64 * 2048 / count) as usize).min(2047);
            bins[j] = bins[j].max(s.abs().min(1.));
        }
        Ok(bins)
    })
    .await
    .map_err(message)?
}
#[tauri::command]
pub async fn audition(
    player: State<'_, Player>,
    library: State<'_, Library>,
    id: Option<i64>,
    regions: Vec<Region>,
    start: u64,
    end: u64,
) -> Response<()> {
    player
        .send(Action::Audition(
            Library(library.0.clone()),
            id,
            regions,
            start,
            end,
        ))
        .map(|_| ())
}

struct Span {
    from: u64,
    to: u64,
    output: u64,
}
// The output clock stays linear through jumps. Only span coordinates are
// retained, with the original decoder still streaming the managed copy.
pub struct Arrangement<S> {
    inner: S,
    spans: Vec<Span>,
    index: usize,
    at: u64,
    total: u64,
}
impl<S: Source> Arrangement<S> {
    pub fn new(inner: S, regions: &[Region]) -> Result<Self> {
        let duration = inner.total_duration().unwrap_or_default();
        let hz = inner.sample_rate() as f64;
        let mut spans: Vec<Span> = vec![];
        let mut total = 0;
        if !regions.is_empty() {
            validate((duration.as_secs_f64() * 1000.).round() as u64, regions)?;
            let samples = |frames: u64| frames * inner.channels() as u64;
            let convert = |ms: u64| samples((ms as f64 * hz / 1000.).round() as u64);
            let last = samples((duration.as_secs_f64() * hz).round() as u64);
            let mut append = |from, to| {
                if from >= to {
                    return;
                }
                if let Some(s) = spans.last_mut().filter(|s| s.to == from) {
                    s.to = to
                } else {
                    spans.push(Span {
                        from,
                        to,
                        output: total,
                    })
                }
                total += to - from;
            };
            let mut cursor = 0;
            for &[a, b, n] in regions {
                let a = convert(a).min(last);
                let b = convert(b).min(last);
                append(cursor, a);
                for _ in 0..n {
                    append(a, b)
                }
                cursor = b;
            }
            append(cursor, last);
        }
        let mut source = Self {
            inner,
            spans,
            index: 0,
            at: 0,
            total,
        };
        if source.spans.first().is_some_and(|s| s.from > 0) {
            source.try_seek(Duration::ZERO)?;
        }
        Ok(source)
    }
    fn time(&self, samples: u64) -> Duration {
        Duration::from_secs_f64(samples as f64 / self.channels() as f64 / self.sample_rate() as f64)
    }
}
impl<S: Source> Iterator for Arrangement<S> {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if self.spans.is_empty() {
            return self.inner.next();
        }
        let s = self.spans.get(self.index)?;
        if self.at >= s.to - s.from {
            self.index += 1;
            self.at = 0;
            let start = self.spans.get(self.index)?.from;
            let pos = self.time(start);
            if self.inner.try_seek(pos).is_err() {
                self.index = self.spans.len();
                return None;
            }
        }
        let s = &self.spans[self.index];
        // Tiny ramps on both sides of discontinuities prevent hard clicks.
        let channels = self.inner.channels() as u64;
        let fade = (self.inner.sample_rate() / 400).max(1) as u64;
        let mut edge = fade;
        if s.from > 0 || self.index > 0 {
            edge = edge.min(self.at / channels)
        }
        edge = edge.min((s.to - s.from - 1 - self.at) / channels);
        self.at += 1;
        self.inner.next().map(|x| x * (edge as f32 / fade as f32))
    }
}
impl<S: Source> Source for Arrangement<S> {
    fn channels(&self) -> u16 {
        self.inner.channels()
    }
    fn sample_rate(&self) -> u32 {
        self.inner.sample_rate()
    }
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn total_duration(&self) -> Option<Duration> {
        if self.spans.is_empty() {
            self.inner.total_duration()
        } else {
            Some(self.time(self.total))
        }
    }
    fn try_seek(&mut self, pos: Duration) -> std::result::Result<(), SeekError> {
        if self.spans.is_empty() {
            return self.inner.try_seek(pos);
        }
        let sample =
            (pos.as_secs_f64() * self.sample_rate() as f64).round() as u64 * self.channels() as u64;
        if sample >= self.total {
            self.index = self.spans.len();
            return Ok(());
        }
        let index = self.spans.partition_point(|s| s.output <= sample) - 1;
        let s = &self.spans[index];
        let at = sample - s.output;
        let target = self.time(s.from + at);
        self.inner.try_seek(target)?;
        self.index = index;
        self.at = at;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cuts_and_repeats_seek_on_output_clock() -> Result<()> {
        let raw = rodio::buffer::SamplesBuffer::new(
            1,
            1000,
            (0..1000).map(|i| i as f32).collect::<Vec<_>>(),
        );
        let mut track = Arrangement::new(raw, &[[100, 200, 0], [300, 500, 3]])?;
        assert_eq!(track.total_duration(), Some(Duration::from_millis(1300)));
        let out: Vec<_> = track.by_ref().collect();
        assert_eq!(out.len(), 1300);
        for (i, want) in [
            (150, 250.),
            (250, 350.),
            (450, 350.),
            (650, 350.),
            (850, 550.),
        ] {
            assert_eq!(out[i], want);
            track.try_seek(Duration::from_millis(i as u64))?;
            assert_eq!(track.next(), Some(want));
        }
        Ok(())
    }
    #[test]
    fn reversible_edits() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE tracks(id INTEGER PRIMARY KEY,duration REAL);INSERT INTO tracks VALUES(4,1.0)")?;
        setup(&db)?;
        let regions = [[0, 150, 0], [300, 500, 3]];
        assert_eq!(save(&mut db, 4, &regions)?, 1.25);
        assert!(save(&mut db, 4, &[[0, 1000, 0]]).is_err());
        assert!(save(&mut db, 4, &[[0, 200, 2], [100, 500, 0]]).is_err());
        assert_eq!(read(&db, 4)?, regions);
        assert_eq!(save(&mut db, 4, &[])?, 1.);
        Ok(())
    }
}
