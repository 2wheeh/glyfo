//! Font format detection and WOFF2-to-SFNT normalization.

use serde::Serialize;

use crate::error::{GlyfoError, Result};

/// Supported font container formats accepted by `glyfo`.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum InputFormat {
    /// Raw SFNT binary (`.ttf`, `.otf`).
    Sfnt,
    /// WOFF2 compressed container (`.woff2`).
    Woff2,
}

impl InputFormat {
    /// Returns the lowercase format identifier string.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Sfnt => "sfnt",
            Self::Woff2 => "woff2",
        }
    }
}

/// Decoded SFNT bytes paired with original container metadata.
pub(crate) struct DecodedFont {
    pub(crate) sfnt_bytes: Vec<u8>,
    pub(crate) input_format: InputFormat,
    pub(crate) input_bytes: usize,
}

/// Detects the font container format from the leading 4-byte signature.
pub(crate) fn detect_format(bytes: &[u8]) -> Result<InputFormat> {
    let Some(header) = bytes.get(0..4) else {
        return Err(GlyfoError::InputTooShort { len: bytes.len() });
    };

    match header {
        b"wOF2" => Ok(InputFormat::Woff2),
        b"wOFF" => Err(GlyfoError::UnsupportedFormat {
            format: "WOFF1 ('wOFF')",
        }),
        b"ttcf" => Err(GlyfoError::UnsupportedFormat {
            format: "TrueType/OpenType Collection ('ttcf')",
        }),
        _ => Ok(InputFormat::Sfnt),
    }
}

/// Normalizes SFNT or WOFF2 input bytes into raw SFNT bytes.
pub(crate) fn normalize_to_sfnt(bytes: &[u8]) -> Result<DecodedFont> {
    let input_format = detect_format(bytes)?;
    let sfnt_bytes = match input_format {
        InputFormat::Woff2 => {
            wuff::decompress_woff2(bytes).map_err(|err| GlyfoError::Woff2Decode(err.to_string()))?
        }
        InputFormat::Sfnt => bytes.to_vec(),
    };

    Ok(DecodedFont {
        sfnt_bytes,
        input_format,
        input_bytes: bytes.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_short_inputs() {
        assert!(matches!(
            detect_format(&[0, 1, 2]),
            Err(GlyfoError::InputTooShort { len: 3 })
        ));
    }

    #[test]
    fn detects_woff2_and_rejects_unsupported_containers() {
        assert_eq!(detect_format(b"wOF2\x00\x01").unwrap(), InputFormat::Woff2);
        assert!(matches!(
            detect_format(b"wOFF\x00\x01"),
            Err(GlyfoError::UnsupportedFormat { .. })
        ));
        assert!(matches!(
            detect_format(b"ttcf\x00\x01"),
            Err(GlyfoError::UnsupportedFormat { .. })
        ));
        assert_eq!(
            detect_format(b"\x00\x01\x00\x00").unwrap(),
            InputFormat::Sfnt
        );
    }
}
