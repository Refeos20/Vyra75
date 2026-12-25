use crate::{library::Library, rate::Clock};
use tauri::State;

pub fn setup(db: &rusqlite::Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS listens(track INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,n INTEGER NOT NULL);")
}

#[tauri::command]
pub async fn statistics(library: State<'_, Library>) -> Result<Vec<(i64, i64)>, String> {
    let db = library.db().map_err(crate::message)?;
    let mut stmt=db.prepare("SELECT t.id,coalesce(l.n,0) FROM tracks t LEFT JOIN listens l ON t.id=l.track ORDER BY 2 DESC,t.title COLLATE NOCASE").map_err(crate::message)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(crate::message)?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(crate::message)
}

#[derive(Default)]
struct Coverage(Vec<(f64, f64)>);
impl Coverage {
    fn add(&mut self, mut a: f64, mut b: f64, duration: f64) -> bool {
        if duration <= 0.0 || b <= a {
            return false;
        }
        b = b.min(duration);
        self.0.retain(|&(l, r)| {
            if r < a || l > b {
                return true;
            }
            a = a.min(l);
            b = b.max(r);
            false
        });
        self.0.push((a, b));
        self.0.iter().map(|(l, r)| r - l).sum::<f64>() >= duration * 0.65
    }
}
pub struct Listen {
    id: i64,
    clock: Clock,
    length: f64,
    start: f64,
    coverage: Coverage,
    counted: bool,
}
impl Listen {
    pub fn new(id: i64, clock: Clock, length: f64) -> Self {
        Self {
            id,
            clock,
            length,
            start: 0.,
            coverage: Coverage::default(),
            counted: false,
        }
    }
    pub fn seek(&mut self, position: f64) {
        self.start = position
    }
    pub fn update(&mut self, lib: &Library) -> crate::library::Result<()> {
        if self.counted {
            return Ok(());
        }
        let end = self.clock.seconds();
        if self.coverage.add(self.start, end, self.length) {
            lib.db()?.execute("INSERT INTO listens(track,n) SELECT id,1 FROM tracks WHERE id=? ON CONFLICT(track) DO UPDATE SET n=n+1",[self.id])?;
            self.counted = true;
        }
        self.start = end;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinct_played_time() {
        let mut c = Coverage::default();
        assert!(!c.add(0., 40., 100.));
        assert!(!c.add(90., 100., 100.));
        assert!(!c.add(0., 40., 100.));
        assert!(!c.add(30., 54.99, 100.));
        assert!(c.add(54.99, 55., 100.));
    }
}
