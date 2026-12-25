use crate::{audio::Player, library::Library};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::State;

type Params = [u8; 36];
#[derive(Default)]
pub struct Controls([AtomicU32; 9]);
impl Controls {
    fn set(&self, data: Params) {
        for (slot, chunk) in self.0.iter().zip(data.as_chunks::<4>().0) {
            slot.store(u32::from_le_bytes(*chunk), Ordering::Relaxed);
        }
    }
}
#[tauri::command]
pub fn set_fx(player: State<Player>, data: Vec<u8>) -> Result<(), String> {
    let data = data.try_into().map_err(|_| "Invalid effect settings")?;
    player.levels.3.set(data);
    Ok(())
}

#[tauri::command]
pub async fn presets(
    library: State<'_, Library>,
    name: Option<String>,
    data: Option<Vec<u8>>,
) -> Result<Vec<(String, Vec<u8>)>, String> {
    let db = library.db().map_err(crate::message)?;
    manage_presets(
        &db,
        name,
        data.map(|v| v.try_into().map_err(|_| "Invalid preset size"))
            .transpose()?,
    )
}
fn manage_presets(
    db: &rusqlite::Connection,
    name: Option<String>,
    data: Option<Params>,
) -> Result<Vec<(String, Vec<u8>)>, String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS fx_presets(name TEXT PRIMARY KEY COLLATE NOCASE,data BLOB NOT NULL)").map_err(crate::message)?;
    if let Some(name) = name {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 60 {
            return Err("Enter a preset name (1–60 characters)".into());
        }
        if let Some(data) = data {
            db.execute(
                "INSERT OR REPLACE INTO fx_presets VALUES(?,?)",
                rusqlite::params![name, data.as_slice()],
            )
            .map_err(crate::message)?;
        } else {
            db.execute("DELETE FROM fx_presets WHERE name=?", [name])
                .map_err(crate::message)?;
        }
    }
    let mut stmt = db
        .prepare("SELECT name,data FROM fx_presets ORDER BY name")
        .map_err(crate::message)?;
    let rows = stmt
        .query_map([], |r| {
            let mut data: Vec<u8> = r.get(1)?;
            if data.len() == 24 {
                data.extend_from_slice(&[0, 75, 50, 50, 0, 40, 55, 50, 0, 70, 50, 50])
            }
            Ok((r.get(0)?, data))
        })
        .map_err(crate::message)?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(crate::message)
}

type Frame = [f32; 2];
struct Line {
    buf: Vec<Frame>,
    pos: usize,
    valid: usize,
}
impl Line {
    fn new(n: usize) -> Self {
        Self {
            buf: vec![[0.; 2]; n.max(4)],
            pos: 0,
            valid: 0,
        }
    }
    fn read(&self, delay: f32, ch: usize) -> f32 {
        let len = self.buf.len();
        let d = delay.clamp(1., (len - 2) as f32);
        let i = d as usize;
        if self.valid <= i {
            return 0.;
        }
        let a = (self.pos + len - i) % len;
        let x = self.buf[a][ch];
        x + (self.buf[(a + len - 1) % len][ch] - x) * (d - i as f32)
    }
    fn push(&mut self, frame: Frame) {
        self.buf[self.pos] = frame;
        self.pos = (self.pos + 1) % self.buf.len();
        self.valid = (self.valid + 1).min(self.buf.len());
    }
}
#[derive(Default, Clone, Copy)]
struct Param {
    a: f32,
    b: f32,
    mix: f32,
}
pub struct Rack {
    hz: f32,
    params: [Param; 9],
    ticks: u8,
    active: bool,
    drive: Frame,
    held: Frame,
    hold: u32,
    delay: Line,
    flange: Line,
    chorus: Line,
    lfo: f32,
    fast: f32,
    slow: f32,
    room: [Line; 6],
    damp: [Frame; 6],
    phase: [f32; 2],
    poles: [[f32; 6]; 2],
}
impl Rack {
    pub fn new(rate: u32) -> Self {
        let hz = rate.clamp(1000, 192000) as f32;
        Self {
            hz,
            params: [Param::default(); 9],
            ticks: 0,
            active: false,
            drive: [0.; 2],
            held: [0.; 2],
            hold: 0,
            delay: Line::new(hz as usize + 4),
            chorus: Line::new((hz * 0.06) as usize + 4),
            lfo: 0.,
            fast: 0.,
            slow: 0.,
            flange: Line::new((hz * 0.02) as usize + 4),
            room: [0.0297, 0.0371, 0.0411, 0.0437, 0.0523, 0.0617]
                .map(|t| Line::new((hz * t) as usize + 4)),
            damp: [[0.; 2]; 6],
            phase: [0.; 2],
            poles: [[0.; 6]; 2],
        }
    }
    pub fn reset(&mut self) {
        self.delay.valid = 0;
        self.chorus.valid = 0;
        self.fast = 0.;
        self.slow = 0.;
        self.flange.valid = 0;
        self.hold = 0;
        for line in &mut self.room {
            line.valid = 0
        }
        self.drive = [0.; 2];
        self.damp = [[0.; 2]; 6];
        self.poles = [[0.; 6]; 2]
    }
    fn update(&mut self, controls: &Controls) {
        self.active = false;
        for (i, p) in self.params.iter_mut().enumerate() {
            let [enabled, x, y, mix] = controls.0[i].load(Ordering::Relaxed).to_le_bytes();
            let unit = |v: u8| v.min(100) as f32 * 0.01;
            let target = if enabled != 0 { unit(mix) } else { 0. };
            let smooth = if p.mix == 0. { 1. } else { 0.12 };
            p.a += (unit(x) - p.a) * smooth;
            p.b += (unit(y) - p.b) * smooth;
            p.mix += (target - p.mix) * 0.25;
            if p.mix > 0. && p.mix < 0.0001 {
                p.mix = 0.;
                match i {
                    0 => self.drive = [0.; 2],
                    1 => self.hold = 0,
                    2 => self.delay.valid = 0,
                    3 => {
                        for line in &mut self.room {
                            line.valid = 0
                        }
                        self.damp = [[0.; 2]; 6]
                    }
                    4 => self.flange.valid = 0,
                    5 => self.poles = [[0.; 6]; 2],
                    6 => {}
                    7 => self.chorus.valid = 0,
                    8 => {
                        self.fast = 0.;
                        self.slow = 0.;
                    }
                    _ => unreachable!(),
                }
            }
            self.active |= p.mix > 0.;
        }
    }
    pub fn process(&mut self, controls: &Controls, mut f: Frame) -> Frame {
        if self.ticks == 0 {
            self.update(controls)
        }
        self.ticks = (self.ticks + 1) & 31;
        if !self.active {
            return f;
        }
        for (i, p) in self.params.iter().enumerate() {
            if p.mix == 0. {
                continue;
            }
            let mut wet = [0.; 2];
            match i {
                0 => {
                    for c in 0..2 {
                        let clipped = (f[c] * (1. + p.a * 35.)).tanh();
                        self.drive[c] += (clipped - self.drive[c]) * (0.025 + 0.975 * p.b * p.b);
                        wet[c] = self.drive[c] * 0.75
                    }
                }
                1 => {
                    if self.hold == 0 {
                        let scale = 2f32.powi(15 - (p.a * 13.).round() as i32);
                        self.held = f.map(|s| (s * scale).round() / scale);
                        self.hold = (self.hz * 0.002 * p.b * p.b) as u32;
                    } else {
                        self.hold -= 1
                    }
                    wet = self.held
                }
                2 => {
                    let samples = self.hz * (0.04 + 0.91 * p.a);
                    for (c, sample) in wet.iter_mut().enumerate() {
                        *sample = self.delay.read(samples, c)
                    }
                    self.delay
                        .push(std::array::from_fn(|c| f[c] + wet[1 - c] * p.b * 0.89));
                }
                3 => {
                    for (k, line) in self.room.iter_mut().enumerate() {
                        let mut feed = [0.; 2];
                        for c in 0..2 {
                            let tap = line
                                .read((line.buf.len() - 3) as f32 - c as f32 * 0.0006 * self.hz, c);
                            self.damp[k][c] += (tap - self.damp[k][c]) * (0.93 - 0.87 * p.b);
                            feed[c] = f[c] + self.damp[k][c] * (0.39 + 0.56 * p.a);
                            wet[c] += tap * 0.22;
                        }
                        line.push(feed);
                    }
                }
                4 | 5 => {
                    let phase = &mut self.phase[i - 4];
                    *phase = (*phase + (0.04 + 5.96 * p.a * p.a) / self.hz).fract();
                    for c in 0..2 {
                        let lfo =
                            0.5 + 0.5 * ((*phase + c as f32 * 0.12) * std::f32::consts::TAU).sin();
                        if i == 4 {
                            wet[c] = self.flange.read(self.hz * (0.0006 + p.b * 0.008 * lfo), c);
                        } else {
                            let coeff = 0.96 - p.b * (0.08 + 0.78 * lfo);
                            let mut s = f[c];
                            for state in &mut self.poles[c] {
                                let out = *state - coeff * s;
                                *state = s + coeff * out;
                                s = out;
                            }
                            wet[c] = s;
                        }
                    }
                    if i == 4 {
                        self.flange
                            .push(std::array::from_fn(|c| f[c] + wet[c] * 0.45))
                    }
                }
                6 => {
                    let mid = (f[0] + f[1]) * 0.5;
                    let side = (f[0] - f[1]) * p.a;
                    let pan = p.b * 2. - 1.;
                    wet = [
                        (mid + side) * (1. - pan.max(0.)),
                        (mid - side) * (1. + pan.min(0.)),
                    ];
                }
                7 => {
                    self.lfo = (self.lfo + (0.08 + p.a * 2.2) / self.hz).fract();
                    for (c, out) in wet.iter_mut().enumerate() {
                        let angle = (self.lfo + 0.25 * c as f32) * std::f32::consts::TAU;
                        let d1 = 0.018 + 0.009 * p.b * angle.sin();
                        let d2 = 0.031 + 0.011 * p.b * (angle + 2.3).sin();
                        *out = 0.5
                            * (self.chorus.read(d1 * self.hz, c)
                                + self.chorus.read(d2 * self.hz, c));
                    }
                    self.chorus.push(f);
                }
                8 => {
                    let level = f[0].abs().max(f[1].abs());
                    self.fast += (level - self.fast) * (650. / self.hz).min(1.);
                    self.slow += (level - self.slow) * (18. / self.hz);
                    let attack = ((self.fast - self.slow) / (self.fast + 0.00001)).clamp(0., 1.);
                    let gain = 2. * (p.a * attack + p.b * (1. - attack));
                    wet = f.map(|x| x * gain);
                }
                _ => unreachable!(),
            }
            for c in 0..2 {
                f[c] += (wet[c] - f[c]) * p.mix
            }
        }
        f
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preset_round_trip() -> Result<(), String> {
        let db = rusqlite::Connection::open_in_memory().map_err(crate::message)?;
        let name = Some("Orbit".to_owned());
        db.execute_batch("CREATE TABLE fx_presets(name TEXT PRIMARY KEY COLLATE NOCASE,data BLOB NOT NULL);INSERT INTO fx_presets VALUES('Orbit',zeroblob(24));").map_err(crate::message)?;
        assert_eq!(manage_presets(&db, None, None)?[0].1.len(), 36);
        let mut data = [0; 36];
        data[..8].copy_from_slice(&[1, 30, 50, 45, 1, 55, 60, 15]);
        manage_presets(&db, name.clone(), Some(data))?;
        assert_eq!(
            manage_presets(&db, None, None)?,
            vec![("Orbit".to_owned(), data.to_vec())]
        );
        data[2] = 80;
        assert_eq!(
            manage_presets(&db, name.clone(), Some(data))?,
            vec![("Orbit".to_owned(), data.to_vec())]
        );
        assert!(manage_presets(&db, name, None)?.is_empty());
        Ok(())
    }
    #[test]
    fn bypass_and_stack() {
        let controls = Controls::default();
        let mut rack = Rack::new(8000);
        assert_eq!(rack.process(&controls, [0.25, -0.5]), [0.25, -0.5]);
        for i in 0..=9 {
            let mut params = [0; 36];
            for j in 0..9 {
                if i == 9 || i == j {
                    params[j * 4..j * 4 + 4].copy_from_slice(&[1, 45, 75, 60])
                }
            }
            controls.set(params);
            let mut effect = Rack::new(8000);
            let mut changed = false;
            for n in 0..12000 {
                let dry = if n % 700 == 0 { [0.5, -0.25] } else { [0.; 2] };
                let out = effect.process(&controls, dry);
                assert!(out.iter().all(|v| v.is_finite()));
                changed |= out != dry;
            }
            assert!(changed, "effect {i}");
        }
    }
}
