//! Minimal internal `wasm-bindgen` adapter exposing `glyfo::FontSession` to JS/TS.

use glyfo::SubsetOptions;
use wasm_bindgen::prelude::*;

fn parse_options(options_json: Option<&str>) -> Result<SubsetOptions, String> {
    let Some(raw) = options_json
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Ok(SubsetOptions::default());
    };
    if !raw.starts_with('{') {
        return Err("Invalid subset options JSON: expected a JSON object".to_owned());
    }
    serde_json::from_str(raw).map_err(|err| format!("Invalid subset options JSON: {err}"))
}

/// Subset result bundling SFNT bytes and serialized diagnostic metadata.
#[wasm_bindgen]
pub struct SubsetOutput {
    diagnostics_json: String,
    sfnt_bytes: Vec<u8>,
}

#[wasm_bindgen]
impl SubsetOutput {
    /// Moves the emitted subset SFNT bytes out of WASM memory without cloning.
    ///
    /// This is a destructive one-shot read; subsequent calls return an empty buffer.
    pub fn take_sfnt_bytes(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.sfnt_bytes)
    }

    /// Moves the serialized [`glyfo::SubsetDiagnostics`] JSON out of WASM memory.
    ///
    /// This is a destructive one-shot read; subsequent calls return an empty string.
    pub fn take_diagnostics_json(&mut self) -> String {
        std::mem::take(&mut self.diagnostics_json)
    }
}

/// Stateful font session that decodes WOFF2 once and reuses cached SFNT and `cmap` state.
#[wasm_bindgen]
pub struct FontSession {
    inner: glyfo::FontSession,
}

#[wasm_bindgen]
impl FontSession {
    /// Constructs a font session from SFNT or WOFF2 bytes.
    #[wasm_bindgen(constructor)]
    pub fn new(font_bytes: &[u8]) -> Result<FontSession, JsError> {
        let inner = glyfo::FontSession::new(font_bytes)?;
        Ok(Self { inner })
    }

    /// Returns the lowercase input container format (`"sfnt"` or `"woff2"`).
    pub fn input_format(&self) -> String {
        self.inner.input_format().as_str().to_owned()
    }

    /// Lists all mapped Unicode codepoints in ascending order.
    pub fn mapped_codepoints(&self) -> Vec<u32> {
        self.inner.mapped_codepoints()
    }

    /// Lists all valid `(base, variation_selector)` mappings flattened as `[base0, sel0, ...]`.
    pub fn variation_mappings(&self) -> Result<Vec<u32>, JsError> {
        let pairs = self.inner.variation_mappings()?;
        let mut flat = Vec::with_capacity(pairs.len() * 2);
        for (base, selector) in pairs {
            flat.push(base);
            flat.push(selector);
        }
        Ok(flat)
    }

    /// Extracts minimal OpenType metadata as JSON.
    pub fn metadata_json(&self) -> Result<String, JsError> {
        let metadata = self.inner.metadata()?;
        Ok(serde_json::to_string(&metadata)?)
    }

    /// Measures unscaled horizontal advance widths as JSON for `codepoints`.
    pub fn glyph_advances_json(&self, codepoints: &[u32]) -> Result<String, JsError> {
        let advances = self.inner.glyph_advances(codepoints)?;
        Ok(serde_json::to_string(&advances)?)
    }

    /// Subsets the font and returns SFNT bytes alongside diagnostics JSON.
    #[allow(clippy::needless_pass_by_value)]
    pub fn subset(
        &self,
        codepoints: &[u32],
        options_json: Option<String>,
    ) -> Result<SubsetOutput, JsError> {
        let options = parse_options(options_json.as_deref()).map_err(|msg| JsError::new(&msg))?;
        let result = self.inner.subset(codepoints, &options)?;
        let diagnostics_json = serde_json::to_string(&result.diagnostics)?;
        Ok(SubsetOutput {
            diagnostics_json,
            sfnt_bytes: result.sfnt_bytes.unwrap_or_default(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_default_and_empty_options() {
        assert_eq!(parse_options(None).unwrap(), SubsetOptions::default());
        assert_eq!(parse_options(Some("")).unwrap(), SubsetOptions::default());
        assert_eq!(
            parse_options(Some("   ")).unwrap(),
            SubsetOptions::default()
        );
        assert_eq!(parse_options(Some("{}")).unwrap(), SubsetOptions::default());
    }

    #[test]
    fn rejects_non_object_options_json() {
        for raw in [
            "[]",
            "[true]",
            r#"[true,["ss02"]]"#,
            "null",
            "123",
            "true",
            r#""str""#,
        ] {
            let err = parse_options(Some(raw)).unwrap_err();
            assert!(
                err.contains("expected a JSON object"),
                "expected object rejection for {raw}, got: {err}"
            );
        }
    }

    #[test]
    fn parses_custom_options() {
        let parsed = parse_options(Some(
            r#"{"preserveAllFeatures":true,"extraFeatures":["ss02"]}"#,
        ))
        .unwrap();
        assert!(parsed.preserve_all_features);
        assert_eq!(parsed.extra_features, vec!["ss02"]);
    }

    #[test]
    fn rejects_unknown_option_fields() {
        let err = parse_options(Some(r#"{"retainGids":true}"#)).unwrap_err();
        assert!(err.contains("Invalid subset options JSON"));
    }

    #[test]
    fn rejects_invalid_options_json() {
        let err = parse_options(Some("{not valid json")).unwrap_err();
        assert!(err.contains("Invalid subset options JSON"));
    }

    #[test]
    fn rejects_duplicate_option_keys() {
        let err = parse_options(Some(
            r#"{"preserveAllFeatures":true,"preserveAllFeatures":false}"#,
        ))
        .unwrap_err();
        assert!(err.contains("duplicate field"));
    }
}
