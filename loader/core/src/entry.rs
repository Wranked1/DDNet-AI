//! The zip-slip guard: what an archive entry's name may become on disk.
//!
//! Every name is checked before anything is written. A name is taken only as
//! plain folder and file names under the one top folder of the release
//! ("ddnet-ai/"), with both "/" and "\" as separators (Windows reads either).
//! Refused, so nothing can land outside the install folder or alias another
//! file: absolute paths, drive letters and UNC prefixes, "." and ".." parts,
//! empty parts, control characters, the characters Windows forbids (":" also
//! keeps NTFS streams out), parts that end in a dot or a space (Windows drops
//! those, so ".. " would be ".."), and the reserved device names (CON, NUL,
//! COM1...).

use std::path::PathBuf;

const MAX_NAME: usize = 1024;
const MAX_PART: usize = 255;

/// The path under the install folder that `name` lays out to, with `top` (the
/// archive's one top folder) taken off. Ok(None) is the top folder itself.
pub fn safe_relative(name: &str, top: &str) -> Result<Option<PathBuf>, String> {
    if name.is_empty() {
        return Err("an entry with no name".into());
    }
    if name.len() > MAX_NAME {
        return Err(format!("a name of {} bytes", name.len()));
    }
    if name.chars().any(char::is_control) {
        return Err(format!("{name:?}: a control character"));
    }
    if name.starts_with('/') || name.starts_with('\\') {
        return Err(format!("{name:?}: an absolute path"));
    }
    let mut parts: Vec<&str> = name.split(['/', '\\']).collect();
    // A folder entry ends in a separator, which leaves one empty last part.
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    if parts.first() != Some(&top) {
        return Err(format!("{name:?}: not inside {top}/"));
    }
    let mut out = PathBuf::new();
    for part in &parts[1..] {
        check_part(part).map_err(|why| format!("{name:?}: {why}"))?;
        out.push(part);
    }
    Ok(if out.as_os_str().is_empty() { None } else { Some(out) })
}

fn check_part(p: &str) -> Result<(), &'static str> {
    if p.is_empty() {
        return Err("an empty path part");
    }
    if p == "." || p == ".." {
        return Err("a dot path part");
    }
    if p.len() > MAX_PART {
        return Err("a path part over 255 bytes");
    }
    if p.ends_with('.') || p.ends_with(' ') {
        return Err("a path part that ends in a dot or a space");
    }
    if p.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')) {
        return Err("a character Windows does not allow in names");
    }
    if reserved(p) {
        return Err("a reserved device name");
    }
    Ok(())
}

/// CON, PRN, AUX, NUL, COM0-9, LPT0-9 (with ¹²³ too), alone or with any
/// extension: Windows opens the device instead of a file.
fn reserved(p: &str) -> bool {
    let stem = p.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    for dev in ["COM", "LPT"] {
        if let Some(rest) = stem.strip_prefix(dev) {
            let mut c = rest.chars();
            if let (Some(d), None) = (c.next(), c.next()) {
                if d.is_ascii_digit() || matches!(d, '¹' | '²' | '³') {
                    return true;
                }
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(name: &str) -> Option<PathBuf> {
        safe_relative(name, "ddnet-ai").unwrap_or_else(|e| panic!("{name} refused: {e}"))
    }

    fn bad(name: &str) {
        assert!(safe_relative(name, "ddnet-ai").is_err(), "{name:?} was accepted");
    }

    #[test]
    fn takes_the_release_names() {
        assert_eq!(ok("ddnet-ai/DDNet AI.exe"), Some(PathBuf::from("DDNet AI.exe")));
        assert_eq!(ok("ddnet-ai/.version"), Some(PathBuf::from(".version")));
        assert_eq!(ok("ddnet-ai/app-win/DDNet AI.exe"), Some(["app-win", "DDNet AI.exe"].iter().collect()));
        assert_eq!(ok("ddnet-ai/node_modules/.bin/tsc"), Some(["node_modules", ".bin", "tsc"].iter().collect()));
        assert_eq!(ok("ddnet-ai/src/"), Some(PathBuf::from("src")));
        assert_eq!(ok("ddnet-ai/"), None);
        assert_eq!(ok("ddnet-ai"), None);
        assert_eq!(ok("ddnet-ai/Ник клан/скин.png"), Some(["Ник клан", "скин.png"].iter().collect()));
        // backslash as a separator inside the top folder is fine
        assert_eq!(ok("ddnet-ai\\src\\a.ts"), Some(["src", "a.ts"].iter().collect()));
        // names that only look like the bad ones
        assert!(ok("ddnet-ai/CONTRIBUTING.md").is_some());
        assert!(ok("ddnet-ai/com10.txt").is_some());
        assert!(ok("ddnet-ai/..a").is_some());
        assert!(ok("ddnet-ai/a..b").is_some());
    }

    #[test]
    fn refuses_escapes() {
        for name in [
            "",
            "../evil.exe",
            "ddnet-ai/../evil.exe",
            "ddnet-ai/src/../../evil.exe",
            "ddnet-ai\\..\\evil.exe",
            "ddnet-ai/..\\..\\evil.exe",
            "ddnet-ai/./x",
            "ddnet-ai//x",
            "/etc/passwd",
            "\\Windows\\System32\\x.dll",
            "\\\\server\\share\\x",
            "\\\\?\\C:\\x",
            "C:\\Windows\\x.dll",
            "C:/Windows/x.dll",
            "ddnet-ai/C:evil",
            "ddnet-ai/c:/x",
            "ddnet-ai/file.txt:stream",
            "ddnet-ai/a\0b",
            "ddnet-ai/a\nb",
            "ddnet-ai/.. ",
            "ddnet-ai/... ",
            "ddnet-ai/x.",
            "ddnet-ai/x ",
            "ddnet-ai/CON",
            "ddnet-ai/nul.txt",
            "ddnet-ai/src/Aux.ts",
            "ddnet-ai/COM1",
            "ddnet-ai/lpt9.log",
            "ddnet-ai/COM¹",
            "ddnet-ai/conin$",
            "ddnet-ai/a<b",
            "ddnet-ai/a|b",
            "ddnet-ai/a?b",
            "ddnet-ai/a*b",
            "ddnet-ai/a\"b",
            "other/DDNet AI.exe",
            "DDNet AI.exe",
            "DDNET-AI/x",
            "ddnet-ai-evil/x",
        ] {
            bad(name);
        }
        bad(&format!("ddnet-ai/{}", "a".repeat(256)));
        bad(&format!("ddnet-ai/{}", "a/".repeat(600)));
    }
}
