#!/bin/sh
# Builds rust/ddsim for WebAssembly and copies the artefact to src/core/ddsim.wasm (checked in: the bot loads that file,
# nobody who runs it needs Rust). Needs cargo with the wasm32-unknown-unknown target (rust-toolchain.toml: any recent nightly; the
# exact one the artefact was built with is in ddsim.wasm.stamp; rustup target add wasm32-unknown-unknown). No crate dependencies. A Rust change is live only once
# this has run and the new ddsim.wasm is committed with it, with ddsim.wasm.stamp: the sha256 of the sources it was built
# from, of the artefact and the compiler's version.
set -e
cd "$(dirname "$0")"
nice -n 10 cargo build --release --target wasm32-unknown-unknown -j 1
cp target/wasm32-unknown-unknown/release/ddsim.wasm ../../src/core/ddsim.wasm
{
  echo "sources $(sha256sum Cargo.toml Cargo.lock $(ls src/*.rs | LC_ALL=C sort) | sha256sum | cut -d' ' -f1)"
  echo "wasm $(sha256sum ../../src/core/ddsim.wasm | cut -d' ' -f1)"
  rustc -vV | sed 's/^/rustc /'
} > ddsim.wasm.stamp
ls -l ../../src/core/ddsim.wasm
cat ddsim.wasm.stamp
