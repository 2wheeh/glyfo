mod common;

use common::{
    SYNTHETIC_WOFF2, synthetic_ttf, synthetic_ttf_with_corrupt_preferred_name,
    synthetic_ttf_with_custom_names, synthetic_ttf_with_duplicate_corrupt_name_key_fvar,
    synthetic_ttf_with_duplicate_name_keys_fvar, synthetic_ttf_with_duplicate_uvs_subtables,
    synthetic_ttf_with_format1_and_opaque_mac_japanese,
    synthetic_ttf_with_format1_ko_and_windows_ucs4_ko, synthetic_ttf_with_format1_lang_tag_names,
    synthetic_ttf_with_format4_and_format13, synthetic_ttf_with_format4_before_glyph_array_offset,
    synthetic_ttf_with_format4_missing_glyph_array_entry,
    synthetic_ttf_with_format4_unaligned_offset, synthetic_ttf_with_format12_and_dmap_override,
    synthetic_ttf_with_format13_only, synthetic_ttf_with_format15_uvs,
    synthetic_ttf_with_fvar_and_custom_names, synthetic_ttf_with_gsub,
    synthetic_ttf_with_mac_roman_names, synthetic_ttf_with_mixed_case_format1_ko_id16,
    synthetic_ttf_with_oob_cmap_gid, synthetic_ttf_with_oob_format12_gid,
    synthetic_ttf_with_oob_uvs_gid, synthetic_ttf_with_stat_and_gsub_feature_params_names,
    synthetic_ttf_with_truncated_cmap, synthetic_ttf_with_truncated_format4_followed_by_format2,
    synthetic_ttf_with_truncated_format12_cmap, synthetic_ttf_with_truncated_format15_uvs,
    synthetic_ttf_with_truncated_maxp, synthetic_ttf_with_uvs, synthetic_ttf_with_v1_short_maxp,
    synthetic_ttf_with_windows_symbol_cmap, synthetic_ttf_without_table,
};
use glyfo::{FontSession, GlyfoError, InputFormat, OutlineFormat, SubsetOptions};
use read_fonts::{
    FontRef, TableProvider,
    tables::cmap::MapVariant,
    types::{GlyphId, NameId},
};

const ALL_CODEPOINTS: &[u32] = &[0x0041, 0x0042, 0xAC00, 0x1_F600];

fn gsub_feature_tags(font_bytes: &[u8]) -> Vec<String> {
    let font = FontRef::new(font_bytes).unwrap();
    let Ok(gsub) = font.gsub() else {
        return Vec::new();
    };
    let Ok(features) = gsub.feature_list() else {
        return Vec::new();
    };
    features
        .feature_records()
        .iter()
        .map(|rec| rec.feature_tag().to_string())
        .collect()
}

#[test]
fn reports_input_table_and_option_errors() {
    let ttf = synthetic_ttf();

    assert!(matches!(
        FontSession::new(&[0, 1, 2]),
        Err(GlyfoError::InputTooShort { len: 3 })
    ));
    assert!(matches!(
        FontSession::new(b"wOFFxxxx"),
        Err(GlyfoError::UnsupportedFormat { .. })
    ));
    assert!(matches!(
        FontSession::new(b"ttcf\x00\x01\x00\x00"),
        Err(GlyfoError::UnsupportedFormat { .. })
    ));
    assert!(matches!(
        FontSession::new(b"wOF2broken"),
        Err(GlyfoError::Woff2Decode(_))
    ));
    assert!(matches!(
        FontSession::new(b"not-a-font"),
        Err(GlyfoError::FontParse(_))
    ));

    // Malformed / missing required tables must fail cleanly instead of panicking inside `skera`.
    assert!(matches!(
        FontSession::new(&synthetic_ttf_with_truncated_maxp()),
        Err(GlyfoError::MissingTable { table: "maxp", .. })
    ));
    assert!(matches!(
        FontSession::new(&synthetic_ttf_with_v1_short_maxp()),
        Err(GlyfoError::MissingTable { table: "maxp", .. })
    ));
    assert!(matches!(
        FontSession::new(&synthetic_ttf_with_truncated_cmap()),
        Err(GlyfoError::MissingTable { table: "cmap", .. })
    ));
    assert!(matches!(
        FontSession::new(&synthetic_ttf_with_oob_cmap_gid()),
        Err(GlyfoError::MissingTable { table: "cmap", .. })
    ));
    assert!(matches!(
        FontSession::new(&synthetic_ttf_with_oob_format12_gid()),
        Err(GlyfoError::MissingTable { table: "cmap", .. })
    ));
    assert!(matches!(
        FontSession::new(&synthetic_ttf_with_truncated_format12_cmap()),
        Err(GlyfoError::MissingTable { table: "cmap", .. })
    ));
    for bad_fmt4 in [
        synthetic_ttf_with_format4_missing_glyph_array_entry(),
        synthetic_ttf_with_format4_before_glyph_array_offset(),
        synthetic_ttf_with_format4_unaligned_offset(),
        synthetic_ttf_with_truncated_format4_followed_by_format2(),
        synthetic_ttf_with_truncated_format15_uvs(),
    ] {
        assert!(matches!(
            FontSession::new(&bad_fmt4),
            Err(GlyfoError::MissingTable { table: "cmap", .. })
        ));
    }
    for tag in [*b"head", *b"maxp", *b"cmap"] {
        let missing = synthetic_ttf_without_table(tag);
        let expected = std::str::from_utf8(&tag).unwrap();
        assert!(matches!(
            FontSession::new(&missing),
            Err(GlyfoError::MissingTable { table, .. }) if table == expected
        ));
    }

    let session = FontSession::new(&ttf).unwrap();
    let mut bad_tag_opts = SubsetOptions::default();
    bad_tag_opts.extra_features = vec!["bad".to_owned()];
    assert!(matches!(
        session.subset(&[0x0041], &bad_tag_opts),
        Err(GlyfoError::InvalidFeatureTag(ref tag)) if tag == "bad"
    ));
    assert!(matches!(
        session.subset(&[], &bad_tag_opts),
        Err(GlyfoError::InvalidFeatureTag(ref tag)) if tag == "bad"
    ));

    let mut bad_all_features_opts = SubsetOptions::default();
    bad_all_features_opts.preserve_all_features = true;
    bad_all_features_opts.extra_features = vec!["bad".to_owned()];
    assert!(matches!(
        session.subset(&[0x0041], &bad_all_features_opts),
        Err(GlyfoError::InvalidFeatureTag(ref tag)) if tag == "bad"
    ));
}

#[test]
fn matches_metadata_cmap_advances_and_subset_between_ttf_and_woff2() {
    let ttf = synthetic_ttf();
    let ttf_session = FontSession::new(&ttf).unwrap();
    let woff2_session = FontSession::new(SYNTHETIC_WOFF2).unwrap();

    assert_eq!(ttf_session.input_format(), InputFormat::Sfnt);
    assert_eq!(woff2_session.input_format(), InputFormat::Woff2);

    let ttf_meta = ttf_session.metadata().unwrap();
    let woff2_meta = woff2_session.metadata().unwrap();
    assert_eq!(ttf_meta, woff2_meta);
    assert_eq!(ttf_meta.format, OutlineFormat::Glyf);
    assert_eq!(ttf_meta.glyph_count, 5);
    assert_eq!(ttf_meta.names.family.as_deref(), Some("Glyfo Test"));
    assert_eq!(ttf_meta.names.family_ko.as_deref(), Some("글리포 테스트"));
    assert_eq!(ttf_meta.names.subfamily.as_deref(), Some("Regular"));
    assert_eq!(
        ttf_meta.names.full_name.as_deref(),
        Some("Glyfo Test Regular")
    );
    assert_eq!(
        ttf_meta.names.postscript_name.as_deref(),
        Some("GlyfoTest-Regular")
    );
    assert_eq!(ttf_meta.metrics.units_per_em, 1000);
    assert_eq!(ttf_meta.metrics.weight_class, Some(400));
    assert_eq!(ttf_meta.metrics.width_class, Some(5));
    assert!(!ttf_meta.metrics.is_italic);
    assert!(ttf_meta.metrics.use_typo_metrics);
    assert_eq!(ttf_meta.axes, Vec::new());

    assert_eq!(ttf_session.mapped_codepoints(), ALL_CODEPOINTS);
    assert_eq!(woff2_session.mapped_codepoints(), ALL_CODEPOINTS);

    let probe = &[0x0041, 0x0042, 0xAC00, 0x1_F600, 0x005A];
    let ttf_adv = ttf_session.glyph_advances(probe).unwrap();
    let woff2_adv = woff2_session.glyph_advances(probe).unwrap();
    assert_eq!(ttf_adv, woff2_adv);
    assert_eq!(ttf_adv[0].advance_width, Some(650.0));
    assert_eq!(ttf_adv[1].advance_width, Some(620.0));
    assert_eq!(ttf_adv[2].advance_width, Some(920.0));
    assert_eq!(ttf_adv[3].advance_width, Some(1000.0));
    assert_eq!(ttf_adv[4].advance_width, None);

    let subset_chars = &[0x0041, 0xAC00, 0x1_F600];
    let opts = SubsetOptions::default();
    let from_ttf = ttf_session.subset(subset_chars, &opts).unwrap();
    let from_woff2 = woff2_session.subset(subset_chars, &opts).unwrap();

    assert_eq!(from_ttf.diagnostics.input_format, InputFormat::Sfnt);
    assert_eq!(from_ttf.diagnostics.input_bytes, ttf.len());
    assert_eq!(from_woff2.diagnostics.input_format, InputFormat::Woff2);
    assert_eq!(from_woff2.diagnostics.input_bytes, SYNTHETIC_WOFF2.len());
    assert_eq!(from_woff2.diagnostics.decoded_sfnt_bytes, 1048);

    let ttf_check = FontSession::new(&from_ttf.sfnt_bytes).unwrap();
    let woff2_check = FontSession::new(&from_woff2.sfnt_bytes).unwrap();
    assert_eq!(
        ttf_check.metadata().unwrap(),
        woff2_check.metadata().unwrap()
    );
    assert_eq!(ttf_check.mapped_codepoints(), subset_chars);
    assert_eq!(woff2_check.mapped_codepoints(), subset_chars);
    assert_eq!(
        ttf_check.glyph_advances(subset_chars).unwrap(),
        woff2_check.glyph_advances(subset_chars).unwrap()
    );
}

#[test]
fn reuses_session_for_multiple_subsets() {
    let session = FontSession::new(SYNTHETIC_WOFF2).unwrap();
    let opts = SubsetOptions::default();

    let only_a = session.subset(&[0x0041], &opts).unwrap();
    let only_hangul = session.subset(&[0xAC00], &opts).unwrap();
    let only_emoji = session.subset(&[0x1_F600], &opts).unwrap();

    assert_eq!(
        FontSession::new(&only_a.sfnt_bytes)
            .unwrap()
            .mapped_codepoints(),
        vec![0x0041]
    );
    assert_eq!(
        FontSession::new(&only_hangul.sfnt_bytes)
            .unwrap()
            .mapped_codepoints(),
        vec![0xAC00]
    );
    assert_eq!(
        FontSession::new(&only_emoji.sfnt_bytes)
            .unwrap()
            .mapped_codepoints(),
        vec![0x1_F600]
    );
}

#[test]
fn reports_subset_diagnostics_and_guards_empty_cases() {
    let session = FontSession::new(SYNTHETIC_WOFF2).unwrap();
    let opts = SubsetOptions::default();

    // 100% match with duplicates deduplicated.
    let full = session
        .subset(&[0x0041, 0xAC00, 0x0041, 0xAC00], &opts)
        .unwrap();
    assert!(!full.diagnostics.empty_subset);
    assert_ne!(full.sfnt_bytes.len(), 0);
    assert_eq!(full.diagnostics.requested_count, 2);
    assert_eq!(full.diagnostics.matched_count, 2);
    assert_eq!(full.diagnostics.missing_count, 0);
    assert!(full.diagnostics.missing_ratio.abs() < f64::EPSILON);
    assert!(full.diagnostics.warning.is_none());
    assert_eq!(full.diagnostics.subset_sfnt_bytes, full.sfnt_bytes.len());

    // Partial match with duplicates and ratio warning.
    let partial = session
        .subset(&[0x0041, 0x005A, 0x005A, 0xAC00, 0xB098], &opts)
        .unwrap();
    assert!(!partial.diagnostics.empty_subset);
    assert_eq!(partial.diagnostics.requested_count, 4);
    assert_eq!(partial.diagnostics.matched_count, 2);
    assert_eq!(partial.diagnostics.missing_count, 2);
    assert!((partial.diagnostics.missing_ratio - 0.5).abs() < 1e-9);
    assert_eq!(partial.diagnostics.missing_codepoints, vec![0x005A, 0xB098]);
    assert!(!partial.diagnostics.missing_codepoints_truncated);
    assert!(
        partial
            .diagnostics
            .warning
            .as_deref()
            .is_some_and(|msg| msg.contains("2/4") && msg.contains("50.0%"))
    );

    // Truncated missing sample list (> 64 missing codepoints).
    let mut many: Vec<u32> = vec![0x0041];
    many.extend(0x4E00_u32..0x4E46_u32);
    let truncated = session.subset(&many, &opts).unwrap();
    assert_eq!(truncated.diagnostics.missing_count, 70);
    assert_eq!(truncated.diagnostics.missing_codepoints.len(), 64);
    assert!(truncated.diagnostics.missing_codepoints_truncated);

    // Empty request guard.
    let empty_req = session.subset(&[], &opts).unwrap();
    assert!(empty_req.diagnostics.empty_subset);
    assert_eq!(empty_req.sfnt_bytes, Vec::new());
    assert_eq!(empty_req.diagnostics.subset_sfnt_bytes, 0);
    assert!(empty_req.diagnostics.warning.is_some());

    // Empty intersection guard.
    let empty_hit = session.subset(&[0x005A, 0xB098], &opts).unwrap();
    assert!(empty_hit.diagnostics.empty_subset);
    assert_eq!(empty_hit.sfnt_bytes, Vec::new());
    assert_eq!(empty_hit.diagnostics.matched_count, 0);
    assert_eq!(empty_hit.diagnostics.missing_count, 2);
    assert!(empty_hit.diagnostics.warning.is_some());

    // Pre-subsetted re-subsetting detection.
    let re_session = FontSession::new(&full.sfnt_bytes).unwrap();
    let re_res = re_session.subset(&[0x0041, 0x0042, 0xAC00], &opts).unwrap();
    assert_eq!(re_res.diagnostics.mapped_count, 2);
    assert_eq!(re_res.diagnostics.matched_count, 2);
    assert_eq!(re_res.diagnostics.missing_count, 1);
    assert_eq!(re_res.diagnostics.missing_codepoints, vec![0x0042]);
    assert!(
        re_res
            .diagnostics
            .warning
            .as_deref()
            .is_some_and(|msg| msg.contains("1/3"))
    );
}

#[test]
fn preserves_unicode_variation_sequences_and_flags_inapplicable_selectors() {
    let font_bytes = synthetic_ttf_with_uvs();
    let session = FontSession::new(&font_bytes).unwrap();
    let opts = SubsetOptions::default();

    // Applicable selector paired with a mapped base codepoint survives roundtrip.
    let result = session.subset(&[0x0041, 0x0000_FE00], &opts).unwrap();
    assert!(!result.diagnostics.empty_subset);
    assert_eq!(result.diagnostics.requested_count, 2);
    assert_eq!(result.diagnostics.matched_count, 2);
    assert_eq!(result.diagnostics.missing_count, 0);
    assert!(result.diagnostics.warning.is_none());

    let out_font = FontRef::new(&result.sfnt_bytes).unwrap();
    let out_cmap = out_font.cmap().unwrap();
    let (_, uvs) = out_cmap.uvs_subtable().expect("expected cmap format 14");
    assert_eq!(
        uvs.map_variant(0x0041_u32, 0x0000_FE00_u32),
        Some(MapVariant::Variant(GlyphId::new(2)))
    );

    // Selector with no variation mapping for requested base 'B' is reported missing.
    let inapplicable = session.subset(&[0x0042, 0x0000_FE00], &opts).unwrap();
    assert!(!inapplicable.diagnostics.empty_subset);
    assert_eq!(inapplicable.diagnostics.matched_count, 1);
    assert_eq!(inapplicable.diagnostics.missing_count, 1);
    assert_eq!(
        inapplicable.diagnostics.missing_codepoints,
        vec![0x0000_FE00]
    );
    assert!(inapplicable.diagnostics.warning.is_some());

    // Bare selector without a mapped base codepoint produces an empty subset.
    let bare = session.subset(&[0x0000_FE00], &opts).unwrap();
    assert!(bare.diagnostics.empty_subset);
    assert_eq!(bare.sfnt_bytes, Vec::new());
    assert_eq!(bare.diagnostics.missing_count, 1);

    // Non-default UVS mapping to an out-of-range glyph ID is reported missing consistently
    // with reopening the emitted subset.
    let oob_uvs_bytes = synthetic_ttf_with_oob_uvs_gid();
    let oob_uvs_session = FontSession::new(&oob_uvs_bytes).unwrap();
    let oob_res = oob_uvs_session
        .subset(&[0x0041, 0x0000_FE00], &opts)
        .unwrap();
    assert!(!oob_res.diagnostics.empty_subset);
    assert_eq!(oob_res.diagnostics.matched_count, 1);
    assert_eq!(oob_res.diagnostics.missing_count, 1);
    assert_eq!(oob_res.diagnostics.missing_codepoints, vec![0x0000_FE00]);
    assert!(oob_res.diagnostics.warning.is_some());

    let reopened = FontSession::new(&oob_res.sfnt_bytes)
        .unwrap()
        .subset(&[0x0041, 0x0000_FE00], &opts)
        .unwrap();
    assert_eq!(reopened.diagnostics.matched_count, 1);
    assert_eq!(reopened.diagnostics.missing_count, 1);
    assert_eq!(reopened.diagnostics.missing_codepoints, vec![0x0000_FE00]);

    // Format 15 (24-bit non-default UVS) roundtrip parity.
    let fmt15_bytes = synthetic_ttf_with_format15_uvs();
    let fmt15_res = FontSession::new(&fmt15_bytes)
        .unwrap()
        .subset(&[0x0041, 0x0000_FE00], &opts)
        .unwrap();
    assert_eq!(fmt15_res.diagnostics.matched_count, 2);
    assert_eq!(fmt15_res.diagnostics.missing_count, 0);
    let fmt15_out = FontRef::new(&fmt15_res.sfnt_bytes).unwrap();
    let fmt15_cmap = fmt15_out.cmap().unwrap();
    let (_, fmt15_uvs) = fmt15_cmap.uvs_subtable().expect("expected format 15 UVS");
    assert_eq!(fmt15_uvs.format(), 15);
    assert_eq!(
        fmt15_uvs.map_variant(0x0041_u32, 0x0000_FE00_u32),
        Some(MapVariant::Variant(GlyphId::new(2)))
    );
}

#[test]
fn rejects_unsupported_cmap_serialization_instead_of_dropping_coverage() {
    let opts = SubsetOptions::default();

    for (font_bytes, cps) in [
        (synthetic_ttf_with_format13_only(), vec![0x0041_u32]),
        (
            synthetic_ttf_with_format4_and_format13(),
            vec![0x0041_u32, 0x0042_u32],
        ),
        (synthetic_ttf_with_windows_symbol_cmap(), vec![0xF041_u32]),
        (
            synthetic_ttf_with_format12_and_dmap_override(),
            vec![0x0041_u32],
        ),
        (
            synthetic_ttf_with_duplicate_uvs_subtables(true),
            vec![0x0041_u32, 0x0000_FE00],
        ),
        (
            synthetic_ttf_with_duplicate_uvs_subtables(false),
            vec![0x0041_u32, 0x0000_FE00],
        ),
    ] {
        let session = FontSession::new(&font_bytes).unwrap();
        assert!(matches!(
            session.subset(&cps, &opts),
            Err(GlyfoError::SubsetFailed(_))
        ));
    }
}

#[test]
fn retains_neutral_mixed_locale_and_legacy_names() {
    let neutral_bytes = synthetic_ttf_with_custom_names(&[
        (0, 3, 0x0000, 1, "Unicode Family"),
        (0, 3, 0x0000, 2, "Regular"),
        (0, 3, 0x0000, 4, "Unicode Family Regular"),
        (0, 3, 0x0000, 6, "UnicodeFamily-Regular"),
    ]);
    let neutral_sub = FontSession::new(&neutral_bytes)
        .unwrap()
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    let neutral_meta = FontSession::new(&neutral_sub.sfnt_bytes)
        .unwrap()
        .metadata()
        .unwrap();
    assert_eq!(neutral_meta.names.family.as_deref(), Some("Unicode Family"));

    let mixed_bytes = synthetic_ttf_with_custom_names(&[
        (3, 1, 0x0411, 1, "混在フォント"),
        (3, 1, 0x0411, 2, "Regular"),
        (3, 1, 0x0411, 4, "混在フォント Regular"),
        (3, 1, 0x0409, 6, "MixedFont-Regular"),
    ]);
    let mixed_sub = FontSession::new(&mixed_bytes)
        .unwrap()
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    let mixed_meta = FontSession::new(&mixed_sub.sfnt_bytes)
        .unwrap()
        .metadata()
        .unwrap();
    assert_eq!(mixed_meta.names.family.as_deref(), Some("混在フォント"));
    assert_eq!(
        mixed_meta.names.postscript_name.as_deref(),
        Some("MixedFont-Regular")
    );

    let mac_roman_bytes = synthetic_ttf_with_mac_roman_names();
    let mac_sub = FontSession::new(&mac_roman_bytes)
        .unwrap()
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    let mac_meta = FontSession::new(&mac_sub.sfnt_bytes)
        .unwrap()
        .metadata()
        .unwrap();
    assert_eq!(mac_meta.names.family.as_deref(), Some("Mac Roman"));
    assert_eq!(
        mac_meta.names.postscript_name.as_deref(),
        Some("MacRoman-Regular")
    );
}

#[test]
fn retains_table_referenced_names_and_ignores_empty_preferred_records() {
    let fvar_bytes = synthetic_ttf_with_fvar_and_custom_names(&[
        (3, 1, 0x0409, 1, "Var Family"),
        (3, 1, 0x0409, 2, "Regular"),
        (3, 1, 0x0409, 4, "Var Family Regular"),
        (3, 1, 0x0409, 6, "VarFamily-Regular"),
        (3, 1, 0x0411, 256, "ウェイト"),
    ]);
    let fvar_sub = FontSession::new(&fvar_bytes)
        .unwrap()
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    let out_font = FontRef::new(&fvar_sub.sfnt_bytes).unwrap();
    let axis_name_id = out_font
        .fvar()
        .unwrap()
        .axis_instance_arrays()
        .unwrap()
        .axes()[0]
        .axis_name_id();
    assert_eq!(axis_name_id, NameId::new(256));
    let out_name = out_font.name().unwrap();
    let axis_label = out_name
        .name_record()
        .iter()
        .find(|rec| rec.name_id() == NameId::new(256))
        .expect("fvar axis name ID 256 must be retained")
        .string(out_name.string_data())
        .unwrap()
        .to_string();
    assert_eq!(axis_label, "ウェイト");

    // Empty preferred English record must not suppress usable Japanese fallback.
    let empty_pref_bytes = synthetic_ttf_with_fvar_and_custom_names(&[
        (3, 1, 0x0409, 1, "Var Family"),
        (3, 1, 0x0409, 2, "Regular"),
        (3, 1, 0x0409, 4, "Var Family Regular"),
        (3, 1, 0x0409, 6, "VarFamily-Regular"),
        (3, 1, 0x0409, 256, ""),
        (3, 1, 0x0411, 256, "ウェイト"),
    ]);
    let empty_pref_sub = FontSession::new(&empty_pref_bytes)
        .unwrap()
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    let empty_pref_font = FontRef::new(&empty_pref_sub.sfnt_bytes).unwrap();
    let empty_pref_name = empty_pref_font.name().unwrap();
    assert!(
        empty_pref_name
            .name_record()
            .iter()
            .filter(|rec| rec.name_id() == NameId::new(256))
            .any(|rec| rec
                .string(empty_pref_name.string_data())
                .is_ok_and(|decoded| decoded.to_string() == "ウェイト"))
    );

    // Corrupt preferred English ID 256 must be excluded without dropping the `name` table.
    let corrupt_pref_bytes = synthetic_ttf_with_corrupt_preferred_name();
    let corrupt_pref_sub = FontSession::new(&corrupt_pref_bytes)
        .unwrap()
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    let corrupt_pref_session = FontSession::new(&corrupt_pref_sub.sfnt_bytes).unwrap();
    let corrupt_pref_meta = corrupt_pref_session.metadata().unwrap();
    assert_eq!(
        corrupt_pref_meta.names.family.as_deref(),
        Some("Var Family")
    );
    let corrupt_pref_font = FontRef::new(&corrupt_pref_sub.sfnt_bytes).unwrap();
    assert!(corrupt_pref_font.fvar().is_ok());
    let corrupt_pref_name = corrupt_pref_font.name().unwrap();
    assert!(
        corrupt_pref_name
            .name_record()
            .iter()
            .filter(|rec| rec.name_id() == NameId::new(256))
            .any(|rec| rec
                .string(corrupt_pref_name.string_data())
                .is_ok_and(|decoded| decoded.to_string() == "ウェイト"))
    );
}

#[test]
fn retains_stat_and_gsub_feature_params_with_distinct_locales() {
    // Distinct non-preferred LCIDs isolate each STAT / GSUB name-closure path.
    let closure_bytes = synthetic_ttf_with_stat_and_gsub_feature_params_names(&[
        (3, 1, 0x0409, 1, "Closure Family"),
        (3, 1, 0x0409, 2, "Regular"),
        (3, 1, 0x0409, 4, "Closure Family Regular"),
        (3, 1, 0x0409, 6, "ClosureFamily-Regular"),
        (3, 1, 0x0411, 257, "軸名"),
        (3, 1, 0x0407, 258, "Normal"),
        (3, 1, 0x040C, 259, "Repli"),
        (3, 1, 0x0410, 260, "Stile 1"),
    ]);
    let closure_sub = FontSession::new(&closure_bytes)
        .unwrap()
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    let closure_font = FontRef::new(&closure_sub.sfnt_bytes).unwrap();
    let closure_name = closure_font.name().unwrap();
    for (id, expected) in [
        (257_u16, "軸名"),
        (258, "Normal"),
        (259, "Repli"),
        (260, "Stile 1"),
    ] {
        let actual = closure_name
            .name_record()
            .iter()
            .find(|rec| rec.name_id() == NameId::new(id))
            .unwrap_or_else(|| panic!("name ID {id} must be retained"))
            .string(closure_name.string_data())
            .unwrap()
            .to_string();
        assert_eq!(actual, expected);
    }
}

#[test]
fn metadata_ignores_empty_whitespace_and_nul_preferred_names() {
    let bytes = synthetic_ttf_with_custom_names(&[
        (3, 1, 0x0409, 1, ""),
        (3, 1, 0x0411, 1, "日本語ファミリー"),
        (3, 1, 0x0409, 2, "   "),
        (3, 1, 0x0411, 2, "標準"),
        (3, 1, 0x0409, 4, "\0\0"),
        (3, 1, 0x0411, 4, "日本語フル"),
        (3, 1, 0x0409, 6, "  \0  "),
    ]);
    let meta = FontSession::new(&bytes).unwrap().metadata().unwrap();
    assert_eq!(meta.names.family.as_deref(), Some("日本語ファミリー"));
    assert_eq!(meta.names.subfamily.as_deref(), Some("標準"));
    assert_eq!(meta.names.full_name.as_deref(), Some("日本語フル"));
    assert_eq!(meta.names.postscript_name, None);
}

#[test]
fn resolves_duplicate_name_keys_without_dropping_valid_values() {
    let opts = SubsetOptions::default();

    for font_bytes in [
        synthetic_ttf_with_duplicate_name_keys_fvar(),
        synthetic_ttf_with_duplicate_corrupt_name_key_fvar(),
    ] {
        let sub = FontSession::new(&font_bytes)
            .unwrap()
            .subset(&[0x0041], &opts)
            .unwrap();
        let reopened = FontSession::new(&sub.sfnt_bytes).unwrap();
        let meta = reopened.metadata().unwrap();
        assert_eq!(meta.names.family.as_deref(), Some("Dup Family"));

        let out_font = FontRef::new(&sub.sfnt_bytes).unwrap();
        let out_name = out_font.name().unwrap();
        assert!(
            out_name
                .name_record()
                .iter()
                .filter(|rec| rec.name_id() == NameId::new(256))
                .any(|rec| rec
                    .string(out_name.string_data())
                    .is_ok_and(|decoded| decoded.to_string() == "Weight"))
        );
    }
}

#[test]
fn normalizes_format1_language_tagged_korean_names_and_rejects_unmapped_only_family() {
    let opts = SubsetOptions::default();

    // Format 1 ko-KR with English family preserves both family and family_ko.
    let with_en = synthetic_ttf_with_format1_lang_tag_names(true, "ko-KR");
    let with_en_sub = FontSession::new(&with_en)
        .unwrap()
        .subset(&[0x0041], &opts)
        .unwrap();
    let with_en_meta = FontSession::new(&with_en_sub.sfnt_bytes)
        .unwrap()
        .metadata()
        .unwrap();
    assert_eq!(with_en_meta.names.family.as_deref(), Some("Glyfo Test"));
    assert_eq!(
        with_en_meta.names.family_ko.as_deref(),
        Some("글리포 테스트")
    );
    let with_en_font = FontRef::new(&with_en_sub.sfnt_bytes).unwrap();
    let with_en_name = with_en_font.name().unwrap();
    assert_eq!(with_en_name.version(), 0);
    assert!(
        with_en_name
            .name_record()
            .iter()
            .all(|rec| rec.language_id() < 0x8000)
    );

    // Format 1 ko-KR without English family preserves Korean name with normalized LCID.
    let ko_only = synthetic_ttf_with_format1_lang_tag_names(false, "ko-KR");
    let ko_only_sub = FontSession::new(&ko_only)
        .unwrap()
        .subset(&[0x0041], &opts)
        .unwrap();
    let ko_only_meta = FontSession::new(&ko_only_sub.sfnt_bytes)
        .unwrap()
        .metadata()
        .unwrap();
    assert_eq!(ko_only_meta.names.family.as_deref(), Some("글리포 테스트"));
    assert_eq!(
        ko_only_meta.names.family_ko.as_deref(),
        Some("글리포 테스트")
    );
    let ko_only_font = FontRef::new(&ko_only_sub.sfnt_bytes).unwrap();
    assert!(
        ko_only_font
            .name()
            .unwrap()
            .name_record()
            .iter()
            .all(|rec| rec.language_id() < 0x8000)
    );

    // Unsupported Format 1 tag as the only family name must reject rather than lose family.
    let unsupported = synthetic_ttf_with_format1_lang_tag_names(false, "tlh-Qaak");
    let res = FontSession::new(&unsupported)
        .unwrap()
        .subset(&[0x0041], &opts);
    assert!(matches!(res, Err(GlyfoError::SubsetFailed(_))));

    // Opaque Mac Japanese record must not mask loss of a readable family name.
    let opaque_unmapped = synthetic_ttf_with_format1_and_opaque_mac_japanese("tlh-Qaak");
    let opaque_err = FontSession::new(&opaque_unmapped)
        .unwrap()
        .subset(&[0x0041], &opts);
    assert!(matches!(opaque_err, Err(GlyfoError::SubsetFailed(_))));

    // Format 1 en-GB normalizes to Windows LCID 0x0809 and keeps readable family.
    let opaque_en_gb = synthetic_ttf_with_format1_and_opaque_mac_japanese("en-GB");
    let en_gb_sub = FontSession::new(&opaque_en_gb)
        .unwrap()
        .subset(&[0x0041], &opts)
        .unwrap();
    let en_gb_meta = FontSession::new(&en_gb_sub.sfnt_bytes)
        .unwrap()
        .metadata()
        .unwrap();
    assert_eq!(en_gb_meta.names.family.as_deref(), Some("Example"));

    // Existing Windows UCS-4 (3, 10, 0x0412) Korean family takes precedence over Format 1 ko-KR.
    let ucs4_ko = synthetic_ttf_with_format1_ko_and_windows_ucs4_ko();
    let ucs4_ko_sub = FontSession::new(&ucs4_ko)
        .unwrap()
        .subset(&[0x0041], &opts)
        .unwrap();
    let ucs4_ko_meta = FontSession::new(&ucs4_ko_sub.sfnt_bytes)
        .unwrap()
        .metadata()
        .unwrap();
    assert_eq!(ucs4_ko_meta.names.family.as_deref(), Some("Glyfo Test"));
    assert_eq!(ucs4_ko_meta.names.family_ko.as_deref(), Some("기본"));
}

#[test]
fn matches_format1_korean_id16_case_insensitively() {
    let opts = SubsetOptions::default();
    for tag in ["ko-KR", "ko-kr", "KO-KR"] {
        let font_bytes = synthetic_ttf_with_mixed_case_format1_ko_id16(tag);
        let session = FontSession::new(&font_bytes).unwrap();
        assert_eq!(
            session.metadata().unwrap().names.family_ko.as_deref(),
            Some("기본")
        );
        let sub = session.subset(&[0x0041], &opts).unwrap();
        let out_meta = FontSession::new(&sub.sfnt_bytes)
            .unwrap()
            .metadata()
            .unwrap();
        assert_eq!(out_meta.names.family_ko.as_deref(), Some("기본"));
    }
}

#[test]
fn filters_and_retains_real_gsub_features() {
    let font_bytes = synthetic_ttf_with_gsub();
    let session = FontSession::new(&font_bytes).unwrap();

    let default_sub = session
        .subset(&[0x0041], &SubsetOptions::default())
        .unwrap();
    assert_eq!(gsub_feature_tags(&default_sub.sfnt_bytes), vec!["liga"]);

    let mut extra_opts = SubsetOptions::default();
    extra_opts.extra_features = vec!["ss02".to_owned()];
    let extra_sub = session.subset(&[0x0041], &extra_opts).unwrap();
    assert_eq!(
        gsub_feature_tags(&extra_sub.sfnt_bytes),
        vec!["liga", "ss02"]
    );

    let mut all_opts = SubsetOptions::default();
    all_opts.preserve_all_features = true;
    let all_sub = session.subset(&[0x0041], &all_opts).unwrap();
    assert_eq!(gsub_feature_tags(&all_sub.sfnt_bytes), vec!["liga", "ss02"]);
}
