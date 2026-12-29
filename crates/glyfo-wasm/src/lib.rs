//! Internal `wasm-bindgen` adapter exposing the `glyfo` core crate to JS/TS.

use wasm_bindgen::prelude::wasm_bindgen;

/// Returns the current `glyfo` core crate version.
#[wasm_bindgen]
pub fn version() -> String {
    glyfo::version().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_core_version() {
        assert_eq!(version(), glyfo::version());
    }
}
