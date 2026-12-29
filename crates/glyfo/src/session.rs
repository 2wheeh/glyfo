//! Stateful font session that decodes WOFF2 once and caches validated `cmap` coverage.

use read_fonts::{
    FontRef, TableProvider, collections::IntSet, tables::maxp::SelectedMaxp, types::Version16Dot16,
};
use skrifa::MetadataProvider;

use crate::{
    cmap::{
        CmapCoverage, extract_variation_mappings, is_valid_variation_mapping,
        validate_and_extract_cmap,
    },
    decode::{InputFormat, normalize_to_sfnt},
    error::{GlyfoError, Result},
    metadata::{FontMetadata, GlyphAdvance, extract_metadata, measure_glyph_advances},
    subset::{
        MISSING_SAMPLE_LIMIT, SubsetDiagnostics, SubsetOptions, SubsetResult,
        build_layout_features, run_subset,
    },
};

const MAXP_V1_MIN_LEN: usize = 32;

pub(crate) fn validate_required_tables(font: &FontRef<'_>) -> Result<(u32, CmapCoverage)> {
    let head = font.head().map_err(|err| GlyfoError::InvalidTable {
        table: "head",
        message: err.to_string(),
    })?;
    if head.units_per_em() == 0 {
        return Err(GlyfoError::InvalidTable {
            table: "head",
            message: "unitsPerEm must be greater than 0".to_owned(),
        });
    }

    let maxp = font
        .selected_maxp()
        .map_err(|err| GlyfoError::InvalidTable {
            table: "maxp",
            message: err.to_string(),
        })?;
    if let SelectedMaxp::Original(orig) = &maxp {
        let version = orig.version();
        if version == Version16Dot16::VERSION_1_0 {
            if orig.offset_data().len() < MAXP_V1_MIN_LEN {
                return Err(GlyfoError::InvalidTable {
                    table: "maxp",
                    message: format!(
                        "version 1.0 maxp table truncated ({} bytes; expected at least {MAXP_V1_MIN_LEN})",
                        orig.offset_data().len()
                    ),
                });
            }
        } else if version != Version16Dot16::VERSION_0_5 {
            return Err(GlyfoError::InvalidTable {
                table: "maxp",
                message: format!("unsupported maxp table version: {version}"),
            });
        }
    }
    let font_num_glyphs = maxp.num_glyphs();
    if font_num_glyphs == 0 {
        return Err(GlyfoError::InvalidTable {
            table: "maxp",
            message: "numGlyphs must be greater than 0".to_owned(),
        });
    }

    let coverage = validate_and_extract_cmap(font, font_num_glyphs)?;
    Ok((font_num_glyphs, coverage))
}

fn partition_variation_selectors(
    font: &FontRef<'_>,
    font_num_glyphs: u32,
    nominal_matched: &IntSet<u32>,
    candidate_selectors: &[u32],
    plan_unicodes: &mut IntSet<u32>,
    missing_set: &mut IntSet<u32>,
) -> Vec<u32> {
    let mut accepted_selectors = Vec::new();
    if candidate_selectors.is_empty() {
        return accepted_selectors;
    }

    let charmap = font.charmap();
    for &selector in candidate_selectors {
        let applicable = !nominal_matched.is_empty()
            && nominal_matched.iter().any(|base| {
                is_valid_variation_mapping(charmap.map_variant(base, selector), font_num_glyphs)
            });
        if applicable {
            plan_unicodes.insert(selector);
            accepted_selectors.push(selector);
        } else {
            missing_set.insert(selector);
        }
    }
    accepted_selectors
}

/// Reusable font session holding normalized SFNT bytes and validated `cmap` coverage.
#[derive(Debug)]
pub struct FontSession {
    sfnt_bytes: Vec<u8>,
    input_format: InputFormat,
    input_bytes: usize,
    font_num_glyphs: u32,
    coverage: CmapCoverage,
}

impl FontSession {
    /// Creates a new session, decoding WOFF2 inputs once and validating required tables upfront.
    pub fn new(font_bytes: &[u8]) -> Result<Self> {
        let decoded = normalize_to_sfnt(font_bytes)?;
        let font = FontRef::new(&decoded.sfnt_bytes)
            .map_err(|err| GlyfoError::FontParse(err.to_string()))?;
        let (font_num_glyphs, coverage) = validate_required_tables(&font)?;

        Ok(Self {
            sfnt_bytes: decoded.sfnt_bytes,
            input_format: decoded.input_format,
            input_bytes: decoded.input_bytes,
            font_num_glyphs,
            coverage,
        })
    }

    /// Returns the detected container format of the original input bytes.
    pub const fn input_format(&self) -> InputFormat {
        self.input_format
    }

    fn font_ref(&self) -> Result<FontRef<'_>> {
        FontRef::new(&self.sfnt_bytes).map_err(|err| GlyfoError::FontParse(err.to_string()))
    }

    /// Lists all nominally mapped Unicode codepoints in ascending order.
    pub fn mapped_codepoints(&self) -> Vec<u32> {
        self.coverage.mapped.iter().collect()
    }

    /// Lists all valid `(base_codepoint, variation_selector)` mappings in ascending order.
    pub fn variation_mappings(&self) -> Result<Vec<(u32, u32)>> {
        let font = self.font_ref()?;
        extract_variation_mappings(&font, self.font_num_glyphs, &self.coverage)
    }

    /// Extracts minimal OpenType metadata for this font face.
    pub fn metadata(&self) -> Result<FontMetadata> {
        let font = self.font_ref()?;
        extract_metadata(&font)
    }

    /// Measures unscaled horizontal advance widths for the requested Unicode codepoints.
    pub fn glyph_advances(&self, codepoints: &[u32]) -> Result<Vec<GlyphAdvance>> {
        let font = self.font_ref()?;
        Ok(measure_glyph_advances(&font, codepoints))
    }

    /// Subsets the font and returns SFNT bytes alongside coverage diagnostics and warnings.
    #[allow(clippy::cast_precision_loss)]
    pub fn subset(&self, codepoints: &[u32], options: &SubsetOptions) -> Result<SubsetResult> {
        let layout_features = build_layout_features(options)?;
        let mapped_count = usize::try_from(self.coverage.mapped.len()).unwrap_or(usize::MAX);
        let requested_set: IntSet<u32> = codepoints.iter().copied().collect();
        let requested_count = usize::try_from(requested_set.len()).unwrap_or(usize::MAX);

        let mut nominal_matched = IntSet::<u32>::empty();
        let mut candidate_selectors = Vec::new();
        let mut missing_set = IntSet::<u32>::empty();

        for cp in requested_set.iter() {
            if self.coverage.mapped.contains(cp) {
                nominal_matched.insert(cp);
            } else if self.coverage.variation_selectors.contains(cp) {
                candidate_selectors.push(cp);
            } else {
                missing_set.insert(cp);
            }
        }

        let font = self.font_ref()?;
        let mut plan_unicodes = nominal_matched.clone();
        let accepted_selectors = partition_variation_selectors(
            &font,
            self.font_num_glyphs,
            &nominal_matched,
            &candidate_selectors,
            &mut plan_unicodes,
            &mut missing_set,
        );
        let matched_count = usize::try_from(nominal_matched.len())
            .unwrap_or(usize::MAX)
            .saturating_add(accepted_selectors.len());

        let missing_count = usize::try_from(missing_set.len()).unwrap_or(usize::MAX);
        let missing_codepoints: Vec<u32> = missing_set.iter().take(MISSING_SAMPLE_LIMIT).collect();
        let missing_codepoints_truncated = missing_count > MISSING_SAMPLE_LIMIT;
        let missing_ratio = if requested_count == 0 {
            0.0
        } else {
            missing_count as f64 / requested_count as f64
        };

        let (sfnt_bytes, warning) = if requested_count == 0 {
            (
                None,
                Some("Empty request: 0 codepoints requested.".to_owned()),
            )
        } else if nominal_matched.is_empty() {
            (
                None,
                Some(format!(
                    "Empty intersection: 0/{requested_count} requested codepoints matched nominal font cmap ({mapped_count} mapped). Input font may already be subsetted or incompatible."
                )),
            )
        } else {
            let subset_bytes = run_subset(
                &font,
                &nominal_matched,
                &accepted_selectors,
                &plan_unicodes,
                &layout_features,
            )?;
            let warning = if missing_count > 0 {
                let pct = missing_ratio * 100.0;
                Some(format!(
                    "Missing {missing_count}/{requested_count} requested codepoints ({pct:.1}%) in font cmap ({mapped_count} mapped). Input font may already be subsetted."
                ))
            } else {
                None
            };
            (Some(subset_bytes), warning)
        };

        let subset_sfnt_bytes = sfnt_bytes.as_ref().map_or(0, Vec::len);
        let empty_subset = sfnt_bytes.is_none();

        let diagnostics = SubsetDiagnostics {
            requested_count,
            matched_count,
            missing_count,
            missing_ratio,
            missing_codepoints,
            missing_codepoints_truncated,
            mapped_count,
            input_format: self.input_format,
            input_bytes: self.input_bytes,
            decoded_sfnt_bytes: self.sfnt_bytes.len(),
            subset_sfnt_bytes,
            empty_subset,
            warning,
        };

        Ok(SubsetResult {
            sfnt_bytes,
            diagnostics,
        })
    }
}
