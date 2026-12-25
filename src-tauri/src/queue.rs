use serde::{Deserialize, Serialize};

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    #[default]
    Off,
    SongOnce,
    SongForever,
    PlaylistOnce,
    PlaylistForever,
}

#[derive(Default)]
pub struct Queue {
    pub mode: Repeat,
    pub current: Option<i64>,
    tracks: Vec<i64>,
    index: usize,
    wrapped: bool,
}

impl Queue {
    pub fn select(&mut self, id: i64, tracks: Vec<i64>) {
        self.current = Some(id);
        self.index = tracks.iter().position(|v| *v == id).unwrap_or(0);
        self.tracks = if tracks.get(self.index) == Some(&id) {
            tracks
        } else {
            vec![id]
        };
        self.wrapped = false;
    }
    pub fn set(&mut self, mode: Repeat) {
        self.mode = mode;
        self.wrapped = false;
    }
    pub fn advance(&mut self) -> Option<i64> {
        use Repeat::*;
        let id = self.current?;
        match self.mode {
            Off => return None,
            SongOnce => {
                self.mode = Off;
                return Some(id);
            }
            SongForever => return Some(id),
            PlaylistOnce | PlaylistForever => {
                if self.index + 1 < self.tracks.len() {
                    self.index += 1;
                } else if self.mode == PlaylistOnce && self.wrapped {
                    self.mode = Off;
                    return None;
                } else {
                    self.index = 0;
                    self.wrapped = true;
                }
            }
        }
        self.current = self.tracks.get(self.index).copied();
        self.current
    }
}

#[cfg(test)]
mod tests {
    use super::{Queue, Repeat::*};
    #[test]
    fn song_modes() {
        let mut queue = Queue::default();
        assert_eq!(queue.advance(), None);
        queue.select(7, vec![2, 7, 9]);
        assert_eq!(queue.advance(), None);
        queue.set(SongOnce);
        assert_eq!(queue.advance(), Some(7));
        assert_eq!(queue.advance(), None);
        queue.set(SongForever);
        for _ in 0..10 {
            assert_eq!(queue.advance(), Some(7));
        }
        queue.set(Off);
        assert_eq!(queue.advance(), None);
    }
    #[test]
    fn playlist_once_finishes_then_replays_in_order() {
        let mut queue = Queue::default();
        queue.set(PlaylistOnce);
        queue.select(4, vec![8, 4, 9]);
        let pass: Vec<_> = std::iter::from_fn(|| queue.advance()).take(10).collect();
        assert_eq!(pass, [9, 8, 4, 9]);
        assert_eq!(queue.mode, Off);
        queue.select(5, vec![5]);
        queue.set(PlaylistOnce);
        assert_eq!(queue.advance(), Some(5));
        assert_eq!(queue.advance(), None);
    }
    #[test]
    fn playlist_forever_and_manual_changes() {
        let mut queue = Queue::default();
        queue.select(4, vec![4, 7]);
        queue.set(PlaylistForever);
        for id in [7, 4, 7, 4, 7] {
            assert_eq!(queue.advance(), Some(id))
        }
        queue.select(2, vec![]);
        assert_eq!(queue.advance(), Some(2));
        queue.set(Off);
        assert_eq!(queue.advance(), None);
    }
}
