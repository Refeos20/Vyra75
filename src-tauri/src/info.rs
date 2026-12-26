use crate::message;
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::path::PathBuf;
use std::{
    io::{self, Read, Write},
    net::{IpAddr, ToSocketAddrs},
    process::{Command, Stdio},
};
use tauri::ipc::Response;
use url::Url;
type Result<T> = std::result::Result<T, String>;
const IMAGE: u64 = 8 * 1024 * 1024;
fn parse(raw: &str) -> Result<Url> {
    if raw.len() > 4096 || raw.chars().any(char::is_control) {
        return Err("Use a single HTTPS link.".into());
    }
    let mut url = Url::parse(raw.trim()).map_err(|_| "Paste a complete HTTPS link.")?;
    let host = url.domain().ok_or("Use a public HTTPS hostname.")?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !host.contains('.')
        || host.ends_with('.')
        || host.ends_with(".local")
        || host.ends_with(".localhost")
    {
        return Err("Use a public HTTPS link without credentials or a custom port.".into());
    }
    url.set_fragment(None);
    Ok(url)
}
fn belongs(host: &str, domain: &str) -> bool {
    host == domain || host.strip_suffix(domain).is_some_and(|p| p.ends_with('.'))
}
fn classify(url: &Url) -> Result<(&'static str, Url)> {
    let host = url.domain().unwrap_or_default();
    let parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    let first = parts[0];
    let valid = |id: &str| {
        id.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    };
    let (provider, endpoint, target) = match host {
        "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" | "youtu.be" => {
            let id = if host == "youtu.be" {
                first.to_owned()
            } else if first == "watch" {
                url.query_pairs()
                    .find(|(k, _)| k == "v")
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default()
            } else if matches!(first, "shorts" | "embed" | "live") {
                parts.get(1).copied().unwrap_or_default().into()
            } else {
                String::new()
            };
            if id.len() != 11 || !valid(&id) {
                return Err("Paste a YouTube video link.".into());
            }
            (
                "YouTube",
                "https://www.youtube.com/oembed",
                format!("https://www.youtube.com/watch?v={id}"),
            )
        }
        "soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com" => {
            if parts.len() != 2 || parts.contains(&"") {
                return Err("Paste the public SoundCloud artist/track link.".into());
            }
            (
                "SoundCloud",
                "https://soundcloud.com/oembed",
                format!("https://soundcloud.com/{}/{}", first, parts[1]),
            )
        }
        "open.spotify.com" => {
            let [.., "track", id] = parts.as_slice() else {
                return Err("Paste a Spotify track link.".into());
            };
            if id.len() != 22 || !valid(id) {
                return Err("Invalid Spotify track.".into());
            }
            (
                "Spotify",
                "https://open.spotify.com/oembed",
                format!("https://open.spotify.com/track/{id}"),
            )
        }
        "music.apple.com" | "itunes.apple.com" | "deezer.com" | "www.deezer.com" => {
            let apple = host.ends_with("apple.com");
            let id = if apple {
                url.query_pairs()
                    .find(|(k, _)| k == "i")
                    .map(|(_, v)| v.into_owned())
                    .or_else(|| {
                        parts
                            .contains(&"song")
                            .then(|| parts.last().unwrap().to_string())
                    })
            } else {
                match parts.as_slice() {
                    [.., "track", id] => Some(id.to_string()),
                    _ => None,
                }
            };
            let id = id
                .filter(|v| !v.is_empty() && v.len() <= 20 && v.bytes().all(|c| c.is_ascii_digit()))
                .ok_or("Paste an individual track link.")?;
            if apple {
                let mut endpoint = parse(&format!("https://itunes.apple.com/lookup?id={id}"))?;
                if first.len() == 2 && first.bytes().all(|c| c.is_ascii_alphabetic()) {
                    endpoint.query_pairs_mut().append_pair("country", first);
                }
                return Ok(("Apple Music", endpoint));
            }
            return Ok((
                "Deezer",
                parse(&format!("https://api.deezer.com/track/{id}"))?,
            ));
        }
        _ => {
            return Err(
                "Use a public YouTube, SoundCloud, Spotify, Apple Music or Deezer track link."
                    .into(),
            )
        }
    };
    let mut request = parse(endpoint)?;
    request
        .query_pairs_mut()
        .append_pair("format", "json")
        .append_pair("url", &target);
    Ok((provider, request))
}
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || a == 100 && (64..=127).contains(&b)
                || a == 198 && (18..=19).contains(&b)
                || a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..0x4000).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && a != 0x3fff
        }
    }
}
fn bounded(source: impl Read, mut out: impl Write, limit: u64) -> Result<()> {
    let n = io::copy(&mut source.take(limit + 1), &mut out).map_err(message)?;
    if n > limit {
        return Err("File exceeds the import limit.".into());
    }
    if n == 0 {
        return Err("The link returned no data.".into());
    }
    Ok(())
}
fn fetch(url: &Url, out: impl Write, limit: u64) -> Result<()> {
    request(url, out, limit, false)
}
fn request(url: &Url, out: impl Write, limit: u64, short: bool) -> Result<()> {
    // Use normal system routing for the allowlisted metadata providers.
    // Redirects are rejected except for inspecting the SoundCloud short link destination.
    let host = url.domain().ok_or("Missing hostname")?;
    let addresses: Vec<_> = (host, 443)
        .to_socket_addrs()
        .map_err(|_| "Cannot reach the host. Check your internet connection.")?
        .map(|a| a.ip())
        .filter(|ip| public(*ip))
        .map(|ip| match ip {
            IpAddr::V4(a) => a.to_string(),
            IpAddr::V6(a) => format!("[{a}]"),
        })
        .collect();
    if addresses.is_empty() {
        return Err("No public address for this link.".into());
    }
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new(
            PathBuf::from(std::env::var_os("SystemRoot").ok_or("Windows folder unavailable")?)
                .join("System32/curl.exe"),
        );
        cmd.creation_flags(0x08000000);
        cmd
    };
    #[cfg(not(windows))]
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.arg("-q");

    if short {
        // Inspect only the destination. Never follow a shortener to a third party.
        cmd.args([
            "--head",
            "--output",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
            "--write-out",
            "%{redirect_url}",
        ]);
    } else {
        cmd.args(["--location", "--max-redirs", "0"]);
    }
    let mut child = cmd
        .args([
            "--silent",
            "--fail",
            "--globoff",
            "--proto",
            "=https",
            "--max-filesize",
            &limit.to_string(),
            "--connect-timeout",
            "10",
            "--max-time",
            "18",
            "--config",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Windows curl is unavailable.")?;
    let result = (|| {
        let escaped = url.as_str().replace('\\', "\\\\").replace('"', "\\\"");
        writeln!(
            child.stdin.take().ok_or("Missing input")?,
            "url = \"{escaped}\""
        )
        .map_err(message)?;
        bounded(child.stdout.take().ok_or("Missing response")?, out, limit)
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(message)?;
    match status.code() {
        Some(0) => result,
        Some(63) => Err("File too large for import.".into()),
        Some(47) => Err("This link redirects. Paste the final public link.".into()),
        Some(22) => {
            Err("The service could not provide this item. Check that the link is public.".into())
        }
        Some(28) => Err("Import timed out. Check your connection.".into()),
        _ => Err("Unable to retrieve this link. Check your connection and URL.".into()),
    }
}
#[derive(Serialize, Default)]
pub struct Preview {
    provider: String,
    title: String,
    artist: String,
    thumbnail: Option<String>,
    genre: String,
    year: String,
    bpm: Option<f64>,
}
#[derive(Deserialize)]
struct Embed {
    title: String,
    author_name: Option<String>,
    thumbnail_url: Option<String>,
}
fn artwork_url(raw: &str) -> Result<Url> {
    let url = parse(raw)?;
    let host = url.domain().unwrap_or_default();
    if ![
        "ytimg.com",
        "sndcdn.com",
        "scdn.co",
        "spotifycdn.com",
        "mzstatic.com",
        "dzcdn.net",
    ]
    .iter()
    .any(|d| belongs(host, d))
    {
        return Err("Artwork host unavailable.".into());
    }
    Ok(url)
}
fn soundcloud_destination(raw: &str) -> Result<Url> {
    let url = parse(raw)?;
    if !matches!(
        url.domain(),
        Some("soundcloud.com" | "www.soundcloud.com" | "m.soundcloud.com")
    ) {
        return Err("Paste the full public soundcloud.com/artist/track link.".into());
    }
    Ok(url)
}
fn lookup(raw: &str) -> Result<Preview> {
    let mut url = parse(raw)?;
    if url.domain() == Some("on.soundcloud.com") {
        url.set_query(None);
        let mut redirect = Vec::new();
        request(&url, &mut redirect, 4096, true).map_err(|_| {
            "Could not open this short link. Paste the full soundcloud.com/artist/track link."
        })?;
        url = soundcloud_destination(std::str::from_utf8(&redirect).map_err(message)?)?;
    }
    let (provider, endpoint) = classify(&url)?;
    let mut buf = Vec::new();
    fetch(&endpoint, &mut buf, 256 * 1024)?;
    decode(provider, &buf)
}
fn decode(provider: &str, buf: &[u8]) -> Result<Preview> {
    let mut info = Preview {
        provider: provider.into(),
        ..Default::default()
    };
    if matches!(provider, "Apple Music" | "Deezer") {
        let root: serde_json::Value = serde_json::from_slice(buf).map_err(message)?;
        let item = if provider == "Apple Music" {
            &root["results"][0]
        } else {
            &root
        };
        let val = |path: &str| {
            item.pointer(path)
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_owned()
        };
        if provider == "Apple Music" {
            info.title = val("/trackName");
            info.artist = val("/artistName");
            info.genre = val("/primaryGenreName");
            info.year = val("/releaseDate");
            info.thumbnail = Some(val("/artworkUrl100"));
        } else {
            info.title = val("/title");
            info.artist = val("/artist/name");
            info.year = val("/release_date");
            info.thumbnail = Some(val("/album/cover_big"));
            info.bpm = item["bpm"]
                .as_f64()
                .filter(|v| (30.0..=300.0).contains(v))
                .map(|v| (v * 10.).round() / 10.);
        }
        info.year = info
            .year
            .get(..4)
            .filter(|s| s.bytes().all(|c| c.is_ascii_digit()))
            .unwrap_or_default()
            .to_string();
    } else {
        let meta: Embed =
            serde_json::from_slice(buf).map_err(|_| "No public metadata was returned.")?;
        let mut artist = meta.author_name.unwrap_or_default();
        let mut title = meta.title;
        if provider == "SoundCloud" {
            if let Some((track, author)) = title.rsplit_once(" by ") {
                if artist.is_empty() {
                    artist = author.to_string()
                }
                if author == artist {
                    title = track.to_string()
                }
            }
        }
        info.title = title;
        info.artist = artist;
        info.thumbnail = meta.thumbnail_url;
    }
    if info.title.trim().is_empty() {
        return Err("No track details available.".into());
    }
    info.thumbnail = info.thumbnail.filter(|s| artwork_url(s).is_ok());
    Ok(info)
}
#[tauri::command]
pub async fn check_link(url: String) -> Result<Preview> {
    tauri::async_runtime::spawn_blocking(move || lookup(&url))
        .await
        .map_err(message)?
}
#[tauri::command]
pub async fn link_art(url: String) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut bytes = Vec::new();
        fetch(&artwork_url(&url)?, &mut bytes, IMAGE)?;
        if !(bytes.starts_with(&[255, 216, 255])
            || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
            || bytes.get(8..12) == Some(b"WEBP"))
        {
            return Err("No usable cover.".into());
        }
        Ok(Response::new(bytes))
    })
    .await
    .map_err(message)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metadata_only() {
        for (host, provider) in [
            ("music.youtube.com/watch?v=jNQXAC9IVRw", "YouTube"),
            ("soundcloud.com/artist/title", "SoundCloud"),
            ("music.apple.com/us/album/demo/123?i=456", "Apple Music"),
            ("www.deezer.com/track/123", "Deezer"),
            ("open.spotify.com/track/0123456789012345678901", "Spotify"),
        ] {
            assert_eq!(
                classify(&parse(&format!("https://{host}")).unwrap())
                    .unwrap()
                    .0,
                provider
            );
        }
        assert!(classify(&parse("https://media.example/audio.mp3").unwrap()).is_err());
        let item=decode("Apple Music",br#"{"results":[{"trackName":"Demo","artistName":"Example","releaseDate":"2024-12-05"}]}"#).unwrap();
        assert_eq!(item.year, "2024");
        assert_eq!(item.artist, "Example");
        assert!(artwork_url("https://example.com/image.jpg").is_err())
    }
}
