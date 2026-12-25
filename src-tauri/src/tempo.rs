use crate::library::Library;
use rodio::{Decoder, Source};
use std::fs::File;
use tauri::State;

// A compact 200 Hz onset envelope keeps analysis independent of channel count.
fn estimate(env: &[f32]) -> Option<(f32, f32)> {
    if env.len() < 800 {
        return None;
    }
    let mut best = 0.;
    let mut lag = 0;
    let score = |n: usize| {
        let (mut xy, mut xx, mut yy) = (0., 0., 0.);
        for (&a, &b) in env.iter().zip(&env[n..]) {
            xy += a * b;
            xx += a * a;
            yy += b * b
        }
        xy / (xx * yy).sqrt().max(1e-10)
    };
    for n in 55..=200 {
        let s = score(n) + 0.4 * score(2 * n) + 0.2 * score(3 * n);
        if s > best + 0.001 {
            best = s;
            lag = n
        }
    }
    if best < 0.13 {
        return None;
    }
    // Refine the period over several beats, so integer rounding does not accumulate.
    let mut period = lag as f32;
    for multiple in [2, 4, 8, 16] {
        let center = (period * multiple as f32).round() as usize;
        if center + 5 >= env.len() / 2 {
            break;
        }
        let peak = (center - 3..=center + 3).max_by(|a, b| score(*a).total_cmp(&score(*b)))?;
        if score(peak) > 0.1 {
            period = peak as f32 / multiple as f32
        }
    }
    let mut bins = vec![0.; period.round() as usize];
    for (i, &sample) in env.iter().enumerate() {
        let bin = ((i as f32 % period).round() as usize) % bins.len();
        bins[bin] += sample;
    }
    let phase = (0..bins.len()).max_by(|&a, &b| bins[a].total_cmp(&bins[b]))?;
    Some((12000. / period, phase as f32 / 200.))
}
use std::sync::atomic::{AtomicU64, Ordering};
#[derive(Default)]
pub struct Grid(AtomicU64);
impl Grid {
    pub fn beat(&self, seconds: f64) -> Option<f64> {
        let bits = self.0.load(Ordering::Relaxed);
        let bpm = f32::from_bits((bits >> 32) as u32);
        let origin = f32::from_bits(bits as u32);
        (bpm > 0.).then_some((seconds - f64::from(origin)) * f64::from(bpm) / 60.)
    }
    pub fn set(&self, bpm: f32, offset: f32) {
        let tempo = if bpm > 0. { bpm.clamp(30., 300.) } else { 0. };
        self.0.store(
            (u64::from(tempo.to_bits()) << 32) | u64::from(offset.clamp(0., 2.).to_bits()),
            Ordering::Relaxed,
        );
    }
}
#[derive(Default)]
pub struct Click {
    last: Option<i64>,
    remaining: u32,
}
impl Click {
    pub fn sample(&mut self, grid: &Grid, seconds: f64, hz: u32) -> f32 {
        let bits = grid.0.load(Ordering::Relaxed);
        let bpm = f32::from_bits((bits >> 32) as u32);
        if bpm == 0. {
            self.last = None;
            self.remaining = 0;
            return 0.;
        }
        let origin = f32::from_bits(bits as u32);
        let beat = (seconds - f64::from(origin)) * f64::from(bpm) / 60.;
        let index = beat.floor() as i64;
        let length = hz / 40;
        if self
            .last
            .replace(index)
            .map_or(beat.rem_euclid(1.) < 0.003, |last| last != index)
        {
            self.remaining = length
        }
        if self.remaining == 0 {
            return 0.;
        }
        self.remaining -= 1;
        let time = (length - self.remaining) as f32 / hz as f32;
        let env = self.remaining as f32 / length as f32;
        0.22 * env * env * (std::f32::consts::TAU * 1400. * time).sin()
    }
}
type Detection = (Option<(f32, f32)>, Option<String>);
#[tauri::command]
pub async fn analyze_bpm(
    library: State<'_, Library>,
    id: i64,
    alternate: bool,
) -> Result<Detection, String> {
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    let token = GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let path = library.audio(id);
    tauri::async_runtime::spawn_blocking(move || {
        let mut decoder =
            Decoder::try_from(File::open(path).map_err(crate::message)?).map_err(crate::message)?;
        let mut start = 0.;
        if alternate {
            let duration = decoder.total_duration().unwrap_or_default().as_secs_f32();
            if duration > 30. {
                let skip = (duration * 0.4).floor();
                if decoder
                    .try_seek(std::time::Duration::from_secs_f32(skip))
                    .is_ok()
                {
                    start = skip
                }
            }
        }
        let rate = decoder.sample_rate();
        let channels = decoder.channels();
        let mut key = crate::key::Key::new(rate);
        let mut envelope = Vec::with_capacity(12000);
        let (mut bass, mut level, mut prev, mut ticks) = (0f32, 0f32, 0f32, 0u32);
        let alpha = (700. / rate as f32).min(1.);
        while envelope.len() < 12000 {
            let Some(first) = decoder.next() else { break };
            let mut sum = first;
            for _ in 1..channels {
                sum += decoder.next().unwrap_or_default()
            }
            let x = sum / channels as f32;
            key.push(x);
            bass += alpha * (x - bass);
            level += bass.abs() + (x - bass).abs() * 0.45;
            ticks += 200;
            if ticks >= rate {
                ticks -= rate;
                if GENERATION.load(Ordering::Relaxed) != token {
                    return Err("Track changed".into());
                }
                let strength = level.sqrt();
                envelope.push((strength - prev).max(0.));
                prev = strength;
                level = 0.;
            }
        }
        let mean = envelope.iter().sum::<f32>() / envelope.len().max(1) as f32;
        for v in &mut envelope {
            *v = (*v - mean * 1.5).max(0.);
        }
        let tempo =
            estimate(&envelope).map(|(bpm, phase)| (bpm, (start + phase).rem_euclid(60. / bpm)));
        Ok::<_, String>((tempo, key.result()))
    })
    .await
    .map_err(crate::message)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn follows_media_clock() {
        let mut click = Click::default();
        let grid = Grid::default();
        assert_eq!(click.sample(&grid, 0., 8000), 0.);
        grid.set(120., 0.125);
        let beats = (0..8000)
            .filter(|i| {
                let v = click.sample(&grid, *i as f64 / 4000., 8000);
                v != 0. && click.remaining == 199
            })
            .collect::<Vec<_>>();
        assert_eq!(beats, vec![500, 2500, 4500, 6500]);
        grid.set(0., 0.);
        assert_eq!(click.sample(&grid, 2., 8000), 0.);
    }
    #[test]
    fn pulse_and_silence() {
        let mut samples = vec![0.; 8000];
        assert_eq!(estimate(&samples), None);
        for i in (27..8000).step_by(100) {
            samples[i] = 1.
        }
        assert_eq!(estimate(&samples), Some((120., 0.135)));
    }
}
