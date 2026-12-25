use crate::audio::Player;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
#[derive(Default)]
pub struct Controls {
    steps: [AtomicU64; 16],
    settings: AtomicU64,
    softness: AtomicU64,
}
#[tauri::command]
pub fn timegrid(
    player: tauri::State<Player>,
    steps: [[u16; 4]; 16],
    settings: [u16; 4],
    softness: Option<u16>,
) {
    player
        .levels
        .8
        .softness
        .store(softness.unwrap_or(8).clamp(1, 40) as u64, Relaxed);
    player.levels.8.set(steps, settings);
}
impl Controls {
    fn set(&self, steps: [[u16; 4]; 16], settings: [u16; 4]) {
        let pack = |v: [u16; 4]| {
            v.into_iter()
                .rev()
                .fold(0u64, |acc, x| (acc << 16) | u64::from(x))
        };
        for (slot, step) in self.steps.iter().zip(steps) {
            slot.store(pack(step), Relaxed)
        }
        self.settings.store(pack(settings), Relaxed);
    }
}
fn unpack(x: u64) -> [f32; 4] {
    std::array::from_fn(|i| f32::from((x >> (16 * i)) as u16))
}
pub struct Grid {
    history: Vec<[f32; 2]>,
    pos: usize,
    valid: usize,
    rate: f32,
    bpm: f64,
    offset: f64,
    beats: f64,
    target: f32,
    mix: f32,
    clock: u8,
    last_delay: f32,
    last_volume: f32,
    slope: f32,
    tail_delay: f32,
    tail_gain: f32,
    tail_slope: f32,
    fade_step: f32,
    fade: f32,
}
impl Grid {
    pub fn new(rate: u32) -> Self {
        Self {
            history: vec![[0.; 2]; rate.min(96000) as usize * 8 + 4],
            pos: 0,
            valid: 0,
            rate: rate as f32,
            bpm: 120.,
            offset: 0.,
            beats: 4.,
            target: 0.,
            mix: 0.,
            clock: 0,
            last_delay: 0.,
            last_volume: 1.,
            slope: 0.,
            tail_delay: 0.,
            tail_gain: 1.,
            tail_slope: 0.,
            fade_step: 1.,
            fade: 0.,
        }
    }
    pub fn reset(&mut self) {
        self.valid = 0;
        self.fade = 0.;
        self.last_delay = 0.;
        self.last_volume = 1.;
        self.slope = 0.;
    }
    fn delayed(&self, delay: f32) -> [f32; 2] {
        let n = self.history.len();
        let d = delay.min((n - 2) as f32);
        let i = d as usize;
        if i >= self.valid {
            return self.history[(self.pos + n - 1) % n];
        }
        let index = (self.pos + n - 1 - i) % n;
        let a = self.history[index];
        let b = if i + 1 < self.valid {
            self.history[(index + n - 1) % n]
        } else {
            a
        };
        std::array::from_fn(|c| a[c] + (b[c] - a[c]) * d.fract())
    }
    pub fn process(
        &mut self,
        controls: &Controls,
        input: [f32; 2],
        seconds: f64,
        speed: f32,
    ) -> [f32; 2] {
        let n = self.history.len();
        self.history[self.pos] = input;
        self.pos = (self.pos + 1) % n;
        self.valid = (self.valid + 1).min(n);
        if self.clock == 0 {
            let [tempo, offset, beats, mix] = unpack(controls.settings.load(Relaxed));
            self.bpm = (tempo * 0.1).clamp(30., 300.) as f64;
            self.offset = offset as f64 * 0.001;
            self.beats = beats.clamp(1., 4.) as f64;
            self.target = mix.min(100.) * 0.01;
            self.fade_step = 1000. / (controls.softness.load(Relaxed).max(1) as f32 * self.rate);
        }
        self.clock = (self.clock + 1) & 63;
        if self.mix == 0. && self.target == 0. {
            return input;
        }
        self.mix += (self.target - self.mix).clamp(-300. / self.rate, 300. / self.rate);
        let cycle = self.beats * 60. / self.bpm;
        let p = (((seconds - self.offset) / cycle).rem_euclid(1.) * 16.).min(15.999999);
        let i = p as usize;
        let [a, b, x, y] = unpack(controls.steps[i].load(Relaxed));
        let frac = p.fract() as f32;
        let span = cycle as f32 * self.rate / speed;
        let delay = (a + (b - a) * frac).min(1000.) * 0.001 * span;
        // Wait for real history after a seek instead of reading stale samples.
        let delay = if delay < self.valid.min(n - 2) as f32 {
            delay
        } else {
            0.
        };
        let volume = (x + (y - x) * frac).min(1000.) * 0.001;
        // Continue playing the outgoing head through a short raised-cosine fade.
        if (delay - self.last_delay - self.slope).abs() > 1.5
            || (volume - self.last_volume).abs() > 0.05
        {
            self.fade = 1.;
            self.tail_delay = self.last_delay;
            self.tail_slope = self.slope;
            self.tail_gain = self.last_volume;
        }
        self.last_delay = delay;
        self.last_volume = volume;
        self.slope = if delay > 0. { (b - a) * 0.016 } else { 0. };
        let mut wet = self.delayed(delay).map(|s| s * volume);
        if self.fade > 0. {
            self.tail_delay = (self.tail_delay + self.tail_slope).max(0.);
            let tail = self.delayed(self.tail_delay);
            self.fade = (self.fade - self.fade_step.max(64. / span)).max(0.);
            let t = 0.5 - 0.5 * (self.fade * std::f32::consts::PI).cos();
            wet = std::array::from_fn(|c| wet[c] * (1. - t) + tail[c] * self.tail_gain * t);
        }
        std::array::from_fn(|c| input[c] + self.mix * (wet[c] - input[c]))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn straight_envelope_is_transparent() {
        let controls = Controls::default();
        controls.set([[0, 0, 1000, 1000]; 16], [1200, 0, 1, 100]);
        let mut grid = Grid::new(48000);
        for i in 0..25000 {
            let f = [(i as f32 * 0.1).sin(), -0.1];
            assert_eq!(grid.process(&controls, f, i as f64 / 48000., 1.), f);
        }
    }
    #[test]
    fn jump_keeps_outgoing_head_moving() {
        let c = Controls::default();
        c.softness.store(20, Relaxed);
        c.set([[0, 0, 1000, 1000]; 16], [1200, 0, 4, 100]);
        let mut g = Grid::new(48000);
        for i in 0..6000 {
            g.process(&c, [i as f32; 2], i as f64 / 48000., 1.);
        }
        c.set([[10, 10, 1000, 1000]; 16], [1200, 0, 4, 100]);
        for i in 6000..6005 {
            let s = g.process(&c, [i as f32; 2], i as f64 / 48000., 1.);
            assert!((s[0] - i as f32).abs() < 0.1);
        }
    }
    #[test]
    fn delay_and_gate() {
        let controls = Controls::default();
        let mut grid = Grid::new(1000);
        assert_eq!(grid.process(&controls, [1., 0.], 0., 1.), [1., 0.]);
        controls.set([[500, 500, 1000, 1000]; 16], [1200, 0, 1, 100]);
        for i in 1..=600 {
            let out = grid.process(&controls, [i as f32, 0.], i as f64 / 1000., 1.);
            if i == 600 {
                assert!((out[0] - 350.).abs() < 0.01)
            }
        }
        controls.set([[0; 4]; 16], [1200, 0, 1, 100]);
        for i in 601..700 {
            grid.process(&controls, [1.; 2], i as f64 / 1000., 1.);
        }
        assert_eq!(grid.process(&controls, [1.; 2], 0.7, 1.), [0.; 2]);
        grid.reset();
        assert_eq!(grid.valid, 0);
    }
}
