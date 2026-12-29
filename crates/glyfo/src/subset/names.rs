//! OpenType `name` table retention, fallback language selection, and Format 1 normalization.

use std::collections::BTreeMap;

use read_fonts::{
    FontData, FontRef, ReadError, TableProvider,
    collections::IntSet,
    tables::{
        layout::{Feature, FeatureParams, FeatureRecord, FeatureVariations},
        name::{Name, NameRecord},
    },
    types::{NameId, Tag},
};
use skera::SubsetFlags;

use crate::metadata::{
    LANG_EN_US, LANG_KO_KR, LANG_NEUTRAL, PLATFORM_MACINTOSH, PLATFORM_WINDOWS, is_usable_name_text,
};

pub(super) const LANG_TAG_BASE: u16 = 0x8000;

pub(super) const STANDARD_NAME_IDS: &[NameId] = &[
    NameId::COPYRIGHT_NOTICE,
    NameId::FAMILY_NAME,
    NameId::SUBFAMILY_NAME,
    NameId::UNIQUE_ID,
    NameId::FULL_NAME,
    NameId::VERSION_STRING,
    NameId::POSTSCRIPT_NAME,
    NameId::TYPOGRAPHIC_FAMILY_NAME,
    NameId::TYPOGRAPHIC_SUBFAMILY_NAME,
    NameId::VARIATIONS_POSTSCRIPT_NAME_PREFIX,
];

// Include 0x0000 (Unicode platform language-neutral) alongside EN-US and Korean.
const DEFAULT_NAME_LANGUAGES: &[u16] = &[LANG_NEUTRAL, LANG_EN_US, LANG_KO_KR];

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct NameRecordKey {
    pub(super) name: NameId,
    pub(super) platform: u16,
    pub(super) encoding: u16,
    pub(super) language: u16,
}

impl NameRecordKey {
    fn from_record(record: &NameRecord) -> Self {
        Self {
            name: record.name_id(),
            platform: record.platform_id(),
            encoding: record.encoding_id(),
            language: record.language_id(),
        }
    }

    const fn windows_unicode(name: NameId, language: u16) -> Self {
        Self {
            name,
            platform: PLATFORM_WINDOWS,
            encoding: 1,
            language,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum NameEncoding {
    #[default]
    Legacy,
    Unicode,
}

#[derive(Debug, Default)]
enum UsableContent {
    #[default]
    None,
    Opaque,
    Text(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum BucketQuality {
    #[default]
    Clean,
    HasUnusable,
    HasCorrupt,
}

impl BucketQuality {
    const fn mark_unusable(&mut self) {
        if matches!(self, Self::Clean) {
            *self = Self::HasUnusable;
        }
    }

    const fn mark_corrupt(&mut self) {
        *self = Self::HasCorrupt;
    }
}

#[derive(Default)]
struct KeyBucket {
    usable: UsableContent,
    quality: BucketQuality,
    encoding: NameEncoding,
}

pub(super) enum NameRecordClass {
    Corrupt,
    Unusable,
    Text(String),
    Opaque,
}

#[derive(Default)]
struct NameIdCoverage {
    has_preferred_unicode: bool,
    other_unicode_langs: Vec<u16>,
    legacy_langs: Vec<u16>,
}

pub(super) struct NameSelection {
    pub(super) languages: IntSet<u16>,
    pub(super) flags: SubsetFlags,
    pub(super) overrides: BTreeMap<NameRecordKey, Option<String>>,
    pub(super) input_usable_name_ids: IntSet<NameId>,
    pub(super) input_decodable_name_ids: IntSet<NameId>,
}

struct CollectedNameBuckets {
    buckets: BTreeMap<NameRecordKey, KeyBucket>,
    usable_ids: IntSet<NameId>,
    decodable_ids: IntSet<NameId>,
}

/// Decodes and classifies a single `NameRecord` in one pass.
pub(super) fn classify_name_record(record: &NameRecord, str_data: FontData<'_>) -> NameRecordClass {
    if record.length() == 0 {
        return NameRecordClass::Unusable;
    }
    let Ok(decoded) = record.string(str_data) else {
        return NameRecordClass::Corrupt;
    };
    if record.is_unicode()
        || (record.platform_id() == PLATFORM_MACINTOSH && record.encoding_id() == 0)
    {
        let text = decoded.to_string();
        if is_usable_name_text(&text) {
            NameRecordClass::Text(text)
        } else {
            NameRecordClass::Unusable
        }
    } else {
        NameRecordClass::Opaque
    }
}

fn can_override_text(platform_id: u16, text: &str) -> bool {
    if platform_id == PLATFORM_MACINTOSH {
        text.is_ascii() && u16::try_from(text.len()).is_ok()
    } else {
        text.encode_utf16()
            .count()
            .checked_mul(2)
            .is_some_and(|n| u16::try_from(n).is_ok())
    }
}

fn resolve_format1_lang_tag(name_table: &Name<'_>, language_id: u16) -> Option<String> {
    let idx = usize::from(language_id.checked_sub(LANG_TAG_BASE)?);
    let record = name_table.lang_tag_record()?.get(idx)?;
    let decoded = record.lang_tag(name_table.string_data()).ok()?;
    let tag = decoded.to_string();
    (!tag.is_empty()).then_some(tag)
}

fn bcp47_to_windows_lcid(tag: &str) -> Option<u16> {
    match tag.to_ascii_lowercase().as_str() {
        "en" | "en-us" => Some(LANG_EN_US),
        "en-gb" => Some(0x0809),
        "ko" | "ko-kr" => Some(LANG_KO_KR),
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
        let key = NameRecordKey::from_record(record);
        let bucket = buckets.entry(key).or_default();
        if record.is_unicode() {
            bucket.encoding = NameEncoding::Unicode;
        }

        match classify_name_record(record, str_data) {
            NameRecordClass::Corrupt => bucket.quality.mark_corrupt(),
            NameRecordClass::Unusable => bucket.quality.mark_unusable(),
            NameRecordClass::Text(text) => {
                if !matches!(bucket.usable, UsableContent::Text(_)) {
                    bucket.usable = UsableContent::Text(text);
                }
                usable_ids.insert(name_id);
                decodable_ids.insert(name_id);
            }
            NameRecordClass::Opaque => {
                if matches!(bucket.usable, UsableContent::None) {
                    bucket.usable = UsableContent::Opaque;
                }
                usable_ids.insert(name_id);
            }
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
    surviving_keys: &BTreeMap<NameRecordKey, NameEncoding>,
    unusable_only_by_id: BTreeMap<NameId, Vec<NameRecordKey>>,
    overrides: &mut BTreeMap<NameRecordKey, Option<String>>,
) -> (IntSet<u16>, SubsetFlags) {
    let mut languages = preferred.clone();
    let mut flags = SubsetFlags::SUBSET_FLAGS_DEFAULT;
    let mut coverage: BTreeMap<NameId, NameIdCoverage> = BTreeMap::new();

    for (&key, &encoding) in surviving_keys {
        let entry = coverage.entry(key.name).or_default();
        match encoding {
            NameEncoding::Unicode => {
                if preferred.contains(key.language) {
                    entry.has_preferred_unicode = true;
                } else {
                    entry.other_unicode_langs.push(key.language);
                }
            }
            NameEncoding::Legacy => {
                entry.legacy_langs.push(key.language);
            }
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

pub(super) fn resolve_name_selection(
    font: &FontRef<'_>,
    name_ids: &IntSet<NameId>,
) -> NameSelection {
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
    let mut surviving_keys: BTreeMap<NameRecordKey, NameEncoding> = BTreeMap::new();
    let mut unusable_only_by_id: BTreeMap<NameId, Vec<NameRecordKey>> = BTreeMap::new();
    let mut lang_tag_buckets: Vec<(NameRecordKey, KeyBucket)> = Vec::new();

    for (key, bucket) in buckets {
        if key.language >= LANG_TAG_BASE {
            lang_tag_buckets.push((key, bucket));
            continue;
        }

        match (bucket.usable, bucket.quality) {
            (UsableContent::Text(text), BucketQuality::HasUnusable | BucketQuality::HasCorrupt)
                if can_override_text(key.platform, &text) =>
            {
                overrides.insert(key, Some(text));
                surviving_keys.insert(key, bucket.encoding);
            }
            (
                UsableContent::Text(_) | UsableContent::Opaque,
                BucketQuality::Clean | BucketQuality::HasUnusable,
            ) => {
                surviving_keys.insert(key, bucket.encoding);
            }
            (
                UsableContent::Text(_) | UsableContent::Opaque | UsableContent::None,
                BucketQuality::HasCorrupt,
            ) => {
                overrides.insert(key, None);
            }
            (UsableContent::None, BucketQuality::HasUnusable) => {
                unusable_only_by_id.entry(key.name).or_default().push(key);
            }
            (UsableContent::None, BucketQuality::Clean) => {}
        }
    }

    for (key, bucket) in lang_tag_buckets {
        overrides.insert(key, None);
        let UsableContent::Text(text) = bucket.usable else {
            continue;
        };
        if !can_override_text(PLATFORM_WINDOWS, &text) {
            continue;
        }
        let Some(lcid) = resolve_format1_lang_tag(&name_table, key.language)
            .and_then(|tag| bcp47_to_windows_lcid(&tag))
        else {
            continue;
        };
        let has_existing_windows_locale = surviving_keys.iter().any(|(&existing, &encoding)| {
            existing.name == key.name
                && existing.platform == PLATFORM_WINDOWS
                && existing.language == lcid
                && encoding == NameEncoding::Unicode
        });
        if !has_existing_windows_locale {
            let norm_key = NameRecordKey::windows_unicode(key.name, lcid);
            overrides.insert(norm_key, Some(text));
            surviving_keys.insert(norm_key, NameEncoding::Unicode);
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

pub(super) fn collect_retained_name_ids(
    font: &FontRef<'_>,
    standard_name_ids: &IntSet<NameId>,
    drop_tables: &IntSet<Tag>,
    layout_features: &IntSet<Tag>,
) -> IntSet<NameId> {
    let mut out = standard_name_ids.clone();

    if !drop_tables.contains(Tag::new(b"STAT"))
        && let Ok(stat) = font.stat()
    {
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

    if !drop_tables.contains(Tag::new(b"fvar"))
        && let Ok(fvar) = font.fvar()
        && let Ok(axis_instance_array) = fvar.axis_instance_arrays()
    {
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

    if !drop_tables.contains(Tag::new(b"CPAL"))
        && let Ok(cpal) = font.cpal()
        && cpal.version() != 0
    {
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

    if !drop_tables.contains(Tag::new(b"GSUB"))
        && let Ok(gsub) = font.gsub()
        && let Ok(feature_list) = gsub.feature_list()
    {
        collect_layout_table_name_ids(
            feature_list.feature_records(),
            feature_list.offset_data(),
            gsub.feature_variations(),
            layout_features,
            &mut out,
        );
    }

    if !drop_tables.contains(Tag::new(b"GPOS"))
        && let Ok(gpos) = font.gpos()
        && let Ok(feature_list) = gpos.feature_list()
    {
        collect_layout_table_name_ids(
            feature_list.feature_records(),
            feature_list.offset_data(),
            gpos.feature_variations(),
            layout_features,
            &mut out,
        );
    }

    out
}
