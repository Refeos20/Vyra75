use crate::{audio::Player, message};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering::Relaxed},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::State;
use tauri_plugin_dialog::DialogExt;
type Result<T> = std::result::Result<T, String>;
#[derive(Default)]
pub struct Levels {
    pub playing: AtomicBool,
    focus: AtomicU32,
    voice: AtomicU32,
    sensitivity: AtomicU32,
    failed: AtomicBool,
}
impl Levels {
    pub fn gain(&self) -> f32 {
        1. - self
            .focus
            .load(Relaxed)
            .max(self.voice.load(Relaxed))
            .min(100) as f32
            / 100.
    }
}
type RuleSender = mpsc::Sender<Vec<(String, u8)>>;
#[derive(Default)]
pub struct Monitor {
    rules: Mutex<Option<RuleSender>>,
    input: Mutex<Option<cpal::Stream>>,
}
fn powershell(script: &str) -> Command {
    let mut cmd = Command::new(
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_default())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        script,
    ])
    .stderr(Stdio::null());
    cmd
}
fn foreground(
    levels: &Levels,
    rx: mpsc::Receiver<Vec<(String, u8)>>,
    mut rules: Vec<(String, u8)>,
) -> Result<()> {
    let mut child = powershell(include_str!("focus.ps1"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(message)?;
    let result = (|| {
        let mut input = child.stdin.take().ok_or("No input")?;
        let mut lines = BufReader::new(child.stdout.take().ok_or("No output")?).lines();
        loop {
            if levels.playing.load(Relaxed) {
                writeln!(input, "focus").map_err(message)?;
                let path = lines
                    .next()
                    .ok_or("Focus helper unavailable")?
                    .map_err(message)?
                    .to_lowercase();
                let value = rules
                    .iter()
                    .find(|(p, _)| *p == path)
                    .map_or(0, |(_, n)| *n);
                levels.focus.store(value.into(), Relaxed)
            } else {
                levels.focus.store(0, Relaxed)
            }
            match rx.recv_timeout(Duration::from_millis(330)) {
                Ok(new) if !new.is_empty() => rules = new,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                _ => return Ok(()),
            }
        }
    })();
    let _ = child.kill();
    let _ = child.wait();
    result
}
#[tauri::command]
pub fn app_rules(
    state: State<Monitor>,
    player: State<Player>,
    mut rules: Vec<(String, u8)>,
) -> Result<()> {
    for (path, value) in &mut rules {
        *path = path.to_lowercase();
        if !path.ends_with(".exe") || *value > 100 {
            return Err("Invalid application rule.".into());
        }
    }
    let mut sender = state.rules.lock().map_err(message)?;
    let levels = player.levels.10.clone();
    levels.failed.store(false, Relaxed);
    if let Some(tx) = sender.as_ref() {
        if tx.send(rules.clone()).is_ok() {
            if rules.is_empty() {
                *sender = None;
            }
            return Ok(());
        }
    }
    if rules.is_empty() {
        return Ok(());
    }
    let (tx, rx) = mpsc::channel();
    *sender = Some(tx);
    std::thread::spawn(move || {
        if foreground(&levels, rx, rules).is_err() {
            levels.failed.store(true, Relaxed)
        }
        levels.focus.store(0, Relaxed)
    });
    Ok(())
}
#[tauri::command]
pub async fn applications(app: tauri::AppHandle, pick: bool) -> Result<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = powershell(include_str!("apps.ps1"));
        cmd.env_remove("VYRA_PICKED_EXE");
        if pick {
            let Some(file) = app
                .dialog()
                .file()
                .add_filter("Windows app", &["exe"])
                .blocking_pick_file()
            else {
                return Ok(serde_json::json!([]));
            };
            let path = file.into_path().map_err(message)?;
            if !path.is_file() || !path.to_string_lossy().to_lowercase().ends_with(".exe") {
                return Err("Choose an application.".into());
            }
            cmd.env("VYRA_PICKED_EXE", path);
        }
        let output = cmd.output().map_err(message)?;
        if !output.status.success() {
            return Err("Windows could not list applications.".into());
        }
        serde_json::from_slice(&output.stdout).map_err(message)
    })
    .await
    .map_err(message)?
}
#[tauri::command]
pub fn reductions(player: State<Player>) -> (u32, u32, bool) {
    let l = &player.levels.10;
    (
        l.focus.load(Relaxed),
        l.voice.load(Relaxed),
        l.failed.load(Relaxed),
    )
}
#[tauri::command]
pub async fn microphones() -> Result<Vec<String>> {
    Ok(cpal::default_host()
        .input_devices()
        .map_err(message)?
        .filter_map(|d| d.name().ok())
        .collect())
}
#[derive(Default)]
struct Gate {
    last: Option<Instant>,
}
impl Gate {
    fn active(&mut self, mean_square: f32, threshold: f32, now: Instant) -> bool {
        if mean_square >= threshold {
            self.last = Some(now)
        }
        self.last
            .is_some_and(|t| now.duration_since(t) < Duration::from_millis(420))
    }
}
fn stream<T: cpal::SizedSample + cpal::Sample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    levels: Arc<Levels>,
) -> Result<cpal::Stream>
where
    f32: cpal::FromSample<T>,
{
    let error = levels.clone();
    let mut gate = Gate::default();
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                let settings = levels.sensitivity.load(Relaxed);
                let threshold = (settings >> 8) as f32 / 1_000_000.;
                let energy = data
                    .iter()
                    .map(|s| s.to_sample::<f32>().powi(2))
                    .sum::<f32>()
                    / data.len().max(1) as f32;
                let hit = gate.active(energy, threshold, Instant::now());
                levels
                    .voice
                    .store(if hit { settings & 255 } else { 0 }, Relaxed);
            },
            move |_| {
                error.voice.store(0, Relaxed);
                error.failed.store(true, Relaxed)
            },
            None,
        )
        .map_err(message)
}
#[tauri::command]
pub async fn mic_rule(
    state: State<'_, Monitor>,
    player: State<'_, Player>,
    name: Option<String>,
    amount: u8,
    threshold: u8,
    restart: bool,
) -> Result<()> {
    let mut input = state.input.lock().map_err(message)?;
    let levels = &player.levels.10;
    let cut = (10f32.powf(-f32::from(threshold.clamp(15, 60)) / 10.) * 1_000_000.).round() as u32;
    levels
        .sensitivity
        .store((cut << 8) | u32::from(amount.min(100)), Relaxed);
    if restart || name.is_none() {
        *input = None;
        levels.voice.store(0, Relaxed);
    }
    let Some(name) = name else { return Ok(()) };
    if input.is_some() {
        return Ok(());
    }
    let device = cpal::default_host()
        .input_devices()
        .map_err(message)?
        .find(|d| d.name().is_ok_and(|n| n == name))
        .ok_or("Microphone unavailable")?;
    let config = device.default_input_config().map_err(message)?;
    let s = match config.sample_format() {
        cpal::SampleFormat::F32 => stream::<f32>,
        cpal::SampleFormat::I16 => stream::<i16>,
        cpal::SampleFormat::I32 => stream::<i32>,
        cpal::SampleFormat::U16 => stream::<u16>,
        _ => return Err("Unsupported microphone format".into()),
    }(&device, &config.into(), levels.clone())?;
    s.play().map_err(message)?;
    *input = Some(s);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_helpers() -> Result<()> {
        let path = std::env::var("SystemRoot").map_err(message)? + "\\System32\\notepad.exe";
        let out = powershell(include_str!("apps.ps1"))
            .env("VYRA_PICKED_EXE", &path)
            .output()
            .map_err(message)?;
        let app: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(message)?;
        assert_eq!(app[0]["path"], path);
        assert!(app[0]["icon"].as_str().is_some_and(|s| !s.is_empty()));
        let mut child = powershell(include_str!("focus.ps1"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(message)?;
        writeln!(child.stdin.take().unwrap(), "focus").map_err(message)?;
        let out = child.wait_with_output().map_err(message)?;
        assert!(
            out.status.success() && !out.stdout.is_empty(),
            "Focus helper failed"
        );
        Ok(())
    }
    #[test]
    fn strongest_rule_and_hold() {
        let levels = Levels::default();
        assert_eq!(levels.gain(), 1.);
        levels.focus.store(50, Relaxed);
        levels.voice.store(75, Relaxed);
        assert_eq!(levels.gain(), 0.25);
        levels.voice.store(0, Relaxed);
        assert_eq!(levels.gain(), 0.5);
        let mut gate = Gate::default();
        let now = Instant::now();
        assert!(!gate.active(0., 0.01, now));
        assert!(gate.active(0.1, 0.01, now));
        assert!(gate.active(0., 0.01, now + Duration::from_millis(300)));
        assert!(!gate.active(0., 0.01, now + Duration::from_millis(500)));
    }
}
