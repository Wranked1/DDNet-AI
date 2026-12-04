//! SHA-256: the release's SHA256SUMS.txt, GitHub's own asset digest, and the
//! hash of the downloaded file.

use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use sha2::{Digest, Sha256};

pub type Sum = [u8; 32];

/// 64 hex digits (either case) to bytes; anything else is None.
pub fn parse_hex(s: &str) -> Option<Sum> {
    let b = s.as_bytes();
    if b.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, pair) in b.chunks(2).enumerate() {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out[i] = (hi * 16 + lo) as u8;
    }
    Some(out)
}

pub fn to_hex(sum: &Sum) -> String {
    sum.iter().map(|b| format!("{b:02x}")).collect()
}

/// GitHub's "sha256:<hex>" digest of a release asset.
pub fn parse_digest(s: &str) -> Option<Sum> {
    parse_hex(s.trim().strip_prefix("sha256:")?)
}

/// The checksum SHA256SUMS.txt gives `name`. A line is the 64 hex digits, a
/// space, then a space or "*" (sha256sum's text and binary modes) and the
/// name; one space alone is taken too. Blank lines and # comments are
/// skipped. No line for the name, or two lines that disagree, is a refusal:
/// without one clear sum the zip is not installed.
pub fn sum_for(text: &str, name: &str) -> Result<Sum, String> {
    let mut found: Option<Sum> = None;
    for raw in text.lines() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(hex) = line.get(..64) else { continue };
        let Some(sum) = parse_hex(hex) else { continue };
        let Some(rest) = line[64..].strip_prefix(' ') else { continue };
        let file = rest.strip_prefix(' ').or_else(|| rest.strip_prefix('*')).unwrap_or(rest);
        if file != name {
            continue;
        }
        match found {
            Some(prev) if prev != sum => return Err(format!("{name} has two different sums in the checksum file")),
            _ => found = Some(sum),
        }
    }
    found.ok_or_else(|| format!("the checksum file has no line for {name}"))
}

/// The SHA-256 of a file, read in 1 MB blocks; `progress` gets the bytes read so far.
pub fn sha256_file(path: &Path, mut progress: impl FnMut(u64)) -> io::Result<Sum> {
    let mut f = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut done = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        done += n as u64;
        progress(done);
    }
    Ok(h.finalize().into())
}

pub fn sha256_bytes(data: &[u8]) -> Sum {
    Sha256::digest(data).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZIP: &str = "44fc6c02e122434c75e09a8bd2d0cdf8f7c7ae925e4c7c43fd4118e43bb4f7ec";
    const TAR: &str = "5375571ed55a5187a7485f2607eb112c6257d9c9ee60e9c25e2475f4f355d757";

    #[test]
    fn reads_the_release_file() {
        // SHA256SUMS.txt of v2026.11.21.2, byte for byte.
        let text = format!("{TAR}  ddnet-ai-linux.tar.gz\n{ZIP}  ddnet-ai.zip\n");
        assert_eq!(to_hex(&sum_for(&text, "ddnet-ai.zip").unwrap()), ZIP);
        assert_eq!(to_hex(&sum_for(&text, "ddnet-ai-linux.tar.gz").unwrap()), TAR);
    }

    #[test]
    fn reads_the_file_release_mjs_writes() {
        // The SHA256SUMS.txt the release tooling writes for the real ddnet-ai.zip
        // and ddnet-ai-linux.tar.gz of v2026.11.21.2, an installer and its build
        // record.
        const EXE: &str = "a865f02287a603f9a43ccd47b5400adb67ceda8920dfb042163d6667c7d11f5d";
        const BUILD: &str = "7f18dee51137f1f82b52188e03e1fe79f423e753b068dd5044873603a206bd49";
        let text = include_str!("testdata/SHA256SUMS.txt");
        assert_eq!(text.lines().count(), 4);
        assert_eq!(to_hex(&sum_for(text, crate::ZIP_NAME).unwrap()), ZIP);
        assert_eq!(to_hex(&sum_for(text, "ddnet-ai-linux.tar.gz").unwrap()), TAR);
        assert_eq!(to_hex(&sum_for(text, "DDNet-AI-Installer.exe").unwrap()), EXE);
        assert_eq!(to_hex(&sum_for(text, "DDNet-AI-Installer.BUILD.txt").unwrap()), BUILD);
        assert!(sum_for(text, crate::SUMS_NAME).is_err());
    }

    #[test]
    fn binary_mode_crlf_and_one_space() {
        let text = format!("# sums\r\n\r\n{} *ddnet-ai.zip\r\n", ZIP.to_uppercase());
        assert_eq!(to_hex(&sum_for(&text, "ddnet-ai.zip").unwrap()), ZIP);
        let text = format!("{ZIP} ddnet-ai.zip");
        assert_eq!(to_hex(&sum_for(&text, "ddnet-ai.zip").unwrap()), ZIP);
    }

    #[test]
    fn refuses_missing_conflicting_and_lookalike_names() {
        assert!(sum_for("", "ddnet-ai.zip").is_err());
        let both = format!("{ZIP}  ddnet-ai.zip\n{TAR}  ddnet-ai.zip\n");
        assert!(sum_for(&both, "ddnet-ai.zip").is_err());
        let same_twice = format!("{ZIP}  ddnet-ai.zip\n{ZIP}  ddnet-ai.zip\n");
        assert!(sum_for(&same_twice, "ddnet-ai.zip").is_ok());
        for name in ["ddnet-ai.zip.bak", "./ddnet-ai.zip", "dir/ddnet-ai.zip", " ddnet-ai.zip"] {
            let text = format!("{ZIP}  {name}\n");
            assert!(sum_for(&text, "ddnet-ai.zip").is_err(), "{name}");
        }
        // 63 digits, a non-hex digit, no separator
        assert!(sum_for(&format!("{}  ddnet-ai.zip", &ZIP[..63]), "ddnet-ai.zip").is_err());
        assert!(sum_for(&format!("{}g  ddnet-ai.zip", &ZIP[..63]), "ddnet-ai.zip").is_err());
        assert!(sum_for(&format!("{ZIP}ddnet-ai.zip"), "ddnet-ai.zip").is_err());
        // a multi-byte character where the hex should end does not panic
        assert!(sum_for(&format!("{}é  ddnet-ai.zip", &ZIP[..63]), "ddnet-ai.zip").is_err());
    }

    #[test]
    fn digest_and_hash() {
        assert_eq!(to_hex(&parse_digest(&format!("sha256:{ZIP}")).unwrap()), ZIP);
        assert!(parse_digest(ZIP).is_none());
        assert!(parse_digest("sha512:00").is_none());
        // the SHA-256 of "abc" (FIPS 180-2)
        assert_eq!(to_hex(&sha256_bytes(b"abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
