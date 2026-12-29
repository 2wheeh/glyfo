//! Post-subset verification ensuring `cmap`, UVS, and `name` coverage survived serialization.

use read_fonts::{
    FontRef, TableProvider,
    collections::IntSet,
    types::{GlyphId, NameId, Tag},
};
use skrifa::MetadataProvider;

use crate::{
    cmap::is_valid_variation_mapping,
    error::{GlyfoError, Result},
    metadata::extract_metadata,
    session::validate_required_tables,
};

use super::names::{
    LANG_TAG_BASE, NameRecordClass, NameSelection, classify_name_record, collect_retained_name_ids,
};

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
            .any(|rec| rec.language_id() >= LANG_TAG_BASE)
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
        match classify_name_record(rec, out_str_data) {
            NameRecordClass::Text(_) => {
                out_usable_name_ids.insert(rec.name_id());
                out_decodable_name_ids.insert(rec.name_id());
            }
            NameRecordClass::Opaque => {
                out_usable_name_ids.insert(rec.name_id());
            }
            NameRecordClass::Corrupt | NameRecordClass::Unusable => {}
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
        && in_meta.names.family_ko.is_some()
        && out_meta.names.family_ko != in_meta.names.family_ko
    {
        return Err(GlyfoError::SubsetFailed(
            "emitted subset altered or dropped Korean family name".to_owned(),
        ));
    }

    Ok(())
}

pub(super) fn verify_subset_output(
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
        let retained = nominal_matched.iter().any(|base| {
            is_valid_variation_mapping(out_charmap.map_variant(base, selector), out_num_glyphs)
        });
        if !retained {
            return Err(GlyfoError::SubsetFailed(format!(
                "emitted subset dropped variation selector U+{selector:04X}"
            )));
        }
    }

    verify_subset_names(input_font, &out_font, standard_name_ids, name_selection)
}
