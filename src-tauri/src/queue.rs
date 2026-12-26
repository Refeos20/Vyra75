use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    #[default]
    Off,
    SongOnce,
    SongForever,
    PlaylistOnce,
    PlaylistForever,
    LeastPlayed,
    Favorites,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    #[default]
    Down,
    Up,
    Shuffle,
    Stop,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Control {
    Beat {
        id: i64,
        bpm: f32,
        offset: f32,
        volume: u8,
        custom: u8,
        pulse: u8,
        tuning: i8,
    },
    Pitch {
        semitones: Option<i16>,
    },
    Speed {
        tenths: u16,
    },
    Settings {
        direction: Direction,
        crossfade: bool,
        overlap: f32,
    },
    Enqueue {
        id: i64,
    },
    Remove {
        index: usize,
    },
    Clear,
    Next,
    Previous,
    Forget {
        id: i64,
    },
    Order {
        tracks: Vec<i64>,
    },
}

#[derive(Default)]
pub struct Queue {
    pub mode: Repeat,
    pub direction: Direction,
    pub current: Option<i64>,
    pub pending: VecDeque<i64>,
    tracks: Vec<i64>,
    anchor: Option<i64>,
    wrapped: bool,
    bag: Vec<i64>,
    history: VecDeque<(i64, Option<i64>)>,
}
impl Queue {
    pub fn select(&mut self, id: i64, tracks: Vec<i64>) {
        self.history.clear();
        self.current = Some(id);
        self.anchor = Some(id);
        self.tracks = if tracks.contains(&id) {
            tracks
        } else {
            vec![id]
        };
        self.wrapped = false;
        self.shuffle();
    }
    pub fn direction(&mut self, dir: Direction) {
        if dir != self.direction {
            self.direction = dir;
            self.wrapped = false;
            self.shuffle();
        }
    }
    fn shuffle(&mut self) {
        self.bag.clear();
        if self.direction != Direction::Shuffle {
            return;
        }
        use std::hash::BuildHasher;
        let rng = std::collections::hash_map::RandomState::new();
        self.bag.extend(
            self.tracks
                .iter()
                .copied()
                .filter(|id| Some(*id) != self.anchor),
        );
        for i in (1..self.bag.len()).rev() {
            self.bag.swap(i, rng.hash_one(i) as usize % (i + 1));
        }
    }

    pub fn reorder(&mut self, tracks: Vec<i64>) {
        if self.anchor.is_some_and(|id| tracks.contains(&id)) {
            self.tracks = tracks;
        }
    }
    pub fn forget(&mut self, id: i64) {
        self.history.retain(|(old, a)| *old != id && *a != Some(id));
        self.bag.retain(|v| *v != id);
        self.pending.retain(|v| *v != id);
        if self.anchor == Some(id) {
            let index = self.tracks.iter().position(|v| *v == id).unwrap_or(0);
            self.anchor = if self.direction == Direction::Up {
                self.tracks.get(index + 1).copied()
            } else {
                index.checked_sub(1).map(|i| self.tracks[i])
            };
        }
        self.tracks.retain(|v| *v != id);
        if self.current == Some(id) {
            self.current = None;
        }
    }
    pub fn set(&mut self, mode: Repeat) {
        self.mode = mode;
        self.wrapped = false
    }
    fn neighbor(&self) -> Option<i64> {
        if self.direction == Direction::Shuffle {
            return self.bag.last().copied();
        }
        let index = self
            .anchor
            .and_then(|id| self.tracks.iter().position(|v| *v == id));
        if self.direction == Direction::Up {
            index
                .unwrap_or(self.tracks.len())
                .checked_sub(1)
                .and_then(|i| self.tracks.get(i))
                .copied()
        } else {
            self.tracks.get(index.map_or(0, |i| i + 1)).copied()
        }
    }
    pub fn next(&self, skip: bool) -> Option<i64> {
        use Repeat::*;
        if !skip && matches!(self.mode, SongOnce | SongForever) {
            return self.current;
        }
        if let Some(id) = self.pending.front() {
            return Some(*id);
        }
        let repeat = matches!(self.mode, PlaylistOnce | PlaylistForever);
        if !skip && !repeat && self.direction == Direction::Stop {
            return None;
        }
        if matches!(self.mode, LeastPlayed | Favorites) {
            return self.tracks.first().copied();
        }
        self.neighbor().or_else(|| {
            if !skip && (!repeat || (self.mode == PlaylistOnce && self.wrapped)) {
                None
            } else if self.direction == Direction::Up {
                self.tracks.last().copied()
            } else {
                self.tracks.first().copied()
            }
        })
    }
    fn remember(&mut self) {
        if let Some(current) = self.current {
            if self.history.len() >= 256 {
                self.history.pop_front();
            }
            self.history.push_back((current, self.anchor));
        }
    }
    pub fn previous(&mut self) -> Option<i64> {
        let (id, anchor) = if let Some(last) = self.history.pop_back() {
            last
        } else {
            let n = self.tracks.len();
            let i = self.tracks.iter().position(|v| Some(*v) == self.anchor)?;
            let id = self.tracks[(i + if self.direction == Direction::Up {
                1
            } else {
                n - 1
            }) % n];
            (id, Some(id))
        };
        self.current = Some(id);
        self.anchor = anchor;
        if matches!(self.mode, Repeat::SongOnce | Repeat::SongForever) {
            self.mode = Repeat::Off
        }
        self.shuffle();
        Some(id)
    }
    pub fn ranked(&self) -> bool {
        matches!(self.mode, Repeat::LeastPlayed | Repeat::Favorites) && self.pending.is_empty()
    }
    pub fn advance_ranked(&mut self, counts: &std::collections::HashMap<i64, i64>) -> Option<i64> {
        use std::hash::BuildHasher;
        let mut candidates: Vec<_> = self
            .tracks
            .iter()
            .copied()
            .filter(|id| Some(*id) != self.current || self.tracks.len() == 1)
            .collect();
        let score = |id: &i64| counts.get(id).copied().unwrap_or_default();
        candidates.sort_unstable_by_key(|id| {
            if self.mode == Repeat::Favorites {
                -score(id)
            } else {
                score(id)
            }
        });
        let size = candidates.len();
        let pool = match size {
            0 => return None,
            1..=3 => 1,
            4..=12 => size.div_ceil(2),
            _ => size.div_ceil(3) + size.isqrt().min(size / 4),
        };
        let cutoff = score(&candidates[pool - 1]);
        let n = candidates
            .iter()
            .take_while(|id| {
                if self.mode == Repeat::Favorites {
                    score(id) >= cutoff
                } else {
                    score(id) <= cutoff
                }
            })
            .count();
        candidates.truncate(n);
        for (recent, _) in self.history.iter().rev().take((n / 2).min(256)) {
            candidates.retain(|v| v != recent);
        }
        let id = candidates[std::collections::hash_map::RandomState::new().hash_one(self.current)
            as usize
            % candidates.len()];
        self.remember();
        self.current = Some(id);
        self.anchor = Some(id);
        self.shuffle();
        Some(id)
    }
    pub fn advance(&mut self, skip: bool) -> Option<i64> {
        use Repeat::*;
        let mut next = self.next(skip);
        if !skip && matches!(self.mode, SongOnce | SongForever) {
            if self.mode == SongOnce {
                self.mode = Off
            }
            return next;
        }
        if skip && matches!(self.mode, SongOnce | SongForever) {
            self.mode = Off
        }
        if next.is_some() && next != self.current {
            self.remember();
        }
        if self.pending.pop_front().is_none() {
            if next.is_none() {
                if self.mode == PlaylistOnce {
                    self.mode = Off
                }
                return None;
            }
            if self.neighbor().is_none() {
                self.wrapped = true
            }
            if self.direction == Direction::Shuffle {
                if self.bag.is_empty() {
                    self.shuffle();
                    if let Some(last) = self.anchor {
                        self.bag.insert(0, last);
                    }
                }
                next = self.bag.pop();
            }
            self.anchor = next
        }
        self.current = next;
        next
    }
}
#[cfg(test)]
mod tests {
    use super::{Direction, Queue, Repeat::*};
    #[test]
    fn ranked_pool_avoids_recent_songs() {
        let mut q = Queue::default();
        q.select(1, (1..=100).collect());
        q.set(Favorites);
        let counts = (1..=100).map(|id| (id, id)).collect();
        let mut seen = std::collections::HashSet::new();
        for _ in 0..15 {
            let next = q.advance_ranked(&counts).unwrap();
            assert!(next > 50 && seen.insert(next));
        }
    }
    #[test]
    fn ranked_play_and_history() {
        let mut q = Queue::default();
        q.select(2, vec![1, 2, 3, 4]);
        let counts = [(2, 3), (3, 7), (4, 5)].into_iter().collect();
        q.set(LeastPlayed);
        assert_eq!(q.advance_ranked(&counts), Some(1));
        q.set(Favorites);
        assert_eq!(q.advance_ranked(&counts), Some(3));
        assert_eq!(q.previous(), Some(1));
        assert_eq!(q.previous(), Some(2));
        q.set(Off);
        assert_eq!(q.previous(), Some(1));
        assert_eq!(q.previous(), Some(4));
        assert_eq!(q.advance(true), Some(1));
    }
    #[test]
    fn explicit_queue_resumes_in_both_directions() {
        let mut q = Queue::default();
        q.select(2, vec![1, 2, 3]);
        q.pending.extend([9, 8, 9]);
        q.forget(8);
        for id in [9, 9, 3] {
            assert_eq!(q.advance(false), Some(id))
        }
        assert_eq!(q.advance(false), None);
        q.direction = Direction::Up;
        assert_eq!(q.advance(false), Some(2));
        q.reorder(vec![3, 1, 2]);
        assert_eq!(q.advance(false), Some(1));
        q.direction = Direction::Stop;
        assert_eq!(q.advance(false), None);
        q.pending.push_back(8);
        assert_eq!(q.advance(false), Some(8));
        assert_eq!(q.advance(false), None);
    }
    #[test]
    fn shuffle_without_repeats() {
        let mut q = Queue::default();
        q.direction(Direction::Shuffle);
        q.select(2, vec![1, 2, 3, 4]);
        let mut ids = vec![2];
        while let Some(n) = q.advance(false) {
            ids.push(n)
        }
        ids.sort();
        assert_eq!(ids, [1, 2, 3, 4]);
        q.set(PlaylistForever);
        let old = q.current;
        assert_ne!(q.advance(false), old);
    }
    #[test]
    fn reverse_repeat() {
        let mut q = Queue::default();
        q.select(1, vec![1, 2, 3]);
        q.direction = Direction::Up;
        q.set(PlaylistOnce);
        for id in [3, 2, 1] {
            assert_eq!(q.advance(false), Some(id))
        }
        assert_eq!(q.advance(false), None)
    }
    #[test]
    fn song_modes() {
        let mut queue = Queue {
            direction: Direction::Stop,
            ..Default::default()
        };
        assert_eq!(queue.advance(false), None);
        queue.select(7, vec![2, 7, 9]);
        assert_eq!(queue.advance(false), None);
        queue.set(SongOnce);
        assert_eq!(queue.advance(false), Some(7));
        assert_eq!(queue.advance(false), None);
        queue.set(SongForever);
        for _ in 0..10 {
            assert_eq!(queue.advance(false), Some(7));
        }
        queue.set(Off);
        assert_eq!(queue.advance(false), None);
    }
    #[test]
    fn playlist_once_finishes_then_replays_in_order() {
        let mut queue = Queue {
            direction: Direction::Stop,
            ..Default::default()
        };
        queue.set(PlaylistOnce);
        queue.select(4, vec![8, 4, 9]);
        let pass: Vec<_> = std::iter::from_fn(|| queue.advance(false))
            .take(10)
            .collect();
        assert_eq!(pass, [9, 8, 4, 9]);
        assert_eq!(queue.mode, Off);
        queue.select(5, vec![5]);
        queue.set(PlaylistOnce);
        assert_eq!(queue.advance(false), Some(5));
        assert_eq!(queue.advance(false), None);
    }
    #[test]
    fn playlist_forever_and_manual_changes() {
        let mut queue = Queue {
            direction: Direction::Stop,
            ..Default::default()
        };
        queue.select(4, vec![4, 7]);
        queue.set(PlaylistForever);
        for id in [7, 4, 7, 4, 7] {
            assert_eq!(queue.advance(false), Some(id))
        }
        queue.select(2, vec![]);
        assert_eq!(queue.advance(false), Some(2));
        queue.set(Off);
        assert_eq!(queue.advance(false), None);
    }
}
