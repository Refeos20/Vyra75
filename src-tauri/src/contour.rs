use crate::audio::Player;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

// Pack frequency, gain, Q and filter type into one coherent update per band.
#[derive(Default)]
pub struct Controls([AtomicU64; 7]);
#[tauri::command]
pub fn contour(player: tauri::State<Player>, bands: [[u16; 4]; 7]) -> Vec<f64> {
    for (slot, [freq, gain, q, kind]) in player.levels.7 .0.iter().zip(bands) {
        let packed =
            u64::from(freq) | u64::from(gain) << 16 | u64::from(q) << 32 | u64::from(kind) << 48;
        slot.store(packed, Relaxed)
    }
    let mut filters = [Filter::default(); 7];
    for (f, slot) in filters.iter_mut().zip(&player.levels.7 .0) {
        f.configure(slot.load(Relaxed), 48000.)
    }
    (0..=180)
        .map(|i| {
            let freq = 20. * 1000f64.powf(i as f64 / 180.);
            let w = std::f64::consts::TAU * freq / 48000.;
            let power = |a: f64, b: f64, c: f64| {
                ((a + c) * w.cos() + b).powi(2) + ((a - c) * w.sin()).powi(2)
            };
            filters
                .iter()
                .filter(|f| f.active)
                .map(|f| {
                    let [a, b, c, d, e] = f.coeff;
                    10. * (power(a, b, c).max(1e-20) / power(1., d, e).max(1e-20)).log10()
                })
                .sum()
        })
        .collect()
}
type Pair = [f64; 2];
#[derive(Default, Copy, Clone)]
struct Filter {
    params: u64,
    coeff: [f64; 5],
    z1: Pair,
    z2: Pair,
    active: bool,
}
impl Filter {
    fn configure(&mut self, packed: u64, hz: f64) {
        if packed == self.params {
            return;
        }
        self.params = packed;
        let freq = f64::from(packed as u16).clamp(20., 20000.).min(hz * 0.48);
        let db = (f64::from((packed >> 16) as u16) * 0.1 - 18.).clamp(-18., 18.);
        let q = (f64::from((packed >> 32) as u16) / 100.).clamp(0.15, 16.);
        let kind = packed >> 48;
        self.active = matches!(kind, 1..=6) && (kind >= 4 || db.abs() > 0.001);
        if !self.active {
            self.z1 = [0.; 2];
            self.z2 = [0.; 2];
            return;
        }
        let (s, c) = (std::f64::consts::TAU * freq / hz).sin_cos();
        let a = 10f64.powf(db / 40.);
        let alpha = s / (2. * q);
        let h = 2. * a.sqrt() * alpha;
        let u = a + 1.;
        let v = a - 1.;
        let [b0, b1, b2, a0, a1, a2] = match kind {
            2 => [
                a * (u - v * c + h),
                2. * a * (v - u * c),
                a * (u - v * c - h),
                u + v * c + h,
                -2. * (v + u * c),
                u + v * c - h,
            ],
            3 => [
                a * (u + v * c + h),
                -2. * a * (v + u * c),
                a * (u + v * c - h),
                u - v * c + h,
                2. * (v - u * c),
                u - v * c - h,
            ],
            4 => [
                (1. + c) / 2.,
                -1. - c,
                (1. + c) / 2.,
                1. + alpha,
                -2. * c,
                1. - alpha,
            ],
            5 => [
                (1. - c) / 2.,
                1. - c,
                (1. - c) / 2.,
                1. + alpha,
                -2. * c,
                1. - alpha,
            ],
            6 => [1., -2. * c, 1., 1. + alpha, -2. * c, 1. - alpha],
            _ => [
                1. + alpha * a,
                -2. * c,
                1. - alpha * a,
                1. + alpha / a,
                -2. * c,
                1. - alpha / a,
            ],
        };
        self.coeff = [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
    }
    fn process(&mut self, frame: &mut Pair) {
        let [b0, b1, b2, a1, a2] = self.coeff;
        for (i, s) in frame.iter_mut().enumerate() {
            let y = b0 * *s + self.z1[i];
            self.z1[i] = b1 * *s - a1 * y + self.z2[i];
            self.z2[i] = b2 * *s - a2 * y;
            *s = y;
        }
    }
}
#[derive(Default)]
pub struct Contour {
    filters: [Filter; 7],
    ticks: u8,
    active: bool,
}
impl Contour {
    pub fn process(&mut self, controls: &Controls, hz: u32, input: [f32; 2]) -> [f32; 2] {
        if self.ticks == 0 {
            self.active = false;
            for (f, slot) in self.filters.iter_mut().zip(&controls.0) {
                f.configure(slot.load(Relaxed), hz as f64);
                self.active |= f.active;
            }
        }
        self.ticks = (self.ticks + 1) & 63;
        if !self.active {
            return input;
        }
        let mut frame = input.map(f64::from);
        for f in &mut self.filters {
            if f.active {
                f.process(&mut frame)
            }
        }
        frame.map(|s| s as f32)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn response() {
        let controls = Controls::default();
        let mut eq = Contour::default();
        assert_eq!(eq.process(&controls, 48000, [1., 0.]), [1., 0.]);
        for kind in 1..=6u64 {
            controls.0[0].store(1000 | (240 << 16) | (100 << 32) | (kind << 48), Relaxed);
            let mut peak = 0f32;
            for i in 0..4800 {
                let [l, r] = eq.process(
                    &controls,
                    48000,
                    [(i as f32 * std::f32::consts::TAU / 48.).sin(), 0.],
                );
                assert!(l.is_finite());
                assert_eq!(r, 0.);
                if i > 2400 {
                    peak = peak.max(l.abs())
                }
            }
            if kind == 1 {
                assert!((peak - 2.).abs() < 0.02)
            }
            if kind == 6 {
                assert!(peak < 0.001)
            }
        }
    }
}
