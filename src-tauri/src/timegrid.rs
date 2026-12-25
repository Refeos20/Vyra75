use crate::audio::Player;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
#[derive(Default)]
pub struct Controls {
    steps: [AtomicU64; 16],
    settings: AtomicU64,
}
#[tauri::command]
pub fn timegrid(player: tauri::State<Player>, steps: [[u16; 4]; 16], settings: [u16; 4]) {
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
    last: usize,
    previous: [f32; 2],
    tail: [f32; 2],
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
            last: 16,
            previous: [0.; 2],
            tail: [0.; 2],
            fade: 0.,
        }
    }
    pub fn reset(&mut self) {
        self.valid = 0;
        self.fade = 0.;
        self.last = 16;
        self.previous = [0.; 2];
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
        let delay = (a + (b - a) * frac).min(1000.) * 0.001 * cycle as f32 * self.rate / speed;
        let volume = (x + (y - x) * frac).min(1000.) * 0.001;
        let shifted = self.delayed(delay);
        if self.last != i {
            // Smooth only discontinuities. A continuous envelope must not
            // freeze the signal at every step boundary.
            let [_, end, _, amp] = unpack(controls.steps[(i + 15) % 16].load(Relaxed));
            self.last = i;
            self.fade = if a != end || x != amp { 1. } else { 0. };
            self.tail = self.previous;
        }
        self.fade = (self.fade - 800. / self.rate).max(0.);
        self.previous = std::array::from_fn(|c| {
            shifted[c] * volume * (1. - self.fade) + self.tail[c] * self.fade
        });
        std::array::from_fn(|c| input[c] + self.mix * (self.previous[c] - input[c]))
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
