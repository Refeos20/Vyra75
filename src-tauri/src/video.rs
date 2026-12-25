use crate::library::Result;
use std::{
    fs,
    path::{Path, PathBuf},
};
use windows::{
    core::HSTRING,
    Media::{
        MediaProperties::{AudioEncodingQuality, MediaEncodingProfile},
        Transcoding::MediaTranscoder,
    },
    Storage::StorageFile,
};

fn file(path: &Path) -> windows::core::Result<StorageFile> {
    StorageFile::GetFileFromPathAsync(&HSTRING::from(path))?.join()
}

pub struct Extraction(PathBuf);
impl Drop for Extraction {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
impl Extraction {
    pub fn open(&self) -> Result<fs::File> {
        Ok(fs::File::open(&self.0)?)
    }
}
pub fn extract(root: &Path, path: &Path) -> Result<Option<Extraction>> {
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if !matches!(
        ext.as_str(),
        "mp4" | "m4v" | "mov" | "mkv" | "avi" | "wmv" | "webm" | "mpg" | "mpeg"
    ) {
        return Ok(None);
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    let target = root.join(format!("extract-{stamp}.wav"));
    fs::File::create_new(&target)?;
    let temp = Extraction(target);
    let source = file(path)?;
    let dest = file(&temp.0)?;
    let profile = MediaEncodingProfile::CreateWav(AudioEncodingQuality::High)?;
    let job = MediaTranscoder::new()?
        .PrepareFileTranscodeAsync(&source, &dest, &profile)?
        .join()?;
    if !job.CanTranscode()? {
        return Err(
            "Windows can't decode the audio in this video. Check the codec or choose another file."
                .into(),
        );
    }
    job.TranscodeAsync()?.join()?;
    Ok(Some(temp))
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::{
        Foundation::TimeSpan,
        Media::{
            Editing::{BackgroundAudioTrack, MediaClip, MediaComposition},
            Transcoding::TranscodeFailureReason,
        },
        UI::Color,
    };
    #[test]
    fn import_local_video_uses_only_audio() -> Result<()> {
        let dir = std::env::temp_dir().join(format!(
            "vyra-video-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        fs::create_dir(&dir)?;
        let src = dir.join("silent.mp4");
        let wave = dir.join("test.wav");
        fs::write(&wave, crate::library::silent_fixture())?;
        fs::File::create_new(&src)?;
        {
            let composition = MediaComposition::new()?;
            composition.Clips()?.Append(&MediaClip::CreateFromColor(
                Color {
                    A: 255,
                    R: 0,
                    G: 0,
                    B: 0,
                },
                TimeSpan {
                    Duration: 10_000_000,
                },
            )?)?;
            composition
                .BackgroundAudioTracks()?
                .Append(&BackgroundAudioTrack::CreateFromFileAsync(&file(&wave)?)?.join()?)?;
            assert_eq!(
                composition.RenderToFileAsync(&file(&src)?)?.join()?,
                TranscodeFailureReason::None
            );
        }
        let orig = fs::read(&src)?;
        let lib = crate::library::Library::open(dir.clone())?;
        let t = lib.import(&src, None, None, true)?;
        assert_eq!(fs::read(&src)?, orig);
        assert!(fs::read(lib.audio(t.id))?.starts_with(b"RIFF"));
        assert!((0.8..1.3).contains(&t.duration));
        assert_eq!(t.tags.title, "silent");
        assert!(!fs::read_dir(&dir)?
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with("extract-")));
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
