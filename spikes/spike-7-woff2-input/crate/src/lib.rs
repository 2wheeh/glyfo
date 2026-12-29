use std::cell::OnceCell;

use read_fonts::{
    collections::IntSet,
    tables::cmap::{Cmap12, Cmap4, CmapSubtable, PlatformId},
    types::{GlyphId, NameId, Tag},
    FontRef, TableProvider,
};
use serde::Serialize;
use skera::{subset_font, Plan, SubsetFlags, DEFAULT_DROP_TABLES, DEFAULT_LAYOUT_FEATURES};
use wasm_bindgen::prelude::*;

const UNICODE_MAX: u32 = 0x10FFFF;
const MISSING_SAMPLE_LIMIT: usize = 64;

/// Explicit web-font OpenType feature tags layered on top of `skera::DEFAULT_LAYOUT_FEATURES`
/// (matching Spike 1 defaults).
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

/// Name IDs retained in the subset: standard IDs 0..=6 plus 16, 17, and 25.
const STANDARD_NAME_IDS: &[u16] = &[0, 1, 2, 3, 4, 5, 6, 16, 17, 25];

/// Language IDs retained in the `name` table: English (US) and Korean.
const NAME_LANGUAGES: &[u16] = &[0x0409, 0x0412];

struct DecodedFont {
    sfnt_bytes: Vec<u8>,
    was_woff2: bool,
    was_woff1: bool,
}

fn decode_input_font(bytes: &[u8]) -> Result<DecodedFont, JsValue> {
    if bytes.len() < 4 {
        return Err(JsValue::from_str("Font input too short (< 4 bytes)"));
    }

    match &bytes[0..4] {
        b"wOF2" => {
            let sfnt_bytes = wuff::decompress_woff2(bytes)
                .map_err(|err| JsValue::from_str(&format!("Failed to decode WOFF2: {err}")))?;
            Ok(DecodedFont {
                sfnt_bytes,
                was_woff2: true,
                was_woff1: false,
            })
        }
        b"wOFF" => {
            #[cfg(feature = "woff1")]
            {
                let sfnt_bytes = wuff::decompress_woff1(bytes)
                    .map_err(|err| JsValue::from_str(&format!("Failed to decode WOFF1: {err}")))?;
                return Ok(DecodedFont {
                    sfnt_bytes,
                    was_woff2: false,
                    was_woff1: true,
                });
            }
            #[cfg(not(feature = "woff1"))]
            {
                Err(JsValue::from_str(
                    "WOFF1 input ('wOFF') is not enabled in this build",
                ))
            }
        }
        _ => Ok(DecodedFont {
            sfnt_bytes: bytes.to_vec(),
            was_woff2: false,
            was_woff1: false,
        }),
    }
}

fn run_subset(font: &FontRef<'_>, codepoints: &[u32]) -> Result<Vec<u8>, JsValue> {
    let input_gids = IntSet::<GlyphId>::empty();
    let input_unicodes: IntSet<u32> = codepoints.iter().copied().collect();

    let flags = SubsetFlags::SUBSET_FLAGS_DEFAULT;
    let drop_tables: IntSet<Tag> = DEFAULT_DROP_TABLES.iter().copied().collect();
    let layout_scripts = IntSet::<Tag>::all();
    let layout_features: IntSet<Tag> = DEFAULT_LAYOUT_FEATURES
        .iter()
        .chain(EXTRA_WEB_FEATURES.iter())
        .copied()
        .collect();

    let name_ids: IntSet<NameId> = STANDARD_NAME_IDS
        .iter()
        .copied()
        .map(NameId::from)
        .collect();
    let name_languages: IntSet<u16> = NAME_LANGUAGES.iter().copied().collect();

    let plan = Plan::new(
        &input_gids,
        &input_unicodes,
        font,
        flags,
        &drop_tables,
        &layout_scripts,
        &layout_features,
        &name_ids,
        &name_languages,
    );

    subset_font(font, &plan).map_err(|err| JsValue::from_str(&format!("Subset failed: {err}")))
}

fn collect_cmap4_codepoints(table: &Cmap4<'_>, num_glyphs: usize, out: &mut IntSet<u32>) {
    let id_deltas = table.id_delta();
    let seg_count = table.seg_count_x2() / 2;
    let glyph_id_array = table.glyph_id_array();
    for (i, ((start, end), range_offset)) in table
        .start_code()
        .iter()
        .zip(table.end_code())
        .zip(table.id_range_offsets())
        .enumerate()
    {
        let start = start.get() as u32;
        if start == 0xFFFF {
            break;
        }
        let end = end.get() as u32;
        let range_offset = range_offset.get() as u32;
        if range_offset == 0 {
            let delta = id_deltas[i].get();
            for cp in start..=end {
                let gid = (cp as u16).wrapping_add_signed(delta) as usize;
                if gid != 0 && gid < num_glyphs {
                    out.insert(cp);
                }
            }
        } else {
            for cp in start..=end {
                let index = range_offset / 2 + (cp - start) + i as u32 - seg_count as u32;
                let Some(gid) = glyph_id_array.get(index as usize) else {
                    break;
                };
                let gid = gid.get() as usize;
                if gid != 0 && gid < num_glyphs {
                    out.insert(cp);
                }
            }
        }
    }
}

fn collect_cmap12_codepoints(table: &Cmap12<'_>, num_glyphs: usize, out: &mut IntSet<u32>) {
    for group in table.groups() {
        let mut start = group.start_char_code();
        let mut end = group.end_char_code().min(UNICODE_MAX);
        let mut gid = group.start_glyph_id();
        if gid == 0 {
            if start >= end {
                continue;
            }
            start += 1;
            gid += 1;
        }
        if gid as usize >= num_glyphs {
            continue;
        }
        if (gid as u64) + (end as u64 - start as u64) >= num_glyphs as u64 {
            let remaining = (num_glyphs as u32).saturating_sub(gid);
            if remaining == 0 {
                continue;
            }
            end = UNICODE_MAX.min(start.saturating_add(remaining - 1));
        }
        if start <= end {
            out.insert_range(start..=end);
        }
    }
}

fn extract_mapped_codepoints(font: &FontRef<'_>) -> Result<IntSet<u32>, JsValue> {
    let cmap = match font.cmap() {
        Ok(c) => c,
        Err(_) => return Ok(IntSet::empty()),
    };
    let num_glyphs = font
        .maxp()
        .map(|m| m.num_glyphs() as usize)
        .unwrap_or(usize::MAX);
    let offset_data = cmap.offset_data();

    let mut chosen: Option<(u8, CmapSubtable<'_>)> = None;
    for record in cmap.encoding_records() {
        let Ok(subtable) = record.subtable(offset_data) else {
            continue;
        };
        let is_uni_or_win = matches!(
            record.platform_id(),
            PlatformId::Unicode | PlatformId::Windows
        );
        let priority = match (&subtable, is_uni_or_win) {
            (CmapSubtable::Format12(_), true) => 4,
            (CmapSubtable::Format4(_), true) => 3,
            (CmapSubtable::Format12(_), false) => 2,
            (CmapSubtable::Format4(_), false) => 1,
            _ => continue,
        };
        if chosen.as_ref().is_none_or(|(best, _)| priority > *best) {
            chosen = Some((priority, subtable));
        }
    }

    let Some((_, subtable)) = chosen else {
        return Ok(IntSet::empty());
    };

    let mut out = IntSet::<u32>::empty();
    match subtable {
        CmapSubtable::Format12(t) => collect_cmap12_codepoints(&t, num_glyphs, &mut out),
        CmapSubtable::Format4(t) => collect_cmap4_codepoints(&t, num_glyphs, &mut out),
        _ => unreachable!(),
    }

    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SubsetDiagnostics {
    requested_count: usize,
    matched_count: usize,
    missing_count: usize,
    missing_ratio: f64,
    missing_codepoints: Vec<u32>,
    missing_codepoints_truncated: bool,
    mapped_count: usize,
    was_woff2: bool,
    decoded_sfnt_bytes: usize,
    subset_sfnt_bytes: usize,
    empty_subset: bool,
    warning: Option<String>,
}

#[wasm_bindgen]
pub struct SubsetOutput {
    metadata_json: String,
    sfnt_bytes: Vec<u8>,
}

#[wasm_bindgen]
impl SubsetOutput {
    pub fn metadata_json(&self) -> String {
        self.metadata_json.clone()
    }

    pub fn sfnt_bytes(&self) -> Vec<u8> {
        self.sfnt_bytes.clone()
    }

    pub fn byte_length(&self) -> usize {
        self.sfnt_bytes.len()
    }
}

/// Isolated WOFF2 decode entry point for benchmarking.
#[wasm_bindgen]
pub fn decode_woff2(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    if bytes.len() < 4 || &bytes[0..4] != b"wOF2" {
        return Err(JsValue::from_str("Input does not have 'wOF2' magic header"));
    }
    wuff::decompress_woff2(bytes)
        .map_err(|err| JsValue::from_str(&format!("Failed to decode WOFF2: {err}")))
}

/// Isolated WOFF1 decode entry point (enabled only with `--features woff1`).
#[cfg(feature = "woff1")]
#[wasm_bindgen]
pub fn decode_woff1(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    if bytes.len() < 4 || &bytes[0..4] != b"wOFF" {
        return Err(JsValue::from_str("Input does not have 'wOFF' magic header"));
    }
    wuff::decompress_woff1(bytes)
        .map_err(|err| JsValue::from_str(&format!("Failed to decode WOFF1: {err}")))
}

/// Stateful font session that decodes WOFF2 once on construction and reuses the cached SFNT
/// buffer across zero-copy `FontRef` subset operations.
#[wasm_bindgen]
pub struct FontSession {
    sfnt_bytes: Vec<u8>,
    was_woff2: bool,
    was_woff1: bool,
    input_bytes: usize,
    mapped_codepoints: OnceCell<IntSet<u32>>,
}

#[wasm_bindgen]
impl FontSession {
    #[wasm_bindgen(constructor)]
    pub fn new(font_bytes: &[u8]) -> Result<FontSession, JsValue> {
        let input_bytes = font_bytes.len();
        let decoded = decode_input_font(font_bytes)?;

        // Validate SFNT structure up front so invalid inputs fail cleanly at construction.
        FontRef::new(&decoded.sfnt_bytes)
            .map_err(|err| JsValue::from_str(&format!("Failed to parse font: {err}")))?;

        Ok(Self {
            sfnt_bytes: decoded.sfnt_bytes,
            was_woff2: decoded.was_woff2,
            was_woff1: decoded.was_woff1,
            input_bytes,
            mapped_codepoints: OnceCell::new(),
        })
    }

    pub fn was_woff2(&self) -> bool {
        self.was_woff2
    }

    pub fn was_woff1(&self) -> bool {
        self.was_woff1
    }

    pub fn input_bytes(&self) -> usize {
        self.input_bytes
    }

    pub fn decoded_sfnt_bytes(&self) -> usize {
        self.sfnt_bytes.len()
    }

    pub fn sfnt_bytes(&self) -> Vec<u8> {
        self.sfnt_bytes.clone()
    }

    fn ensure_mapped_codepoints(&self) -> Result<&IntSet<u32>, JsValue> {
        if let Some(set) = self.mapped_codepoints.get() {
            return Ok(set);
        }
        let font = FontRef::new(&self.sfnt_bytes)
            .map_err(|err| JsValue::from_str(&format!("Failed to parse font: {err}")))?;
        let set = extract_mapped_codepoints(&font)?;
        let _ = self.mapped_codepoints.set(set);
        Ok(self.mapped_codepoints.get().expect("OnceCell just initialized"))
    }

    pub fn list_mapped_codepoints(&self) -> Result<Vec<u32>, JsValue> {
        Ok(self.ensure_mapped_codepoints()?.iter().collect())
    }

    pub fn subset(&self, codepoints: &[u32]) -> Result<Vec<u8>, JsValue> {
        let font = FontRef::new(&self.sfnt_bytes)
            .map_err(|err| JsValue::from_str(&format!("Failed to parse font: {err}")))?;
        run_subset(&font, codepoints)
    }

    pub fn subset_with_diagnostics(&self, codepoints: &[u32]) -> Result<SubsetOutput, JsValue> {
        let mapped = self.ensure_mapped_codepoints()?;
        let mapped_count = mapped.len() as usize;
        let requested_set: IntSet<u32> = codepoints.iter().copied().collect();
        let requested_count = requested_set.len() as usize;

        let mut matched_count = 0usize;
        let mut missing_count = 0usize;
        let mut missing_codepoints = Vec::new();

        for cp in requested_set.iter() {
            if mapped.contains(cp) {
                matched_count += 1;
            } else {
                missing_count += 1;
                if missing_codepoints.len() < MISSING_SAMPLE_LIMIT {
                    missing_codepoints.push(cp);
                }
            }
        }

        let missing_ratio = if requested_count == 0 {
            0.0
        } else {
            missing_count as f64 / requested_count as f64
        };
        let missing_codepoints_truncated = missing_count > MISSING_SAMPLE_LIMIT;

        let (sfnt_bytes, empty_subset, warning) = if requested_count == 0 {
            (
                Vec::new(),
                true,
                Some("Empty request: 0 codepoints requested.".to_string()),
            )
        } else if matched_count == 0 {
            (
                Vec::new(),
                true,
                Some(format!(
                    "Empty intersection: 0/{requested_count} requested codepoints matched font cmap ({mapped_count} mapped). Input font may already be subsetted or incompatible."
                )),
            )
        } else {
            let font = FontRef::new(&self.sfnt_bytes)
                .map_err(|err| JsValue::from_str(&format!("Failed to parse font: {err}")))?;
            let subset_bytes = run_subset(&font, codepoints)?;
            let warning = if missing_count > 0 {
                let pct = missing_ratio * 100.0;
                Some(format!(
                    "Missing {missing_count}/{requested_count} requested codepoints ({pct:.1}%) in font cmap ({mapped_count} mapped). Input font may already be subsetted."
                ))
            } else {
                None
            };
            (subset_bytes, false, warning)
        };

        let diagnostics = SubsetDiagnostics {
            requested_count,
            matched_count,
            missing_count,
            missing_ratio,
            missing_codepoints,
            missing_codepoints_truncated,
            mapped_count,
            was_woff2: self.was_woff2,
            decoded_sfnt_bytes: self.sfnt_bytes.len(),
            subset_sfnt_bytes: sfnt_bytes.len(),
            empty_subset,
            warning,
        };

        let metadata_json = serde_json::to_string(&diagnostics)
            .map_err(|err| JsValue::from_str(&format!("Failed to serialize diagnostics: {err}")))?;

        Ok(SubsetOutput {
            metadata_json,
            sfnt_bytes,
        })
    }
}

/// Expose the module's `WebAssembly.Memory` instance for linear memory tracking.
#[wasm_bindgen]
pub fn wasm_memory() -> JsValue {
    wasm_bindgen::memory()
}

/// Return current WASM linear memory size in bytes.
#[wasm_bindgen]
pub fn wasm_memory_bytes() -> usize {
    #[cfg(target_arch = "wasm32")]
    {
        core::arch::wasm32::memory_size(0) * 65536
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        0
    }
}
