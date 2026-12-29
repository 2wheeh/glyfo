//! Mapped Unicode codepoint and variation selector extraction from `cmap` tables.

use std::collections::BTreeSet;

use read_fonts::{
    FontRef, ReadError, TableProvider,
    collections::IntSet,
    tables::cmap::{Cmap, CmapSubtable, DefaultUvs, MapVariant},
    types::{GlyphId, Tag},
};
use skrifa::MetadataProvider;

use crate::error::{GlyfoError, Result};

const UNICODE_MAX: u32 = 0x0010_FFFF;
const DMAP_TAG: Tag = Tag::new(b"DMAP");

/// Nominal `cmap` mappings and supported Unicode variation selector codepoints.
#[derive(Debug)]
pub(crate) struct CmapCoverage {
    pub(crate) mapped: IntSet<u32>,
    pub(crate) variation_selectors: IntSet<u32>,
}

/// Returns `true` when `cp` is a standard Unicode Variation Selector
/// (Mongolian Free Variation Selectors, BMP VS1–VS16, or Ideographic VS17–VS256).
pub(crate) const fn is_variation_selector(cp: u32) -> bool {
    matches!(cp, 0x180B..=0x180D | 0x180F | 0xFE00..=0xFE0F | 0xE0100..=0xE01EF)
}

/// Checks whether a UVS variation mapping resolves to the default glyph or a valid in-range glyph.
pub(crate) const fn is_valid_variation_mapping(
    variant: Option<MapVariant>,
    font_num_glyphs: u32,
) -> bool {
    match variant {
        Some(MapVariant::UseDefault) => true,
        Some(MapVariant::Variant(gid)) => {
            gid.to_u32() != GlyphId::NOTDEF.to_u32() && gid.to_u32() < font_num_glyphs
        }
        None => false,
    }
}

fn cmap_err(table: &'static str, message: impl Into<String>) -> GlyfoError {
    GlyfoError::InvalidTable {
        table,
        message: message.into(),
    }
}

fn validate_declared_len(
    table_name: &'static str,
    format: u16,
    declared_len: usize,
    required_len: usize,
    actual_len: usize,
) -> Result<()> {
    if declared_len < required_len || declared_len > actual_len {
        return Err(cmap_err(
            table_name,
            format!(
                "format {format} subtable length {declared_len} invalid (required >= {required_len}, available {actual_len})"
            ),
        ));
    }
    Ok(())
}

fn checked_header_plus_entries(
    table_name: &'static str,
    format: u16,
    header_len: usize,
    entry_count: usize,
    entry_size: usize,
) -> Result<usize> {
    entry_count
        .checked_mul(entry_size)
        .and_then(|bytes| header_len.checked_add(bytes))
        .ok_or_else(|| {
            cmap_err(
                table_name,
                format!("format {format} subtable entry count overflows length"),
            )
        })
}

struct NonDefaultUvsBounds {
    declared_maps: u32,
    actual_maps: usize,
}

struct UvsRecordBounds<'a> {
    default_offset: u32,
    default_subtable: Option<std::result::Result<DefaultUvs<'a>, ReadError>>,
    non_default_offset: u32,
    non_default_subtable: Option<std::result::Result<NonDefaultUvsBounds, ReadError>>,
}

fn validate_uvs_subtables(
    table_name: &'static str,
    format: u16,
    declared_len: usize,
    bounds: UvsRecordBounds<'_>,
) -> Result<()> {
    if let Some(res) = bounds.default_subtable {
        let def = res.map_err(|err| {
            cmap_err(
                table_name,
                format!("format {format} default UVS table invalid: {err}"),
            )
        })?;
        let offset = usize::try_from(bounds.default_offset)
            .map_err(|_| cmap_err(table_name, "default UVS offset overflow"))?;
        let num_ranges = usize::try_from(def.num_unicode_value_ranges())
            .map_err(|_| cmap_err(table_name, "default UVS range count overflow"))?;
        let sub_len = checked_header_plus_entries(table_name, format, 4, num_ranges, 4)?;
        let end = offset
            .checked_add(sub_len)
            .ok_or_else(|| cmap_err(table_name, "default UVS bounds overflow"))?;
        if end > declared_len || def.ranges().len() != num_ranges {
            return Err(cmap_err(
                table_name,
                format!("format {format} default UVS table truncated or out of bounds"),
            ));
        }
    }

    if let Some(res) = bounds.non_default_subtable {
        let non_def = res.map_err(|err| {
            cmap_err(
                table_name,
                format!("format {format} non-default UVS table invalid: {err}"),
            )
        })?;
        let declared_maps = usize::try_from(non_def.declared_maps).map_err(|_| {
            cmap_err(
                table_name,
                format!("format {format} non-default UVS mapping count overflow"),
            )
        })?;
        let entry_size = if format == 15 { 6 } else { 5 };
        let offset = usize::try_from(bounds.non_default_offset)
            .map_err(|_| cmap_err(table_name, "non-default UVS offset overflow"))?;
        let sub_len =
            checked_header_plus_entries(table_name, format, 4, declared_maps, entry_size)?;
        let end = offset
            .checked_add(sub_len)
            .ok_or_else(|| cmap_err(table_name, "non-default UVS bounds overflow"))?;
        if end > declared_len || non_def.actual_maps != declared_maps {
            return Err(cmap_err(
                table_name,
                format!("format {format} non-default UVS table truncated or out of bounds"),
            ));
        }
    }

    Ok(())
}

struct Format4Context<'a> {
    table_name: &'static str,
    seg_count: usize,
    start_codes: &'a [read_fonts::types::BigEndian<u16>],
    end_codes: &'a [read_fonts::types::BigEndian<u16>],
    id_deltas: &'a [read_fonts::types::BigEndian<i16>],
    id_range_offsets: &'a [read_fonts::types::BigEndian<u16>],
    glyph_ids: &'a [read_fonts::types::BigEndian<u16>],
    font_num_glyphs: u32,
}

fn validate_format4_segment(ctx: &Format4Context<'_>, seg_index: usize) -> Result<()> {
    let table_name = ctx.table_name;
    let start = ctx.start_codes[seg_index].get();
    let end = ctx.end_codes[seg_index].get();
    let delta_u16 = ctx.id_deltas[seg_index].get().cast_unsigned();
    let range_offset = usize::from(ctx.id_range_offsets[seg_index].get());
    let font_num_glyphs = ctx.font_num_glyphs;

    if start > end {
        return Err(cmap_err(
            table_name,
            format!("format 4 segment {seg_index} has start U+{start:04X} > end U+{end:04X}"),
        ));
    }
    if range_offset == 0 {
        for cp in start..=end {
            let gid = u32::from(cp.wrapping_add(delta_u16));
            if gid >= font_num_glyphs {
                return Err(cmap_err(
                    table_name,
                    format!(
                        "cmap format 4 maps U+{cp:04X} to out-of-range glyph ID {gid} (num_glyphs={font_num_glyphs})"
                    ),
                ));
            }
        }
        return Ok(());
    }
    if !range_offset.is_multiple_of(2) {
        return Err(cmap_err(
            table_name,
            format!(
                "format 4 segment {seg_index} idRangeOffset {range_offset} is not 2-byte aligned"
            ),
        ));
    }
    let Some(first_idx) = (range_offset / 2).checked_sub(ctx.seg_count - seg_index) else {
        return Err(cmap_err(
            table_name,
            format!(
                "format 4 segment {seg_index} idRangeOffset {range_offset} points before glyphIdArray"
            ),
        ));
    };
    let count = usize::from(end - start) + 1;
    let Some(end_idx) = first_idx.checked_add(count) else {
        return Err(cmap_err(
            table_name,
            format!("format 4 segment {seg_index} glyphIdArray range overflows"),
        ));
    };
    let Some(segment_gids) = ctx.glyph_ids.get(first_idx..end_idx) else {
        return Err(cmap_err(
            table_name,
            format!(
                "format 4 segment {seg_index} glyphIdArray range {first_idx}..{end_idx} exceeds declared length (entries={})",
                ctx.glyph_ids.len()
            ),
        ));
    };
    for (offset, raw_gid) in segment_gids.iter().enumerate() {
        let raw = raw_gid.get();
        if raw != 0 {
            let gid = u32::from(raw.wrapping_add(delta_u16));
            if gid >= font_num_glyphs {
                let cp = u32::from(start) + u32::try_from(offset).unwrap_or(0);
                return Err(cmap_err(
                    table_name,
                    format!(
                        "cmap format 4 maps U+{cp:04X} to out-of-range glyph ID {gid} (num_glyphs={font_num_glyphs})"
                    ),
                ));
            }
        }
    }
    Ok(())
}

fn validate_format4(
    table_name: &'static str,
    table: &read_fonts::tables::cmap::Cmap4<'_>,
    data_len: usize,
    font_num_glyphs: u32,
) -> Result<()> {
    let declared_len = usize::from(table.length());
    let seg_count_x2 = table.seg_count_x2();
    if seg_count_x2 < 2 || !seg_count_x2.is_multiple_of(2) {
        return Err(cmap_err(
            table_name,
            format!("format 4 segCountX2 {seg_count_x2} is invalid"),
        ));
    }
    let seg_count = usize::from(seg_count_x2 / 2);
    let array_start = table.id_range_offsets_byte_range().end;
    validate_declared_len(table_name, 4, declared_len, array_start, data_len)?;

    let array_bytes_len = declared_len - array_start;
    if !array_bytes_len.is_multiple_of(2) {
        return Err(cmap_err(
            table_name,
            format!("format 4 glyphIdArray byte length {array_bytes_len} is not 2-byte aligned"),
        ));
    }
    let declared_glyph_id_count = array_bytes_len / 2;

    let end_codes = table.end_code();
    let start_codes = table.start_code();
    let id_deltas = table.id_delta();
    let id_range_offsets = table.id_range_offsets();
    if end_codes.len() != seg_count
        || start_codes.len() != seg_count
        || id_deltas.len() != seg_count
        || id_range_offsets.len() != seg_count
    {
        return Err(cmap_err(
            table_name,
            "format 4 segment arrays are truncated",
        ));
    }

    let glyph_ids = table
        .glyph_id_array()
        .get(..declared_glyph_id_count)
        .ok_or_else(|| cmap_err(table_name, "format 4 glyphIdArray is truncated"))?;

    let ctx = Format4Context {
        table_name,
        seg_count,
        start_codes,
        end_codes,
        id_deltas,
        id_range_offsets,
        glyph_ids,
        font_num_glyphs,
    };
    for i in 0..seg_count {
        validate_format4_segment(&ctx, i)?;
    }

    Ok(())
}

fn validate_format12(
    table_name: &'static str,
    table: &read_fonts::tables::cmap::Cmap12<'_>,
    data_len: usize,
    font_num_glyphs: u32,
) -> Result<()> {
    let declared_len = usize::try_from(table.length())
        .map_err(|_| cmap_err(table_name, "format 12 length overflow"))?;
    let num_groups = usize::try_from(table.num_groups())
        .map_err(|_| cmap_err(table_name, "format 12 group count overflow"))?;
    let required = checked_header_plus_entries(table_name, 12, 16, num_groups, 12)?;
    validate_declared_len(table_name, 12, declared_len, required, data_len)?;
    let groups = table.groups();
    if groups.len() != num_groups {
        return Err(cmap_err(table_name, "format 12 groups array is truncated"));
    }
    for group in groups {
        let start = group.start_char_code();
        let end = group.end_char_code();
        if start > end {
            return Err(cmap_err(
                table_name,
                format!("format 12 group has start U+{start:04X} > end U+{end:04X}"),
            ));
        }
        let max_gid = u64::from(group.start_glyph_id()).saturating_add(u64::from(end - start));
        if max_gid >= u64::from(font_num_glyphs) {
            return Err(cmap_err(
                table_name,
                format!(
                    "cmap format 12 group U+{start:04X}..=U+{end:04X} reaches out-of-range glyph ID {max_gid} (num_glyphs={font_num_glyphs})"
                ),
            ));
        }
    }
    Ok(())
}

fn validate_format13(
    table_name: &'static str,
    table: &read_fonts::tables::cmap::Cmap13<'_>,
    data_len: usize,
    font_num_glyphs: u32,
) -> Result<()> {
    let declared_len = usize::try_from(table.length())
        .map_err(|_| cmap_err(table_name, "format 13 length overflow"))?;
    let num_groups = usize::try_from(table.num_groups())
        .map_err(|_| cmap_err(table_name, "format 13 group count overflow"))?;
    let required = checked_header_plus_entries(table_name, 13, 16, num_groups, 12)?;
    validate_declared_len(table_name, 13, declared_len, required, data_len)?;
    let groups = table.groups();
    if groups.len() != num_groups {
        return Err(cmap_err(table_name, "format 13 groups array is truncated"));
    }
    for group in groups {
        let start = group.start_char_code();
        let end = group.end_char_code();
        if start > end {
            return Err(cmap_err(
                table_name,
                format!("format 13 group has start U+{start:04X} > end U+{end:04X}"),
            ));
        }
        let gid = group.glyph_id();
        if gid >= font_num_glyphs {
            return Err(cmap_err(
                table_name,
                format!(
                    "cmap format 13 group U+{start:04X}..=U+{end:04X} maps to out-of-range glyph ID {gid} (num_glyphs={font_num_glyphs})"
                ),
            ));
        }
    }
    Ok(())
}

fn validate_uvs_format<'a, R>(
    table_name: &'static str,
    format: u16,
    declared_len_raw: u32,
    num_recs_raw: u32,
    data_len: usize,
    selectors: &'a [R],
    inspect: impl Fn(&'a R) -> UvsRecordBounds<'a>,
) -> Result<()> {
    let declared_len = usize::try_from(declared_len_raw)
        .map_err(|_| cmap_err(table_name, format!("format {format} length overflow")))?;
    let num_recs = usize::try_from(num_recs_raw)
        .map_err(|_| cmap_err(table_name, format!("format {format} record count overflow")))?;
    let required = checked_header_plus_entries(table_name, format, 10, num_recs, 11)?;
    validate_declared_len(table_name, format, declared_len, required, data_len)?;
    if selectors.len() != num_recs {
        return Err(cmap_err(
            table_name,
            format!("format {format} varSelector array is truncated"),
        ));
    }
    for sel in selectors {
        validate_uvs_subtables(table_name, format, declared_len, inspect(sel))?;
    }
    Ok(())
}

fn validate_format14(
    table_name: &'static str,
    table: &read_fonts::tables::cmap::Cmap14<'_>,
    data_len: usize,
) -> Result<()> {
    let offset_data = table.offset_data();
    validate_uvs_format(
        table_name,
        14,
        table.length(),
        table.num_var_selector_records(),
        data_len,
        table.var_selector(),
        |sel| UvsRecordBounds {
            default_offset: sel.default_uvs_offset().offset().to_u32(),
            default_subtable: sel.default_uvs(offset_data),
            non_default_offset: sel.non_default_uvs_offset().offset().to_u32(),
            non_default_subtable: sel.non_default_uvs(offset_data).map(|res| {
                res.map(|non_def| NonDefaultUvsBounds {
                    declared_maps: non_def.num_uvs_mappings(),
                    actual_maps: non_def.uvs_mapping().len(),
                })
            }),
        },
    )
}

fn validate_format15(
    table_name: &'static str,
    table: &read_fonts::tables::cmap::Cmap15<'_>,
    data_len: usize,
) -> Result<()> {
    let offset_data = table.offset_data();
    validate_uvs_format(
        table_name,
        15,
        table.length(),
        table.num_var_selector_records(),
        data_len,
        table.var_selector(),
        |sel| UvsRecordBounds {
            default_offset: sel.default_uvs_offset().offset().to_u32(),
            default_subtable: sel.default_uvs(offset_data),
            non_default_offset: sel.non_default_uvs_offset().offset().to_u32(),
            non_default_subtable: sel.non_default_uvs(offset_data).map(|res| {
                res.map(|non_def| NonDefaultUvsBounds {
                    declared_maps: non_def.num_uvs_mappings(),
                    actual_maps: non_def.uvs_mapping().len(),
                })
            }),
        },
    )
}

fn validate_subtable(
    subtable: &CmapSubtable<'_>,
    table_name: &'static str,
    font_num_glyphs: u32,
) -> Result<()> {
    let data_len = subtable.offset_data().as_bytes().len();
    match subtable {
        CmapSubtable::Format0(t) => {
            let declared_len = usize::from(t.length());
            validate_declared_len(table_name, 0, declared_len, 262, data_len)?;
            if t.glyph_id_array().len() != 256 {
                return Err(cmap_err(table_name, "format 0 glyphIdArray is truncated"));
            }
        }
        CmapSubtable::Format2(t) => {
            let declared_len = usize::from(t.length());
            validate_declared_len(
                table_name,
                2,
                declared_len,
                t.sub_header_keys_byte_range().end,
                data_len,
            )?;
        }
        CmapSubtable::Format4(t) => validate_format4(table_name, t, data_len, font_num_glyphs)?,
        CmapSubtable::Format6(t) => {
            let declared_len = usize::from(t.length());
            let entry_count = usize::from(t.entry_count());
            let required = checked_header_plus_entries(table_name, 6, 10, entry_count, 2)?;
            validate_declared_len(table_name, 6, declared_len, required, data_len)?;
            if t.glyph_id_array().len() != entry_count {
                return Err(cmap_err(table_name, "format 6 glyphIdArray is truncated"));
            }
        }
        CmapSubtable::Format8(t) => {
            let declared_len = usize::try_from(t.length())
                .map_err(|_| cmap_err(table_name, "format 8 length overflow"))?;
            let num_groups = usize::try_from(t.num_groups())
                .map_err(|_| cmap_err(table_name, "format 8 group count overflow"))?;
            let required = checked_header_plus_entries(table_name, 8, 8208, num_groups, 12)?;
            validate_declared_len(table_name, 8, declared_len, required, data_len)?;
            if t.groups().len() != num_groups {
                return Err(cmap_err(table_name, "format 8 groups array is truncated"));
            }
        }
        CmapSubtable::Format10(t) => {
            let declared_len = usize::try_from(t.length())
                .map_err(|_| cmap_err(table_name, "format 10 length overflow"))?;
            let num_chars = usize::try_from(t.num_chars())
                .map_err(|_| cmap_err(table_name, "format 10 numChars overflow"))?;
            let required = checked_header_plus_entries(table_name, 10, 20, num_chars, 2)?;
            validate_declared_len(table_name, 10, declared_len, required, data_len)?;
            if t.glyph_id_array().len() != num_chars {
                return Err(cmap_err(table_name, "format 10 glyphIdArray is truncated"));
            }
        }
        CmapSubtable::Format12(t) => validate_format12(table_name, t, data_len, font_num_glyphs)?,
        CmapSubtable::Format13(t) => validate_format13(table_name, t, data_len, font_num_glyphs)?,
        CmapSubtable::Format14(t) => validate_format14(table_name, t, data_len)?,
        CmapSubtable::Format15(t) => validate_format15(table_name, t, data_len)?,
    }
    Ok(())
}

fn validate_cmap_table(
    cmap: &Cmap<'_>,
    table_name: &'static str,
    font_num_glyphs: u32,
) -> Result<()> {
    let num_tables = usize::from(cmap.num_tables());
    if num_tables == 0
        || cmap
            .offset_data()
            .as_bytes()
            .get(cmap.encoding_records_byte_range())
            .is_none()
        || cmap.encoding_records().len() != num_tables
    {
        return Err(cmap_err(
            table_name,
            "cmap encoding record directory is empty or truncated",
        ));
    }

    let offset_data = cmap.offset_data();
    let mut seen_offsets = BTreeSet::new();
    for record in cmap.encoding_records() {
        if !seen_offsets.insert(record.subtable_offset().to_u32()) {
            continue;
        }
        match record.subtable(offset_data) {
            Err(ReadError::OutOfBounds) => {
                return Err(cmap_err(
                    table_name,
                    format!(
                        "cmap subtable ({:?}, {}) is truncated or out of bounds",
                        record.platform_id(),
                        record.encoding_id()
                    ),
                ));
            }
            Err(_) => {}
            Ok(subtable) => validate_subtable(&subtable, table_name, font_num_glyphs)?,
        }
    }

    Ok(())
}

/// Validates `cmap` (and `DMAP` when present) structure and glyph-ID bounds,
/// extracting nominal mappings and variation selectors.
pub(crate) fn validate_and_extract_cmap(
    font: &FontRef<'_>,
    font_num_glyphs: u32,
) -> Result<CmapCoverage> {
    let cmap = font
        .cmap()
        .map_err(|err| cmap_err("cmap", err.to_string()))?;
    validate_cmap_table(&cmap, "cmap", font_num_glyphs)?;

    let dmap_cmap = if font.table_data(DMAP_TAG).is_some() {
        let dmap = font
            .dmap()
            .map_err(|err| cmap_err("DMAP", err.to_string()))?;
        let as_cmap = dmap.as_cmap();
        validate_cmap_table(&as_cmap, "DMAP", font_num_glyphs)?;
        Some(as_cmap)
    } else {
        None
    };

    let charmap = font.charmap();
    if !charmap.has_map() {
        return Err(cmap_err(
            "cmap",
            "cmap does not contain a readable Unicode or symbol mapping subtable",
        ));
    }

    let mut mapped = IntSet::<u32>::empty();
    for (codepoint, glyph_id) in charmap.mappings() {
        let gid = glyph_id.to_u32();
        if gid >= font_num_glyphs {
            return Err(cmap_err(
                "cmap",
                format!(
                    "cmap maps U+{codepoint:04X} to out-of-range glyph ID {gid} (num_glyphs={font_num_glyphs})"
                ),
            ));
        }
        if codepoint <= UNICODE_MAX && !(0xD800..=0xDFFF).contains(&codepoint) && gid != 0 {
            mapped.insert(codepoint);
        }
    }

    let mut variation_selectors = IntSet::<u32>::empty();
    for table in [Some(cmap), dmap_cmap].into_iter().flatten() {
        let Some((_, subtable)) = table.uvs_subtable() else {
            continue;
        };
        variation_selectors.extend(
            subtable
                .var_selector()
                .iter()
                .map(|record| record.var_selector().to_u32())
                .filter(|&sel| is_variation_selector(sel)),
        );
    }

    Ok(CmapCoverage {
        mapped,
        variation_selectors,
    })
}

fn record_valid_variation(
    charmap: &skrifa::charmap::Charmap<'_>,
    font_num_glyphs: u32,
    coverage: &CmapCoverage,
    base: u32,
    selector: u32,
    pairs: &mut BTreeSet<(u32, u32)>,
) {
    if is_variation_selector(selector)
        && coverage.mapped.contains(base)
        && is_valid_variation_mapping(charmap.map_variant(base, selector), font_num_glyphs)
    {
        pairs.insert((base, selector));
    }
}

fn collect_default_uvs(
    charmap: &skrifa::charmap::Charmap<'_>,
    font_num_glyphs: u32,
    coverage: &CmapCoverage,
    selector: u32,
    default_uvs: Option<std::result::Result<DefaultUvs<'_>, ReadError>>,
    pairs: &mut BTreeSet<(u32, u32)>,
) {
    if !is_variation_selector(selector) {
        return;
    }
    let Some(Ok(table)) = default_uvs else {
        return;
    };
    for range in table.ranges() {
        let start = range.start_unicode_value().to_u32();
        let end = start.saturating_add(u32::from(range.additional_count()));
        for base in start..=end {
            record_valid_variation(charmap, font_num_glyphs, coverage, base, selector, pairs);
        }
    }
}

fn collect_uvs_entries<'a, R, I>(
    charmap: &skrifa::charmap::Charmap<'_>,
    font_num_glyphs: u32,
    coverage: &CmapCoverage,
    records: &'a [R],
    extract: impl Fn(
        &'a R,
    ) -> (
        u32,
        Option<std::result::Result<DefaultUvs<'a>, ReadError>>,
        Option<I>,
    ),
    pairs: &mut BTreeSet<(u32, u32)>,
) where
    I: IntoIterator<Item = u32>,
{
    for record in records {
        let (selector, default_uvs, non_default_bases) = extract(record);
        if !is_variation_selector(selector) {
            continue;
        }
        collect_default_uvs(
            charmap,
            font_num_glyphs,
            coverage,
            selector,
            default_uvs,
            pairs,
        );
        if let Some(bases) = non_default_bases {
            for base in bases {
                record_valid_variation(charmap, font_num_glyphs, coverage, base, selector, pairs);
            }
        }
    }
}

/// Extracts all valid `(base_codepoint, variation_selector)` pairs supported by `cmap`/`DMAP`
/// in ascending `(base, selector)` order.
pub(crate) fn extract_variation_mappings(
    font: &FontRef<'_>,
    font_num_glyphs: u32,
    coverage: &CmapCoverage,
) -> Result<Vec<(u32, u32)>> {
    if coverage.variation_selectors.is_empty() || coverage.mapped.is_empty() {
        return Ok(Vec::new());
    }

    let cmap = font
        .cmap()
        .map_err(|err| cmap_err("cmap", err.to_string()))?;
    let dmap_cmap = if font.table_data(DMAP_TAG).is_some() {
        let dmap = font
            .dmap()
            .map_err(|err| cmap_err("DMAP", err.to_string()))?;
        Some(dmap.as_cmap())
    } else {
        None
    };

    let charmap = font.charmap();
    let mut pairs = BTreeSet::new();

    for table in [Some(cmap), dmap_cmap].into_iter().flatten() {
        let table_data = table.offset_data();
        let mut seen_offsets = BTreeSet::new();
        for rec in table.encoding_records() {
            if !seen_offsets.insert(rec.subtable_offset().to_u32()) {
                continue;
            }
            let Ok(subtable) = rec.subtable(table_data) else {
                continue;
            };
            match subtable {
                CmapSubtable::Format14(uvs) => {
                    let offset_data = uvs.offset_data();
                    collect_uvs_entries(
                        &charmap,
                        font_num_glyphs,
                        coverage,
                        uvs.var_selector(),
                        |record| {
                            let non_default = record
                                .non_default_uvs(offset_data)
                                .and_then(std::result::Result::ok)
                                .map(|nd| {
                                    nd.uvs_mapping().iter().map(|m| m.unicode_value().to_u32())
                                });
                            (
                                record.var_selector().to_u32(),
                                record.default_uvs(offset_data),
                                non_default,
                            )
                        },
                        &mut pairs,
                    );
                }
                CmapSubtable::Format15(uvs) => {
                    let offset_data = uvs.offset_data();
                    collect_uvs_entries(
                        &charmap,
                        font_num_glyphs,
                        coverage,
                        uvs.var_selector(),
                        |record| {
                            let non_default = record
                                .non_default_uvs(offset_data)
                                .and_then(std::result::Result::ok)
                                .map(|nd| {
                                    nd.uvs_mapping().iter().map(|m| m.unicode_value().to_u32())
                                });
                            (
                                record.var_selector().to_u32(),
                                record.default_uvs(offset_data),
                                non_default,
                            )
                        },
                        &mut pairs,
                    );
                }
                _ => {}
            }
        }
    }

    Ok(pairs.into_iter().collect())
}
