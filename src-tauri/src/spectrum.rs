use crate::audio::Player;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering::Relaxed};
const N: usize = 2048;
pub struct Spectrum {
    samples: Vec<AtomicU32>,
    cursor: AtomicUsize,
    hz: AtomicU32,
}
impl Default for Spectrum {
    fn default() -> Self {
        Self {
            samples: (0..N).map(|_| AtomicU32::new(0)).collect(),
            cursor: AtomicUsize::new(0),
            hz: AtomicU32::new(0),
        }
    }
}
impl Spectrum {
    pub fn push(&self, x: f32, rate: u32) {
        let i = self.cursor.load(Relaxed);
        self.samples[i % N].store(x.to_bits(), Relaxed);
        if i.is_multiple_of(N) {
            self.hz.store(rate, Relaxed)
        }
        self.cursor.store(i.wrapping_add(1), Relaxed);
    }
    fn read(&self) -> [f32; 42] {
        let mut data = [[0f32; 2]; N];
        let pos = self.cursor.load(Relaxed);
        let hz = self.hz.load(Relaxed).max(1) as f32;
        // Hann-windowed radix-2 FFT, only evaluated when the Ground panel polls.
        for i in 0..N {
            let sample = f32::from_bits(self.samples[(pos + i) % N].load(Relaxed));
            let w = 0.5 - 0.5 * (i as f32 * std::f32::consts::TAU / N as f32).cos();
            data[i.reverse_bits() >> (usize::BITS - N.ilog2())][0] = sample * w;
        }
        for stage in 1..=N.ilog2() {
            let size = 1 << stage;
            for j in 0..size / 2 {
                let (s, c) = (-std::f32::consts::TAU * j as f32 / size as f32).sin_cos();
                for i in (j..N).step_by(size) {
                    let [x, y] = data[i + size / 2];
                    let (u, v) = (c * x - s * y, c * y + s * x);
                    let [a, b] = data[i];
                    data[i] = [a + u, b + v];
                    data[i + size / 2] = [a - u, b - v];
                }
            }
        }
        let end = (16000. * N as f32 / hz).clamp(43., (N / 2) as f32);
        let edge = |i: usize| {
            1 + i
                + ((end - 43.) * ((i as f32 / 42. * 4.).exp() - 1.) / (4f32.exp() - 1.)).floor()
                    as usize
        };
        std::array::from_fn(|i| {
            let peak = data[edge(i)..edge(i + 1).min(N / 2)]
                .iter()
                .map(|[a, b]| a * a + b * b)
                .fold(0f32, f32::max);
            (peak.sqrt() * 4. / N as f32).min(1.)
        })
    }
}
#[tauri::command]
pub fn spectrum(player: tauri::State<Player>, enabled: bool) -> Vec<f32> {
    let levels = &player.levels;
    levels.5.store(enabled, Relaxed);
    if enabled {
        levels.4.read().to_vec()
    } else {
        vec![]
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_bands_follow_frequency() {
        let spectrum = Spectrum::default();
        let peak = |cycles: f32| {
            for i in 0..N {
                spectrum.push(
                    (i as f32 * std::f32::consts::TAU * cycles / N as f32).sin(),
                    48000,
                )
            }
            let bins = spectrum.read();
            assert!(bins.iter().any(|v| *v > 0.95));
            bins.iter().position(|v| *v > 0.95).unwrap()
        };
        assert!(peak(8.) < peak(400.));
    }
}
