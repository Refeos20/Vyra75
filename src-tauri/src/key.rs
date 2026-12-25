// Integrate pitch-class energy over short windows. Keep only the chroma
// histogram and one downsampled half-second of the track.
pub struct Key {
    step: u32,
    rate: f32,
    sum: f32,
    count: u32,
    samples: Vec<f32>,
    chroma: [f32; 12],
    skip: usize,
}
impl Key {
    pub fn new(hz: u32) -> Self {
        let step = (hz / 4000).max(1);
        Self {
            step,
            rate: hz as f32 / step as f32,
            sum: 0.,
            count: 0,
            samples: Vec::with_capacity(4096),
            chroma: [0.; 12],
            skip: 0,
        }
    }
    pub fn push(&mut self, x: f32) {
        self.sum += x;
        self.count += 1;
        if self.count < self.step {
            return;
        }
        let sample = self.sum / self.step as f32;
        self.sum = 0.;
        self.count = 0;
        if self.skip > 0 {
            self.skip -= 1;
            return;
        }
        self.samples.push(sample);
        if self.samples.len() < (self.rate * 0.5) as usize {
            return;
        }
        self.skip = self.rate as usize;
        let n = self.samples.len() as f32;
        for (i, s) in self.samples.iter_mut().enumerate() {
            *s *= 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / n).cos()
        }
        let mut notes = [0.; 12];
        for midi in 36..84 {
            let hz = 440. * 2f32.powf((midi as f32 - 69.) / 12.);
            let c = 2. * (std::f32::consts::TAU * hz / self.rate).cos();
            let (mut a, mut b) = (0., 0.);
            for x in &self.samples {
                let next = x + c * a - b;
                b = a;
                a = next;
            }
            notes[midi % 12] += (a * a + b * b - c * a * b).max(0.).sqrt();
        }
        let total = notes.iter().sum::<f32>();
        if total > 0.1 {
            for (dest, v) in self.chroma.iter_mut().zip(notes) {
                *dest += v / total
            }
        }
        self.samples.clear();
    }
    pub fn result(&self) -> Option<String> {
        let mean = self.chroma.iter().sum::<f32>() / 12.;
        let mut best = 0.48;
        let mut key = None;
        for (mode, profile) in [
            (
                "major",
                [
                    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
                ],
            ),
            (
                "minor",
                [
                    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
                ],
            ),
        ] {
            let avg = profile.iter().sum::<f32>() / 12.;
            for (root, name) in [
                "C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B",
            ]
            .iter()
            .enumerate()
            {
                let (mut xx, mut xy, mut yy) = (0., 0., 0.);
                for (i, v) in profile.iter().enumerate() {
                    let x = self.chroma[(root + i) % 12] - mean;
                    let y = v - avg;
                    xx += x * x;
                    xy += x * y;
                    yy += y * y;
                }
                let score = xy / (xx * yy).sqrt().max(1e-8);
                if score > best {
                    best = score;
                    key = Some(format!("{name} {mode}"))
                }
            }
        }
        key
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_major_minor_and_silence() {
        for (third, name) in [(329.63, "C major"), (311.13, "C minor")] {
            let mut key = Key::new(8000);
            assert_eq!(key.result(), None);
            for i in 0..8000 {
                let t = std::f32::consts::TAU * i as f32 / 8000.;
                key.push((261.63 * t).sin() + 0.8 * (third * t).sin() + 0.8 * (392. * t).sin());
            }
            assert_eq!(key.result().as_deref(), Some(name));
        }
    }
}
