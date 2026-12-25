//! Network access is confined to explicit Import actions. No browser navigation, cookies or players.
use crate::{
    library::{Library, Track},
    message,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read, Write},
    net::{IpAddr, ToSocketAddrs},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{ipc::Response, State};
use url::Url;
type Result<T> = std::result::Result<T, String>;
const AUDIO: u64 = 125 * 1024 * 1024;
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
#[derive(Debug)]
enum Link {
    Page(&'static str, Url),
    Audio(String),
}
fn classify(url: &Url) -> Result<Link> {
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
        _ => {
            if [
                "youtube.com",
                "youtu.be",
                "googlevideo.com",
                "soundcloud.com",
                "sndcdn.com",
                "spotify.com",
                "scdn.co",
                "spotifycdn.com",
                "spotify.link",
                "youtube-nocookie.com",
            ]
            .iter()
            .any(|d| belongs(host, d))
            {
                return Err("Use a full public track page for metadata.".into());
            }
            let file = parts.last().copied().unwrap_or_default();
            let (stem, ext) = file
                .rsplit_once('.')
                .ok_or("Use a supported track page or a direct MP3, FLAC, WAV or OGG link.")?;
            if !matches!(
                ext.to_ascii_lowercase().as_str(),
                "mp3" | "flac" | "wav" | "ogg" | "oga"
            ) {
                return Err("Only direct MP3, FLAC, WAV or OGG files are supported.".into());
            }
            let name: String = percent_encoding::percent_decode_str(stem)
                .decode_utf8_lossy()
                .chars()
                .filter(|c| c.is_alphanumeric() || " -_()".contains(*c))
                .take(80)
                .collect();
            let name = name.trim();
            let name = if name.is_empty() { "Audio" } else { name };
            return Ok(Link::Audio(format!("{name}.{}", ext.to_ascii_lowercase())));
        }
    };
    let mut request = parse(endpoint)?;
    request
        .query_pairs_mut()
        .append_pair("format", "json")
        .append_pair("url", &target);
    Ok(Link::Page(provider, request))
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
    // Pin public addresses on user-supplied audio hosts. Never follow redirects.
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
    if limit == AUDIO {
        cmd.args([
            "--noproxy",
            "*",
            "--resolve",
            &format!("{host}:443:{}", addresses.join(",")),
        ]);
    }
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
            if limit == AUDIO { "180" } else { "18" },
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
    warning: Option<String>,
    provider: String,
    title: String,
    artist: String,
    thumbnail: Option<String>,
    direct: bool,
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
    if !["ytimg.com", "sndcdn.com", "scdn.co", "spotifycdn.com"]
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
    match classify(&url)? {
        Link::Audio(name) => Ok(Preview {
            provider: "Direct audio".into(),
            title: name,
            direct: true,
            ..Default::default()
        }),
        Link::Page(provider, endpoint) => {
            let mut buf = Vec::new();
            fetch(&endpoint, &mut buf, 256 * 1024)?;
            let meta: Embed =
                serde_json::from_slice(&buf).map_err(|_| "No public metadata was returned.")?;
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
            Ok(Preview {
                provider: provider.into(),
                title: title.chars().take(250).collect(),
                artist: artist.chars().take(250).collect(),
                thumbnail: meta.thumbnail_url.filter(|s| artwork_url(s).is_ok()),
                direct: false,
                warning: None,
            })
        }
    }
}
fn recover(raw: &str, reason: String) -> Result<Preview> {
    if let Ok(Link::Page(provider, _)) = parse(raw).and_then(|u| classify(&u)) {
        return Ok(Preview {
            provider: provider.into(),
            warning: Some(reason),
            ..Default::default()
        });
    }
    Err(reason)
}
#[tauri::command]
pub async fn check_link(url: String) -> Result<Preview> {
    tauri::async_runtime::spawn_blocking(move || lookup(&url).or_else(|e| recover(&url, e)))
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

struct Pending {
    path: PathBuf,
}
impl Drop for Pending {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
        if let Some(dir) = self.path.parent() {
            let _ = fs::remove_dir(dir);
        }
    }
}
#[derive(Default)]
pub struct Inbox(Mutex<Option<Pending>>);
fn temporary(root: &Path, name: &str) -> Result<Pending> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(message)?
        .as_nanos();
    let dir = root.join(format!(".incoming-{stamp}"));
    fs::create_dir(&dir).map_err(message)?;
    Ok(Pending {
        path: dir.join(name),
    })
}
#[tauri::command]
pub async fn stage_audio(
    library: State<'_, Library>,
    inbox: State<'_, Inbox>,
    url: String,
    authorized: bool,
    art: bool,
) -> Result<Response> {
    if !authorized {
        return Err("Confirm you can download this file.".into());
    }
    let url = parse(&url)?;
    let Link::Audio(name) = classify(&url)? else {
        return Err("Track pages supply metadata only.".into());
    };
    let root = library.0.clone();
    let (file, bytes) = tauri::async_runtime::spawn_blocking(move || -> Result<_> {
        let file = temporary(&root, &name)?;
        let handle = fs::File::create_new(&file.path).map_err(message)?;
        fetch(&url, handle, AUDIO)?;
        let mut decoder = rodio::Decoder::try_from(fs::File::open(&file.path).map_err(message)?)
            .map_err(|_| "This link did not return supported audio.")?;
        decoder
            .next()
            .ok_or("The file contains no playable audio.")?;
        let bytes = if art {
            crate::metadata::inspect(&file.path, true)
                .unwrap_or_default()
                .art
        } else {
            vec![]
        };
        Ok((file, bytes))
    })
    .await
    .map_err(message)??;
    *inbox.0.lock().map_err(message)? = Some(file);
    Ok(Response::new(bytes))
}
#[tauri::command]
pub async fn finish_audio(
    library: State<'_, Library>,
    inbox: State<'_, Inbox>,
    save: bool,
    cover: Option<Vec<u8>>,
    banner: Option<Vec<u8>>,
    read_tags: bool,
) -> Result<Option<Track>> {
    let file = inbox
        .0
        .lock()
        .map_err(message)?
        .take()
        .ok_or("No pending audio download.")?;
    if !save {
        return Ok(None);
    }
    let library = Library(library.0.clone());
    tauri::async_runtime::spawn_blocking(move || {
        library
            .import(&file.path, cover, banner, read_tags)
            .map(Some)
            .map_err(message)
    })
    .await
    .map_err(message)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routes_and_bounds() {
        let offline = recover("https://youtu.be/jNQXAC9IVRw", "Offline".into()).unwrap();
        assert!(!offline.direct && offline.warning.is_some());
        assert!(recover("https://media.example/song.mp3", "Network".into()).is_err());
        assert!(soundcloud_destination("https://soundcloud.com/example/title?ref=share").is_ok());
        assert!(soundcloud_destination("https://media.example/song.mp3").is_err());
        for s in [
            "http://media.example/song.mp3",
            "https://127.0.0.1/song.mp3",
            "https://a:b@host.example/file.wav",
            "https://media.example:8443/song.ogg",
            "file:///c:/a.mp3",
            "https://cdn.sndcdn.com/test.mp3",
            "https://music.example/index.html",
            "https://www.youtube.com/playlist?list=a",
        ] {
            assert!(parse(s).and_then(|u| classify(&u)).is_err(), "{s}")
        }
        for ip in [
            "127.0.0.1",
            "172.16.0.1",
            "169.254.169.254",
            "::1",
            "fc00::1",
            "::ffff:10.0.0.1",
        ] {
            assert!(!public(ip.parse().unwrap()))
        }
        assert!(artwork_url("https://i.ytimg.com/vi/test/image.jpg").is_ok());
        assert!(artwork_url("https://ytimg.com.example/file").is_err());
        let Link::Audio(name) =
            classify(&parse("https://media.example/Some%20Name.flac?x=1").unwrap()).unwrap()
        else {
            panic!()
        };
        assert_eq!(name, "Some Name.flac");
        let Link::Page("YouTube", u) =
            classify(&parse("https://youtu.be/jNQXAC9IVRw?si=test").unwrap()).unwrap()
        else {
            panic!()
        };
        assert!(!u.as_str().contains("test"));
        assert!(matches!(
            classify(&parse("https://soundcloud.com/artist/track").unwrap()),
            Ok(Link::Page("SoundCloud", _))
        ));
        assert!(matches!(
            classify(&parse("https://open.spotify.com/track/0123456789012345678901").unwrap()),
            Ok(Link::Page("Spotify", _))
        ));
        assert!(bounded(&b"abc"[..], Vec::new(), 2).is_err());
        assert!(bounded(&b"abc"[..], Vec::new(), 3).is_ok());
    }
    #[test]
    fn downloaded_copy_survives_staging_cleanup() -> crate::library::Result<()> {
        let root = std::env::temp_dir().join(format!(
            "vyra-staged-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        let lib = Library::open(root.clone())?;
        let file = temporary(&root, "Demo.wav")?;
        let bytes = crate::library::silent_fixture();
        bounded(bytes.as_slice(), fs::File::create_new(&file.path)?, AUDIO)?;
        let track = lib.import(&file.path, None, None, true)?;
        let old = file.path.clone();
        drop(file);
        assert!(!old.exists());
        assert_eq!(track.tags.title, "Demo");
        assert_eq!(fs::read(lib.audio(track.id))?, bytes);
        fs::remove_dir_all(root)?;
        Ok(())
    }
    #[test]
    #[ignore = "Explicit online check for public metadata of a non-musical video"]
    fn public_metadata() {
        let result = lookup("https://youtu.be/jNQXAC9IVRw").unwrap();
        assert_eq!(result.title, "Me at the zoo");
        assert!(!result.direct);
        assert!(result.thumbnail.is_some());
    }
    #[test]
    #[ignore = "Explicit online check for SoundCloud public metadata"]
    fn public_metadata_soundcloud() {
        let soundcloud = lookup("https://soundcloud.com/forss/flickermood").unwrap();
        assert_eq!(soundcloud.artist, "Forss");
        assert!(!soundcloud.direct);
        assert!(soundcloud.thumbnail.is_some());
    }
}
