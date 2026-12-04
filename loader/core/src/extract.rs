//! Unzipping the release into an empty staging folder.
//!
//! Two passes: every entry is checked first (its name through
//! entry::safe_relative, no links, no encryption, the sizes within limits),
//! and only then is anything written, so a bad archive leaves nothing behind.
//! Files are created new (never opened over an existing one): a second entry
//! for the same path, or one differing only in case on Windows, is an error
//! instead of a silent overwrite. Each file must come out exactly as large as
//! its entry says; the zip reader checks every file's CRC-32 at its end.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};

use zip::ZipArchive;

use crate::Failure;

pub struct Limits {
    pub max_entries: usize,
    /// The sum of the uncompressed sizes. The release unpacks to about 340 MB.
    pub max_total: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { max_entries: 100_000, max_total: 4 << 30 }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Extracted {
    pub files: u64,
    pub bytes: u64,
}

fn unsafe_entry(detail: impl Into<String>) -> Failure {
    Failure::new("unsafe", detail)
}

fn bad_zip(e: impl std::fmt::Display) -> Failure {
    Failure::new("layout", format!("the zip cannot be read: {e}"))
}

/// Unzips `zip_path` into `dest` (an existing, empty folder), with the
/// archive's top folder `top` taken off. Names in `refuse` (first path part
/// after the top folder) are refused too. `progress` gets (entries done, entries).
pub fn extract(
    zip_path: &Path,
    dest: &Path,
    top: &str,
    refuse: &[&str],
    limits: &Limits,
    mut progress: impl FnMut(u64, u64),
) -> Result<Extracted, Failure> {
    let mut zip = ZipArchive::new(BufReader::new(File::open(zip_path)?)).map_err(bad_zip)?;
    // The reader keeps one entry per name; two entries with one name would
    // mean the archive is not what it claims, so it is refused whole.
    if zip.has_duplicate_names() {
        return Err(unsafe_entry("the zip lists a name twice"));
    }
    let count = zip.len();
    if count > limits.max_entries {
        return Err(unsafe_entry(format!("{count} entries, more than {}", limits.max_entries)));
    }

    // Pass 1: names, kinds and sizes, nothing written.
    let mut plan: Vec<(usize, PathBuf, bool, u64)> = Vec::with_capacity(count);
    let mut total: u64 = 0;
    for i in 0..count {
        let f = zip.by_index_raw(i).map_err(bad_zip)?;
        let name = f.name().map_err(bad_zip)?.into_owned();
        if f.encrypted() {
            return Err(unsafe_entry(format!("{name:?} is encrypted")));
        }
        // A link would let a later entry write through it to anywhere.
        if f.is_symlink() || f.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
            return Err(unsafe_entry(format!("{name:?} is a link")));
        }
        let is_dir = f.is_dir();
        let size = f.size();
        let Some(rel) = crate::entry::safe_relative(&name, top).map_err(unsafe_entry)? else { continue };
        if let Some(first) = rel.components().next() {
            // any case: Windows file names ignore it
            if refuse.iter().any(|r| first.as_os_str().to_str().is_some_and(|f| crate::same_name(f, r))) {
                return Err(unsafe_entry(format!("{name:?} uses a name the loader keeps for itself")));
            }
            // "SETTIN~1.JSO" can be the 8.3 short name of settings.json (or of
            // any name kept or swapped whole): no '~' at the top at all.
            if first.as_os_str().to_string_lossy().contains('~') {
                return Err(unsafe_entry(format!("{name:?} has a '~' at the top, which can be a short 8.3 name of another file")));
            }
        }
        total = total.saturating_add(size);
        if total > limits.max_total {
            return Err(unsafe_entry(format!("unpacks to more than {} MB", limits.max_total >> 20)));
        }
        plan.push((i, rel, is_dir, size));
    }

    // Pass 2: write.
    let mut out = Extracted::default();
    let n = plan.len() as u64;
    for (done, (i, rel, is_dir, size)) in plan.into_iter().enumerate() {
        let path = dest.join(&rel);
        if !path.starts_with(dest) {
            return Err(unsafe_entry(format!("{} leaves the folder", rel.display())));
        }
        if is_dir {
            fs::create_dir_all(&path)?;
        } else {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut f = zip.by_index(i).map_err(bad_zip)?;
            let mut w = match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(w) => w,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    return Err(unsafe_entry(format!("{} is in the zip twice", rel.display())));
                }
                Err(e) => return Err(e.into()),
            };
            // One byte more than declared is allowed through so a longer
            // file shows up as a mismatch instead of being cut short.
            let copied = io::copy(&mut (&mut f).take(size.saturating_add(1)), &mut w).map_err(|e| {
                if e.kind() == io::ErrorKind::InvalidData {
                    bad_zip(format!("{}: {e}", rel.display()))
                } else {
                    Failure::from(e)
                }
            })?;
            if copied != size {
                return Err(bad_zip(format!("{} is {copied} bytes, its entry says {size}", rel.display())));
            }
            out.files += 1;
            out.bytes += copied;
        }
        progress(done as u64 + 1, n);
    }
    Ok(out)
}

pub mod craft {
    //! A minimal zip writer for the tests and the window's self-test: stored
    //! entries, any name, any "made by" system and external attributes, so
    //! they can build the hostile archives a real writer would refuse to make.

    pub struct Entry<'a> {
        pub name: &'a str,
        pub data: &'a [u8],
        /// Unix mode in the external attributes (made by Unix), or None (made by DOS).
        pub unix_mode: Option<u32>,
    }

    pub fn crc32(data: &[u8]) -> u32 {
        let mut c = !0u32;
        for &b in data {
            c ^= b as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { (c >> 1) ^ 0xedb8_8320 } else { c >> 1 };
            }
        }
        !c
    }

    pub fn build(entries: &[Entry]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for e in entries {
            let at = out.len() as u32;
            let crc = crc32(e.data);
            let name = e.name.as_bytes();
            let mut local = Vec::new();
            local.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
            local.extend_from_slice(&20u16.to_le_bytes()); // version needed
            local.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 names
            local.extend_from_slice(&0u16.to_le_bytes()); // stored
            local.extend_from_slice(&0u32.to_le_bytes()); // time, date
            local.extend_from_slice(&crc.to_le_bytes());
            local.extend_from_slice(&(e.data.len() as u32).to_le_bytes());
            local.extend_from_slice(&(e.data.len() as u32).to_le_bytes());
            local.extend_from_slice(&(name.len() as u16).to_le_bytes());
            local.extend_from_slice(&0u16.to_le_bytes());
            local.extend_from_slice(name);
            out.extend_from_slice(&local);
            out.extend_from_slice(e.data);
            let (made_by, ext) = match e.unix_mode {
                Some(m) => ((3u16 << 8) | 20, m << 16),
                None => (20u16, 0u32),
            };
            central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            central.extend_from_slice(&made_by.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&0x0800u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&(e.data.len() as u32).to_le_bytes());
            central.extend_from_slice(&(e.data.len() as u32).to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes()); // extra
            central.extend_from_slice(&0u16.to_le_bytes()); // comment
            central.extend_from_slice(&0u16.to_le_bytes()); // disk
            central.extend_from_slice(&0u16.to_le_bytes()); // internal attributes
            central.extend_from_slice(&ext.to_le_bytes());
            central.extend_from_slice(&at.to_le_bytes());
            central.extend_from_slice(name);
        }
        let cd_at = out.len() as u32;
        let cd_len = central.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_len.to_le_bytes());
        out.extend_from_slice(&cd_at.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    pub fn file<'a>(name: &'a str, data: &'a [u8]) -> Entry<'a> {
        Entry { name, data, unix_mode: None }
    }
}

#[cfg(test)]
mod tests {
    use super::craft::{build, file, Entry};
    use super::*;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new(tag: &str) -> Tmp {
            let p = std::env::temp_dir().join(format!("loader-x-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&p);
            fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn run(tag: &str, entries: &[Entry]) -> (Tmp, Result<Extracted, Failure>) {
        let t = Tmp::new(tag);
        let zip = t.0.join("a.zip");
        fs::write(&zip, build(entries)).unwrap();
        let dest = t.0.join("out");
        fs::create_dir(&dest).unwrap();
        let r = extract(&zip, &dest, "ddnet-ai", &[".loader-staging"], &Limits::default(), |_, _| {});
        (t, r)
    }

    /// Every file under `dir`, relative, with "/" between parts.
    fn tree(dir: &Path) -> Vec<String> {
        let mut out = Vec::new();
        fn walk(base: &Path, dir: &Path, out: &mut Vec<String>) {
            for e in fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    walk(base, &p, out);
                } else {
                    let rel: Vec<String> = p.strip_prefix(base).unwrap().components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
                    out.push(rel.join("/"));
                }
            }
        }
        if dir.exists() {
            walk(dir, dir, &mut out);
        }
        out.sort();
        out
    }

    #[test]
    fn unpacks_under_the_top_folder() {
        let (t, r) = run(
            "ok",
            &[
                file("ddnet-ai/", b""),
                file("ddnet-ai/DDNet AI.exe", b"MZ"),
                file("ddnet-ai/.version", b"3db4d4b39f1ab6663d1ecf9482f19a135a00e952"),
                file("ddnet-ai/app-win/DDNet AI.exe", b"MZ2"),
                file("ddnet-ai/src/empty.ts", b""),
            ],
        );
        let r = r.unwrap();
        assert_eq!(r, Extracted { files: 4, bytes: 45 });
        assert_eq!(tree(&t.0.join("out")), vec![".version", "DDNet AI.exe", "app-win/DDNet AI.exe", "src/empty.ts"]);
        assert_eq!(fs::read(t.0.join("out/app-win/DDNet AI.exe")).unwrap(), b"MZ2");
    }

    #[test]
    fn a_bad_name_writes_nothing() {
        for (i, evil) in ["ddnet-ai/../evil.txt", "ddnet-ai/..\\evil.txt", "../evil.txt", "/tmp/evil.txt", "C:\\evil.txt", "ddnet-ai/x:y"].iter().enumerate() {
            let (t, r) = run(&format!("slip{i}"), &[file("ddnet-ai/ok.txt", b"ok"), file(evil, b"evil")]);
            let e = r.unwrap_err();
            assert_eq!(e.code, "unsafe", "{evil}: {e}");
            // the good entry before it was not written either, nor anything next to the folder
            assert_eq!(tree(&t.0.join("out")), Vec::<String>::new(), "{evil}");
            assert!(!t.0.join("evil.txt").exists());
        }
    }

    #[test]
    fn refuses_links_duplicates_and_reserved_names() {
        let link = Entry { name: "ddnet-ai/link", data: b"/etc", unix_mode: Some(0o120777) };
        let (_t, r) = run("link", &[link, file("ddnet-ai/link/passwd", b"x")]);
        assert_eq!(r.unwrap_err().code, "unsafe");

        let (_t, r) = run("dup", &[file("ddnet-ai/a.txt", b"1"), file("ddnet-ai/a.txt", b"2")]);
        assert_eq!(r.unwrap_err().code, "unsafe");

        let (_t, r) = run("keep", &[file("ddnet-ai/.loader-staging/x", b"1")]);
        assert_eq!(r.unwrap_err().code, "unsafe");
        let (_t, r) = run("keepcase", &[file("ddnet-ai/.Loader-Staging/x", b"1")]);
        assert_eq!(r.unwrap_err().code, "unsafe", "Windows names ignore case");
        for short in ["ddnet-ai/SETTIN~1.JSO", "ddnet-ai/RUNS~1/clip.demo", "ddnet-ai/APP-WI~1/x.dll"] {
            let (_t, r) = run("short", &[file(short, b"1")]);
            let e = r.unwrap_err();
            assert!(e.code == "unsafe" && e.detail.contains("8.3"), "{short}: {e}");
        }
        // deeper down a '~' is only a name
        let (_t, r) = run("deeptilde", &[file("ddnet-ai/src/a~b.txt", b"1")]);
        assert_eq!(r.unwrap().files, 1);
        let (_t, r) = run("keepfold", &[file("ddnet-ai/.LOADER-ſTAGING/x", b"1")]);
        let e = r.unwrap_err();
        assert!(e.code == "unsafe" && e.detail.contains("keeps for itself"), "beyond ASCII too: {e}");

        let (_t, r) = run("outside", &[file("other/a.txt", b"1")]);
        assert_eq!(r.unwrap_err().code, "unsafe");

        // a Unix-made archive with plain modes is fine
        let plain = Entry { name: "ddnet-ai/run.sh", data: b"#!/bin/sh", unix_mode: Some(0o100755) };
        let (_t, r) = run("unix", &[plain]);
        assert_eq!(r.unwrap().files, 1);
    }

    #[test]
    fn refuses_a_corrupt_file() {
        let mut zip = build(&[file("ddnet-ai/a.txt", b"hello world")]);
        // flip a byte of the stored data: the CRC-32 no longer matches
        let at = 30 + "ddnet-ai/a.txt".len();
        zip[at] ^= 0xff;
        let t = Tmp::new("crc");
        let p = t.0.join("a.zip");
        fs::write(&p, zip).unwrap();
        let dest = t.0.join("out");
        fs::create_dir(&dest).unwrap();
        let e = extract(&p, &dest, "ddnet-ai", &[], &Limits::default(), |_, _| {}).unwrap_err();
        assert_eq!(e.code, "layout", "{e}");
    }

    #[test]
    fn limits() {
        let entries = [file("ddnet-ai/a", b"12345"), file("ddnet-ai/b", b"12345")];
        let t = Tmp::new("lim");
        let p = t.0.join("a.zip");
        fs::write(&p, build(&entries)).unwrap();
        let dest = t.0.join("out");
        fs::create_dir(&dest).unwrap();
        let e = extract(&p, &dest, "ddnet-ai", &[], &Limits { max_entries: 1, max_total: 100 }, |_, _| {}).unwrap_err();
        assert_eq!(e.code, "unsafe");
        let e = extract(&p, &dest, "ddnet-ai", &[], &Limits { max_entries: 10, max_total: 9 }, |_, _| {}).unwrap_err();
        assert_eq!(e.code, "unsafe");
        assert_eq!(tree(&dest), Vec::<String>::new());
    }

    #[test]
    fn not_a_zip() {
        let t = Tmp::new("nz");
        let p = t.0.join("a.zip");
        fs::write(&p, b"<html>rate limited</html>").unwrap();
        let e = extract(&p, &t.0, "ddnet-ai", &[], &Limits::default(), |_, _| {}).unwrap_err();
        assert_eq!(e.code, "layout");
    }
}
