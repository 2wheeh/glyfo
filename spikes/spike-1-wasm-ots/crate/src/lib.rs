use read_fonts::{
    collections::IntSet,
    types::{GlyphId, NameId, Tag},
    FontRef,
};
use skera::{subset_font, Plan, SubsetFlags, DEFAULT_DROP_TABLES, DEFAULT_LAYOUT_FEATURES};
use wasm_bindgen::prelude::*;

/// Explicit web-font OpenType feature tags layered on top of `skera::DEFAULT_LAYOUT_FEATURES`.
///
/// Note: `tnum` and `ss01` are NOT part of `skera::DEFAULT_LAYOUT_FEATURES`; extending the
/// default set guarantees tabular numerals and stylistic set 01 survive alongside common
/// shaping, ligature, kerning, localization, and mark positioning features.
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

/// Name IDs retained in the subset: standard IDs 0..=6 plus 16 (Typographic Family),
/// 17 (Typographic Subfamily), and 25 (Variations PostScript Name Prefix).
/// `skera::Plan::new` also performs `nameid_closure` automatically for `STAT`, `fvar`,
/// `CPAL`, `GSUB`, and `GPOS`.
const STANDARD_NAME_IDS: &[u16] = &[0, 1, 2, 3, 4, 5, 6, 16, 17, 25];

/// Language IDs retained in the `name` table: English (US) and Korean.
const NAME_LANGUAGES: &[u16] = &[0x0409, 0x0412];

fn run_subset(
    font_bytes: &[u8],
    codepoints: &[u32],
    preserve_all_features: bool,
) -> Result<Vec<u8>, JsValue> {
    let font = FontRef::new(font_bytes)
        .map_err(|err| JsValue::from_str(&format!("Failed to parse font: {err}")))?;

    let input_gids = IntSet::<GlyphId>::empty();
    let input_unicodes: IntSet<u32> = codepoints.iter().copied().collect();

    let flags = SubsetFlags::SUBSET_FLAGS_DEFAULT;
    let drop_tables: IntSet<Tag> = DEFAULT_DROP_TABLES.iter().copied().collect();
    let layout_scripts = IntSet::<Tag>::all();
    let layout_features: IntSet<Tag> = if preserve_all_features {
        IntSet::all()
    } else {
        DEFAULT_LAYOUT_FEATURES
            .iter()
            .chain(EXTRA_WEB_FEATURES.iter())
            .copied()
            .collect()
    };

    let name_ids: IntSet<NameId> = STANDARD_NAME_IDS
        .iter()
        .copied()
        .map(NameId::from)
        .collect();
    let name_languages: IntSet<u16> = NAME_LANGUAGES.iter().copied().collect();

    let plan = Plan::new(
        &input_gids,
        &input_unicodes,
        &font,
        flags,
        &drop_tables,
        &layout_scripts,
        &layout_features,
        &name_ids,
        &name_languages,
    );

    subset_font(&font, &plan)
        .map_err(|err| JsValue::from_str(&format!("Subset failed: {err}")))
}

/// Subset a font using explicit web-font defaults (`DEFAULT_DROP_TABLES`, all scripts,
/// `DEFAULT_LAYOUT_FEATURES` + `liga/calt/tnum/kern/ccmp/locl/mark/mkmk/ss01`,
/// `name` IDs 0..=6 + 16, 17, 25, languages 0x0409 & 0x0412, `SUBSET_FLAGS_DEFAULT`).
#[wasm_bindgen]
pub fn subset(font_bytes: &[u8], codepoints: &[u32]) -> Result<Vec<u8>, JsValue> {
    run_subset(font_bytes, codepoints, false)
}

/// Subset a font preserving all layout features (`IntSet::all()` for `layout_features`).
#[wasm_bindgen]
pub fn subset_with_all_features(
    font_bytes: &[u8],
    codepoints: &[u32],
) -> Result<Vec<u8>, JsValue> {
    run_subset(font_bytes, codepoints, true)
}

/// Expose the module's `WebAssembly.Memory` instance for linear memory tracking.
#[wasm_bindgen]
pub fn wasm_memory() -> JsValue {
    wasm_bindgen::memory()
}
