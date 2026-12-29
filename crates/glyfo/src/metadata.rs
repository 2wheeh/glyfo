//! Minimal OpenType metadata and unscaled glyph advance extraction.

use read_fonts::{
    FontRef, TableProvider,
    tables::{head::MacStyle, os2::SelectionFlags},
    types::{NameId, Tag},
};
use serde::Serialize;
use skrifa::{
    MetadataProvider,
    instance::{LocationRef, Size},
    metrics::{GlyphMetrics, Metrics},
};

use crate::error::{GlyfoError, Result};

pub(crate) const PLATFORM_UNICODE: u16 = 0;
pub(crate) const PLATFORM_MACINTOSH: u16 = 1;
pub(crate) const PLATFORM_WINDOWS: u16 = 3;
pub(crate) const LANG_NEUTRAL: u16 = 0x0000;
pub(crate) const LANG_EN_US: u16 = 0x0409;
pub(crate) const LANG_KO_KR: u16 = 0x0412;

/// Font outline format detected from SFNT table directory tags.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OutlineFormat {
    /// TrueType outlines (`glyf` table).
    Glyf,
    /// OpenType CFF outlines (`CFF ` table).
    Cff,
    /// OpenType CFF2 outlines (`CFF2` table).
    Cff2,
    /// Unrecognized outline table layout.
    Unknown,
}

/// Resolved `name` table strings relevant to `@font-face` declarations.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontNames {
    /// Preferred family name (Name ID 16, falling back to Name ID 1).
    pub family: Option<String>,
    /// Korean (`0x0412`) family name (Name ID 16, falling back to Name ID 1).
    pub family_ko: Option<String>,
    /// Preferred subfamily name (Name ID 17, falling back to Name ID 2).
    pub subfamily: Option<String>,
    /// Full font name (Name ID 4).
    pub full_name: Option<String>,
    /// `PostScript` name (Name ID 6).
    pub postscript_name: Option<String>,
}

/// Flattened unscaled font metrics used for CSS metric overrides.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_excessive_bools)]
pub struct FontMetrics {
    /// Design units per em.
    pub units_per_em: u16,
    /// Effective ascent in font design units.
    pub ascent: f32,
    /// Effective descent in font design units.
    pub descent: f32,
    /// Effective line gap in font design units.
    pub line_gap: f32,
    /// `OS/2.usWeightClass`, if present.
    pub weight_class: Option<u16>,
    /// `OS/2.usWidthClass`, if present.
    pub width_class: Option<u16>,
    /// Whether the font is marked italic or oblique.
    pub is_italic: bool,
    /// Whether the font reports monospace metrics.
    pub is_monospace: bool,
    /// Whether `OS/2.fsSelection` `USE_TYPO_METRICS` is enabled.
    pub use_typo_metrics: bool,
}

/// Variable font axis bounds from `fvar`.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VariationAxis {
    /// 4-character axis tag (for example `wght`).
    pub tag: String,
    /// Minimum coordinate value.
    pub min_value: f32,
    /// Default coordinate value.
    pub default_value: f32,
    /// Maximum coordinate value.
    pub max_value: f32,
}

/// Core OpenType metadata extracted from a font face.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontMetadata {
    /// Outline format (`glyf`, `cff`, `cff2`, or `unknown`).
    pub format: OutlineFormat,
    /// Number of glyphs declared in `maxp`.
    pub glyph_count: u32,
    /// Resolved font naming entries.
    pub names: FontNames,
    /// Flattened unscaled metrics.
    pub metrics: FontMetrics,
    /// Variation axes declared in `fvar` (empty for static fonts).
    pub axes: Vec<VariationAxis>,
}

/// Unscaled horizontal advance measurement for a single Unicode codepoint.
#[non_exhaustive]
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphAdvance {
    /// Requested Unicode scalar codepoint value.
    pub codepoint: u32,
    /// Unscaled advance width in font design units, if mapped.
    pub advance_width: Option<f32>,
}

struct LocalizedName {
    en: Option<String>,
    ko: Option<String>,
}

pub(crate) fn is_usable_name_text(text: &str) -> bool {
    text.chars().any(|ch| ch != '\0' && !ch.is_whitespace())
}

fn read_localized_name(font: &FontRef<'_>, name_id: NameId) -> LocalizedName {
    let mut en_0409: Option<String> = None;
    let mut ko_0412: Option<String> = None;
    let mut en_fallback: Option<String> = None;
    let mut ko_fallback: Option<String> = None;

    if let Ok(name_table) = font.name() {
        let str_data = name_table.string_data();
        for rec in name_table.name_record() {
            if rec.name_id() != name_id {
                continue;
            }
            let Ok(decoded) = rec.string(str_data) else {
                continue;
            };
            let text = decoded.to_string();
            if !is_usable_name_text(&text) {
                continue;
            }
            let platform = rec.platform_id();
            let language = rec.language_id();
            if platform == PLATFORM_WINDOWS && language == LANG_EN_US && en_0409.is_none() {
                en_0409 = Some(text.clone());
            }
            if platform == PLATFORM_WINDOWS && language == LANG_KO_KR && ko_0412.is_none() {
                ko_0412 = Some(text.clone());
            }
            if (platform == PLATFORM_UNICODE
                || (platform == PLATFORM_MACINTOSH && language == LANG_NEUTRAL))
                && en_fallback.is_none()
            {
                en_fallback = Some(text);
            }
        }
    }

    let mut any_fallback: Option<String> = None;
    for localized in font.localized_strings(name_id) {
        let text = localized.to_string();
        if !is_usable_name_text(&text) {
            continue;
        }
        if let Some(lang) = localized.language() {
            if ko_fallback.is_none()
                && (lang.eq_ignore_ascii_case("ko") || lang.eq_ignore_ascii_case("ko-kr"))
            {
                ko_fallback = Some(text.clone());
            } else if en_fallback.is_none()
                && (lang.eq_ignore_ascii_case("en") || lang.eq_ignore_ascii_case("en-us"))
            {
                en_fallback = Some(text.clone());
            }
        }
        if any_fallback.is_none() {
            any_fallback = Some(text);
        }
    }

    LocalizedName {
        en: en_0409.or(en_fallback).or(any_fallback),
        ko: ko_0412.or(ko_fallback),
    }
}

fn detect_outline_format(font: &FontRef<'_>) -> OutlineFormat {
    if font.data_for_tag(Tag::new(b"CFF2")).is_some() {
        OutlineFormat::Cff2
    } else if font.data_for_tag(Tag::new(b"CFF ")).is_some() {
        OutlineFormat::Cff
    } else if font.data_for_tag(Tag::new(b"glyf")).is_some() {
        OutlineFormat::Glyf
    } else {
        OutlineFormat::Unknown
    }
}

/// Extracts minimal metadata from an already-parsed `FontRef`.
pub(crate) fn extract_metadata(font: &FontRef<'_>) -> Result<FontMetadata> {
    let head = font.head().map_err(|err| GlyfoError::InvalidTable {
        table: "head",
        message: err.to_string(),
    })?;
    let glyph_count = font
        .selected_maxp()
        .map_err(|err| GlyfoError::InvalidTable {
            table: "maxp",
            message: err.to_string(),
        })?
        .num_glyphs();
    let os2 = font.os2().ok();
    let use_typo_metrics = os2.as_ref().is_some_and(|table| {
        table
            .fs_selection()
            .contains(SelectionFlags::USE_TYPO_METRICS)
    });
    let is_italic = os2.as_ref().map_or_else(
        || head.mac_style().contains(MacStyle::ITALIC),
        |table| {
            let flags = table.fs_selection();
            flags.contains(SelectionFlags::ITALIC) || flags.contains(SelectionFlags::OBLIQUE)
        },
    );
    let effective = Metrics::new(font, Size::unscaled(), LocationRef::default());

    let family_typographic = read_localized_name(font, NameId::TYPOGRAPHIC_FAMILY_NAME);
    let family_legacy = read_localized_name(font, NameId::FAMILY_NAME);
    let subfamily_typographic = read_localized_name(font, NameId::TYPOGRAPHIC_SUBFAMILY_NAME);
    let subfamily_legacy = read_localized_name(font, NameId::SUBFAMILY_NAME);
    let full = read_localized_name(font, NameId::FULL_NAME);
    let postscript = read_localized_name(font, NameId::POSTSCRIPT_NAME);

    let axes = font
        .axes()
        .iter()
        .map(|axis| VariationAxis {
            tag: axis.tag().to_string(),
            min_value: axis.min_value(),
            default_value: axis.default_value(),
            max_value: axis.max_value(),
        })
        .collect();

    Ok(FontMetadata {
        format: detect_outline_format(font),
        glyph_count,
        names: FontNames {
            family: family_typographic.en.or(family_legacy.en),
            family_ko: family_typographic.ko.or(family_legacy.ko),
            subfamily: subfamily_typographic.en.or(subfamily_legacy.en),
            full_name: full.en,
            postscript_name: postscript.en,
        },
        metrics: FontMetrics {
            units_per_em: head.units_per_em(),
            ascent: effective.ascent,
            descent: effective.descent,
            line_gap: effective.leading,
            weight_class: os2
                .as_ref()
                .map(read_fonts::tables::os2::Os2::us_weight_class),
            width_class: os2
                .as_ref()
                .map(read_fonts::tables::os2::Os2::us_width_class),
            is_italic,
            is_monospace: effective.is_monospace,
            use_typo_metrics,
        },
        axes,
    })
}

/// Measures unscaled advance widths for the requested Unicode codepoints.
pub(crate) fn measure_glyph_advances(font: &FontRef<'_>, codepoints: &[u32]) -> Vec<GlyphAdvance> {
    let charmap = font.charmap();
    let glyph_metrics = GlyphMetrics::new(font, Size::unscaled(), LocationRef::default());

    codepoints
        .iter()
        .copied()
        .map(|codepoint| {
            let advance_width = charmap
                .map(codepoint)
                .and_then(|gid| glyph_metrics.advance_width(gid));
            GlyphAdvance {
                codepoint,
                advance_width,
            }
        })
        .collect()
}
