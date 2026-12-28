use read_fonts::{
    collections::IntSet,
    tables::cmap::{Cmap12, Cmap4, CmapSubtable, PlatformId},
    types::{GlyphId, NameId, Tag},
    FontRef, TableProvider,
};
use skera::{subset_font, Plan, SubsetFlags, DEFAULT_DROP_TABLES, DEFAULT_LAYOUT_FEATURES};
use wasm_bindgen::prelude::*;

const UNICODE_MAX: u32 = 0x10FFFF;

fn subset_font_ref(font: &FontRef, codepoints: &[u32]) -> Result<Vec<u8>, JsValue> {
    let input_gids = IntSet::<GlyphId>::empty();
    let input_unicodes: IntSet<u32> = codepoints.iter().copied().collect();
    let flags = SubsetFlags::default();
    let drop_tables: IntSet<Tag> = DEFAULT_DROP_TABLES.iter().copied().collect();
    let layout_scripts = IntSet::<Tag>::all();
    let layout_features: IntSet<Tag> = DEFAULT_LAYOUT_FEATURES.iter().copied().collect();

    let mut name_ids = IntSet::<NameId>::empty();
    name_ids.insert_range(NameId::from(0)..=NameId::from(6));

    let mut name_languages = IntSet::<u16>::empty();
    name_languages.insert(0x0409);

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

    subset_font(font, &plan).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[cfg(feature = "woff2")]
fn encode_woff2_internal(
    sfnt_bytes: &[u8],
    transform_glyf_loca: bool,
    quality: u8,
) -> Result<Vec<u8>, JsValue> {
    let options = ttf2woff2::EncodeOptions {
        quality: ttf2woff2::BrotliQuality::from(quality),
        transform_glyf_loca,
        threads: None,
    };
    ttf2woff2::encode_with_options(sfnt_bytes, options)
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[cfg(not(feature = "woff2"))]
fn encode_woff2_internal(
    _sfnt_bytes: &[u8],
    _transform_glyf_loca: bool,
    _quality: u8,
) -> Result<Vec<u8>, JsValue> {
    Err(JsValue::from_str("woff2 feature disabled"))
}

#[wasm_bindgen]
pub fn subset_uncached(font_bytes: &[u8], codepoints: &[u32]) -> Result<Vec<u8>, JsValue> {
    let font = FontRef::new(font_bytes).map_err(|e| JsValue::from_str(&e.to_string()))?;
    subset_font_ref(&font, codepoints)
}

#[wasm_bindgen]
pub struct FontCache {
    data: Vec<u8>,
}

#[wasm_bindgen]
impl FontCache {
    #[wasm_bindgen(constructor)]
    pub fn new(font_bytes: Vec<u8>) -> FontCache {
        Self { data: font_bytes }
    }

    pub fn subset(&self, codepoints: &[u32]) -> Result<Vec<u8>, JsValue> {
        let font = FontRef::new(&self.data).map_err(|e| JsValue::from_str(&e.to_string()))?;
        subset_font_ref(&font, codepoints)
    }

    pub fn subset_to_woff2(
        &self,
        codepoints: &[u32],
        transform_glyf_loca: bool,
        quality: u8,
    ) -> Result<Vec<u8>, JsValue> {
        let font = FontRef::new(&self.data).map_err(|e| JsValue::from_str(&e.to_string()))?;
        let sfnt = subset_font_ref(&font, codepoints)?;
        encode_woff2_internal(&sfnt, transform_glyf_loca, quality)
    }
}

#[wasm_bindgen]
pub fn encode_woff2(
    sfnt_bytes: &[u8],
    transform_glyf_loca: bool,
    quality: u8,
) -> Result<Vec<u8>, JsValue> {
    encode_woff2_internal(sfnt_bytes, transform_glyf_loca, quality)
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

#[wasm_bindgen]
pub fn list_mapped_codepoints(font_bytes: &[u8]) -> Result<Vec<u32>, JsValue> {
    let font = FontRef::new(font_bytes).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let cmap = font.cmap().map_err(|e| JsValue::from_str(&e.to_string()))?;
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
        return Err(JsValue::from_str("No Format 4 or Format 12 cmap subtable found"));
    };

    let mut out = IntSet::<u32>::empty();
    match subtable {
        CmapSubtable::Format12(t) => collect_cmap12_codepoints(&t, num_glyphs, &mut out),
        CmapSubtable::Format4(t) => collect_cmap4_codepoints(&t, num_glyphs, &mut out),
        _ => unreachable!(),
    }

    Ok(out.iter().collect())
}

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
