//! Font subsetting options, diagnostics, and `skera` execution helpers.

mod names;
mod verify;

use read_fonts::{
    FontRef, TableProvider,
    collections::IntSet,
    types::{GlyphId, NameId, Tag},
};
use serde::{Deserialize, Serialize};
use skera::{DEFAULT_DROP_TABLES, DEFAULT_LAYOUT_FEATURES, Plan, subset_font};

use crate::{
    decode::InputFormat,
    error::{GlyfoError, Result},
};

use self::{
    names::{STANDARD_NAME_IDS, collect_retained_name_ids, resolve_name_selection},
    verify::verify_subset_output,
};

const EXTRA_WEB_FEATURES: &[Tag] = &[
    Tag::new(b"liga"),
    Tag::new(b"calt"),
    Tag::new(b"tnum"),
    Tag::new(b"kern"),
    Tag::new(b"ccmp"),
    Tag::new(b"locl"),
    Tag::new(b"mark"),
    Tag::new(b"mkmk"),
    Tag::new(b"ss01"),
];

pub(crate) const MISSING_SAMPLE_LIMIT: usize = 64;

/// Configuration options controlling `skera` font subsetting.
#[non_exhaustive]
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct SubsetOptions {
    /// Retain all OpenType layout features instead of the curated web-font set.
    pub preserve_all_features: bool,
    /// Additional 4-byte printable ASCII OpenType feature tags to retain alongside defaults.
    pub extra_features: Vec<String>,
}

impl SubsetOptions {
    /// Creates default subsetting options.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            preserve_all_features: false,
            extra_features: Vec::new(),
        }
    }

    /// Sets whether all OpenType layout features should be preserved.
    #[must_use]
    pub const fn with_preserve_all_features(mut self, preserve: bool) -> Self {
        self.preserve_all_features = preserve;
        self
    }

    /// Sets additional 4-byte printable ASCII OpenType feature tags to retain.
    #[must_use]
    pub fn with_extra_features<I, S>(mut self, features: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        self.extra_features = features.into_iter().map(Into::into).collect();
        self
    }
}

/// Diagnostic report produced alongside a subsetted font buffer.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubsetDiagnostics {
    /// Count of distinct requested codepoints.
    pub requested_count: usize,
    /// Count of requested codepoints matched (nominal mappings and applicable variation selectors).
    pub matched_count: usize,
    /// Count of requested codepoints absent from `cmap` or inapplicable for requested bases.
    pub missing_count: usize,
    /// Fraction of requested codepoints reported missing (`0.0..=1.0`).
    pub missing_ratio: f64,
    /// Sample of missing codepoints (capped at 64 entries).
    pub missing_codepoints: Vec<u32>,
    /// Whether `missing_codepoints` was truncated due to the 64-entry sample cap.
    pub missing_codepoints_truncated: bool,
    /// Total distinct codepoints mapped in the input font's nominal `cmap`.
    pub mapped_count: usize,
    /// Original container format before normalization.
    pub input_format: InputFormat,
    /// Byte length of the original input buffer.
    pub input_bytes: usize,
    /// Byte length of the normalized SFNT buffer.
    pub decoded_sfnt_bytes: usize,
    /// Byte length of the emitted subset SFNT buffer (`0` when `empty_subset` is `true`).
    pub subset_sfnt_bytes: usize,
    /// Whether subsetting was skipped due to an empty request or empty nominal `cmap` intersection.
    pub empty_subset: bool,
    /// Human-readable warning message for missing codepoints or empty subsets.
    pub warning: Option<String>,
}

/// Subset output paired with diagnostic metadata.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq)]
pub struct SubsetResult {
    /// Emitted SFNT subset bytes, or `None` when subsetting was skipped (`diagnostics.empty_subset`).
    pub sfnt_bytes: Option<Vec<u8>>,
    /// Coverage and size diagnostics for the subset operation.
    pub diagnostics: SubsetDiagnostics,
}

fn parse_feature_tag(tag: &str) -> Result<Tag> {
    let Ok(bytes) = <[u8; 4]>::try_from(tag.as_bytes()) else {
        return Err(GlyfoError::InvalidFeatureTag(tag.to_owned()));
    };
    if !bytes.iter().all(|byte| (0x20..=0x7E).contains(byte)) {
        return Err(GlyfoError::InvalidFeatureTag(tag.to_owned()));
    }
    Ok(Tag::new(&bytes))
}

pub(crate) fn build_layout_features(options: &SubsetOptions) -> Result<IntSet<Tag>> {
    let extra_tags: Vec<Tag> = options
        .extra_features
        .iter()
        .map(|raw| parse_feature_tag(raw))
        .collect::<Result<Vec<_>>>()?;

    if options.preserve_all_features {
        return Ok(IntSet::all());
    }

    let mut features: IntSet<Tag> = DEFAULT_LAYOUT_FEATURES
        .iter()
        .chain(EXTRA_WEB_FEATURES.iter())
        .copied()
        .collect();
    for tag in extra_tags {
        features.insert(tag);
    }

    Ok(features)
}

pub(crate) fn run_subset(
    font: &FontRef<'_>,
    nominal_matched: &IntSet<u32>,
    accepted_selectors: &[u32],
    unicodes: &IntSet<u32>,
    layout_features: &IntSet<Tag>,
) -> Result<Vec<u8>> {
    // Defense-in-depth: `skera::Plan::new` unwraps `selected_maxp()`.
    font.selected_maxp()
        .map_err(|err| GlyfoError::InvalidTable {
            table: "maxp",
            message: err.to_string(),
        })?;

    let input_gids = IntSet::<GlyphId>::empty();
    let drop_tables: IntSet<Tag> = DEFAULT_DROP_TABLES.iter().copied().collect();
    let layout_scripts = IntSet::<Tag>::all();
    let standard_name_ids: IntSet<NameId> = STANDARD_NAME_IDS.iter().copied().collect();
    let effective_name_ids =
        collect_retained_name_ids(font, &standard_name_ids, &drop_tables, layout_features);
    let name_selection = resolve_name_selection(font, &effective_name_ids);

    let mut plan = Plan::new(
        &input_gids,
        unicodes,
        font,
        name_selection.flags,
        &drop_tables,
        &layout_scripts,
        layout_features,
        &standard_name_ids,
        &name_selection.languages,
    );
    for (key, replacement) in &name_selection.overrides {
        plan.override_name_table(
            key.name,
            key.platform,
            key.encoding,
            key.language,
            replacement.as_deref(),
        )
        .map_err(|err| GlyfoError::SubsetFailed(err.to_string()))?;
    }

    let subset_bytes =
        subset_font(font, &plan).map_err(|err| GlyfoError::SubsetFailed(err.to_string()))?;
    verify_subset_output(
        font,
        &subset_bytes,
        nominal_matched,
        accepted_selectors,
        &standard_name_ids,
        &name_selection,
    )?;
    Ok(subset_bytes)
}
