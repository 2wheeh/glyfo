use std::collections::BTreeMap;

use read_fonts::{
    tables::os2::SelectionFlags,
    types::{NameId, Tag},
    FontRef, TableProvider,
};
use serde::Serialize;
use skrifa::{
    instance::{LocationRef, Size},
    metrics::{GlyphMetrics, Metrics},
    MetadataProvider,
};
use wasm_bindgen::prelude::*;

const HANGUL_BASIC_14: &str = "가나다라마바사아자차카타파하";
const HANGUL_COMMON: &str = "이것그수있하되의가를에은는로으로와과에서하고이다한할해합습니대한민서정사자전보시공제기인도일년월주말생각문장글자웹폰트성능최적화측정결과비교분석설계구현검증완료사용환경기반방식구조";
const LATIN_PANGRAM: &str = "The quick brown fox jumps over the lazy dog";

// Standard English letter + space frequencies summing to 1000.
const LATIN_WEIGHTED_EN: &[(char, u32)] = &[
    ('a', 64),
    ('b', 14),
    ('c', 27),
    ('d', 35),
    ('e', 100),
    ('f', 20),
    ('g', 14),
    ('h', 42),
    ('i', 63),
    ('j', 3),
    ('k', 6),
    ('l', 35),
    ('m', 20),
    ('n', 56),
    ('o', 56),
    ('p', 17),
    ('q', 4),
    ('r', 49),
    ('s', 56),
    ('t', 71),
    ('u', 31),
    ('v', 10),
    ('w', 18),
    ('x', 3),
    ('y', 18),
    ('z', 2),
    (' ', 166),
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FontMetadata {
    format: String,
    table_tags: Vec<String>,
    face_index: u32,
    glyph_count: u32,
    name: NameMetadata,
    head: HeadMetadata,
    os2: Option<Os2Metadata>,
    hhea: Option<HheaMetadata>,
    effective_metrics: EffectiveMetrics,
    fvar: FvarMetadata,
    glyph_advance_metrics: GlyphAdvanceMetrics,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalizedEntry {
    en_0409: Option<String>,
    en: Option<String>,
    ko_0412: Option<String>,
    ko: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NameMetadata {
    family: LocalizedEntry,
    subfamily: LocalizedEntry,
    full_name: LocalizedEntry,
    typographic_family: LocalizedEntry,
    typographic_subfamily: LocalizedEntry,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeadMetadata {
    units_per_em: u16,
    x_min: i16,
    y_min: i16,
    x_max: i16,
    y_max: i16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FsSelectionMetadata {
    raw: u16,
    italic: bool,
    bold: bool,
    regular: bool,
    use_typo_metrics: bool,
    oblique: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Os2Metadata {
    version: u16,
    us_weight_class: u16,
    us_width_class: u16,
    fs_selection: FsSelectionMetadata,
    s_typo_ascender: i16,
    s_typo_descender: i16,
    s_typo_line_gap: i16,
    us_win_ascent: u16,
    us_win_descent: u16,
    x_avg_char_width: i16,
    s_cap_height: Option<i16>,
    sx_height: Option<i16>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HheaMetadata {
    ascender: i16,
    descender: i16,
    line_gap: i16,
    advance_width_max: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectiveMetrics {
    source: &'static str,
    ascent: f32,
    descent: f32,
    leading: f32,
    is_monospace: bool,
    average_width: Option<f32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AxisMetadata {
    tag: String,
    name: Option<String>,
    min_value: f32,
    default_value: f32,
    max_value: f32,
    is_hidden: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NamedInstanceMetadata {
    subfamily_name: Option<String>,
    postscript_name: Option<String>,
    coordinates: BTreeMap<String, f32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FvarMetadata {
    is_variable: bool,
    axes: Vec<AxisMetadata>,
    named_instances: Vec<NamedInstanceMetadata>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AdvanceSample {
    mean_units: f64,
    ratio_to_upem: f64,
    mapped_count: usize,
    total_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Os2AvgWidthComparison {
    units: i16,
    ratio_to_upem: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GlyphAdvanceMetrics {
    latin_plain_az: AdvanceSample,
    latin_weighted_en: AdvanceSample,
    latin_pangram: AdvanceSample,
    hangul_basic14: AdvanceSample,
    hangul_common: AdvanceSample,
    space_advance_units: Option<f64>,
    mixed_ko_en: Option<AdvanceSample>,
    os2_x_avg_char_width: Option<Os2AvgWidthComparison>,
    os2_vs_latin_weighted_ratio: Option<f64>,
    os2_vs_hangul_ratio: Option<f64>,
}

fn round4(v: f64) -> f64 {
    (v * 10000.0).round() / 10000.0
}

fn round6(v: f64) -> f64 {
    (v * 1_000_000.0).round() / 1_000_000.0
}

fn extract_name_entry(font: &FontRef<'_>, name_id: u16) -> LocalizedEntry {
    let nid = NameId::from(name_id);
    let mut en_0409: Option<String> = None;
    let mut ko_0412: Option<String> = None;
    let mut en_fallback: Option<String> = None;
    let mut ko_fallback: Option<String> = None;

    if let Ok(name_table) = font.name() {
        let str_data = name_table.string_data();
        for rec in name_table.name_record() {
            if rec.name_id() != nid {
                continue;
            }
            let Ok(decoded) = rec.string(str_data) else {
                continue;
            };
            let s = decoded.to_string();
            if s.is_empty() {
                continue;
            }
            let plat = rec.platform_id();
            let lang = rec.language_id();
            if plat == 3 && lang == 0x0409 && en_0409.is_none() {
                en_0409 = Some(s.clone());
            }
            if plat == 3 && lang == 0x0412 && ko_0412.is_none() {
                ko_0412 = Some(s.clone());
            }
            if (plat == 0 || (plat == 1 && lang == 0)) && en_fallback.is_none() {
                en_fallback = Some(s);
            }
        }
    }

    for ls in font.localized_strings(nid) {
        let text = ls.to_string();
        if text.is_empty() {
            continue;
        }
        match ls.language() {
            Some("ko") | Some("ko-KR") => {
                if ko_fallback.is_none() {
                    ko_fallback = Some(text);
                }
            }
            Some("en-US") | Some("en") => {
                if en_fallback.is_none() {
                    en_fallback = Some(text);
                }
            }
            _ => {}
        }
    }

    let en = en_0409
        .clone()
        .or(en_fallback)
        .or_else(|| font.localized_strings(nid).english_or_first().map(|s| s.to_string()));
    let ko = ko_0412.clone().or(ko_fallback);

    LocalizedEntry {
        en_0409,
        en,
        ko_0412,
        ko,
    }
}

fn plain_mean_sample(
    chars: &[char],
    charmap: &skrifa::charmap::Charmap<'_>,
    glyph_metrics: &GlyphMetrics<'_>,
    upem: f64,
) -> AdvanceSample {
    let mut sum = 0.0_f64;
    let mut mapped = 0_usize;
    for &ch in chars {
        if let Some(gid) = charmap.map(ch) {
            if let Some(adv) = glyph_metrics.advance_width(gid) {
                sum += adv as f64;
                mapped += 1;
            }
        }
    }
    let mean = if mapped > 0 { sum / mapped as f64 } else { 0.0 };
    let ratio = if mapped > 0 && upem > 0.0 {
        mean / upem
    } else {
        0.0
    };
    AdvanceSample {
        mean_units: round4(mean),
        ratio_to_upem: round6(ratio),
        mapped_count: mapped,
        total_count: chars.len(),
    }
}

fn weighted_mean_sample(
    pairs: &[(char, u32)],
    charmap: &skrifa::charmap::Charmap<'_>,
    glyph_metrics: &GlyphMetrics<'_>,
    upem: f64,
) -> AdvanceSample {
    let mut weighted_sum = 0.0_f64;
    let mut weight_total = 0_u32;
    let mut mapped = 0_usize;
    for &(ch, w) in pairs {
        if let Some(gid) = charmap.map(ch) {
            if let Some(adv) = glyph_metrics.advance_width(gid) {
                weighted_sum += (adv as f64) * (w as f64);
                weight_total += w;
                mapped += 1;
            }
        }
    }
    let mean = if weight_total > 0 {
        weighted_sum / weight_total as f64
    } else {
        0.0
    };
    let ratio = if weight_total > 0 && upem > 0.0 {
        mean / upem
    } else {
        0.0
    };
    AdvanceSample {
        mean_units: round4(mean),
        ratio_to_upem: round6(ratio),
        mapped_count: mapped,
        total_count: pairs.len(),
    }
}

fn build_metadata(font_bytes: &[u8], face_index: u32) -> Result<FontMetadata, String> {
    let font = FontRef::from_index(font_bytes, face_index)
        .map_err(|err| format!("Failed to parse font at index {face_index}: {err}"))?;

    let mut table_tags: Vec<String> = font
        .table_directory
        .table_records()
        .iter()
        .map(|r| r.tag().to_string())
        .collect();
    table_tags.sort();

    let format = if font.data_for_tag(Tag::new(b"CFF2")).is_some() {
        "CFF2".to_string()
    } else if font.data_for_tag(Tag::new(b"CFF ")).is_some() {
        "CFF ".to_string()
    } else if font.data_for_tag(Tag::new(b"glyf")).is_some() {
        "glyf".to_string()
    } else {
        "unknown".to_string()
    };

    let head_tbl = font
        .head()
        .map_err(|err| format!("Missing or invalid head table: {err}"))?;
    let upem = head_tbl.units_per_em();
    let head = HeadMetadata {
        units_per_em: upem,
        x_min: head_tbl.x_min(),
        y_min: head_tbl.y_min(),
        x_max: head_tbl.x_max(),
        y_max: head_tbl.y_max(),
    };

    let glyph_count = font
        .maxp()
        .map(|m| m.num_glyphs() as u32)
        .unwrap_or(0);

    let os2 = font.os2().ok().map(|t| {
        let flags = t.fs_selection();
        Os2Metadata {
            version: t.version(),
            us_weight_class: t.us_weight_class(),
            us_width_class: t.us_width_class(),
            fs_selection: FsSelectionMetadata {
                raw: flags.bits(),
                italic: flags.contains(SelectionFlags::ITALIC),
                bold: flags.contains(SelectionFlags::BOLD),
                regular: flags.contains(SelectionFlags::REGULAR),
                use_typo_metrics: flags.contains(SelectionFlags::USE_TYPO_METRICS),
                oblique: flags.contains(SelectionFlags::OBLIQUE),
            },
            s_typo_ascender: t.s_typo_ascender(),
            s_typo_descender: t.s_typo_descender(),
            s_typo_line_gap: t.s_typo_line_gap(),
            us_win_ascent: t.us_win_ascent(),
            us_win_descent: t.us_win_descent(),
            x_avg_char_width: t.x_avg_char_width(),
            s_cap_height: t.s_cap_height(),
            sx_height: t.sx_height(),
        }
    });

    let hhea = font.hhea().ok().map(|t| HheaMetadata {
        ascender: t.ascender().to_i16(),
        descender: t.descender().to_i16(),
        line_gap: t.line_gap().to_i16(),
        advance_width_max: t.advance_width_max().to_u16(),
    });

    let use_typo = os2
        .as_ref()
        .map(|o| o.fs_selection.use_typo_metrics)
        .unwrap_or(false);
    let eff = Metrics::new(&font, Size::unscaled(), LocationRef::default());
    let effective_metrics = EffectiveMetrics {
        source: if use_typo { "OS/2.typo" } else { "hhea" },
        ascent: eff.ascent,
        descent: eff.descent,
        leading: eff.leading,
        is_monospace: eff.is_monospace,
        average_width: eff.average_width,
    };

    let axes_collection = font.axes();
    let axis_tags: Vec<String> = axes_collection.iter().map(|a| a.tag().to_string()).collect();
    let axes: Vec<AxisMetadata> = axes_collection
        .iter()
        .map(|a| AxisMetadata {
            tag: a.tag().to_string(),
            name: font
                .localized_strings(a.name_id())
                .english_or_first()
                .map(|s| s.to_string()),
            min_value: a.min_value(),
            default_value: a.default_value(),
            max_value: a.max_value(),
            is_hidden: a.is_hidden(),
        })
        .collect();

    let named_instances: Vec<NamedInstanceMetadata> = font
        .named_instances()
        .iter()
        .map(|inst| {
            let mut coordinates = BTreeMap::new();
            for (tag, val) in axis_tags.iter().zip(inst.user_coords()) {
                coordinates.insert(tag.clone(), val);
            }
            NamedInstanceMetadata {
                subfamily_name: font
                    .localized_strings(inst.subfamily_name_id())
                    .english_or_first()
                    .map(|s| s.to_string()),
                postscript_name: inst.postscript_name_id().and_then(|nid| {
                    font.localized_strings(nid)
                        .english_or_first()
                        .map(|s| s.to_string())
                }),
                coordinates,
            }
        })
        .collect();

    let fvar = FvarMetadata {
        is_variable: !axes.is_empty(),
        axes,
        named_instances,
    };

    let name = NameMetadata {
        family: extract_name_entry(&font, 1),
        subfamily: extract_name_entry(&font, 2),
        full_name: extract_name_entry(&font, 4),
        typographic_family: extract_name_entry(&font, 16),
        typographic_subfamily: extract_name_entry(&font, 17),
    };

    let charmap = font.charmap();
    let glyph_metrics = GlyphMetrics::new(&font, Size::unscaled(), LocationRef::default());
    let upem_f = upem as f64;

    let az_chars: Vec<char> = ('a'..='z').collect();
    let pangram_chars: Vec<char> = LATIN_PANGRAM.chars().collect();
    let hangul_basic_chars: Vec<char> = HANGUL_BASIC_14.chars().collect();
    let hangul_common_chars: Vec<char> = HANGUL_COMMON.chars().collect();

    let latin_plain_az = plain_mean_sample(&az_chars, &charmap, &glyph_metrics, upem_f);
    let latin_weighted_en =
        weighted_mean_sample(LATIN_WEIGHTED_EN, &charmap, &glyph_metrics, upem_f);
    let latin_pangram = plain_mean_sample(&pangram_chars, &charmap, &glyph_metrics, upem_f);
    let hangul_basic14 = plain_mean_sample(&hangul_basic_chars, &charmap, &glyph_metrics, upem_f);
    let hangul_common = plain_mean_sample(&hangul_common_chars, &charmap, &glyph_metrics, upem_f);

    let space_advance_units = charmap
        .map(' ')
        .and_then(|gid| glyph_metrics.advance_width(gid))
        .map(|v| round4(v as f64));

    let mixed_ko_en = if hangul_common.mapped_count > 0 && latin_plain_az.mapped_count > 0 {
        let sp = space_advance_units.unwrap_or(latin_plain_az.mean_units * 0.5);
        let mean = 0.70 * hangul_common.mean_units + 0.20 * latin_plain_az.mean_units + 0.10 * sp;
        Some(AdvanceSample {
            mean_units: round4(mean),
            ratio_to_upem: round6(if upem_f > 0.0 { mean / upem_f } else { 0.0 }),
            mapped_count: hangul_common.mapped_count + latin_plain_az.mapped_count + usize::from(space_advance_units.is_some()),
            total_count: hangul_common.total_count + latin_plain_az.total_count + 1,
        })
    } else {
        None
    };

    let os2_x_avg_char_width = os2.as_ref().map(|o| Os2AvgWidthComparison {
        units: o.x_avg_char_width,
        ratio_to_upem: round6(if upem_f > 0.0 {
            o.x_avg_char_width as f64 / upem_f
        } else {
            0.0
        }),
    });

    let os2_vs_latin_weighted_ratio = os2_x_avg_char_width.as_ref().and_then(|o| {
        if latin_weighted_en.mean_units > 0.0 {
            Some(round4(o.units as f64 / latin_weighted_en.mean_units))
        } else {
            None
        }
    });

    let os2_vs_hangul_ratio = os2_x_avg_char_width.as_ref().and_then(|o| {
        if hangul_common.mapped_count > 0 && hangul_common.mean_units > 0.0 {
            Some(round4(o.units as f64 / hangul_common.mean_units))
        } else {
            None
        }
    });

    let glyph_advance_metrics = GlyphAdvanceMetrics {
        latin_plain_az,
        latin_weighted_en,
        latin_pangram,
        hangul_basic14,
        hangul_common,
        space_advance_units,
        mixed_ko_en,
        os2_x_avg_char_width,
        os2_vs_latin_weighted_ratio,
        os2_vs_hangul_ratio,
    };

    Ok(FontMetadata {
        format,
        table_tags,
        face_index,
        glyph_count,
        name,
        head,
        os2,
        hhea,
        effective_metrics,
        fvar,
        glyph_advance_metrics,
    })
}

#[wasm_bindgen]
pub fn extract_metadata(font_bytes: &[u8], face_index: u32) -> Result<String, JsValue> {
    let meta = build_metadata(font_bytes, face_index).map_err(|e| JsValue::from_str(&e))?;
    serde_json::to_string(&meta).map_err(|e| JsValue::from_str(&format!("JSON serialize failed: {e}")))
}
