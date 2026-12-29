//! Font subsetting options, diagnostics, and `skera` execution helpers.

use std::collections::BTreeMap;

use read_fonts::{
    FontData, FontRef, ReadError, TableProvider,
    collections::IntSet,
    tables::{
        cmap::MapVariant,
        layout::{Feature, FeatureParams, FeatureRecord, FeatureVariations},
        name::{Name, NameRecord},
    },
    types::{GlyphId, NameId, Tag},
};
use serde::{Deserialize, Serialize};
use skera::{DEFAULT_DROP_TABLES, DEFAULT_LAYOUT_FEATURES, Plan, SubsetFlags, subset_font};
use skrifa::MetadataProvider;

use crate::{
    decode::InputFormat,
    error::{GlyfoError, Result},
    metadata::extract_metadata,
    session::validate_required_tables,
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

const STANDARD_NAME_IDS: &[u16] = &[0, 1, 2, 3, 4, 5, 6, 16, 17, 25];
// Include 0x0000 (Unicode platform language-neutral) alongside EN-US and Korean.
const DEFAULT_NAME_LANGUAGES: &[u16] = &[0x0000, 0x0409, 0x0412];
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
    /// Emitted SFNT subset bytes (empty when `diagnostics.empty_subset` is `true`).
    pub sfnt_bytes: Vec<u8>,
    /// Coverage and size diagnostics for the subset operation.
    pub diagnostics: SubsetDiagnostics,
}

fn parse_feature_tag(tag: &str) -> Result<Tag> {
    let bytes = tag.as_bytes();
    if bytes.len() != 4 || !bytes.iter().all(|byte| (0x20..=0x7E).contains(byte)) {
        return Err(GlyfoError::InvalidFeatureTag(tag.to_owned()));
    }
    Ok(Tag::new(&[bytes[0], bytes[1], bytes[2], bytes[3]]))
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

#[derive(Default)]
struct NameIdCoverage {
    has_preferred_unicode: bool,
    other_unicode_langs: Vec<u16>,
    legacy_langs: Vec<u16>,
}

type NameRecordKey = (NameId, u16, u16, u16);

#[derive(Default)]
#[allow(clippy::struct_excessive_bools)]
struct KeyBucket {
    has_corrupt: bool,
    has_unusable: bool,
    usable_text: Option<String>,
    has_usable_opaque: bool,
    is_unicode: bool,
}

struct NameSelection {
    languages: IntSet<u16>,
    flags: SubsetFlags,
    overrides: BTreeMap<NameRecordKey, Option<String>>,
    input_usable_name_ids: IntSet<NameId>,
    input_decodable_name_ids: IntSet<NameId>,
}

struct CollectedNameBuckets {
    buckets: BTreeMap<NameRecordKey, KeyBucket>,
    usable_ids: IntSet<NameId>,
    decodable_ids: IntSet<NameId>,
}

fn can_override_text(platform_id: u16, text: &str) -> bool {
    if platform_id == 1 {
        text.is_ascii() && u16::try_from(text.len()).is_ok()
    } else {
        text.encode_utf16()
            .count()
            .checked_mul(2)
            .is_some_and(|n| u16::try_from(n).is_ok())
    }
}

fn resolve_format1_lang_tag(name_table: &Name<'_>, language_id: u16) -> Option<String> {
    let idx = usize::from(language_id.checked_sub(0x8000)?);
    let record = name_table.lang_tag_record()?.get(idx)?;
    let decoded = record.lang_tag(name_table.string_data()).ok()?;
    let tag = decoded.to_string();
    (!tag.is_empty()).then_some(tag)
}

fn bcp47_to_windows_lcid(tag: &str) -> Option<u16> {
    match tag.to_ascii_lowercase().as_str() {
        "en" | "en-us" => Some(0x0409),
        "en-gb" => Some(0x0809),
        "ko" | "ko-kr" => Some(0x0412),
        "ja" | "ja-jp" => Some(0x0411),
        "zh-cn" | "zh-hans" | "zh-hans-cn" => Some(0x0804),
        "zh-sg" => Some(0x1004),
        "zh-tw" | "zh-hant" | "zh-hant-tw" => Some(0x0404),
        "zh-hk" | "zh-hant-hk" => Some(0x0C04),
        "zh-mo" => Some(0x1404),
        "de" | "de-de" => Some(0x0407),
        "fr" | "fr-fr" => Some(0x040C),
        "es" | "es-es" => Some(0x0C0A),
        "it" | "it-it" => Some(0x0410),
        "nl" | "nl-nl" => Some(0x0413),
        "pt" | "pt-pt" => Some(0x0816),
        "pt-br" => Some(0x0416),
        _ => None,
    }
}

fn record_usable_text(record: &NameRecord, str_data: FontData<'_>) -> Option<String> {
    if record.length() == 0 {
        return None;
    }
    if !(record.is_unicode() || (record.platform_id() == 1 && record.encoding_id() == 0)) {
        return None;
    }
    let decoded = record.string(str_data).ok()?;
    let text = decoded.to_string();
    text.chars()
        .any(|ch| ch != '\0' && !ch.is_whitespace())
        .then_some(text)
}

fn is_usable_name_record(record: &NameRecord, str_data: FontData<'_>) -> bool {
    if record.length() == 0 {
        return false;
    }
    if record.is_unicode() || (record.platform_id() == 1 && record.encoding_id() == 0) {
        record
            .string(str_data)
            .is_ok_and(|decoded| decoded.chars().any(|ch| ch != '\0' && !ch.is_whitespace()))
    } else {
        record.string(str_data).is_ok()
    }
}

fn collect_name_buckets(name_table: &Name<'_>, name_ids: &IntSet<NameId>) -> CollectedNameBuckets {
    let str_data = name_table.string_data();
    let mut buckets: BTreeMap<NameRecordKey, KeyBucket> = BTreeMap::new();
    let mut usable_ids = IntSet::<NameId>::empty();
    let mut decodable_ids = IntSet::<NameId>::empty();

    for record in name_table.name_record() {
        let name_id = record.name_id();
        if !name_ids.contains(name_id) {
            continue;
        }
        let key = (
            name_id,
            record.platform_id(),
            record.encoding_id(),
            record.language_id(),
        );
        let bucket = buckets.entry(key).or_default();
        bucket.is_unicode |= record.is_unicode();

        if record.length() > 0 && record.string(str_data).is_err() {
            bucket.has_corrupt = true;
            continue;
        }
        if let Some(text) = record_usable_text(record, str_data) {
            if bucket.usable_text.is_none() {
                bucket.usable_text = Some(text);
            }
            usable_ids.insert(name_id);
            decodable_ids.insert(name_id);
        } else if is_usable_name_record(record, str_data) {
            bucket.has_usable_opaque = true;
            usable_ids.insert(name_id);
        } else {
            bucket.has_unusable = true;
        }
    }

    CollectedNameBuckets {
        buckets,
        usable_ids,
        decodable_ids,
    }
}

fn apply_language_fallbacks(
    preferred: &IntSet<u16>,
    surviving_keys: &BTreeMap<NameRecordKey, bool>,
    unusable_only_by_id: BTreeMap<NameId, Vec<NameRecordKey>>,
    overrides: &mut BTreeMap<NameRecordKey, Option<String>>,
) -> (IntSet<u16>, SubsetFlags) {
    let mut languages = preferred.clone();
    let mut flags = SubsetFlags::SUBSET_FLAGS_DEFAULT;
    let mut coverage: BTreeMap<NameId, NameIdCoverage> = BTreeMap::new();

    for (&(name_id, _, _, lang), &is_unicode) in surviving_keys {
        let entry = coverage.entry(name_id).or_default();
        if is_unicode {
            if preferred.contains(lang) {
                entry.has_preferred_unicode = true;
            } else {
                entry.other_unicode_langs.push(lang);
            }
        } else {
            entry.legacy_langs.push(lang);
        }
    }

    for (name_id, keys) in unusable_only_by_id {
        if coverage.contains_key(&name_id) {
            for key in keys {
                overrides.entry(key).or_insert(None);
            }
        }
    }

    for entry in coverage.values() {
        if entry.has_preferred_unicode {
            continue;
        }
        if !entry.other_unicode_langs.is_empty() {
            for &lang in &entry.other_unicode_langs {
                languages.insert(lang);
            }
        } else if !entry.legacy_langs.is_empty() {
            flags |= SubsetFlags::SUBSET_FLAGS_NAME_LEGACY;
            for &lang in &entry.legacy_langs {
                languages.insert(lang);
            }
        }
    }

    (languages, flags)
}

fn resolve_name_selection(font: &FontRef<'_>, name_ids: &IntSet<NameId>) -> NameSelection {
    let preferred: IntSet<u16> = DEFAULT_NAME_LANGUAGES.iter().copied().collect();
    let mut overrides: BTreeMap<NameRecordKey, Option<String>> = BTreeMap::new();

    let Ok(name_table) = font.name() else {
        return NameSelection {
            languages: preferred,
            flags: SubsetFlags::SUBSET_FLAGS_DEFAULT,
            overrides,
            input_usable_name_ids: IntSet::empty(),
            input_decodable_name_ids: IntSet::empty(),
        };
    };

    let CollectedNameBuckets {
        buckets,
        usable_ids: input_usable_name_ids,
        decodable_ids: input_decodable_name_ids,
    } = collect_name_buckets(&name_table, name_ids);
    let mut surviving_keys: BTreeMap<NameRecordKey, bool> = BTreeMap::new();
    let mut unusable_only_by_id: BTreeMap<NameId, Vec<NameRecordKey>> = BTreeMap::new();
    let mut lang_tag_buckets: Vec<(NameRecordKey, KeyBucket)> = Vec::new();

    for (key, bucket) in buckets {
        let (name_id, platform_id, _, language_id) = key;
        if language_id >= 0x8000 {
            lang_tag_buckets.push((key, bucket));
            continue;
        }
        let has_usable = bucket.usable_text.is_some() || bucket.has_usable_opaque;
        if has_usable && !bucket.has_corrupt && !bucket.has_unusable {
            surviving_keys.insert(key, bucket.is_unicode);
        } else if has_usable {
            if let Some(text) = bucket.usable_text {
                if can_override_text(platform_id, &text) {
                    overrides.insert(key, Some(text));
                    surviving_keys.insert(key, bucket.is_unicode);
                } else if bucket.has_corrupt {
                    overrides.insert(key, None);
                } else {
                    surviving_keys.insert(key, bucket.is_unicode);
                }
            } else if bucket.has_corrupt {
                overrides.insert(key, None);
            } else {
                surviving_keys.insert(key, bucket.is_unicode);
            }
        } else if bucket.has_corrupt {
            overrides.insert(key, None);
        } else if bucket.has_unusable {
            unusable_only_by_id.entry(name_id).or_default().push(key);
        }
    }

    for (key, bucket) in lang_tag_buckets {
        let (name_id, _, _, language_id) = key;
        overrides.insert(key, None);
        let Some(text) = bucket.usable_text else {
            continue;
        };
        if !can_override_text(3, &text) {
            continue;
        }
        let Some(lcid) = resolve_format1_lang_tag(&name_table, language_id)
            .and_then(|t| bcp47_to_windows_lcid(&t))
        else {
            continue;
        };
        let has_existing_windows_locale =
            surviving_keys
                .iter()
                .any(|(&(id, plat, _, lang), &is_unicode)| {
                    id == name_id && plat == 3 && lang == lcid && is_unicode
                });
        if !has_existing_windows_locale {
            let norm_key = (name_id, 3, 1, lcid);
            overrides.insert(norm_key, Some(text));
            surviving_keys.insert(norm_key, true);
        }
    }

    let (languages, flags) = apply_language_fallbacks(
        &preferred,
        &surviving_keys,
        unusable_only_by_id,
        &mut overrides,
    );

    NameSelection {
        languages,
        flags,
        overrides,
        input_usable_name_ids,
        input_decodable_name_ids,
    }
}

fn collect_feature_name_ids(feature: &Feature<'_>, out: &mut IntSet<NameId>) {
    let Some(Ok(feature_params)) = feature.feature_params() else {
        return;
    };
    match feature_params {
        FeatureParams::StylisticSet(table) => {
            out.insert(table.ui_name_id());
        }
        FeatureParams::Size(table) => {
            out.insert(NameId::new(table.name_entry()));
        }
        FeatureParams::CharacterVariant(table) => {
            for name_id in [
                table.feat_ui_label_name_id(),
                table.feat_ui_tooltip_text_name_id(),
                table.sample_text_name_id(),
            ] {
                if name_id != NameId::COPYRIGHT_NOTICE {
                    out.insert(name_id);
                }
            }
            let first = table.first_param_ui_label_name_id();
            let count = table.num_named_parameters();
            if first == NameId::COPYRIGHT_NOTICE || count == 0 || count >= 0x7FFF {
                return;
            }
            let last = (u32::from(first.to_u16()) + u32::from(count) - 1).min(u32::from(u16::MAX));
            if let Ok(last_u16) = u16::try_from(last) {
                out.insert_range(first..=NameId::new(last_u16));
            }
        }
    }
}

fn collect_layout_table_name_ids(
    feature_records: &[FeatureRecord],
    feature_list_data: FontData<'_>,
    feature_variations: Option<std::result::Result<FeatureVariations<'_>, ReadError>>,
    layout_features: &IntSet<Tag>,
    out: &mut IntSet<NameId>,
) {
    for record in feature_records {
        if !layout_features.contains(record.feature_tag()) {
            continue;
        }
        if let Ok(feature) = record.feature(feature_list_data) {
            collect_feature_name_ids(&feature, out);
        }
    }

    let Some(Ok(variations)) = feature_variations else {
        return;
    };
    let variations_data = variations.offset_data();
    for subs in variations
        .feature_variation_records()
        .iter()
        .filter_map(|rec| rec.feature_table_substitution(variations_data)?.ok())
    {
        for sub in subs.substitutions() {
            if sub.alternate_feature_offset().is_null() {
                continue;
            }
            let Some(feature_record) = feature_records.get(usize::from(sub.feature_index())) else {
                continue;
            };
            if !layout_features.contains(feature_record.feature_tag()) {
                continue;
            }
            if let Ok(alternate) =
                sub.alternate_feature_with_tag(subs.offset_data(), feature_record.feature_tag())
            {
                collect_feature_name_ids(&alternate, out);
            }
        }
    }
}

fn collect_retained_name_ids(
    font: &FontRef<'_>,
    standard_name_ids: &IntSet<NameId>,
    drop_tables: &IntSet<Tag>,
    layout_features: &IntSet<Tag>,
) -> IntSet<NameId> {
    let mut out = standard_name_ids.clone();

    if !drop_tables.contains(Tag::new(b"STAT")) {
        if let Ok(stat) = font.stat() {
            if let Ok(axis_records) = stat.design_axes() {
                out.extend_unsorted(
                    axis_records
                        .iter()
                        .map(read_fonts::tables::stat::AxisRecord::axis_name_id),
                );
            }
            if let Some(Ok(axis_values)) = stat.offset_to_axis_values() {
                out.extend_unsorted(
                    axis_values
                        .axis_values()
                        .iter()
                        .filter_map(|val| val.ok().map(|axis_value| axis_value.value_name_id())),
                );
            }
            if let Some(name_id) = stat.elided_fallback_name_id() {
                out.insert(name_id);
            }
        }
    }

    if !drop_tables.contains(Tag::new(b"fvar")) {
        if let Ok(fvar) = font.fvar() {
            if let Ok(axis_instance_array) = fvar.axis_instance_arrays() {
                out.extend_unsorted(
                    axis_instance_array
                        .axes()
                        .iter()
                        .map(read_fonts::tables::fvar::VariationAxisRecord::axis_name_id),
                );
                for instance in axis_instance_array.instances().iter().flatten() {
                    out.insert(instance.subfamily_name_id);
                    if let Some(name_id) = instance.post_script_name_id {
                        out.insert(name_id);
                    }
                }
            }
        }
    }

    if !drop_tables.contains(Tag::new(b"CPAL")) {
        if let Ok(cpal) = font.cpal() {
            if cpal.version() != 0 {
                if let Some(Ok(palette_labels)) = cpal.palette_labels_array() {
                    for label in palette_labels {
                        let id = label.get();
                        if id.to_u16() != 0xFFFF {
                            out.insert(id);
                        }
                    }
                }
                if let Some(Ok(entry_labels)) = cpal.palette_entry_labels_array() {
                    for label in entry_labels {
                        let id = label.get();
                        if id.to_u16() != 0xFFFF {
                            out.insert(id);
                        }
                    }
                }
            }
        }
    }

    if !drop_tables.contains(Tag::new(b"GSUB")) {
        if let Ok(gsub) = font.gsub() {
            if let Ok(feature_list) = gsub.feature_list() {
                collect_layout_table_name_ids(
                    feature_list.feature_records(),
                    feature_list.offset_data(),
                    gsub.feature_variations(),
                    layout_features,
                    &mut out,
                );
            }
        }
    }

    if !drop_tables.contains(Tag::new(b"GPOS")) {
        if let Ok(gpos) = font.gpos() {
            if let Ok(feature_list) = gpos.feature_list() {
                collect_layout_table_name_ids(
                    feature_list.feature_records(),
                    feature_list.offset_data(),
                    gpos.feature_variations(),
                    layout_features,
                    &mut out,
                );
            }
        }
    }

    out
}

fn verify_subset_names(
    input_font: &FontRef<'_>,
    out_font: &FontRef<'_>,
    standard_name_ids: &IntSet<NameId>,
    name_selection: &NameSelection,
) -> Result<()> {
    if input_font.table_data(Tag::new(b"name")).is_none() {
        return Ok(());
    }
    let out_name = out_font.name().map_err(|err| {
        GlyfoError::SubsetFailed(format!("emitted subset is missing `name` table ({err})"))
    })?;
    if out_name
        .offset_data()
        .as_bytes()
        .get(out_name.name_record_byte_range())
        .is_none()
    {
        return Err(GlyfoError::SubsetFailed(
            "emitted subset `name` record directory is truncated".to_owned(),
        ));
    }
    if out_name.version() == 0
        && out_name
            .name_record()
            .iter()
            .any(|rec| rec.language_id() >= 0x8000)
    {
        return Err(GlyfoError::SubsetFailed(
            "emitted format 0 `name` table contains unresolved language tag ID (>= 0x8000)"
                .to_owned(),
        ));
    }

    let out_str_data = out_name.string_data();
    let mut out_usable_name_ids = IntSet::<NameId>::empty();
    let mut out_decodable_name_ids = IntSet::<NameId>::empty();
    for rec in out_name.name_record() {
        if record_usable_text(rec, out_str_data).is_some() {
            out_usable_name_ids.insert(rec.name_id());
            out_decodable_name_ids.insert(rec.name_id());
        } else if is_usable_name_record(rec, out_str_data) {
            out_usable_name_ids.insert(rec.name_id());
        }
    }
    let out_required_name_ids = collect_retained_name_ids(
        out_font,
        standard_name_ids,
        &IntSet::empty(),
        &IntSet::all(),
    );
    for name_id in out_required_name_ids.iter() {
        if name_selection.input_usable_name_ids.contains(name_id)
            && !out_usable_name_ids.contains(name_id)
        {
            return Err(GlyfoError::SubsetFailed(format!(
                "emitted subset dropped required `name` ID {}",
                name_id.to_u16()
            )));
        }
        if name_selection.input_decodable_name_ids.contains(name_id)
            && !out_decodable_name_ids.contains(name_id)
        {
            return Err(GlyfoError::SubsetFailed(format!(
                "emitted subset dropped readable `name` ID {}",
                name_id.to_u16()
            )));
        }
    }

    if let (Ok(in_meta), Ok(out_meta)) = (extract_metadata(input_font), extract_metadata(out_font))
    {
        if in_meta.names.family_ko.is_some() && out_meta.names.family_ko != in_meta.names.family_ko
        {
            return Err(GlyfoError::SubsetFailed(
                "emitted subset altered or dropped Korean family name".to_owned(),
            ));
        }
    }

    Ok(())
}

fn verify_subset_output(
    input_font: &FontRef<'_>,
    subset_bytes: &[u8],
    nominal_matched: &IntSet<u32>,
    accepted_selectors: &[u32],
    standard_name_ids: &IntSet<NameId>,
    name_selection: &NameSelection,
) -> Result<()> {
    let out_font = FontRef::new(subset_bytes).map_err(|err| {
        GlyfoError::SubsetFailed(format!("emitted subset failed to parse: {err}"))
    })?;
    let (out_num_glyphs, _) = validate_required_tables(&out_font).map_err(|err| {
        GlyfoError::SubsetFailed(format!("emitted subset failed validation: {err}"))
    })?;
    let out_cmap = out_font.cmap().map_err(|err| {
        GlyfoError::SubsetFailed(format!(
            "emitted subset is missing required `cmap` table ({err})"
        ))
    })?;
    if out_cmap.best_subtable().is_none() {
        return Err(GlyfoError::SubsetFailed(
            "emitted subset `cmap` has no supported nominal mapping subtable".to_owned(),
        ));
    }

    let out_charmap = out_font.charmap();
    if !out_charmap.has_map() {
        return Err(GlyfoError::SubsetFailed(
            "emitted subset `cmap` has no supported nominal mapping subtable".to_owned(),
        ));
    }

    let mut dropped_count = 0_usize;
    let mut first_dropped = None;
    for cp in nominal_matched.iter() {
        if out_charmap
            .map(cp)
            .is_none_or(|gid| gid == GlyphId::NOTDEF || gid.to_u32() >= out_num_glyphs)
        {
            dropped_count += 1;
            if first_dropped.is_none() {
                first_dropped = Some(cp);
            }
        }
    }
    if let Some(first_cp) = first_dropped {
        return Err(GlyfoError::SubsetFailed(format!(
            "emitted subset dropped {dropped_count} matched codepoint(s) from `cmap` (first: U+{first_cp:04X})"
        )));
    }

    for &selector in accepted_selectors {
        let retained =
            nominal_matched
                .iter()
                .any(|base| match out_charmap.map_variant(base, selector) {
                    Some(MapVariant::UseDefault) => true,
                    Some(MapVariant::Variant(gid)) => {
                        gid != GlyphId::NOTDEF && gid.to_u32() < out_num_glyphs
                    }
                    None => false,
                });
        if !retained {
            return Err(GlyfoError::SubsetFailed(format!(
                "emitted subset dropped variation selector U+{selector:04X}"
            )));
        }
    }

    verify_subset_names(input_font, &out_font, standard_name_ids, name_selection)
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
        .map_err(|err| GlyfoError::MissingTable {
            table: "maxp",
            message: err.to_string(),
        })?;

    let input_gids = IntSet::<GlyphId>::empty();
    let drop_tables: IntSet<Tag> = DEFAULT_DROP_TABLES.iter().copied().collect();
    let layout_scripts = IntSet::<Tag>::all();
    let standard_name_ids: IntSet<NameId> = STANDARD_NAME_IDS
        .iter()
        .copied()
        .map(NameId::from)
        .collect();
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
    for ((name_id, platform_id, encoding_id, language_id), replacement) in &name_selection.overrides
    {
        plan.override_name_table(
            *name_id,
            *platform_id,
            *encoding_id,
            *language_id,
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
