# rvt-rs browser decoder

Apache-2.0. See `LICENSE` and `NOTICE`. The decoder runs inside `rvt-worker.js` and is loaded only when opening an RVT file.

- Upstream source: https://github.com/DrunkOnJava/rvt-rs
- Browser build: https://drunkonjava.github.io/rvt-rs/assets/index-BekmnM1L.js
- The build's SHA-256 is `baf9dd3ced18151b9350c0c3a11b42c66233020d8c5b56d55bc480b4b97761d6`.
- `rvt.js` contains the wasm-bindgen code extracted from the build's inline `worker-CRaHQoyh.js`. The upstream worker application was removed and the bindings used by the TIS worker were exported.
- `rvt_bg-6nqIcmvN.wasm` is the matching unmodified WASM asset. Its SHA-256 is `b43f9fdc51ba4e475d6cd578a74571143d30e392adf5cea4ff5dda0e3e92f86d`.
