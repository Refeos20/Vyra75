use crate::library::Result;
use rodio::{Decoder, OutputStream, OutputStreamBuilder, Sink, Source};
use serde::Serialize;
use std::{
    fs::File,
    path::PathBuf,
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc, Arc,
    },
    time::Duration,
};

#[derive(Default)]
pub struct Levels(AtomicU32);
impl Levels {
    pub fn set(&self, volume: u16, boost: bool, balance: i16) {
        let gain = volume.min(if boost { 500 } else { 100 });
        let pan = (balance.clamp(-100, 100) + 100) as u32;
        self.0
            .store((pan << 16) | u32::from(gain), Ordering::Relaxed);
    }

    fn frame(&self, left: f32, right: f32, limit: &mut f32, release: f32) -> (f32, f32) {
        let bits = self.0.load(Ordering::Relaxed);
        let gain = (bits & 65535) as f32 / 100.0;
        let pan = ((bits >> 16) as i32 - 100) as f32 / 100.0;
        let l = left * gain * (1.0 - pan.max(0.0));
        let r = right * gain * (1.0 + pan.min(0.0));
        if !l.is_finite() || !r.is_finite() {
            return (0.0, 0.0);
        }
        // Instant attack, shared attenuation preserves stereo ratios.
        let ceiling = 1.0 / l.abs().max(r.abs()).max(1.0);
        *limit = (*limit + release).min(ceiling);
        ((l * *limit).clamp(-1.0, 1.0), (r * *limit).clamp(-1.0, 1.0))
    }
}

struct Stereo<S> {
    source: S,
    levels: Arc<Levels>,
    right: Option<f32>,
    limit: f32,
    release: f32,
}

impl<S: Source> Iterator for Stereo<S> {
    type Item = f32;
    fn next(&mut self) -> Option<f32> {
        if let Some(sample) = self.right.take() {
            return Some(sample);
        }
        let channels = self.source.channels();
        let left = self.source.next()?;
        let right = if channels == 1 {
            left
        } else {
            self.source.next()?
        };
        for _ in 2..channels {
            self.source.next()?;
        }
        let (l, r) = self
            .levels
            .frame(left, right, &mut self.limit, self.release);
        self.right = Some(r);
        Some(l)
    }
}
impl<S: Source> Source for Stereo<S> {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        2
    }
    fn sample_rate(&self) -> u32 {
        self.source.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.source.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> std::result::Result<(), rodio::source::SeekError> {
        self.source.try_seek(pos)?;
        self.right = None;
        self.limit = 1.0;
        Ok(())
    }
}

#[derive(Serialize, Default)]
pub struct Status {
    playing: bool,
    position: f64,
}

pub enum Action {
    Load(PathBuf),
    Toggle,
    Seek(f64),
    Status,
}
type Reply = mpsc::Sender<std::result::Result<Status, String>>;
pub struct Player {
    pub levels: Arc<Levels>,
    commands: mpsc::Sender<(Action, Reply)>,
}
impl Player {
    pub fn start() -> Self {
        let levels = Arc::new(Levels::default());
        levels.set(100, false, 0);
        let (commands, rx) = mpsc::channel::<(Action, Reply)>();
        let controls = levels.clone();
        std::thread::spawn(move || {
            let mut session = Session::default();
            for (action, reply) in rx {
                let _ = reply.send(session.apply(action, &controls).map_err(|e| e.to_string()));
            }
        });
        Self { commands, levels }
    }

    pub fn send(&self, action: Action) -> std::result::Result<Status, String> {
        let (tx, rx) = mpsc::channel();
        self.commands
            .send((action, tx))
            .map_err(|_| "Audio worker stopped")?;
        rx.recv_timeout(Duration::from_secs(8))
            .map_err(|_| "Audio device unavailable")?
    }
}

#[derive(Default)]
struct Session {
    sink: Option<Sink>,
    stream: Option<OutputStream>,
    path: Option<PathBuf>,
}
impl Session {
    fn load(&mut self, path: PathBuf, levels: &Arc<Levels>) -> Result<()> {
        self.sink = None;
        self.path = None;
        let source = Decoder::try_from(File::open(&path)?)?;
        let release = 1.0 / (0.08 * source.sample_rate() as f32);
        if self.stream.is_none() {
            self.stream = Some(OutputStreamBuilder::open_default_stream()?)
        }
        let stream = self.stream.as_ref().ok_or("No audio output")?;
        let sink = Sink::connect_new(stream.mixer());
        sink.pause();
        sink.append(Stereo {
            source,
            levels: levels.clone(),
            right: None,
            limit: 1.0,
            release,
        });
        self.sink = Some(sink);
        self.path = Some(path);
        Ok(())
    }

    fn apply(&mut self, action: Action, levels: &Arc<Levels>) -> Result<Status> {
        match action {
            Action::Load(path) => self.load(path, levels)?,
            Action::Toggle | Action::Seek(_) => {
                if self.sink.as_ref().is_none_or(Sink::empty) {
                    self.load(self.path.clone().ok_or("Select a playable track")?, levels)?;
                }
                let sink = self.sink.as_ref().ok_or("No track")?;
                if let Action::Seek(seconds) = action {
                    sink.try_seek(Duration::try_from_secs_f64(seconds)?)?;
                } else if sink.is_paused() {
                    sink.play()
                } else {
                    sink.pause()
                }
            }
            Action::Status => {}
        }
        Ok(match self.sink.as_ref() {
            Some(sink) if !sink.empty() => Status {
                playing: !sink.is_paused(),
                position: sink.get_pos().as_secs_f64(),
            },
            _ => Status::default(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn balance_gain_and_limiter() {
        let levels = Levels::default();
        let frame = |v, b, p| {
            levels.set(v, b, p);
            let mut limit = 1.0;
            levels.frame(0.5, -0.25, &mut limit, 0.001)
        };
        assert_eq!(frame(500, false, 0), (0.5, -0.25));
        assert_eq!(frame(100, false, -100), (0.5, 0.0));
        assert_eq!(frame(100, false, 100), (0.0, -0.25));
        assert_eq!(frame(0, true, 0), (0.0, 0.0));
        assert_eq!(frame(500, true, 0), (1.0, -0.5));
        levels.set(600, true, 0);
        let mut limit = 1.0;
        assert_eq!(levels.frame(0.1, 0.1, &mut limit, 0.001), (0.5, 0.5));
    }
}
