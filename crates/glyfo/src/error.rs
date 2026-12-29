//! Error types returned by the `glyfo` core library.

use thiserror::Error;

/// Result alias for `glyfo` operations.
pub type Result<T> = std::result::Result<T, GlyfoError>;

/// Errors produced when decoding, inspecting, or subsetting a font.
#[non_exhaustive]
#[derive(Debug, Error)]
pub enum GlyfoError {
    /// Input buffer is shorter than the 4-byte font signature header.
    #[error("Font input too short ({len} bytes; expected at least 4 bytes)")]
    InputTooShort {
        /// Actual length of the input buffer in bytes.
        len: usize,
    },

    /// Input format is recognized but intentionally unsupported.
    #[error("Unsupported font input format: {format}")]
    UnsupportedFormat {
        /// Human-readable format label.
        format: &'static str,
    },

    /// WOFF2 decompression via `wuff` failed.
    #[error("Failed to decode WOFF2: {0}")]
    Woff2Decode(String),

    /// SFNT parsing via `read-fonts` failed.
    #[error("Failed to parse font: {0}")]
    FontParse(String),

    /// A required OpenType table is missing or structurally invalid.
    #[error("Missing or invalid `{table}` table: {message}")]
    InvalidTable {
        /// OpenType table tag.
        table: &'static str,
        /// Underlying parser or validation message.
        message: String,
    },

    /// An OpenType feature tag could not be parsed as a 4-byte printable ASCII tag.
    #[error("Invalid OpenType feature tag: `{0}` (expected 4 printable ASCII bytes)")]
    InvalidFeatureTag(String),

    /// Subsetting via `skera` failed.
    #[error("Subset failed: {0}")]
    SubsetFailed(String),
}
