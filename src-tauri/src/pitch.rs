// Dual delay heads sweep at the pitch correction ratio. Complementary Hann
// windows crossfade the heads as each wraps, sharing phase across stereo.
pub struct Pitch {
    buf: Vec<[f32; 2]>,
    pos: usize,
    valid: usize,
    phase: f32,
    span: f32,
}
impl Pitch {
    pub fn new(rate: u32) -> Self {
        let span = (rate / 20).clamp(128, 9600);
        Self {
            buf: vec![[0.; 2]; span as usize + 4],
            pos: 0,
            valid: 0,
            phase: 0.,
            span: span as f32,
        }
    }
    pub fn reset(&mut self) {
        self.valid = 0;
        self.phase = 0.;
    }
    pub fn process(&mut self, frame: [f32; 2], ratio: f32) -> [f32; 2] {
        let n = self.buf.len();
        self.buf[self.pos] = frame;
        self.pos = (self.pos + 1) % n;
        self.valid = (self.valid + 1).min(n);
        if (ratio - 1.).abs() < 0.00001 {
            return frame;
        }
        self.phase = (self.phase + (1. - ratio) / self.span).rem_euclid(1.);
        let read = |phase: f32| {
            let delay = phase * self.span;
            let whole = delay as usize;
            if self.valid <= whole + 1 {
                return [0.; 2];
            }
            let index = (self.pos + n - 1 - whole) % n;
            let a = self.buf[index];
            let b = self.buf[(index + n - 1) % n];
            [
                a[0] + (b[0] - a[0]) * delay.fract(),
                a[1] + (b[1] - a[1]) * delay.fract(),
            ]
        };
        let first = read(self.phase);
        let second = read((self.phase + 0.5).fract());
        let mix = 0.5 - 0.5 * (self.phase * std::f32::consts::TAU).cos();
        std::array::from_fn(|c| second[c] + mix * (first[c] - second[c]))
    }
}
