//! The Windows calls the loader makes itself: shortcuts (.lnk) through the
//! shell's own IShellLinkW, so paths with any characters (a Cyrillic user
//! name, say) come out right, a plain message box for when the window cannot
//! open at all (no WebView2), and the DLL search order.

use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};

use windows::core::{Interface, HSTRING, PCWSTR};
use windows::Win32::Storage::FileSystem::WIN32_FIND_DATAW;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::LibraryLoader::{SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_SYSTEM32};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink, SLGP_RAWPATH};
use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_OK};

use crate::Failure;

/// COM for this thread for as long as it lives; uninitialized only if this
/// call initialized it (S_OK or S_FALSE).
struct Com(bool);

impl Com {
    fn init() -> Com {
        Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok())
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

fn fail(e: windows::core::Error) -> Failure {
    Failure::new("io", format!("shortcut: {e}"))
}

/// Writes `lnk`, pointing at `target`, started in `workdir`, with the
/// target's own icon. An existing shortcut of that name is replaced.
pub fn create_shortcut(lnk: &Path, target: &Path, workdir: &Path, description: &str) -> Result<(), Failure> {
    let _com = Com::init();
    if let Some(parent) = lnk.parent() {
        std::fs::create_dir_all(parent)?;
    }
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(fail)?;
        link.SetPath(&HSTRING::from(target)).map_err(fail)?;
        link.SetWorkingDirectory(&HSTRING::from(workdir)).map_err(fail)?;
        link.SetDescription(&HSTRING::from(description)).map_err(fail)?;
        link.SetIconLocation(&HSTRING::from(target), 0).map_err(fail)?;
        let file: IPersistFile = link.cast().map_err(fail)?;
        file.Save(&HSTRING::from(lnk), true).map_err(fail)?;
    }
    Ok(())
}

/// Where a shortcut points (for the self-test).
pub fn shortcut_target(lnk: &Path) -> Result<PathBuf, Failure> {
    let _com = Com::init();
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(fail)?;
        let file: IPersistFile = link.cast().map_err(fail)?;
        file.Load(&HSTRING::from(lnk), STGM_READ).map_err(fail)?;
        let mut buf = vec![0u16; 4096];
        link.GetPath(&mut buf, std::ptr::null_mut::<WIN32_FIND_DATAW>(), SLGP_RAWPATH.0 as u32).map_err(fail)?;
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Ok(PathBuf::from(OsString::from_wide(&buf[..n])))
    }
}

/// DLLs the process loads from now on come from System32 only, never from the
/// folder the exe sits in: an installer is run from Downloads, where anyone's
/// "version.dll" may sit next to it. The exe's own imports get the same rule
/// from the linker (/DEPENDENTLOADFLAG in src-tauri/build.rs).
pub fn harden_dll_search() -> Result<(), String> {
    unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) }.map_err(|e| e.to_string())
}

/// A message box with an OK button, for errors before or without the window.
pub fn alert(title: &str, text: &str) {
    let title = HSTRING::from(title);
    let text = HSTRING::from(text);
    unsafe {
        MessageBoxW(None, PCWSTR(text.as_ptr()), PCWSTR(title.as_ptr()), MB_OK | MB_ICONWARNING);
    }
}
