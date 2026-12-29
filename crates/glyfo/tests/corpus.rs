//! Local font corpus integration tests for `glyfo`.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::PathBuf;

use glyfo::{FontSession, OutlineFormat, SubsetOptions};
use read_fonts::{FontRef, TableProvider};

fn fixture_path(file_name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../.fixtures/fonts")
        .join(file_name)
}

fn gsub_feature_tags(font_bytes: &[u8]) -> Vec<String> {
    let font = FontRef::new(font_bytes).unwrap();
    let gsub = font.gsub().expect("expected GSUB table");
    gsub.feature_list()
        .expect("expected feature list")
        .feature_records()
        .iter()
        .map(|rec| rec.feature_tag().to_string())
        .collect()
}

#[test]
#[ignore = "requires local .fixtures/fonts corpus"]
fn inspects_and_subsets_cjk_corpus() {
    let sample_codepoints: Vec<u32> = "ABC가나다라마바사123".chars().map(u32::from).collect();
    let opts = SubsetOptions::default();

    let cases = [
        ("Pretendard-Regular.ttf", OutlineFormat::Glyf, false),
        ("Pretendard-Regular.otf", OutlineFormat::Cff, false),
        ("PretendardVariable.ttf", OutlineFormat::Glyf, true),
        ("NotoSansCJKkr-Regular.otf", OutlineFormat::Cff, false),
        ("SourceHanSansKR-VF.otf", OutlineFormat::Cff2, true),
        ("SourceHanSans-VF.otf", OutlineFormat::Cff2, true),
        ("SF-Pro.ttf", OutlineFormat::Glyf, true),
        ("FiraCode-Regular.ttf", OutlineFormat::Glyf, false),
    ];

    for (file_name, expected_format, expected_variable) in cases {
        let bytes = fs::read(fixture_path(file_name))
            .unwrap_or_else(|err| panic!("missing fixture {file_name}: {err}"));
        let session = FontSession::new(&bytes)
            .unwrap_or_else(|err| panic!("failed to open {file_name}: {err}"));
        let meta = session.metadata().unwrap();
        assert_eq!(
            meta.format, expected_format,
            "format mismatch for {file_name}"
        );
        assert_eq!(
            !meta.axes.is_empty(),
            expected_variable,
            "variation axis mismatch for {file_name}"
        );
        if expected_variable {
            assert!(
                meta.axes.iter().any(|axis| axis.tag == "wght"),
                "expected wght axis for {file_name}"
            );
        }

        let res = session.subset(&sample_codepoints, &opts).unwrap();
        assert!(
            !res.diagnostics.empty_subset,
            "empty subset for {file_name}"
        );
        assert!(
            res.sfnt_bytes.as_deref().is_some_and(|b| !b.is_empty()),
            "zero bytes for {file_name}"
        );
    }

    // Verify Unicode variation sequences (U+FF01 + U+FE00) survive Format 14 roundtrip.
    for uvs_font in ["NotoSansCJKkr-Regular.otf", "SourceHanSansKR-VF.otf"] {
        let bytes = fs::read(fixture_path(uvs_font)).unwrap();
        let session = FontSession::new(&bytes).unwrap();
        let res = session.subset(&[0xFF01, 0xFE00], &opts).unwrap();
        assert_eq!(
            res.diagnostics.missing_count, 0,
            "unexpected missing codepoint for {uvs_font}"
        );
        assert!(
            res.diagnostics.warning.is_none(),
            "unexpected warning for {uvs_font}: {:?}",
            res.diagnostics.warning
        );
        let out_font = FontRef::new(res.sfnt_bytes.as_deref().unwrap()).unwrap();
        let out_cmap = out_font.cmap().unwrap();
        let (_, uvs) = out_cmap.uvs_subtable().expect("expected format 14 UVS");
        assert!(
            uvs.map_variant(0xFF01_u32, 0xFE00_u32).is_some(),
            "lost (U+FF01, U+FE00) mapping in {uvs_font}"
        );
    }

    // Verify inapplicable variation selector (U+0041 + U+FE00) is reported missing.
    let noto_bytes = fs::read(fixture_path("NotoSansCJKkr-Regular.otf")).unwrap();
    let inapplicable = FontSession::new(&noto_bytes)
        .unwrap()
        .subset(&[0x0041, 0xFE00], &opts)
        .unwrap();
    assert_eq!(inapplicable.diagnostics.matched_count, 1);
    assert_eq!(inapplicable.diagnostics.missing_count, 1);
    assert_eq!(inapplicable.diagnostics.missing_codepoints, vec![0xFE00]);

    // Verify ligature features survive in FiraCode-Regular.ttf.
    let fira_bytes = fs::read(fixture_path("FiraCode-Regular.ttf")).unwrap();
    let fira_cps: Vec<u32> = "=> != === ->".chars().map(u32::from).collect();
    let fira_sub = FontSession::new(&fira_bytes)
        .unwrap()
        .subset(&fira_cps, &opts)
        .unwrap();
    let features = gsub_feature_tags(fira_sub.sfnt_bytes.as_deref().unwrap());
    assert!(
        features.iter().any(|tag| tag == "calt"),
        "expected calt feature in FiraCode subset, got: {features:?}"
    );
}
