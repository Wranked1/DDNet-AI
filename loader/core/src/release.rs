//! What the loader knows about the latest release and about the install, and
//! how the two compare. No network here: the JSON comes from net.rs.

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::{EXE, REPO, STAMP, SUMS_NAME, ZIP_NAME};

/// One file of the release.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asset {
    pub id: u64,
    pub name: String,
    pub size: u64,
    pub url: String,
    /// GitHub's own "sha256:<hex>" of the file, when the API gives one.
    pub digest: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Release {
    pub tag: String,
    /// The commit the release was built from, which is the zip's .version
    /// (the release is created with that commit as its target).
    /// Empty when GitHub did not say.
    pub sha: String,
    /// RFC 3339 as GitHub gives it, "2026-11-21T22:12:51Z".
    pub published_at: String,
    pub body: String,
    pub zip: Asset,
    pub sums: Asset,
}

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    #[serde(default)]
    target_commitish: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<ApiAsset>,
}

#[derive(Deserialize)]
struct ApiAsset {
    id: u64,
    name: String,
    size: u64,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
    #[serde(default)]
    state: Option<String>,
}

pub fn is_sha(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Reads GET /repos/{REPO}/releases/latest. The zip and the checksum file must
/// both be there, uploaded, and served from this repository's own release
/// download address for this tag: the loader downloads nothing else.
pub fn parse_release(json: &[u8]) -> Result<Release, String> {
    let r: ApiRelease = serde_json::from_slice(json).map_err(|e| format!("the release JSON: {e}"))?;
    if r.draft || r.prerelease {
        return Err("the latest release is a draft or a pre-release".into());
    }
    let tag_ok = !r.tag_name.is_empty() && r.tag_name.len() <= 100 && r.tag_name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    if !tag_ok {
        return Err(format!("an unexpected tag {:?}", r.tag_name));
    }
    let base = format!("https://github.com/{REPO}/releases/download/{}/", r.tag_name);
    let pick = |name: &str, max: u64| -> Result<Asset, String> {
        let a = r.assets.iter().find(|a| a.name == name).ok_or_else(|| format!("the release has no {name}"))?;
        if a.state.as_deref().is_some_and(|s| s != "uploaded") {
            return Err(format!("{name} is not fully uploaded"));
        }
        if a.browser_download_url != format!("{base}{name}") {
            return Err(format!("{name} is not served from this repository's release"));
        }
        if a.size == 0 || a.size > max {
            return Err(format!("{name} has an unexpected size ({} bytes)", a.size));
        }
        Ok(Asset { id: a.id, name: a.name.clone(), size: a.size, url: a.browser_download_url.clone(), digest: a.digest.clone() })
    };
    let zip = pick(ZIP_NAME, 4 << 30)?;
    let sums = pick(SUMS_NAME, 64 << 10)?;
    let sha = if is_sha(&r.target_commitish) { r.target_commitish.to_ascii_lowercase() } else { String::new() };
    Ok(Release {
        tag: r.tag_name,
        sha,
        published_at: r.published_at.unwrap_or_default(),
        body: r.body.unwrap_or_default(),
        zip,
        sums,
    })
}

/// A release the loader itself laid out (kept in loader.json): which one,
/// the commit it stamped, and where. GitHub's own times only, no local clock.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Laid {
    pub dir: PathBuf,
    pub tag: String,
    pub sha: String,
    pub published_at: String,
}

/// The install folder as it is: the launcher and the window it opens there
/// or not, and the commit in .version with the time it was written.
#[derive(Clone, Debug, Default)]
pub struct Installed {
    /// DDNet AI.exe and app-win\DDNet AI.exe both there: something to launch.
    pub exe: bool,
    pub version: String,
    pub stamped_at: Option<SystemTime>,
}

pub fn installed(dir: &Path) -> Installed {
    let exe = dir.join(EXE).is_file() && dir.join("app-win").join(EXE).is_file();
    let stamp = dir.join(STAMP);
    let mut text = String::new();
    let version = File::open(&stamp)
        .and_then(|f| f.take(256).read_to_string(&mut text))
        .ok()
        .map(|_| text.trim().to_ascii_lowercase())
        .filter(|s| is_sha(s))
        .unwrap_or_default();
    let stamped_at = std::fs::metadata(&stamp).and_then(|m| m.modified()).ok();
    Installed { exe, version, stamped_at }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Relation {
    /// Nothing installed: Install.
    None,
    /// The release itself: Launch.
    Same,
    /// The bot updated itself past the release: Launch.
    Newer,
    /// An install from before the release: Update.
    Older,
    /// Unstamped (half laid out) or no way to tell: Update, Launch still offered.
    Unknown,
}

/// How the install stands against the release. The bot updates itself to the
/// newest commit of the public main branch and writes that commit to
/// .version, so a stamp that is not the release's commit is either such a
/// self-update made after the release came out (nothing to download: main
/// had reached the release's commit before the release was published) or an
/// install from before it. When the loader laid this very commit out itself
/// (`laid`, for this folder) and it is still there, the releases' own tags
/// and publish times tell which; otherwise when the stamp was written does
/// (the local clock against GitHub's).
pub fn relation(inst: &Installed, rel: &Release, laid: Option<&Laid>) -> Relation {
    if !inst.exe {
        return Relation::None;
    }
    if inst.version.is_empty() {
        return Relation::Unknown;
    }
    if !rel.sha.is_empty() && inst.version == rel.sha {
        return Relation::Same;
    }
    if let Some(l) = laid.filter(|l| l.sha == inst.version) {
        if l.tag == rel.tag {
            // the very release, unless its tag now points at another commit
            return if rel.sha.is_empty() { Relation::Same } else { Relation::Older };
        }
        return match (parse_rfc3339(&l.published_at), parse_rfc3339(&rel.published_at)) {
            (Some(a), Some(b)) if a > b => Relation::Newer,
            (Some(_), Some(_)) => Relation::Older,
            _ => Relation::Unknown,
        };
    }
    let stamped = inst.stamped_at.and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64);
    match (stamped, parse_rfc3339(&rel.published_at)) {
        (Some(t), Some(p)) if t > p => Relation::Newer,
        (Some(_), Some(_)) => Relation::Older,
        _ => Relation::Unknown,
    }
}

/// "2026-11-21T22:12:51Z" (fractions and a numeric offset allowed) to unix seconds.
pub fn parse_rfc3339(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i64> { s.get(from..to)?.parse::<u32>().ok().map(i64::from) };
    let (y, mo, d, h, mi, se) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let mut rest = &s[19..];
    if let Some(frac) = rest.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return None;
        }
        rest = &frac[digits..];
    }
    let offset = match rest {
        "Z" | "z" => 0,
        _ if rest.len() == 6 && matches!(rest.get(..1), Some("+" | "-")) && rest.get(3..4) == Some(":") => {
            let oh: i64 = rest.get(1..3)?.parse().ok()?;
            let om: i64 = rest.get(4..6)?.parse().ok()?;
            let o = oh * 3600 + om * 60;
            if rest.starts_with('+') { o } else { -o }
        }
        _ => return None,
    };
    // days from 1970-01-01 (H. Hinnant's days_from_civil)
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = if mo > 2 { mo - 3 } else { mo + 9 };
    let doy = (153 * m + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + h * 3600 + mi * 60 + se - offset)
}

/// The release's "what is new" line in the window's language: the first
/// bullet under "Что нового" (Russian) or "What is new" (English), with the
/// markdown taken out. Empty when the notes have no such section.
pub fn notes_line(body: &str, ru: bool) -> String {
    let heads: &[&str] = if ru { &["что нового", "что изменилось"] } else { &["what is new", "what's new", "what changed"] };
    let mut inside = false;
    for line in body.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let bullet = t.strip_prefix("- ").or_else(|| t.strip_prefix("* "));
        let plain = plain_text(t.trim_start_matches('#').trim());
        if !inside {
            if bullet.is_none() && heads.iter().any(|h| plain.to_lowercase().starts_with(h)) {
                inside = true;
            }
            continue;
        }
        match bullet {
            Some(item) => return clip(&plain_text(item), 300),
            // another heading or paragraph before any bullet: no line
            None => return String::new(),
        }
    }
    String::new()
}

/// Markdown to text: **bold**, __bold__, `code` and [text](link) lose their marks.
fn plain_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(open) = rest.find('[') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        match after.find("](") {
            Some(close) if !after[..close].contains('[') => {
                let tail = &after[close + 2..];
                match tail.find(')') {
                    Some(end) => {
                        out.push_str(&after[..close]);
                        rest = &tail[end + 1..];
                    }
                    None => {
                        out.push('[');
                        rest = after;
                    }
                }
            }
            _ => {
                out.push('[');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out.replace("**", "").replace("__", "").replace('`', "")
}

fn clip(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars - 1).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const SHA: &str = "3db4d4b39f1ab6663d1ecf9482f19a135a00e952";

    // The shape of GET /repos/Wranked1/DDNet-AI/releases/latest for v2026.11.21.2, trimmed.
    fn api_json(tag: &str, url_tag: &str, commitish: &str) -> String {
        format!(
            r#"{{"tag_name":"{tag}","target_commitish":"{commitish}","draft":false,"prerelease":false,
            "published_at":"2026-11-21T22:12:51Z","body":"Скачай **ddnet-ai.zip**",
            "assets":[
              {{"id":777027828,"name":"ddnet-ai-linux.tar.gz","size":124934381,"state":"uploaded","digest":"sha256:5375","browser_download_url":"https://github.com/Wranked1/DDNet-AI/releases/download/{url_tag}/ddnet-ai-linux.tar.gz"}},
              {{"id":777027830,"name":"ddnet-ai.zip","size":155055975,"state":"uploaded","digest":"sha256:44fc","browser_download_url":"https://github.com/Wranked1/DDNet-AI/releases/download/{url_tag}/ddnet-ai.zip"}},
              {{"id":777029914,"name":"SHA256SUMS.txt","size":167,"state":"uploaded","browser_download_url":"https://github.com/Wranked1/DDNet-AI/releases/download/{url_tag}/SHA256SUMS.txt"}}
            ]}}"#
        )
    }

    #[test]
    fn parses_the_latest_release() {
        let r = parse_release(api_json("v2026.11.21.2", "v2026.11.21.2", SHA).as_bytes()).unwrap();
        assert_eq!(r.tag, "v2026.11.21.2");
        assert_eq!(r.sha, SHA);
        assert_eq!(r.zip.size, 155_055_975);
        assert_eq!(r.zip.id, 777_027_830);
        assert_eq!(r.zip.digest.as_deref(), Some("sha256:44fc"));
        assert_eq!(r.sums.url, "https://github.com/Wranked1/DDNet-AI/releases/download/v2026.11.21.2/SHA256SUMS.txt");
        // a branch name instead of a commit: the sha is looked up separately
        assert_eq!(parse_release(api_json("v1", "v1", "main").as_bytes()).unwrap().sha, "");
    }

    #[test]
    fn takes_its_two_files_from_a_release_with_the_installer() {
        // a release with the installer: four files, the installer listed first
        let installer = r#""assets":[
              {"id":1,"name":"DDNet-AI-Installer.exe","size":9364992,"state":"uploaded","browser_download_url":"https://github.com/Wranked1/DDNet-AI/releases/download/v1/DDNet-AI-Installer.exe"},"#;
        let json = api_json("v1", "v1", SHA).replacen("\"assets\":[", installer, 1);
        assert_eq!(json.matches("\"name\"").count(), 4);
        let r = parse_release(json.as_bytes()).unwrap();
        assert_eq!((r.zip.name.as_str(), r.zip.id), (ZIP_NAME, 777_027_830));
        assert_eq!((r.sums.name.as_str(), r.sums.id), (SUMS_NAME, 777_029_914));
        // an installer asset that is still uploading does not hold the release up
        let busy = json.replacen("\"state\":\"uploaded\"", "\"state\":\"starter\"", 1);
        assert!(busy.contains("\"DDNet-AI-Installer.exe\",\"size\":9364992,\"state\":\"starter\""));
        assert_eq!(parse_release(busy.as_bytes()).unwrap().zip.id, 777_027_830);
    }

    #[test]
    fn refuses_foreign_or_odd_releases() {
        // served from another tag's folder
        assert!(parse_release(api_json("v2", "v1", SHA).as_bytes()).is_err());
        // a tag that would change the address
        assert!(parse_release(api_json("v1/../x", "v1/../x", SHA).as_bytes()).is_err());
        let other = api_json("v1", "v1", SHA).replace("github.com/Wranked1/DDNet-AI", "github.com/someone/DDNet-AI");
        assert!(parse_release(other.as_bytes()).is_err());
        let plain_http = api_json("v1", "v1", SHA).replace("https://", "http://");
        assert!(parse_release(plain_http.as_bytes()).is_err());
        let no_sums = api_json("v1", "v1", SHA).replace("\"SHA256SUMS.txt\"", "\"OTHER.txt\"");
        assert!(parse_release(no_sums.as_bytes()).is_err());
        let half = api_json("v1", "v1", SHA).replacen("\"uploaded\",\"digest\":\"sha256:44fc\"", "\"starter\",\"digest\":\"sha256:44fc\"", 1);
        assert!(parse_release(half.as_bytes()).is_err());
        let pre = api_json("v1", "v1", SHA).replace("\"prerelease\":false", "\"prerelease\":true");
        assert!(parse_release(pre.as_bytes()).is_err());
        assert!(parse_release(b"{\"message\":\"API rate limit exceeded\"}").is_err());
    }

    fn rel() -> Release {
        parse_release(api_json("v2026.11.21.2", "v2026.11.21.2", SHA).as_bytes()).unwrap()
    }

    #[test]
    fn relation_of_install_and_release() {
        let published = UNIX_EPOCH + Duration::from_secs(parse_rfc3339("2026-11-21T22:12:51Z").unwrap() as u64);
        let r = rel();
        let none = Installed::default();
        assert_eq!(relation(&none, &r, None), Relation::None);
        let same = Installed { exe: true, version: SHA.into(), stamped_at: Some(published - Duration::from_secs(600)) };
        assert_eq!(relation(&same, &r, None), Relation::Same);
        let other = "0123456789012345678901234567890123456789".to_string();
        let newer = Installed { exe: true, version: other.clone(), stamped_at: Some(published + Duration::from_secs(3600)) };
        assert_eq!(relation(&newer, &r, None), Relation::Newer);
        let older = Installed { exe: true, version: other.clone(), stamped_at: Some(published - Duration::from_secs(3600)) };
        assert_eq!(relation(&older, &r, None), Relation::Older);
        let unstamped = Installed { exe: true, version: String::new(), stamped_at: None };
        assert_eq!(relation(&unstamped, &r, None), Relation::Unknown);
        // .version without the launcher next to it is no install
        let stamp_only = Installed { exe: false, version: SHA.into(), stamped_at: None };
        assert_eq!(relation(&stamp_only, &r, None), Relation::None);
    }

    #[test]
    fn relation_of_a_release_the_loader_laid_out() {
        let published = UNIX_EPOCH + Duration::from_secs(parse_rfc3339("2026-11-21T22:12:51Z").unwrap() as u64);
        let r = rel();
        let other = "0123456789012345678901234567890123456789".to_string();
        let laid = |tag: &str, at: &str| Laid { dir: PathBuf::from("C:\\DDNet AI"), tag: tag.into(), sha: other.clone(), published_at: at.into() };
        // an earlier release laid out, the clock wrong by hours: still Older
        let skewed = Installed { exe: true, version: other.clone(), stamped_at: Some(published + Duration::from_secs(7200)) };
        assert_eq!(relation(&skewed, &r, None), Relation::Newer, "the clock alone is fooled");
        assert_eq!(relation(&skewed, &r, Some(&laid("v2026.11.20.1", "2026-11-20T10:00:00Z"))), Relation::Older);
        // a later release than the one GitHub now calls latest (that one was taken down)
        let early = Installed { stamped_at: Some(published - Duration::from_secs(7200)), ..skewed.clone() };
        assert_eq!(relation(&early, &r, Some(&laid("v2026.11.22.1", "2026-11-22T10:00:00Z"))), Relation::Newer);
        // the same tag: the same release, unless the tag moved to another commit
        let mut moved = r.clone();
        assert_eq!(relation(&skewed, &moved, Some(&laid(&r.tag, &r.published_at))), Relation::Older);
        moved.sha = String::new();
        assert_eq!(relation(&skewed, &moved, Some(&laid(&r.tag, &r.published_at))), Relation::Same);
        // the bot updated itself since: its stamp is not the laid commit, the clock decides
        let mut l = laid("v2026.11.20.1", "2026-11-20T10:00:00Z");
        l.sha = SHA.to_uppercase();
        assert_eq!(relation(&skewed, &r, Some(&l)), Relation::Newer);
    }

    #[test]
    fn reads_the_folder() {
        let dir = std::env::temp_dir().join(format!("loader-inst-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!installed(&dir).exe);
        std::fs::write(dir.join(EXE), b"MZ").unwrap();
        // the launcher without the window it opens is no install
        assert!(!installed(&dir).exe);
        std::fs::create_dir_all(dir.join("app-win")).unwrap();
        std::fs::write(dir.join("app-win").join(EXE), b"MZ").unwrap();
        std::fs::write(dir.join(STAMP), format!("{}\r\n", SHA.to_uppercase())).unwrap();
        let i = installed(&dir);
        assert!(i.exe);
        assert_eq!(i.version, SHA);
        assert!(i.stamped_at.is_some());
        std::fs::write(dir.join(STAMP), "not a commit").unwrap();
        assert_eq!(installed(&dir).version, "");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rfc3339() {
        assert_eq!(parse_rfc3339("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_rfc3339("2026-11-21T22:12:51Z"), Some(1_795_299_171));
        assert_eq!(parse_rfc3339("2000-02-29T12:00:00.123Z"), Some(951_825_600));
        assert_eq!(parse_rfc3339("2026-11-22T01:12:51+03:00"), Some(1_795_299_171));
        assert_eq!(parse_rfc3339("2026-11-21T22:12:51"), None);
        assert_eq!(parse_rfc3339("2026-13-21T22:12:51Z"), None);
        assert_eq!(parse_rfc3339(""), None);
        assert_eq!(parse_rfc3339("2026-11-21T22:12:51.Z"), None);
    }

    #[test]
    fn the_notes_line() {
        let body = "Скачай **ddnet-ai.zip**, распакуй и запусти `DDNet AI.exe`.\n\n---\n\n**Что нового (2026.11.21.2)**\n\n- Правила в [SECURITY.md](https://x/y): **суммы** убраны.\n- второе\n\n**What is new (2026.11.21.2)**\n\n- Bug bounty rules in `SECURITY.md`: the amounts are removed.\n";
        assert_eq!(notes_line(body, true), "Правила в SECURITY.md: суммы убраны.");
        assert_eq!(notes_line(body, false), "Bug bounty rules in SECURITY.md: the amounts are removed.");
        assert_eq!(notes_line("just text\n- a bullet", false), "");
        assert_eq!(notes_line("## What's new\nA paragraph first.\n- late", false), "");
        assert_eq!(notes_line("## What's new\n\n* star bullet", false), "star bullet");
        let long = format!("## What is new\n- {}", "a".repeat(400));
        assert_eq!(notes_line(&long, false).chars().count(), 300);
        assert_eq!(plain_text("a [b] c [d](e"), "a [b] c [d](e");
    }
}
