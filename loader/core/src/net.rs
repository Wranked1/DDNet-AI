//! Everything the loader asks the network, and only GitHub: the latest
//! release from the API (no token; an ETag keeps repeat checks free), the
//! small checksum file, and the zip, resumable with a Range request.
//!
//! The client only speaks HTTPS and follows a redirect only to GitHub's own
//! hosts (a release download goes github.com -> release-assets.githubusercontent.com);
//! a redirect anywhere else fails the request. No telemetry: the requests
//! below are all there is.

use std::fs::{self, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::header::{self, HeaderMap};
use reqwest::{redirect, StatusCode, Url};
use serde::{Deserialize, Serialize};

pub use reqwest::Client;

use crate::release::{self, Release};
use crate::{Failure, REPO};

pub const API: &str = "https://api.github.com";

/// The hosts a request may reach, the API and the release downloads.
const HOSTS: &[&str] = &[
    "api.github.com",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "github-releases.githubusercontent.com",
];

/// No data for this long on a download is a dropped connection.
const STALL: Duration = Duration::from_secs(30);

pub fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|h| HOSTS.contains(&h))
}

pub fn client() -> Result<Client, Failure> {
    Client::builder()
        .user_agent(concat!("DDNet-AI-Loader/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(STALL)
        .redirect(redirect::Policy::custom(|a| {
            if a.previous().len() > 5 {
                a.error("too many redirects")
            } else if allowed(a.url()) {
                a.follow()
            } else {
                let host = a.url().host_str().unwrap_or("?").to_string();
                a.error(format!("refused a redirect away from GitHub, to {host}"))
            }
        }))
        .build()
        .map_err(|e| Failure::new("bad", e.to_string()))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NetError {
    /// No answer: no connection, DNS, a timeout, a connection that dropped.
    Offline { detail: String },
    /// GitHub's limit for requests without a token (60 an hour per address);
    /// `reset` is the unix time it lifts.
    RateLimited { reset: Option<u64> },
    /// An unexpected HTTP status.
    Http { status: u16 },
    /// An answer that is not what a GitHub release looks like, or a refused redirect.
    Bad { detail: String },
}

fn chain(e: &dyn std::error::Error) -> String {
    let mut s = e.to_string();
    let mut src = e.source();
    while let Some(x) = src {
        let t = x.to_string();
        if !s.contains(&t) {
            s.push_str(": ");
            s.push_str(&t);
        }
        src = x.source();
    }
    s
}

impl From<reqwest::Error> for NetError {
    fn from(e: reqwest::Error) -> Self {
        if e.is_redirect() || e.is_builder() {
            return NetError::Bad { detail: chain(&e) };
        }
        if let Some(s) = e.status() {
            return NetError::Http { status: s.as_u16() };
        }
        NetError::Offline { detail: chain(&e) }
    }
}

impl From<NetError> for Failure {
    fn from(e: NetError) -> Self {
        match e {
            NetError::Offline { detail } => Failure::new("offline", detail),
            NetError::RateLimited { reset } => Failure { code: "rate_limited", detail: String::new(), reset },
            NetError::Http { status } => Failure::new("http", status.to_string()),
            NetError::Bad { detail } => Failure::new("bad", detail),
        }
    }
}

fn now_unix() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// A refusal by status: the rate limit (403/429 with GitHub's headers) or any other status.
pub fn refused(status: StatusCode, headers: &HeaderMap) -> NetError {
    let h = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).map(str::trim);
    let limited = status == StatusCode::TOO_MANY_REQUESTS
        || (status == StatusCode::FORBIDDEN && (h("x-ratelimit-remaining") == Some("0") || h("retry-after").is_some()));
    if limited {
        let reset = h("x-ratelimit-reset")
            .and_then(|v| v.parse::<u64>().ok())
            .or_else(|| h("retry-after").and_then(|v| v.parse::<u64>().ok()).map(|s| now_unix() + s));
        return NetError::RateLimited { reset };
    }
    NetError::Http { status: status.as_u16() }
}

async fn read_capped(mut resp: reqwest::Response, max: usize) -> Result<Vec<u8>, NetError> {
    if resp.content_length().is_some_and(|n| n > max as u64) {
        return Err(NetError::Bad { detail: format!("an answer over {max} bytes") });
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if out.len() + chunk.len() > max {
            return Err(NetError::Bad { detail: format!("an answer over {max} bytes") });
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// The last answer of the releases API, kept for its ETag.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Cache {
    pub etag: String,
    pub body: String,
}

/// The latest release. Returns the new answer to keep when GitHub sent one
/// (None when it said "not modified" and the kept one was used).
pub async fn latest(client: &Client, cache: Option<&Cache>) -> Result<(Release, Option<Cache>), NetError> {
    let url = format!("{API}/repos/{REPO}/releases/latest");
    let mut use_cache = cache.filter(|c| !c.etag.is_empty());
    loop {
        let mut req = client
            .get(&url)
            .header(header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .timeout(Duration::from_secs(25));
        if let Some(c) = use_cache {
            req = req.header(header::IF_NONE_MATCH, c.etag.as_str());
        }
        let resp = req.send().await?;
        let status = resp.status();
        let (body, fresh) = if status == StatusCode::NOT_MODIFIED && use_cache.is_some() {
            (use_cache.map(|c| c.body.clone()).unwrap_or_default(), None)
        } else if status.is_success() {
            let etag = resp.headers().get(header::ETAG).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
            let bytes = read_capped(resp, 4 << 20).await?;
            let text = String::from_utf8(bytes).map_err(|_| NetError::Bad { detail: "the release JSON is not UTF-8".into() })?;
            (text.clone(), Some(Cache { etag, body: text }))
        } else if status == StatusCode::NOT_FOUND {
            return Err(NetError::Bad { detail: "the repository has no published release".into() });
        } else {
            return Err(refused(status, resp.headers()));
        };
        let mut rel = match release::parse_release(body.as_bytes()) {
            Ok(r) => r,
            // A kept answer that no longer reads: ask again without it.
            Err(_) if fresh.is_none() => {
                use_cache = None;
                continue;
            }
            Err(detail) => return Err(NetError::Bad { detail }),
        };
        if rel.sha.is_empty() {
            rel.sha = tag_commit(client, &rel.tag).await.unwrap_or_default();
        }
        return Ok((rel, fresh));
    }
}

/// The commit a tag points at, for a release whose target is a branch name.
async fn tag_commit(client: &Client, tag: &str) -> Result<String, NetError> {
    let resp = client
        .get(format!("{API}/repos/{REPO}/commits/{tag}"))
        .header(header::ACCEPT, "application/vnd.github.sha")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .timeout(Duration::from_secs(25))
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(refused(resp.status(), resp.headers()));
    }
    let s = String::from_utf8_lossy(&read_capped(resp, 256).await?).trim().to_ascii_lowercase();
    if release::is_sha(&s) {
        Ok(s)
    } else {
        Err(NetError::Bad { detail: "not a commit".into() })
    }
}

fn checked_url(url: &str) -> Result<Url, NetError> {
    let u = Url::parse(url).map_err(|e| NetError::Bad { detail: e.to_string() })?;
    if !allowed(&u) {
        return Err(NetError::Bad { detail: format!("not a GitHub address: {url}") });
    }
    Ok(u)
}

/// A small file (the checksum list), at most `max` bytes.
pub async fn fetch_small(client: &Client, url: &str, max: usize) -> Result<Vec<u8>, NetError> {
    let u = checked_url(url)?;
    let resp = client.get(u).timeout(Duration::from_secs(30)).send().await?;
    if !resp.status().is_success() {
        return Err(refused(resp.status(), resp.headers()));
    }
    read_capped(resp, max).await
}

/// What a partial download is of, kept next to it (".part.json"): a partial
/// file is continued only for the very same asset.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartMeta {
    pub asset_id: u64,
    pub size: u64,
    pub sha256: String,
}

pub fn meta_path(part: &Path) -> PathBuf {
    let mut s = part.as_os_str().to_owned();
    s.push(".json");
    PathBuf::from(s)
}

#[derive(Debug)]
pub enum DownloadError {
    Net(NetError),
    Io(io::Error),
    Cancelled,
}

impl From<io::Error> for DownloadError {
    fn from(e: io::Error) -> Self {
        DownloadError::Io(e)
    }
}

impl From<DownloadError> for Failure {
    fn from(e: DownloadError) -> Self {
        match e {
            DownloadError::Net(n) => n.into(),
            DownloadError::Io(e) => e.into(),
            DownloadError::Cancelled => Failure::new("cancelled", ""),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Downloaded {
    /// Bytes that were already there from an earlier, interrupted download.
    pub resumed_from: u64,
    /// Whether the server answered a Range request with 206 at least once.
    pub ranged: bool,
}

/// Where a partial file can be continued from: its length when it is of the
/// same asset, else 0 (the old partial file is removed and the meta written).
fn start_offset(part: &Path, meta: &PartMeta) -> io::Result<u64> {
    let mpath = meta_path(part);
    let same = fs::read(&mpath).ok().and_then(|b| serde_json::from_slice::<PartMeta>(&b).ok()).is_some_and(|m| m == *meta);
    if same {
        if let Ok(m) = fs::metadata(part) {
            if m.is_file() && m.len() <= meta.size {
                return Ok(m.len());
            }
        }
    }
    match fs::remove_file(part) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    fs::write(&mpath, serde_json::to_vec(meta).map_err(io::Error::other)?)?;
    Ok(0)
}

/// "bytes 100-199/155055975" -> (100, 199, 155055975).
fn content_range(headers: &HeaderMap) -> Option<(u64, u64, u64)> {
    let v = headers.get(header::CONTENT_RANGE)?.to_str().ok()?;
    let rest = v.trim().strip_prefix("bytes ")?;
    let (range, total) = rest.split_once('/')?;
    let (a, b) = range.split_once('-')?;
    Some((a.trim().parse().ok()?, b.trim().parse().ok()?, total.trim().parse().ok()?))
}

/// Downloads `url` into `part`, continuing what is there for the same asset.
/// Up to 5 network failures in a row are retried, each from where it
/// stopped; `progress` gets (bytes on disk, total). A cancel keeps the
/// partial file, so the next try continues it.
pub async fn download(
    client: &Client,
    url: &str,
    part: &Path,
    meta: &PartMeta,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(u64, u64) + Send),
) -> Result<Downloaded, DownloadError> {
    let u = checked_url(url).map_err(DownloadError::Net)?;
    download_from(client, u, part, meta, cancel, progress).await
}

/// download() past the address check (the tests' local server is plain HTTP).
async fn download_from(
    client: &Client,
    u: Url,
    part: &Path,
    meta: &PartMeta,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(u64, u64) + Send),
) -> Result<Downloaded, DownloadError> {
    let mut have = start_offset(part, meta)?;
    let mut out = Downloaded { resumed_from: have, ranged: false };
    progress(have, meta.size);
    let mut failures = 0u32;
    while have < meta.size {
        if cancel.load(Ordering::SeqCst) {
            return Err(DownloadError::Cancelled);
        }
        let before = have;
        match pull(client, &u, part, &mut have, meta.size, cancel, progress, &mut out.ranged).await {
            Ok(()) => {}
            Err(DownloadError::Net(e)) if retryable(&e) => {
                failures = if have > before { 1 } else { failures + 1 };
                if failures > 5 {
                    return Err(DownloadError::Net(e));
                }
                let wait = Duration::from_secs(1 << (failures - 1).min(4));
                let until = Instant::now() + wait;
                while Instant::now() < until {
                    if cancel.load(Ordering::SeqCst) {
                        return Err(DownloadError::Cancelled);
                    }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
            Err(e) => return Err(e),
        }
    }
    Ok(out)
}

fn retryable(e: &NetError) -> bool {
    match e {
        NetError::Offline { .. } => true,
        NetError::Http { status } => *status >= 500 || *status == 408,
        _ => false,
    }
}

#[allow(clippy::too_many_arguments)]
async fn pull(
    client: &Client,
    url: &Url,
    part: &Path,
    have: &mut u64,
    size: u64,
    cancel: &AtomicBool,
    progress: &mut (dyn FnMut(u64, u64) + Send),
    ranged: &mut bool,
) -> Result<(), DownloadError> {
    let mut req = client.get(url.clone()).header(header::ACCEPT, "application/octet-stream");
    if *have > 0 {
        req = req.header(header::RANGE, format!("bytes={}-", *have));
    }
    let mut resp = req.send().await.map_err(|e| DownloadError::Net(e.into()))?;
    let status = resp.status();
    let start = match status {
        StatusCode::PARTIAL_CONTENT if *have > 0 => match content_range(resp.headers()) {
            Some((first, last, total)) if first == *have && last + 1 == size && total == size => {
                *ranged = true;
                *have
            }
            // Not the part that was asked for: start the file over.
            _ => {
                truncate(part, 0)?;
                *have = 0;
                return Ok(());
            }
        },
        StatusCode::OK => {
            if let Some(n) = resp.content_length() {
                if n != size {
                    return Err(DownloadError::Net(NetError::Bad { detail: format!("the server sends {n} bytes, the release says {size}") }));
                }
            }
            0
        }
        // The partial file is not a start of the asset (it changed size):
        // start over. Only as the answer to a Range request: a 416 without one
        // would have the download ask again and again.
        StatusCode::RANGE_NOT_SATISFIABLE if *have > 0 => {
            truncate(part, 0)?;
            *have = 0;
            return Ok(());
        }
        s => return Err(DownloadError::Net(refused(s, resp.headers()))),
    };
    let mut file = OpenOptions::new().create(true).write(true).truncate(false).open(part)?;
    file.set_len(start)?;
    file.seek(SeekFrom::Start(start))?;
    *have = start;
    progress(*have, size);
    let mut last_data = Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            file.flush()?;
            return Err(DownloadError::Cancelled);
        }
        // Short waits so a cancel is seen at once; chunk() loses nothing when dropped.
        let chunk = match tokio::time::timeout(Duration::from_millis(250), resp.chunk()).await {
            Err(_) => {
                if last_data.elapsed() > STALL {
                    return Err(DownloadError::Net(NetError::Offline { detail: "no data for 30 seconds".into() }));
                }
                continue;
            }
            Ok(Err(e)) => return Err(DownloadError::Net(e.into())),
            Ok(Ok(None)) => break,
            Ok(Ok(Some(c))) => c,
        };
        last_data = Instant::now();
        if *have + chunk.len() as u64 > size {
            return Err(DownloadError::Net(NetError::Bad { detail: "more bytes than the release says".into() }));
        }
        file.write_all(&chunk)?;
        *have += chunk.len() as u64;
        progress(*have, size);
    }
    file.flush()?;
    if *have < size {
        return Err(DownloadError::Net(NetError::Offline { detail: "the connection closed early".into() }));
    }
    Ok(())
}

fn truncate(part: &Path, len: u64) -> io::Result<()> {
    let f = OpenOptions::new().create(true).write(true).truncate(false).open(part)?;
    f.set_len(len)
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    #[test]
    fn only_github_over_https() {
        for ok in [
            "https://api.github.com/repos/Wranked1/DDNet-AI/releases/latest",
            "https://github.com/Wranked1/DDNet-AI/releases/download/v1/ddnet-ai.zip",
            "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sp=r",
            "https://GitHub.com/x",
        ] {
            assert!(allowed(&Url::parse(ok).unwrap()), "{ok}");
        }
        for bad in [
            "http://github.com/x",
            "https://github.com:8443/x",
            "https://user@github.com/x",
            "https://github.com.evil.example/x",
            "https://evilgithub.com/x",
            "https://raw.githubusercontent.com/x",
            "https://example.com/github.com",
            "file:///C:/x",
        ] {
            assert!(!allowed(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn rate_limit_and_ranges() {
        let mut h = HeaderMap::new();
        h.insert("x-ratelimit-remaining", HeaderValue::from_static("0"));
        h.insert("x-ratelimit-reset", HeaderValue::from_static("1795818291"));
        assert_eq!(refused(StatusCode::FORBIDDEN, &h), NetError::RateLimited { reset: Some(1_795_818_291) });
        assert_eq!(refused(StatusCode::FORBIDDEN, &HeaderMap::new()), NetError::Http { status: 403 });
        assert!(matches!(refused(StatusCode::TOO_MANY_REQUESTS, &HeaderMap::new()), NetError::RateLimited { reset: None }));
        let mut r = HeaderMap::new();
        r.insert(header::CONTENT_RANGE, HeaderValue::from_static("bytes 100-199/155055975"));
        assert_eq!(content_range(&r), Some((100, 199, 155_055_975)));
        r.insert(header::CONTENT_RANGE, HeaderValue::from_static("bytes */155055975"));
        assert_eq!(content_range(&r), None);
    }

    /// A local HTTP server for download tests: every request gets the answer
    /// `answer` gives for (its number, its Range header); the Range headers
    /// seen are kept in order.
    fn server(answer: impl Fn(usize, Option<&str>) -> Vec<u8> + Send + 'static) -> (Url, std::sync::Arc<std::sync::Mutex<Vec<Option<String>>>>) {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/ddnet-ai.zip", listener.local_addr().unwrap())).unwrap();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for (i, conn) in listener.incoming().enumerate() {
                let Ok(mut conn) = conn else { continue };
                let mut reader = BufReader::new(conn.try_clone().unwrap());
                let mut range = None;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                    if let Some((k, v)) = line.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("range") {
                            range = Some(v.trim().to_string());
                        }
                    }
                }
                log.lock().unwrap().push(range.clone());
                let _ = conn.write_all(&answer(i, range.as_deref()));
            }
        });
        (url, seen)
    }

    fn answer(status: &str, headers: &[String], body: &[u8], length: bool) -> Vec<u8> {
        let mut out = format!("HTTP/1.1 {status}\r\nConnection: close\r\n");
        if length {
            out.push_str(&format!("Content-Length: {}\r\n", body.len()));
        }
        for h in headers {
            out.push_str(&format!("{h}\r\n"));
        }
        out.push_str("\r\n");
        let mut out = out.into_bytes();
        out.extend_from_slice(body);
        out
    }

    const BODY: &[u8] = b"0123456789";

    /// Downloads from the local server over a partial file holding `partial`.
    fn fetch(url: &Url, tag: &str, partial: &[u8]) -> (Result<Downloaded, DownloadError>, Vec<u8>) {
        let d = std::env::temp_dir().join(format!("loader-dl-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let part = d.join("ddnet-ai.zip.part");
        let meta = PartMeta { asset_id: 1, size: BODY.len() as u64, sha256: "ab".into() };
        assert_eq!(start_offset(&part, &meta).unwrap(), 0);
        fs::write(&part, partial).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let client = Client::builder().no_proxy().build().unwrap();
        let cancel = AtomicBool::new(false);
        let r = rt.block_on(download_from(&client, url.clone(), &part, &meta, &cancel, &mut |_, _| {}));
        let got = fs::read(&part).unwrap_or_default();
        let _ = fs::remove_dir_all(&d);
        (r, got)
    }

    #[test]
    fn a_resumed_download_takes_only_the_part_asked_for() {
        // the right part: appended
        let (url, seen) = server(|_, range| match range {
            Some("bytes=5-") => answer("206 Partial Content", &["Content-Range: bytes 5-9/10".into()], &BODY[5..], true),
            _ => answer("500 Internal Server Error", &[], b"", true),
        });
        let (r, got) = fetch(&url, "206", b"01234");
        let r = r.unwrap();
        assert_eq!((r.resumed_from, r.ranged), (5, true));
        assert_eq!(got, BODY);
        assert_eq!(*seen.lock().unwrap(), vec![Some("bytes=5-".to_string())]);

        // a 206 of another part: the file starts over with a plain request
        let (url, seen) = server(|_, range| match range {
            Some(_) => answer("206 Partial Content", &["Content-Range: bytes 0-9/10".into()], BODY, true),
            None => answer("200 OK", &[], BODY, true),
        });
        let (r, got) = fetch(&url, "206bad", b"01234");
        assert!(!r.unwrap().ranged);
        assert_eq!(got, BODY);
        assert_eq!(*seen.lock().unwrap(), vec![Some("bytes=5-".to_string()), None]);

        // 416, the partial file is not a start of the asset: starts over
        let (url, seen) = server(|_, range| match range {
            Some(_) => answer("416 Range Not Satisfiable", &["Content-Range: bytes */10".into()], b"", true),
            None => answer("200 OK", &[], BODY, true),
        });
        let (r, got) = fetch(&url, "416", b"01234");
        assert!(r.is_ok());
        assert_eq!(got, BODY);
        assert_eq!(*seen.lock().unwrap(), vec![Some("bytes=5-".to_string()), None]);

        // 200 to a Range request: the whole file, written over the partial one
        let (url, seen) = server(|_, _| answer("200 OK", &[], BODY, true));
        let (r, got) = fetch(&url, "200", b"XXXXX");
        assert!(!r.unwrap().ranged);
        assert_eq!(got, BODY);
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_download_refuses_what_is_not_the_asset() {
        // a whole answer of another size
        let (url, seen) = server(|_, _| answer("200 OK", &[], b"0123456789AB", true));
        let (r, _) = fetch(&url, "len", b"");
        assert!(matches!(r, Err(DownloadError::Net(NetError::Bad { ref detail })) if detail.contains("12 bytes")), "{r:?}");
        assert_eq!(seen.lock().unwrap().len(), 1, "not asked again");

        // no length given, more bytes than the asset has
        let (url, _) = server(|_, _| answer("200 OK", &[], b"0123456789AB", false));
        let (r, _) = fetch(&url, "more", b"");
        assert!(matches!(r, Err(DownloadError::Net(NetError::Bad { ref detail })) if detail.contains("more bytes")), "{r:?}");

        // 416 or 206 without a Range request: an error, never a loop of requests
        for status in ["416 Range Not Satisfiable", "206 Partial Content"] {
            let (url, seen) = server(move |_, _| answer(status, &["Content-Range: bytes 0-9/10".into()], b"", true));
            let (r, _) = fetch(&url, "norange", b"");
            let code: u16 = status[..3].parse().unwrap();
            assert!(matches!(r, Err(DownloadError::Net(NetError::Http { status })) if status == code), "{r:?}");
            assert_eq!(seen.lock().unwrap().len(), 1);
        }
    }

    #[test]
    fn a_partial_file_continues_only_for_the_same_asset() {
        let d = std::env::temp_dir().join(format!("loader-part-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        let part = d.join("ddnet-ai.zip.part");
        let meta = PartMeta { asset_id: 7, size: 10, sha256: "aa".into() };
        assert_eq!(start_offset(&part, &meta).unwrap(), 0);
        fs::write(&part, b"12345").unwrap();
        assert_eq!(start_offset(&part, &meta).unwrap(), 5);
        // another asset: the partial file goes
        let other = PartMeta { asset_id: 8, ..meta.clone() };
        assert_eq!(start_offset(&part, &other).unwrap(), 0);
        assert!(!part.exists());
        // longer than the asset: starts over
        fs::write(&part, b"12345678901").unwrap();
        assert_eq!(start_offset(&part, &other).unwrap(), 0);
        let _ = fs::remove_dir_all(&d);
    }
}
