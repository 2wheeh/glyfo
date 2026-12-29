//! Pure Rust font subsetting and optimization core for `glyfo`.

mod cmap;
mod decode;
mod error;
mod metadata;
mod session;
mod subset;

pub use decode::InputFormat;
pub use error::{GlyfoError, Result};
pub use metadata::{
    FontMetadata, FontMetrics, FontNames, GlyphAdvance, OutlineFormat, VariationAxis,
};
pub use session::FontSession;
pub use subset::{SubsetDiagnostics, SubsetOptions, SubsetResult};
