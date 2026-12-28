use read_fonts::{
    collections::IntSet,
    types::{GlyphId, NameId, Tag},
    FontRef,
};
use skeravar::{
    parse_instancing_spec, subset_font, Plan, SubsetFlags, DEFAULT_DROP_TABLES,
    DEFAULT_LAYOUT_FEATURES,
};
use wasm_bindgen::prelude::*;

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

const STANDARD_NAME_IDS: &[u16] = &[0, 1, 2, 3, 4, 5, 6, 16, 17, 25];
const NAME_LANGUAGES: &[u16] = &[0x0409, 0x0412];

#[wasm_bindgen]
pub fn subset_and_instance(
    font_bytes: &[u8],
    codepoints: &[u32],
    keep_all_glyphs: bool,
    instancing_spec: &str,
) -> Result<Vec<u8>, JsValue> {
    let font = FontRef::new(font_bytes)
        .map_err(|err| JsValue::from_str(&format!("Failed to parse font: {err}")))?;

    let (input_gids, input_unicodes) = if keep_all_glyphs {
        (IntSet::<GlyphId>::all(), IntSet::<u32>::all())
    } else {
        (
            IntSet::<GlyphId>::empty(),
            codepoints.iter().copied().collect(),
        )
    };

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

    let variations = if instancing_spec.trim().is_empty() {
        None
    } else {
        Some(
            parse_instancing_spec(instancing_spec)
                .map_err(|err| JsValue::from_str(&format!("Invalid instancing spec: {err}")))?,
        )
    };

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
        &variations,
    );

    subset_font(&font, &plan)
        .map_err(|err| JsValue::from_str(&format!("Subset/instance failed: {err}")))
}
