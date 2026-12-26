use crate::{
    library::{Library, Result},
    queue::{Control, Queue, Repeat},
    rate::{Clock, Frames, Rate},
};
use rodio::{Decoder, OutputStream, OutputStreamBuilder, Sink, Source};
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::{
    fs::File,
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc, Arc,
    },
    time::Duration,
};

#[derive(Default)]
pub struct Levels(
    AtomicU32,
    std::sync::atomic::AtomicBool,
    [AtomicU32; 2],
    pub crate::dsp::Controls,
    pub crate::spectrum::Spectrum,
    pub std::sync::atomic::AtomicBool,
    AtomicU32,
    pub crate::contour::Controls,
    pub crate::timegrid::Controls,
    pub crate::custom::Kit,
    pub Arc<crate::duck::Levels>,
);
impl Levels {
    pub fn meter(&self, enabled: bool) -> [f32; 2] {
        self.1.store(enabled, Ordering::Relaxed);
        std::array::from_fn(|i| f32::from_bits(self.2[i].swap(0, Ordering::Relaxed)))
    }
    fn record(&self, left: f32, right: f32) {
        if self.1.load(Ordering::Relaxed) {
            for (slot, value) in self.2.iter().zip([left, right]) {
                let bits = value.abs().to_bits();
                if bits > slot.load(Ordering::Relaxed) {
                    slot.fetch_max(bits, Ordering::Relaxed);
                }
            }
        }
    }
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

// Measure short-window energy so isolated peaks and a sustained loud
// passage produce different readings even when both hit the limiter.
#[derive(Default)]
struct Envelope {
    squares: [f32; 2],
    frames: u16,
}
impl Envelope {
    fn push(&mut self, levels: &Levels, l: f32, r: f32) {
        if !levels.1.load(Ordering::Relaxed) {
            return;
        }
        self.squares[0] += l * l;
        self.squares[1] += r * r;
        self.frames += 1;
        if self.frames == 256 {
            levels.record(
                (self.squares[0] / 256.0).sqrt(),
                (self.squares[1] / 256.0).sqrt(),
            );
            *self = Self::default()
        }
    }
}

// The click bypasses track level, pan and effects. Reserve only the
// instantaneous headroom necessary for it, with shared stereo attenuation.
fn add_click(l: f32, r: f32, click: f32) -> (f32, f32) {
    if click == 0. {
        return (l, r);
    }
    let factor = (1. - click.abs()) / l.abs().max(r.abs()).max(1. - click.abs());
    (l * factor + click, r * factor + click)
}
struct Stereo<S> {
    gain: f32,
    stream_mix: Arc<Levels>,
    contour: crate::contour::Contour,
    timegrid: crate::timegrid::Grid,
    grid: Arc<crate::tempo::Grid>,
    click: crate::tempo::Click,
    voice: crate::custom::Voice,
    rack: crate::dsp::Rack,
    envelope: Envelope,
    source: Frames<S>,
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
        let pair = self.source.next_pair()?;
        let warped = self.timegrid.process(
            &self.levels.8,
            pair,
            self.source.clock.seconds(),
            self.source.speed(),
        );
        let tone = self
            .contour
            .process(&self.levels.7, self.sample_rate(), warped);
        let [left, right] = self.rack.process(&self.levels.3, tone);
        let hz = self.sample_rate();
        let click = self
            .click
            .sample(&self.grid, self.source.clock.seconds(), hz)
            * self.levels.6.load(Ordering::Relaxed) as f32
            / 50.;
        let (l, r) = self
            .stream_mix
            .frame(left, right, &mut self.limit, self.release);
        let sample = self
            .voice
            .sample(&self.levels.9, &self.grid, self.source.clock.seconds(), hz);
        let (l, r) = add_click(l, r, (click + sample).clamp(-0.999, 0.999));
        let target = self.levels.10.gain();
        self.gain +=
            (target - self.gain) * self.release * if target < self.gain { 3. } else { 0.65 };
        let (l, r) = (l * self.gain, r * self.gain);
        self.envelope.push(&self.levels, l, r);
        if self.levels.5.load(Ordering::Relaxed) {
            self.levels.4.push((l + r) * 0.5, self.sample_rate())
        }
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
        self.source.input.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.source.input.total_duration()
    }
    fn try_seek(&mut self, pos: Duration) -> std::result::Result<(), rodio::source::SeekError> {
        self.source.seek(pos)?;
        self.rack.reset();
        self.contour = Default::default();
        self.timegrid.reset();
        self.click = Default::default();
        self.voice = Default::default();
        self.envelope = Envelope::default();
        self.right = None;
        self.limit = 1.0;
        Ok(())
    }
}

#[derive(Serialize, Default)]
pub struct Status {
    pending: Vec<i64>,
    id: Option<i64>,
    mode: Repeat,
    failure: Option<String>,
    playing: bool,
    position: f64,
}

pub enum Action {
    Mix(Option<i64>, u16, bool, i16),
    RefreshMix(i64, Option<[i16; 2]>),
    Audition(Library, Option<i64>, Vec<crate::arrange::Region>, u64, u64),
    Control(Library, Control),
    Load(Library, i64, Vec<i64>),
    Repeat(Repeat),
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
            loop {
                controls
                    .10
                    .playing
                    .store(session.running, Ordering::Relaxed);
                // Keep advancing while the WebView is minimized. Idle players sleep.
                let command = if session.running {
                    match rx.recv_timeout(session.wake_after()) {
                        Ok(command) => Some(command),
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                } else {
                    match rx.recv() {
                        Ok(command) => Some(command),
                        Err(_) => break,
                    }
                };
                if let Err(e) = session.tick(&controls) {
                    session.failure = Some(e.to_string());
                    session.running = false;
                    session.finish_fade();
                    session.queue.set(Repeat::Off);
                }
                if let Some((action, reply)) = command {
                    let _ = reply.send(session.apply(action, &controls).map_err(|e| e.to_string()));
                }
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
    preview: Option<Sink>,
    grid: Arc<crate::tempo::Grid>,
    grid_id: Option<i64>,
    rate: Arc<Rate>,
    clock: Clock,
    listen: Option<crate::stats::Listen>,
    tail: Option<crate::stats::Listen>,
    crossfade: bool,
    overlap: f32,
    stream_mix: Arc<Levels>,
    custom_mix: bool,
    fading: Option<(Sink, f32)>,
    duration: f32,
    sink: Option<Sink>,
    stream: Option<OutputStream>,
    mixer: Option<rodio::mixer::Mixer>,
    library: Option<Library>,
    queue: Queue,
    running: bool,
    failure: Option<String>,
}
fn overlap_seconds(duration: f32, seconds: f32) -> f32 {
    (if seconds > 0. {
        seconds.clamp(0.1, 10.)
    } else {
        1.
    })
    .min(duration * 0.4)
}
fn fade_levels(elapsed: f32, length: f32) -> (f32, f32) {
    let incoming = (elapsed / length.max(0.001)).clamp(0.0, 1.0);
    (1.0 - incoming, incoming)
}
impl Session {
    fn finish_fade(&mut self) {
        self.tail = None;
        if let Some((old, _)) = self.fading.take() {
            old.stop();
        }
        if let Some(s) = &self.sink {
            s.set_volume(1.0)
        }
    }
    // The audio device drives playback. Wake frequently only at transitions.
    fn wake_after(&self) -> Duration {
        if self.fading.is_some() {
            return Duration::from_millis(20);
        }
        if self.duration <= 0.0 {
            return Duration::from_millis(75);
        }
        let position = self.clock.seconds() as f32;
        let speed = self.rate.factor();
        let lead = if self.crossfade && self.queue.next(false).is_some() {
            overlap_seconds(self.duration / self.rate.factor(), self.overlap)
        } else {
            0.0
        };
        Duration::from_secs_f32(((self.duration - position) / speed - lead).clamp(0.015, 0.75))
    }
    fn tick(&mut self, levels: &Arc<Levels>) -> Result<()> {
        if let Some(lib) = &self.library {
            for listen in [&mut self.listen, &mut self.tail].into_iter().flatten() {
                if let Err(e) = listen.update(lib) {
                    self.failure = Some(e.to_string())
                }
            }
        }
        if !self.running {
            return Ok(());
        }
        let Some(s) = self.sink.as_ref() else {
            return Ok(());
        };
        let ended = s.empty();
        let pos = self.clock.seconds() as f32;
        if let Some((old, length)) = &self.fading {
            let (outgoing, incoming) = fade_levels(pos, *length);
            old.set_volume(outgoing);
            s.set_volume(incoming);
            if old.empty() || ended || incoming >= 1.0 {
                self.finish_fade()
            }
        }
        let remaining = self.duration - pos;
        let overlap = !ended
            && self.crossfade
            && self.fading.is_none()
            && self.duration > 0.0
            && remaining > 0.0
            && remaining / self.rate.factor()
                <= overlap_seconds(self.duration / self.rate.factor(), self.overlap)
            && self.queue.next(false).is_some();
        if ended || overlap {
            self.running = false;
            if let Some(id) = self.advance(false)? {
                if overlap {
                    self.tail = self.listen.take();
                    self.fading = self.sink.take().map(|old| (old, remaining));
                }
                self.load(id, levels, true)?;
            } else {
                self.sink = None;
                self.mixer = None;
                self.stream = None;
            }
        }
        Ok(())
    }

    fn advance(&mut self, skip: bool) -> Result<Option<i64>> {
        if self.queue.ranked() {
            let db = self.library.as_ref().ok_or("Missing library")?.db()?;
            let mut stmt = db.prepare("SELECT track,n FROM listens")?;
            let counts = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            Ok(self.queue.advance_ranked(&counts))
        } else {
            Ok(self.queue.advance(skip))
        }
    }
    fn control(&mut self, cmd: Control, levels: &Arc<Levels>) -> Result<()> {
        match cmd {
            Control::Beat {
                id,
                bpm,
                offset,
                volume,
                custom,
                pulse,
                tuning,
            } => {
                if self.grid_id == Some(id) {
                    levels.6.store(volume.min(100) as u32, Ordering::Relaxed);
                    levels.9.set(custom, pulse, tuning);
                    self.grid.set(bpm, offset)
                }
            }
            Control::Pitch { semitones } => self.rate.pitch(semitones),
            Control::Speed { tenths } => self.rate.set(tenths),
            Control::Settings {
                direction,
                crossfade,
                overlap,
            } => {
                self.overlap = overlap;
                self.queue.direction(direction);
                self.crossfade = crossfade;
                if !crossfade {
                    self.finish_fade()
                }
            }
            Control::Order { tracks } => self.queue.reorder(tracks),
            Control::Enqueue { id } => self.queue.pending.push_back(id),
            Control::Remove { index } => {
                self.queue.pending.remove(index);
            }
            Control::Clear => self.queue.pending.clear(),
            Control::Previous => {
                if let Some(id) = self.queue.previous() {
                    self.finish_fade();
                    self.load(id, levels, true)?;
                }
            }
            Control::Next => {
                if let Some(id) = self.advance(true)? {
                    self.finish_fade();
                    self.load(id, levels, true)?;
                }
            }
            Control::Forget { id } => {
                self.finish_fade();
                if self.queue.current == Some(id) {
                    if let Some(s) = self.sink.take() {
                        s.stop()
                    }
                    self.running = false;
                }
                self.queue.forget(id)
            }
        }
        Ok(())
    }

    fn apply_mix(&mut self, levels: &Levels, mix: Option<[i16; 2]>) {
        self.custom_mix = mix.is_some();
        if let Some([volume, pan]) = mix {
            self.stream_mix.set(volume as u16, volume > 100, pan)
        } else {
            self.stream_mix
                .0
                .store(levels.0.load(Ordering::Relaxed), Ordering::Relaxed)
        }
    }
    fn load(&mut self, id: i64, levels: &Arc<Levels>, autoplay: bool) -> Result<()> {
        self.sink = None;
        self.running = false;
        let path = self
            .library
            .as_ref()
            .ok_or("Select a playable track")?
            .audio(id);
        let regions =
            crate::arrange::read(&self.library.as_ref().ok_or("Missing library")?.db()?, id)?;
        let source =
            crate::arrange::Arrangement::new(Decoder::try_from(File::open(&path)?)?, &regions)?;
        self.duration = source.total_duration().unwrap_or_default().as_secs_f32();
        let release = 1.0 / (0.08 * source.sample_rate() as f32);
        if self.mixer.is_none() {
            let stream = OutputStreamBuilder::open_default_stream()?;
            self.mixer = Some(stream.mixer().clone());
            self.stream = Some(stream);
        }
        let sink = Sink::connect_new(self.mixer.as_ref().ok_or("No audio output")?);
        sink.pause();
        if self.fading.is_some() {
            sink.set_volume(0.0);
        }
        let source = Frames::new(source, self.rate.clone());
        self.clock = source.clock.clone();
        self.listen = Some(crate::stats::Listen::new(
            id,
            self.clock.clone(),
            source
                .input
                .total_duration()
                .unwrap_or_default()
                .as_secs_f64(),
        ));
        if self.grid_id != Some(id) {
            self.grid.set(0., 0.);
            self.grid = Arc::default();
            self.grid_id = Some(id);
        }
        let mix = self
            .library
            .as_ref()
            .ok_or("Missing library")?
            .db()?
            .query_row(
                "SELECT song_volume,song_pan FROM tracks WHERE id=? AND song_volume IS NOT NULL",
                [id],
                |row| Ok([row.get(0)?, row.get(1)?]),
            )
            .optional()?;
        self.stream_mix = Arc::default();
        self.apply_mix(levels, mix);
        sink.append(Stereo {
            gain: levels.10.gain(),
            stream_mix: self.stream_mix.clone(),
            contour: Default::default(),
            timegrid: crate::timegrid::Grid::new(source.input.sample_rate()),
            grid: self.grid.clone(),
            click: Default::default(),
            voice: Default::default(),
            rack: crate::dsp::Rack::new(source.input.sample_rate()),
            envelope: Envelope::default(),
            source,
            levels: levels.clone(),
            right: None,
            limit: 1.0,
            release,
        });
        if autoplay {
            sink.play();
            self.running = true;
        }
        self.sink = Some(sink);
        Ok(())
    }

    fn apply(&mut self, action: Action, levels: &Arc<Levels>) -> Result<Status> {
        match action {
            Action::Audition(lib, id, regions, start, end) => {
                if let Some(old) = self.preview.take() {
                    old.stop()
                }
                if let Some(id) = id {
                    if self.running {
                        return Err("Pause playback to preview edits.".into());
                    }
                    if start >= end {
                        return Err("Choose a preview range.".into());
                    }
                    let mut source = crate::arrange::Arrangement::new(
                        Decoder::try_from(File::open(lib.audio(id))?)?,
                        &regions,
                    )?;
                    if start > 0 {
                        source.try_seek(Duration::from_millis(start))?
                    }
                    if self.mixer.is_none() {
                        let stream = OutputStreamBuilder::open_default_stream()?;
                        self.mixer = Some(stream.mixer().clone());
                        self.stream = Some(stream)
                    }
                    let sink = Sink::connect_new(self.mixer.as_ref().ok_or("No audio output")?);
                    sink.set_volume(
                        (levels.0.load(Ordering::Relaxed) & 65535).min(100) as f32 / 100.,
                    );
                    sink.append(source.take_duration(Duration::from_millis(end - start)));
                    self.preview = Some(sink);
                } else if self.sink.is_none() {
                    self.mixer = None;
                    self.stream = None
                }
            }
            Action::Control(lib, cmd) => {
                self.library = Some(lib);
                self.control(cmd, levels)?;
            }
            Action::Load(library, id, tracks) => {
                self.finish_fade();
                self.library = Some(library);
                self.failure = None;
                self.queue.select(id, tracks);
                self.load(id, levels, false)?;
            }
            Action::Repeat(mode) => self.queue.set(mode),
            Action::Toggle | Action::Seek(_) => {
                if self.sink.as_ref().is_none_or(Sink::empty) {
                    self.load(
                        self.queue.current.ok_or("Select a playable track")?,
                        levels,
                        false,
                    )?;
                }
                if matches!(action, Action::Seek(_)) {
                    self.finish_fade();
                }
                let sink = self.sink.as_ref().ok_or("No track")?;
                if let Action::Seek(seconds) = action {
                    sink.try_seek(Duration::try_from_secs_f64(seconds)?)?;
                    if let Some(l) = &mut self.listen {
                        l.seek(seconds)
                    }
                } else if sink.is_paused() {
                    if let Some((old, _)) = &self.fading {
                        old.play();
                    }
                    sink.play();
                    self.running = true;
                } else {
                    if let Some((old, _)) = &self.fading {
                        old.pause();
                    }
                    sink.pause();
                    self.running = false;
                }
            }
            Action::Mix(id, v, b, p) => {
                if id == self.queue.current {
                    self.stream_mix.set(v, b, p);
                    if !self.custom_mix || id.is_none() {
                        levels.set(v, b, p)
                    }
                }
            }
            Action::RefreshMix(id, mix) => {
                if self.queue.current == Some(id) {
                    self.apply_mix(levels, mix)
                }
            }
            Action::Status => {}
        }
        Ok(Status {
            pending: self.queue.pending.iter().copied().collect(),
            id: self.queue.current,
            mode: self.queue.mode,
            playing: self.running,
            position: self
                .sink
                .as_ref()
                .filter(|s| !s.empty())
                .map_or(0.0, |_| self.clock.seconds()),
            failure: self.failure.take(),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn queued_transition_overlaps_silent_decoders() -> Result<()> {
        let dir = std::env::temp_dir().join(format!(
            "vyra-fade-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        let library = Library::open(dir.clone())?;
        let wav = crate::library::silent_fixture();
        for id in 1..=3 {
            std::fs::write(library.audio(id), &wav)?;
        }
        let (mixer, mut output) = rodio::mixer::mixer(2, 8000);
        let mut session = Session {
            mixer: Some(mixer),
            crossfade: true,
            ..Default::default()
        };
        let levels = Arc::new(Levels::default());
        session.apply(Action::Load(library, 1, vec![1, 2]), &levels)?;
        session.control(Control::Enqueue { id: 3 }, &levels)?;
        session.apply(Action::Toggle, &levels)?;
        let mut seen = false;
        for _ in 0..25 {
            for _ in 0..640 {
                let _ = output.next();
            }
            session.tick(&levels)?;
            if let Some((old, _)) = &session.fading {
                let new = session.sink.as_ref().unwrap();
                assert!((old.volume() + new.volume() - 1.0).abs() < 0.001);
                if old.volume() > 0.0 && new.volume() > 0.0 {
                    assert_eq!(session.queue.current, Some(3));
                    seen = true;
                    break;
                }
            }
        }
        assert!(seen);
        session.apply(Action::Toggle, &levels)?;
        assert!(session.fading.as_ref().unwrap().0.is_paused());
        session.apply(Action::Toggle, &levels)?;
        for _ in 0..65 {
            for _ in 0..640 {
                let _ = output.next();
            }
            session.tick(&levels)?;
        }
        assert_eq!(session.queue.current, Some(2));
        assert!(!session.running);
        drop(session);
        drop(output);
        std::fs::remove_dir_all(dir)?;
        Ok(())
    }
    #[test]
    fn visual_energy_distinguishes_equal_peaks() {
        let levels = Levels::default();
        levels.meter(true);
        let mut envelope = Envelope::default();
        for i in 0..256 {
            envelope.push(&levels, 1.0, if i == 0 { 1.0 } else { 0.0 });
        }
        assert_eq!(levels.meter(false), [1.0, 0.0625]);
    }
    #[test]
    fn fade_and_meter() {
        assert_eq!(overlap_seconds(180.0, 0.), 1.0);
        assert_eq!(overlap_seconds(1.0, 1.), 0.4);
        assert_eq!(overlap_seconds(180., 7.), 7.);
        assert_eq!(fade_levels(0.0, 1.0), (1.0, 0.0));
        assert_eq!(fade_levels(0.5, 1.0), (0.5, 0.5));
        assert_eq!(fade_levels(1.2, 1.0), (0.0, 1.0));
        let levels = Levels::default();
        levels.meter(true);
        levels.record(-0.75, 0.2);
        levels.record(0.4, 0.5);
        assert_eq!(levels.meter(true), [0.75, 0.5]);
        assert_eq!(levels.meter(false), [0.0, 0.0]);
    }
    #[test]
    fn custom_mix_restores_default() {
        let levels = Arc::new(Levels::default());
        levels.set(60, false, 24);
        let mut s = Session::default();
        s.queue.select(1, vec![1, 2]);
        s.apply_mix(&levels, Some([70, -50]));
        assert_ne!(
            s.stream_mix.0.load(Ordering::Relaxed),
            levels.0.load(Ordering::Relaxed)
        );
        s.apply(Action::Mix(Some(1), 15, false, 0), &levels)
            .unwrap();
        s.apply_mix(&levels, None);
        assert_eq!(s.stream_mix.0.load(Ordering::Relaxed), (124 << 16) | 60);
    }
    #[test]
    fn separate_click() {
        let levels = Levels::default();
        levels.set(0, false, 100);
        let (l, r) = levels.frame(0.7, -0.5, &mut 1., 0.01);
        assert_eq!(add_click(l, r, 0.2), (0.2, 0.2));
        assert_eq!(add_click(0.1, 0., 0.2), (0.3, 0.2));
        assert_eq!(add_click(1., -1., 0.4).0, 1.);
    }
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
