use rodio::Source;
use std::{
    sync::{
        atomic::{AtomicU32, AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};

pub struct Rate(AtomicU32, AtomicU32);
impl Default for Rate {
    fn default() -> Self {
        Self(AtomicU32::new(10), AtomicU32::new(0))
    }
}
impl Rate {
    pub fn set(&self, tenths: u16) {
        self.0
            .store(u32::from(tenths.clamp(1, 100)), Ordering::Relaxed)
    }
    pub fn pitch(&self, semitones: Option<i16>) {
        let target = semitones.map_or(0., |s| 2f32.powf(f32::from(s.clamp(-12, 12)) / 12.));
        self.1.store(target.to_bits(), Ordering::Relaxed);
    }
    pub fn factor(&self) -> f32 {
        self.0.load(Ordering::Relaxed) as f32 / 10.0
    }
}

// Measure decoded media time independently of the output device's clock.
#[derive(Clone, Default)]
pub struct Clock {
    ticks: Arc<AtomicU64>,
    hz: u32,
}
impl Clock {
    pub fn seconds(&self) -> f64 {
        self.ticks.load(Ordering::Relaxed) as f64 / (10.0 * self.hz.max(1) as f64)
    }
}

type Pair = [f32; 2];
pub struct Frames<S> {
    pub input: S,
    pub clock: Clock,
    rate: Arc<Rate>,
    current: Option<Pair>,
    ahead: Option<Pair>,
    phase: u32,
    pitch: crate::pitch::Pitch,
    ticks: u64,
}

impl<S: Source> Frames<S> {
    pub fn new(input: S, rate: Arc<Rate>) -> Self {
        let clock = Clock {
            hz: input.sample_rate(),
            ..Default::default()
        };
        Self {
            pitch: crate::pitch::Pitch::new(input.sample_rate()),
            input,
            clock,
            rate,
            current: None,
            ahead: None,
            phase: 0,
            ticks: 0,
        }
    }
    fn read(&mut self) -> Option<Pair> {
        let n = self.input.channels();
        let left = self.input.next()?;
        let right = if n == 1 { left } else { self.input.next()? };
        for _ in 2..n {
            self.input.next()?;
        }
        Some([left, right])
    }
    pub fn seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.input.try_seek(pos)?;
        self.pitch.reset();
        self.current = None;
        self.ahead = None;
        self.phase = 0;
        self.ticks = (pos.as_secs_f64() * 10.0 * self.clock.hz as f64).round() as u64;
        self.clock.ticks.store(self.ticks, Ordering::Relaxed);
        Ok(())
    }
    pub fn speed(&self) -> f32 {
        self.rate.factor()
    }
    pub fn next_pair(&mut self) -> Option<Pair> {
        let step = self.rate.0.load(Ordering::Relaxed);
        let pair = if step == 10 && self.phase == 0 {
            // Normal playback takes the original frame without filtering.
            self.current.take().or_else(|| self.read())?
        } else if step < 10 {
            let a = self.current.or_else(|| self.read())?;
            if self.ahead.is_none() {
                self.ahead = self.read();
            }
            let b = self.ahead.unwrap_or(a);
            let f = self.phase as f32 * 0.1;
            self.phase += step;
            self.current = if self.phase >= 10 {
                self.phase -= 10;
                self.ahead.take()
            } else {
                Some(a)
            };
            [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
        } else {
            // Integrate over the source interval rather than discarding every skipped frame.
            let mut sum = [0.0; 2];
            let mut left = step;
            while left > 0 {
                let Some(frame) = self.current.take().or_else(|| self.read()) else {
                    break;
                };
                let weight = left.min(10 - self.phase);
                sum[0] += frame[0] * weight as f32;
                sum[1] += frame[1] * weight as f32;
                left -= weight;
                self.phase += weight;
                if self.phase == 10 {
                    self.phase = 0;
                    self.current = self.ahead.take();
                } else {
                    self.current = Some(frame)
                }
            }
            if left == step {
                return None;
            }
            let total = (step - left) as f32;
            [sum[0] / total, sum[1] / total]
        };
        self.ticks += u64::from(step);
        self.clock.ticks.store(self.ticks, Ordering::Relaxed);
        let target = f32::from_bits(self.rate.1.load(Ordering::Relaxed));
        let ratio = if target == 0. {
            1.
        } else {
            target * 10. / step as f32
        };
        Some(self.pitch.process(pair, ratio))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;
    #[test]
    fn speed_extremes_and_fractional_rates() {
        for (setting, count) in [
            (0, 10000),
            (1, 10000),
            (5, 2000),
            (10, 1000),
            (15, 667),
            (100, 100),
            (101, 100),
        ] {
            let rate = Arc::new(Rate::default());
            rate.set(setting);
            let mut frames = Frames::new(SamplesBuffer::new(2, 1000, vec![0.0; 2000]), rate);
            assert_eq!(std::iter::from_fn(|| frames.next_pair()).count(), count);
        }
    }
    #[test]
    fn independent_pitch_keeps_duration() {
        for (pitch, expected) in [(None, 800), (Some(0), 400), (Some(-12), 200)] {
            let rate = Arc::new(Rate::default());
            rate.set(20);
            rate.pitch(pitch);
            let samples = (0..16000)
                .map(|i| (std::f32::consts::TAU * 400. * i as f32 / 8000.).sin())
                .collect::<Vec<_>>();
            let mut frames = Frames::new(SamplesBuffer::new(1, 8000, samples), rate);
            let output = std::iter::from_fn(|| frames.next_pair()).collect::<Vec<_>>();
            assert_eq!(output.len(), 8000);
            let cycles = output[800..]
                .windows(2)
                .filter(|p| p[0][0] < 0. && p[1][0] >= 0.)
                .count() as i32;
            assert!((cycles - expected * 9 / 10).abs() < 4, "{cycles}");
        }
    }
    #[test]
    fn clock_follows_rate_changes_and_seek() {
        let rate = Arc::new(Rate::default());
        let mut frames = Frames::new(SamplesBuffer::new(2, 1000, vec![0.0; 2000]), rate.clone());
        for _ in 0..100 {
            frames.next_pair().unwrap();
        }
        assert_eq!(frames.clock.seconds(), 0.1);
        rate.set(20);
        for _ in 0..100 {
            frames.next_pair().unwrap();
        }
        assert_eq!(frames.clock.seconds(), 0.3);
        rate.set(1);
        frames.seek(Duration::from_millis(500)).unwrap();
        for _ in 0..100 {
            frames.next_pair().unwrap();
        }
        assert_eq!(frames.clock.seconds(), 0.51);
    }
}
