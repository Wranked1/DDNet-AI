fn main() {
    // The exe's own DLL imports are looked up in System32 only
    // (LOAD_LIBRARY_SEARCH_SYSTEM32), never next to the exe: an installer is
    // run from Downloads. Later loads: loader_core::win::harden_dll_search.
    // Not in CI's negative control build (feature no-dll-rule), which shows
    // the planted-DLL check fails without it.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") && std::env::var_os("CARGO_FEATURE_NO_DLL_RULE").is_none() {
        println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0x800");
    }
    tauri_build::build()
}
