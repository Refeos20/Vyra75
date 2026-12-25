use crate::library::Tags;
use std::{fs::File, path::Path};
use symphonia::core::{
    io::MediaSourceStream,
    meta::{Limit, MetadataOptions, MetadataRevision, StandardTagKey as Key, StandardVisualKey},
    probe::Hint,
};
const ART_LIMIT: usize = 8 * 1024 * 1024;
#[derive(Default)]
pub struct Details {
    pub tags: Tags,
    pub art: Vec<u8>,
}
impl Details {
    fn collect(&mut self, revision: &MetadataRevision, images: bool) {
        for tag in revision.tags() {
            let Some(key) = tag.std_key else { continue };
            let value = tag.value.to_string();
            let text = value.trim_matches(['\0', ' ', '\n', '\r', '\t']);
            if text.is_empty() {
                continue;
            }
            match key {
                Key::TrackTitle => self.tags.title = text.chars().take(250).collect(),
                Key::Artist => self.tags.artist = text.chars().take(250).collect(),
                Key::AlbumArtist if self.tags.artist.is_empty() => {
                    self.tags.artist = text.chars().take(250).collect()
                }
                Key::Genre => self.tags.genre = text.chars().take(120).collect(),
                Key::Date | Key::ReleaseDate | Key::OriginalDate if self.tags.year.is_empty() => {
                    if let Some(year) = text
                        .get(..4)
                        .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
                    {
                        self.tags.year = year.into()
                    }
                }
                Key::Bpm => {
                    if let Ok(v) = text.parse::<f32>() {
                        if (30.0..=300.0).contains(&v) {
                            self.tags.bpm = Some((v * 10.).round() / 10.)
                        }
                    }
                }
                _ => {}
            }
        }
        if !images {
            return;
        }
        for image in revision.visuals() {
            let front = matches!(image.usage, Some(StandardVisualKey::FrontCover));
            if (!front && !self.art.is_empty()) || image.data.len() > ART_LIMIT {
                continue;
            }
            if image.data.starts_with(&[255, 216, 255])
                || image.data.starts_with(b"\x89PNG\r\n\x1a\n")
            {
                self.art = image.data.to_vec();
                if front {
                    break;
                }
            }
        }
    }
}
pub fn inspect(path: &Path, images: bool) -> Option<Details> {
    if !path.is_file() {
        return None;
    }
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|v| v.to_str()) {
        hint.with_extension(ext);
    }
    let stream = MediaSourceStream::new(Box::new(File::open(path).ok()?), Default::default());
    let opts = MetadataOptions {
        limit_metadata_bytes: Limit::Maximum(512 * 1024),
        limit_visual_bytes: Limit::Maximum(ART_LIMIT),
    };
    let mut probe = symphonia::default::get_probe()
        .format(&hint, stream, &Default::default(), &opts)
        .ok()?;
    let mut details = Details::default();
    if let Some(metadata) = probe.metadata.get() {
        if let Some(rev) = metadata.current() {
            details.collect(rev, images);
        }
    }
    if let Some(rev) = probe.format.metadata().current() {
        details.collect(rev, images);
    }
    Some(details)
}
#[tauri::command]
pub async fn embedded_art(path: std::path::PathBuf) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = inspect(&path, true).unwrap_or_default().art;
        tauri::ipc::Response::new(bytes)
    })
    .await
    .map_err(crate::message)
}
#[cfg(test)]
mod tests {
    use super::*;
    use symphonia::core::meta::{MetadataBuilder, Tag, Value};
    #[test]
    fn standard_fields() {
        let mut builder = MetadataBuilder::new();
        for (key, value) in [
            (Key::TrackTitle, " Example "),
            (Key::AlbumArtist, "Various"),
            (Key::Artist, "Artist"),
            (Key::Date, "2025-11-05"),
            (Key::Genre, "Jazz"),
            (Key::Bpm, "120.52"),
        ] {
            builder.add_tag(Tag::new(Some(key), "field", Value::String(value.into())));
        }
        let mut details = Details::default();
        details.collect(&builder.metadata(), false);
        let t = details.tags;
        assert_eq!(
            (
                t.title.as_str(),
                t.artist.as_str(),
                t.year.as_str(),
                t.genre.as_str(),
                t.bpm
            ),
            ("Example", "Artist", "2025", "Jazz", Some(120.5))
        );
    }
}
