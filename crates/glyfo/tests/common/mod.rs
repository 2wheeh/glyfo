//! 100% original, spec-valid 5-glyph synthetic TrueType font and test variants.
//!
//! Glyphs: `.notdef` (gid 0, adv 500), `'A'` (gid 1, adv 650), `'B'` (gid 2, adv 620),
//! `'가'` U+AC00 (gid 3, adv 920), `'😀'` U+1F600 (gid 4, adv 1000).

/// `SYNTHETIC_WOFF2` is `synthetic_ttf()` compressed once with `wawoff2`.
#[allow(dead_code)]
pub const SYNTHETIC_WOFF2: &[u8] = &[
    0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x01, 0xb8, 0x00, 0x0a, 0x00, 0x00,
    0x00, 0x00, 0x04, 0x18, 0x00, 0x00, 0x01, 0x70, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x06, 0x60, 0x00, 0x81, 0x00, 0x0a, 0x70, 0x5a, 0x0b, 0x18, 0x00, 0x01, 0x36, 0x02, 0x24, 0x03,
    0x14, 0x04, 0x20, 0x05, 0x82, 0x52, 0x07, 0x20, 0x1b, 0x39, 0x03, 0xc8, 0x8e, 0xd4, 0x56, 0xf7,
    0x8b, 0x95, 0x88, 0x07, 0x6a, 0xee, 0xf3, 0x6d, 0x76, 0x0f, 0x51, 0xe7, 0xae, 0xc4, 0x99, 0x4a,
    0x44, 0x45, 0x04, 0xb2, 0xea, 0xab, 0xca, 0xb2, 0x50, 0xbf, 0x55, 0x08, 0xe3, 0x59, 0x58, 0x40,
    0x49, 0x90, 0xc4, 0x21, 0x2d, 0x85, 0xc8, 0x9d, 0x26, 0x6d, 0x69, 0x80, 0xad, 0x1d, 0x49, 0xa4,
    0x89, 0xb6, 0x44, 0x1e, 0x24, 0x92, 0x2c, 0xcb, 0x28, 0xf1, 0x00, 0xb3, 0x38, 0x49, 0x30, 0xd0,
    0xf4, 0x64, 0x3b, 0xb3, 0x17, 0x33, 0x5d, 0x10, 0x1e, 0x25, 0x13, 0x52, 0x76, 0x2a, 0x9c, 0x55,
    0x43, 0x56, 0xc9, 0x96, 0x63, 0x7e, 0x0d, 0xc3, 0x5a, 0x85, 0xdf, 0x24, 0x21, 0xe0, 0x06, 0xb3,
    0x17, 0xac, 0x98, 0xe5, 0xb1, 0xa9, 0x65, 0x19, 0xf3, 0x12, 0x71, 0xa1, 0xdf, 0xea, 0x05, 0x08,
    0x5f, 0xb3, 0xfb, 0xc8, 0x05, 0x24, 0x44, 0x0c, 0x44, 0xc2, 0x02, 0x51, 0xc0, 0x40, 0x51, 0x23,
    0x16, 0x48, 0x86, 0xa2, 0x56, 0x12, 0x64, 0xa6, 0x55, 0x95, 0x25, 0xa6, 0x62, 0x5b, 0xf9, 0x78,
    0x71, 0x14, 0x00, 0xcd, 0x60, 0x3c, 0x20, 0x62, 0x2a, 0xa6, 0x21, 0x50, 0x45, 0x15, 0xa2, 0xf0,
    0x9d, 0xaf, 0x24, 0x81, 0x1a, 0x01, 0x8d, 0x48, 0x68, 0x47, 0x37, 0x20, 0x01, 0x82, 0x99, 0x94,
    0xa4, 0xa9, 0xa6, 0x0d, 0x6e, 0x6a, 0x5d, 0x47, 0x6d, 0x53, 0x29, 0xee, 0x0f, 0xbe, 0x2f, 0x54,
    0xfd, 0x31, 0x07, 0x26, 0xcd, 0x99, 0xa4, 0xc8, 0xcf, 0xe4, 0x40, 0x40, 0xe0, 0xf0, 0xf3, 0x2f,
    0xaf, 0x6b, 0x9b, 0xf0, 0xad, 0xbe, 0x29, 0x7e, 0x00, 0x00, 0xa0, 0x7c, 0x16, 0x6f, 0xc6, 0x1c,
    0xf5, 0x32, 0x01, 0x81, 0xaf, 0xca, 0x07, 0x10, 0xc7, 0x0a, 0x00, 0x80, 0x9a, 0xf0, 0x95, 0xac,
    0xa2, 0xc8, 0x76, 0x2b, 0xe2, 0x39, 0x43, 0xe3, 0x07, 0x85, 0x80, 0x1a, 0x49, 0x00, 0x01, 0x00,
    0x00, 0x4d, 0x2a, 0xa2, 0x90, 0x1a, 0x04, 0xdd, 0x0c, 0x99, 0x56, 0xdd, 0x24, 0x03, 0xf5, 0x53,
    0xab, 0xdf, 0x2c, 0xda, 0x75, 0xdb, 0xee, 0x3b, 0xb4, 0x3a, 0x6d, 0x3b, 0x05, 0x5d, 0x21, 0x53,
    0xeb, 0x1c, 0x49, 0xaf, 0x2b, 0xb4, 0x6b, 0x75, 0xfd, 0xd7, 0x1d, 0x6a, 0x3d, 0x35, 0xdb, 0x6e,
    0x27, 0x6c, 0xb5, 0x4f, 0x6e, 0xb1, 0x2d, 0x0e, 0x39, 0x6c, 0xa1, 0x2d, 0xb6, 0x39, 0x62, 0xb7,
    0x0d, 0x0e, 0xca, 0xb6, 0x9c, 0x19, 0x81, 0x51, 0x95, 0x17, 0x4f, 0x5c, 0x73, 0xa7, 0xfa, 0xfa,
    0x8b, 0xfc, 0xe5, 0x82, 0xa7, 0xbd, 0xba, 0x7d, 0xbb, 0xfe, 0xea, 0x9b, 0x5b, 0x5f, 0x76, 0x57,
    0xce, 0x04, 0x11, 0x75, 0xac, 0xbc, 0xa4, 0x00,
];

fn push_u16(buf: &mut Vec<u8>, value: u16) {
    buf.extend_from_slice(&value.to_be_bytes());
}

fn push_i16(buf: &mut Vec<u8>, value: i16) {
    buf.extend_from_slice(&value.to_be_bytes());
}

fn push_u24(buf: &mut Vec<u8>, value: u32) {
    let bytes = value.to_be_bytes();
    buf.extend_from_slice(&bytes[1..4]);
}

fn push_u32(buf: &mut Vec<u8>, value: u32) {
    buf.extend_from_slice(&value.to_be_bytes());
}

fn pad4(mut buf: Vec<u8>) -> Vec<u8> {
    let rem = buf.len() % 4;
    if rem != 0 {
        buf.resize(buf.len() + (4 - rem), 0);
    }
    buf
}

fn table_checksum(data: &[u8]) -> u32 {
    let padded = pad4(data.to_vec());
    let mut sum = 0_u32;
    for chunk in padded.chunks_exact(4) {
        let word = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        sum = sum.wrapping_add(word);
    }
    sum
}

fn rect_glyph(x_min: i16, y_min: i16, x_max: i16, y_max: i16) -> Vec<u8> {
    let mut buf = Vec::new();
    push_i16(&mut buf, 1);
    push_i16(&mut buf, x_min);
    push_i16(&mut buf, y_min);
    push_i16(&mut buf, x_max);
    push_i16(&mut buf, y_max);
    push_u16(&mut buf, 3);
    push_u16(&mut buf, 0);
    buf.extend_from_slice(&[0x01, 0x01, 0x01, 0x01]);
    push_i16(&mut buf, x_min);
    push_i16(&mut buf, 0);
    push_i16(&mut buf, x_max - x_min);
    push_i16(&mut buf, 0);
    push_i16(&mut buf, y_min);
    push_i16(&mut buf, y_max - y_min);
    push_i16(&mut buf, 0);
    push_i16(&mut buf, -(y_max - y_min));
    pad4(buf)
}

fn build_name_table(records: &[(u16, u16, u16, u16, &str)]) -> Vec<u8> {
    let mut sorted = records.to_vec();
    sorted.sort_by_key(|(plat, enc, lang, id, _)| (*plat, *enc, *lang, *id));

    let mut string_data = Vec::new();
    let mut entries = Vec::new();
    for (plat, enc, lang, id, text) in sorted {
        let offset = u16::try_from(string_data.len()).expect("string offset fits u16");
        if plat == 1 && enc == 0 {
            string_data.extend_from_slice(text.as_bytes());
        } else {
            for unit in text.encode_utf16() {
                push_u16(&mut string_data, unit);
            }
        }
        let len = u16::try_from(string_data.len()).expect("string length fits u16") - offset;
        push_u16(&mut entries, plat);
        push_u16(&mut entries, enc);
        push_u16(&mut entries, lang);
        push_u16(&mut entries, id);
        push_u16(&mut entries, len);
        push_u16(&mut entries, offset);
    }

    let count = u16::try_from(records.len()).expect("record count fits u16");
    let storage_offset = 6 + count * 12;
    let mut table = Vec::new();
    push_u16(&mut table, 0);
    push_u16(&mut table, count);
    push_u16(&mut table, storage_offset);
    table.extend_from_slice(&entries);
    table.extend_from_slice(&string_data);
    table
}

fn build_cmap_table(include_uvs: bool) -> Vec<u8> {
    let mut fmt4 = Vec::new();
    let seg_count = 3_u16;
    let fmt4_len = 16 + seg_count * 8;
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, fmt4_len);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, seg_count * 2);
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 1);
    push_u16(&mut fmt4, seg_count * 2 - 4);
    for end in [0x0042_u16, 0xAC00_u16, 0xFFFF_u16] {
        push_u16(&mut fmt4, end);
    }
    push_u16(&mut fmt4, 0);
    for start in [0x0041_u16, 0xAC00_u16, 0xFFFF_u16] {
        push_u16(&mut fmt4, start);
    }
    for delta in [
        1_u16.wrapping_sub(0x0041),
        3_u16.wrapping_sub(0xAC00),
        1_u16,
    ] {
        push_u16(&mut fmt4, delta);
    }
    for _ in 0..seg_count {
        push_u16(&mut fmt4, 0);
    }

    let groups = [
        (0x0041_u32, 0x0042_u32, 1_u32),
        (0xAC00, 0xAC00, 3),
        (0x1_F600, 0x1_F600, 4),
    ];
    let mut fmt12 = Vec::new();
    let fmt12_len = 16 + u32::try_from(groups.len()).expect("group count fits u32") * 12;
    push_u16(&mut fmt12, 12);
    push_u16(&mut fmt12, 0);
    push_u32(&mut fmt12, fmt12_len);
    push_u32(&mut fmt12, 0);
    push_u32(
        &mut fmt12,
        u32::try_from(groups.len()).expect("group count fits u32"),
    );
    for (start, end, gid) in groups {
        push_u32(&mut fmt12, start);
        push_u32(&mut fmt12, end);
        push_u32(&mut fmt12, gid);
    }

    let mut uvs_table = Vec::new();
    if include_uvs {
        // Format 14 mapping (U+0041 'A', U+FE00 VS1) -> gid 2.
        push_u16(&mut uvs_table, 14);
        push_u32(&mut uvs_table, 30);
        push_u32(&mut uvs_table, 1);
        push_u24(&mut uvs_table, 0x0000_FE00);
        push_u32(&mut uvs_table, 0);
        push_u32(&mut uvs_table, 21);
        push_u32(&mut uvs_table, 1);
        push_u24(&mut uvs_table, 0x0000_0041);
        push_u16(&mut uvs_table, 2);
    }

    let record_count = if include_uvs { 5_u16 } else { 4_u16 };
    let fmt4_off = 4_u32 + u32::from(record_count) * 8;
    let fmt12_off = fmt4_off + u32::try_from(fmt4.len()).expect("fmt4 fits u32");
    let uvs_off = fmt12_off + u32::try_from(fmt12.len()).expect("fmt12 fits u32");

    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, record_count);
    let mut records = vec![(0, 3, fmt4_off), (0, 4, fmt12_off)];
    if include_uvs {
        records.push((0, 5, uvs_off));
    }
    records.extend_from_slice(&[(3, 1, fmt4_off), (3, 10, fmt12_off)]);
    for (plat, enc, off) in records {
        push_u16(&mut cmap, plat);
        push_u16(&mut cmap, enc);
        push_u32(&mut cmap, off);
    }
    cmap.extend_from_slice(&fmt4);
    cmap.extend_from_slice(&fmt12);
    cmap.extend_from_slice(&uvs_table);
    cmap
}

fn build_gsub_table() -> Vec<u8> {
    let mut gsub = Vec::new();
    // Header (10 bytes): scriptList=10, featureList=32, lookupList=58.
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 10);
    push_u16(&mut gsub, 32);
    push_u16(&mut gsub, 58);

    // ScriptList (offset 10, len 22).
    push_u16(&mut gsub, 1);
    gsub.extend_from_slice(b"DFLT");
    push_u16(&mut gsub, 8);
    // ScriptTable (offset 18).
    push_u16(&mut gsub, 4);
    push_u16(&mut gsub, 0);
    // DefaultLangSys (offset 22).
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 0xFFFF);
    push_u16(&mut gsub, 2);
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 1);

    // FeatureList (offset 32, len 26).
    push_u16(&mut gsub, 2);
    gsub.extend_from_slice(b"liga");
    push_u16(&mut gsub, 14);
    gsub.extend_from_slice(b"ss02");
    push_u16(&mut gsub, 20);
    // FeatureTable 0: liga (offset 46).
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);
    // FeatureTable 1: ss02 (offset 52).
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);

    // LookupList (offset 58).
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 4);
    // Lookup 0: SingleSubst (offset 62).
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 8);
    // SingleSubstFormat1: gid 1 -> gid 2 (offset 70).
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 6);
    push_i16(&mut gsub, 1);
    // CoverageFormat1: [gid 1] (offset 76).
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 1);
    gsub
}

#[allow(clippy::too_many_lines)]
fn base_tables() -> Vec<(&'static [u8; 4], Vec<u8>)> {
    let glyphs = [
        Vec::new(),
        rect_glyph(50, 0, 600, 700),
        rect_glyph(50, 0, 570, 700),
        rect_glyph(40, -50, 880, 780),
        rect_glyph(50, 0, 950, 800),
    ];

    let mut glyf = Vec::new();
    let mut loca = Vec::new();
    for glyph in &glyphs {
        push_u32(
            &mut loca,
            u32::try_from(glyf.len()).expect("offset fits u32"),
        );
        glyf.extend_from_slice(glyph);
    }
    push_u32(
        &mut loca,
        u32::try_from(glyf.len()).expect("offset fits u32"),
    );

    let mut head = Vec::new();
    push_u16(&mut head, 1);
    push_u16(&mut head, 0);
    push_u32(&mut head, 0x0001_0000);
    push_u32(&mut head, 0);
    push_u32(&mut head, 0x5F0F_3CF5);
    push_u16(&mut head, 0x000B);
    push_u16(&mut head, 1000);
    head.extend_from_slice(&[0; 16]);
    push_i16(&mut head, 0);
    push_i16(&mut head, -50);
    push_i16(&mut head, 950);
    push_i16(&mut head, 800);
    push_u16(&mut head, 0);
    push_u16(&mut head, 8);
    push_i16(&mut head, 2);
    push_i16(&mut head, 1);
    push_i16(&mut head, 0);

    let mut hhea = Vec::new();
    push_u16(&mut hhea, 1);
    push_u16(&mut hhea, 0);
    push_i16(&mut hhea, 800);
    push_i16(&mut hhea, -200);
    push_i16(&mut hhea, 0);
    push_u16(&mut hhea, 1000);
    push_i16(&mut hhea, 0);
    push_i16(&mut hhea, 0);
    push_i16(&mut hhea, 950);
    push_i16(&mut hhea, 1);
    for _ in 0..7 {
        push_i16(&mut hhea, 0);
    }
    push_u16(&mut hhea, 5);

    let mut hmtx = Vec::new();
    for (adv, lsb) in [
        (500_u16, 0_i16),
        (650, 50),
        (620, 50),
        (920, 40),
        (1000, 50),
    ] {
        push_u16(&mut hmtx, adv);
        push_i16(&mut hmtx, lsb);
    }

    let mut maxp = Vec::new();
    push_u32(&mut maxp, 0x0001_0000);
    push_u16(&mut maxp, 5);
    push_u16(&mut maxp, 4);
    push_u16(&mut maxp, 1);
    push_u16(&mut maxp, 0);
    push_u16(&mut maxp, 0);
    push_u16(&mut maxp, 1);
    for _ in 0..8 {
        push_u16(&mut maxp, 0);
    }

    let mut os2 = Vec::new();
    push_u16(&mut os2, 4);
    push_i16(&mut os2, 635);
    push_u16(&mut os2, 400);
    push_u16(&mut os2, 5);
    push_u16(&mut os2, 0);
    for val in [650_i16, 600, 0, 75, 650, 600, 0, 350, 50, 250, 0] {
        push_i16(&mut os2, val);
    }
    os2.extend_from_slice(&[0; 10]);
    push_u32(&mut os2, 0x0000_0001);
    push_u32(&mut os2, 0x0100_0000);
    push_u32(&mut os2, 0);
    push_u32(&mut os2, 0);
    os2.extend_from_slice(b"GLYF");
    push_u16(&mut os2, 0x00C0);
    push_u16(&mut os2, 0x0041);
    push_u16(&mut os2, 0xFFFF);
    push_i16(&mut os2, 800);
    push_i16(&mut os2, -200);
    push_i16(&mut os2, 0);
    push_u16(&mut os2, 850);
    push_u16(&mut os2, 250);
    push_u32(&mut os2, 0x0008_0001);
    push_u32(&mut os2, 0);
    push_i16(&mut os2, 500);
    push_i16(&mut os2, 700);
    push_u16(&mut os2, 0);
    push_u16(&mut os2, 0x20);
    push_u16(&mut os2, 1);

    let name = build_name_table(&[
        (3, 1, 0x0409, 1, "Glyfo Test"),
        (3, 1, 0x0409, 2, "Regular"),
        (3, 1, 0x0409, 4, "Glyfo Test Regular"),
        (3, 1, 0x0409, 6, "GlyfoTest-Regular"),
        (3, 1, 0x0409, 16, "Glyfo Test"),
        (3, 1, 0x0409, 17, "Regular"),
        (3, 1, 0x0412, 1, "글리포 테스트"),
        (3, 1, 0x0412, 2, "레귤러"),
        (3, 1, 0x0412, 4, "글리포 테스트 레귤러"),
        (3, 1, 0x0412, 16, "글리포 테스트"),
        (3, 1, 0x0412, 17, "레귤러"),
    ]);

    let mut post = Vec::new();
    push_u32(&mut post, 0x0003_0000);
    push_u32(&mut post, 0);
    push_i16(&mut post, -100);
    push_i16(&mut post, 50);
    for _ in 0..5 {
        push_u32(&mut post, 0);
    }

    vec![
        (b"OS/2", os2),
        (b"cmap", build_cmap_table(false)),
        (b"glyf", glyf),
        (b"head", head),
        (b"hhea", hhea),
        (b"hmtx", hmtx),
        (b"loca", loca),
        (b"maxp", maxp),
        (b"name", name),
        (b"post", post),
    ]
}

fn assemble_sfnt(mut tables: Vec<(&'static [u8; 4], Vec<u8>)>) -> Vec<u8> {
    tables.sort_by_key(|(tag, _)| *tag);

    let num_tables = u16::try_from(tables.len()).expect("table count fits u16");
    let mut search_range = 16_u16;
    let mut entry_selector = 0_u16;
    while search_range * 2 <= num_tables * 16 {
        search_range *= 2;
        entry_selector += 1;
    }
    let range_shift = num_tables * 16 - search_range;

    let mut font = Vec::new();
    push_u32(&mut font, 0x0001_0000);
    push_u16(&mut font, num_tables);
    push_u16(&mut font, search_range);
    push_u16(&mut font, entry_selector);
    push_u16(&mut font, range_shift);

    let mut offset = 12 + usize::from(num_tables) * 16;
    let mut head_offset = None;
    let mut padded_tables = Vec::new();
    for (tag, data) in tables {
        if tag == b"head" {
            head_offset = Some(offset);
        }
        font.extend_from_slice(tag);
        push_u32(&mut font, table_checksum(&data));
        push_u32(&mut font, u32::try_from(offset).expect("offset fits u32"));
        push_u32(&mut font, u32::try_from(data.len()).expect("len fits u32"));
        let padded = pad4(data);
        offset += padded.len();
        padded_tables.push(padded);
    }
    for padded in padded_tables {
        font.extend_from_slice(&padded);
    }

    if let Some(head_offset) = head_offset {
        let adjustment = 0xB1B0_AFBA_u32.wrapping_sub(table_checksum(&font));
        font[head_offset + 8..head_offset + 12].copy_from_slice(&adjustment.to_be_bytes());
    }
    font
}

pub fn synthetic_ttf() -> Vec<u8> {
    assemble_sfnt(base_tables())
}

pub fn synthetic_ttf_with_truncated_maxp() -> Vec<u8> {
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"maxp" {
            *data = vec![0x00, 0x01];
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_v1_short_maxp() -> Vec<u8> {
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"maxp" {
            *data = vec![0x00, 0x01, 0x00, 0x00, 0x00, 0x05];
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_truncated_cmap() -> Vec<u8> {
    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 1);
    push_u16(&mut cmap, 3);
    push_u16(&mut cmap, 1);
    push_u32(&mut cmap, 12);
    // Truncated Format 4 subtable header (only 4 bytes instead of 14+).
    push_u16(&mut cmap, 4);
    push_u16(&mut cmap, 32);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"cmap" {
            *data = cmap;
            break;
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_oob_cmap_gid() -> Vec<u8> {
    // Map U+0028 '(' -> gid 1 and bidi mirror U+0029 ')' -> out-of-range gid 99.
    let seg_count = 3_u16;
    let mut fmt4 = Vec::new();
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 16 + seg_count * 8);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, seg_count * 2);
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 1);
    push_u16(&mut fmt4, seg_count * 2 - 4);
    for end in [0x0028_u16, 0x0029_u16, 0xFFFF_u16] {
        push_u16(&mut fmt4, end);
    }
    push_u16(&mut fmt4, 0);
    for start in [0x0028_u16, 0x0029_u16, 0xFFFF_u16] {
        push_u16(&mut fmt4, start);
    }
    for delta in [
        1_u16.wrapping_sub(0x0028),
        99_u16.wrapping_sub(0x0029),
        1_u16,
    ] {
        push_u16(&mut fmt4, delta);
    }
    for _ in 0..seg_count {
        push_u16(&mut fmt4, 0);
    }

    let fmt4_off = 4_u32 + 8;
    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 1);
    push_u16(&mut cmap, 3);
    push_u16(&mut cmap, 1);
    push_u32(&mut cmap, fmt4_off);
    cmap.extend_from_slice(&fmt4);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"cmap" {
            *data = cmap;
            break;
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_mac_roman_names() -> Vec<u8> {
    synthetic_ttf_with_custom_names(&[
        (1, 0, 0x0000, 1, "Mac Roman"),
        (1, 0, 0x0000, 2, "Regular"),
        (1, 0, 0x0000, 4, "Mac Roman Regular"),
        (1, 0, 0x0000, 6, "MacRoman-Regular"),
    ])
}

pub fn synthetic_ttf_without_table(removed_tag: [u8; 4]) -> Vec<u8> {
    let tables = base_tables()
        .into_iter()
        .filter(|(tag, _)| **tag != removed_tag)
        .collect();
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_uvs() -> Vec<u8> {
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"cmap" {
            *data = build_cmap_table(true);
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_custom_names(records: &[(u16, u16, u16, u16, &str)]) -> Vec<u8> {
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"name" {
            *data = build_name_table(records);
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_gsub() -> Vec<u8> {
    let mut tables = base_tables();
    tables.push((b"GSUB", build_gsub_table()));
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_oob_format12_gid() -> Vec<u8> {
    // Format 12 cmap mapping '(' -> gid 1 and bidi mirror ')' -> out-of-range gid 99.
    let groups = [(0x0028_u32, 0x0028_u32, 1_u32), (0x0029, 0x0029, 99)];
    let mut fmt12 = Vec::new();
    let fmt12_len = 16 + u32::try_from(groups.len()).expect("group count fits u32") * 12;
    push_u16(&mut fmt12, 12);
    push_u16(&mut fmt12, 0);
    push_u32(&mut fmt12, fmt12_len);
    push_u32(&mut fmt12, 0);
    push_u32(
        &mut fmt12,
        u32::try_from(groups.len()).expect("group count fits u32"),
    );
    for (start, end, gid) in groups {
        push_u32(&mut fmt12, start);
        push_u32(&mut fmt12, end);
        push_u32(&mut fmt12, gid);
    }

    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 1);
    push_u16(&mut cmap, 3);
    push_u16(&mut cmap, 10);
    push_u32(&mut cmap, 12);
    cmap.extend_from_slice(&fmt12);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"cmap" {
            *data = cmap;
            break;
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_truncated_format12_cmap() -> Vec<u8> {
    // Format 12 cmap declaring numGroups = 1 with no group bytes.
    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 1);
    push_u16(&mut cmap, 3);
    push_u16(&mut cmap, 10);
    push_u32(&mut cmap, 12);
    push_u16(&mut cmap, 12);
    push_u16(&mut cmap, 0);
    push_u32(&mut cmap, 16);
    push_u32(&mut cmap, 0);
    push_u32(&mut cmap, 1);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"cmap" {
            *data = cmap;
            break;
        }
    }
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_fvar_and_custom_names(records: &[(u16, u16, u16, u16, &str)]) -> Vec<u8> {
    // Minimal spec-valid 36-byte fvar table: wght [100, 400, 900], axisNameID = 256.
    let mut fvar = Vec::new();
    push_u16(&mut fvar, 1);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 16);
    push_u16(&mut fvar, 2);
    push_u16(&mut fvar, 1);
    push_u16(&mut fvar, 20);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 8);
    fvar.extend_from_slice(b"wght");
    push_u32(&mut fvar, 100 << 16);
    push_u32(&mut fvar, 400 << 16);
    push_u32(&mut fvar, 900 << 16);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 256);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"name" {
            *data = build_name_table(records);
        }
    }
    tables.push((b"fvar", fvar));
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_oob_uvs_gid() -> Vec<u8> {
    // Format 14 mapping (U+0041 'A', U+FE00 VS1) -> out-of-range gid 99 (numGlyphs = 5).
    let mut uvs_table = Vec::new();
    push_u16(&mut uvs_table, 14);
    push_u32(&mut uvs_table, 30);
    push_u32(&mut uvs_table, 1);
    push_u24(&mut uvs_table, 0x0000_FE00);
    push_u32(&mut uvs_table, 0);
    push_u32(&mut uvs_table, 21);
    push_u32(&mut uvs_table, 1);
    push_u24(&mut uvs_table, 0x0000_0041);
    push_u16(&mut uvs_table, 99);

    let mut cmap = build_cmap_table(false);
    let record_count = 5_u16;
    let delta = 8_u32;
    cmap[2..4].copy_from_slice(&record_count.to_be_bytes());
    let mut new_cmap = cmap[..4].to_vec();
    for i in 0..4_usize {
        let base = 4 + i * 8;
        let plat = u16::from_be_bytes([cmap[base], cmap[base + 1]]);
        let enc = u16::from_be_bytes([cmap[base + 2], cmap[base + 3]]);
        let off = u32::from_be_bytes([
            cmap[base + 4],
            cmap[base + 5],
            cmap[base + 6],
            cmap[base + 7],
        ]);
        push_u16(&mut new_cmap, plat);
        push_u16(&mut new_cmap, enc);
        push_u32(&mut new_cmap, off + delta);
    }
    let uvs_off = u32::try_from(cmap.len()).expect("cmap len fits u32") + delta;
    push_u16(&mut new_cmap, 0);
    push_u16(&mut new_cmap, 5);
    push_u32(&mut new_cmap, uvs_off);
    new_cmap.extend_from_slice(&cmap[36..]);
    new_cmap.extend_from_slice(&uvs_table);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"cmap" {
            *data = new_cmap;
            break;
        }
    }
    assemble_sfnt(tables)
}

fn build_format13_subtable(groups: &[(u32, u32, u32)]) -> Vec<u8> {
    let mut sub = Vec::new();
    let count = u32::try_from(groups.len()).expect("group count fits u32");
    push_u16(&mut sub, 13);
    push_u16(&mut sub, 0);
    push_u32(&mut sub, 16 + count * 12);
    push_u32(&mut sub, 0);
    push_u32(&mut sub, count);
    for &(start, end, gid) in groups {
        push_u32(&mut sub, start);
        push_u32(&mut sub, end);
        push_u32(&mut sub, gid);
    }
    sub
}

fn build_single_subtable_cmap(platform: u16, encoding: u16, subtable: &[u8]) -> Vec<u8> {
    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 1);
    push_u16(&mut cmap, platform);
    push_u16(&mut cmap, encoding);
    push_u32(&mut cmap, 12);
    cmap.extend_from_slice(subtable);
    cmap
}

fn with_replaced_table(target_tag: [u8; 4], new_data: Vec<u8>) -> Vec<u8> {
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if **tag == target_tag {
            *data = new_data;
            break;
        }
    }
    assemble_sfnt(tables)
}

fn build_format4_two_seg(seg0_range_offset: u16, glyph_array: &[u16], extra_len: u16) -> Vec<u8> {
    let seg_count = 2_u16;
    let base_len = 16 + seg_count * 8;
    let array_bytes = u16::try_from(glyph_array.len() * 2).expect("glyph array fits u16");
    let mut fmt4 = Vec::new();
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, base_len + array_bytes + extra_len);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, seg_count * 2);
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 1);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0x0041);
    push_u16(&mut fmt4, 0xFFFF);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0x0041);
    push_u16(&mut fmt4, 0xFFFF);
    push_i16(&mut fmt4, 0);
    push_i16(&mut fmt4, 1);
    push_u16(&mut fmt4, seg0_range_offset);
    push_u16(&mut fmt4, 0);
    for &gid in glyph_array {
        push_u16(&mut fmt4, gid);
    }
    fmt4
}

pub fn synthetic_ttf_with_format13_only() -> Vec<u8> {
    let fmt13 = build_format13_subtable(&[(0x0041, 0x0041, 1)]);
    with_replaced_table(*b"cmap", build_single_subtable_cmap(3, 10, &fmt13))
}

pub fn synthetic_ttf_with_format4_and_format13() -> Vec<u8> {
    // (3, 1) Format 4 maps only U+0041 -> gid 1; (3, 10) Format 13 maps U+0041..=U+0042 -> gid 1.
    let mut fmt4 = Vec::new();
    let seg_count = 2_u16;
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 16 + seg_count * 8);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, seg_count * 2);
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 1);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0x0041);
    push_u16(&mut fmt4, 0xFFFF);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0x0041);
    push_u16(&mut fmt4, 0xFFFF);
    push_i16(&mut fmt4, 1_i16 - 0x0041);
    push_i16(&mut fmt4, 1);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0);

    let fmt13 = build_format13_subtable(&[(0x0041, 0x0042, 1)]);
    let fmt4_off = 20_u32;
    let fmt13_off = fmt4_off + u32::try_from(fmt4.len()).expect("fmt4 fits u32");

    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 2);
    push_u16(&mut cmap, 3);
    push_u16(&mut cmap, 1);
    push_u32(&mut cmap, fmt4_off);
    push_u16(&mut cmap, 3);
    push_u16(&mut cmap, 10);
    push_u32(&mut cmap, fmt13_off);
    cmap.extend_from_slice(&fmt4);
    cmap.extend_from_slice(&fmt13);
    with_replaced_table(*b"cmap", cmap)
}

pub fn synthetic_ttf_with_windows_symbol_cmap() -> Vec<u8> {
    let mut fmt4 = Vec::new();
    let seg_count = 2_u16;
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 16 + seg_count * 8);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, seg_count * 2);
    push_u16(&mut fmt4, 4);
    push_u16(&mut fmt4, 1);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0xF041);
    push_u16(&mut fmt4, 0xFFFF);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0xF041);
    push_u16(&mut fmt4, 0xFFFF);
    push_i16(
        &mut fmt4,
        i16::from_ne_bytes(1_u16.wrapping_sub(0xF041).to_ne_bytes()),
    );
    push_i16(&mut fmt4, 1);
    push_u16(&mut fmt4, 0);
    push_u16(&mut fmt4, 0);
    with_replaced_table(*b"cmap", build_single_subtable_cmap(3, 0, &fmt4))
}

pub fn synthetic_ttf_with_format12_and_dmap_override() -> Vec<u8> {
    let build_fmt12 = |gid: u32| {
        let mut fmt12 = Vec::new();
        push_u16(&mut fmt12, 12);
        push_u16(&mut fmt12, 0);
        push_u32(&mut fmt12, 28);
        push_u32(&mut fmt12, 0);
        push_u32(&mut fmt12, 1);
        push_u32(&mut fmt12, 0x0041);
        push_u32(&mut fmt12, 0x0041);
        push_u32(&mut fmt12, gid);
        fmt12
    };
    let cmap = build_single_subtable_cmap(3, 10, &build_fmt12(1));
    let dmap = build_single_subtable_cmap(3, 10, &build_fmt12(2));
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"cmap" {
            *data = cmap;
            break;
        }
    }
    tables.push((b"DMAP", dmap));
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_format4_missing_glyph_array_entry() -> Vec<u8> {
    let fmt4 = build_format4_two_seg(4, &[], 0);
    with_replaced_table(*b"cmap", build_single_subtable_cmap(3, 1, &fmt4))
}

pub fn synthetic_ttf_with_format4_before_glyph_array_offset() -> Vec<u8> {
    let fmt4 = build_format4_two_seg(2, &[1], 0);
    with_replaced_table(*b"cmap", build_single_subtable_cmap(3, 1, &fmt4))
}

pub fn synthetic_ttf_with_format4_unaligned_offset() -> Vec<u8> {
    let fmt4 = build_format4_two_seg(5, &[1], 0);
    with_replaced_table(*b"cmap", build_single_subtable_cmap(3, 1, &fmt4))
}

pub fn synthetic_ttf_with_truncated_format4_followed_by_format2() -> Vec<u8> {
    // Format 4 declares length 32 (0 glyphIdArray entries) with idRangeOffset = 4.
    // The adjacent Format 2 subtable starts with u16(2), which would be misread as GID 2.
    let fmt4 = build_format4_two_seg(4, &[], 0);
    let mut fmt2 = Vec::new();
    push_u16(&mut fmt2, 2);
    push_u16(&mut fmt2, 524);
    push_u16(&mut fmt2, 0);
    fmt2.resize(524, 0);

    let fmt4_off = 20_u32;
    let fmt2_off = fmt4_off + u32::try_from(fmt4.len()).expect("fmt4 fits u32");
    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 2);
    push_u16(&mut cmap, 1);
    push_u16(&mut cmap, 1);
    push_u32(&mut cmap, fmt2_off);
    push_u16(&mut cmap, 3);
    push_u16(&mut cmap, 1);
    push_u32(&mut cmap, fmt4_off);
    cmap.extend_from_slice(&fmt4);
    cmap.extend_from_slice(&fmt2);
    with_replaced_table(*b"cmap", cmap)
}

fn build_cmap_with_uvs_subtable(uvs_table: &[u8]) -> Vec<u8> {
    let mut cmap = build_cmap_table(false);
    let record_count = 5_u16;
    let delta = 8_u32;
    cmap[2..4].copy_from_slice(&record_count.to_be_bytes());
    let mut new_cmap = cmap[..4].to_vec();
    for i in 0..4_usize {
        let base = 4 + i * 8;
        let plat = u16::from_be_bytes([cmap[base], cmap[base + 1]]);
        let enc = u16::from_be_bytes([cmap[base + 2], cmap[base + 3]]);
        let off = u32::from_be_bytes([
            cmap[base + 4],
            cmap[base + 5],
            cmap[base + 6],
            cmap[base + 7],
        ]);
        push_u16(&mut new_cmap, plat);
        push_u16(&mut new_cmap, enc);
        push_u32(&mut new_cmap, off + delta);
    }
    let uvs_off = u32::try_from(cmap.len()).expect("cmap len fits u32") + delta;
    push_u16(&mut new_cmap, 0);
    push_u16(&mut new_cmap, 5);
    push_u32(&mut new_cmap, uvs_off);
    new_cmap.extend_from_slice(&cmap[36..]);
    new_cmap.extend_from_slice(uvs_table);
    new_cmap
}

pub fn synthetic_ttf_with_format15_uvs() -> Vec<u8> {
    // Format 15 mapping (U+0041 'A', U+FE00 VS1) -> 24-bit gid 2.
    let mut uvs = Vec::new();
    push_u16(&mut uvs, 15);
    push_u32(&mut uvs, 31);
    push_u32(&mut uvs, 1);
    push_u24(&mut uvs, 0x0000_FE00);
    push_u32(&mut uvs, 0);
    push_u32(&mut uvs, 21);
    push_u32(&mut uvs, 1);
    push_u24(&mut uvs, 0x0000_0041);
    push_u24(&mut uvs, 2);
    with_replaced_table(*b"cmap", build_cmap_with_uvs_subtable(&uvs))
}

pub fn synthetic_ttf_with_truncated_format15_uvs() -> Vec<u8> {
    // Format 15 NonDefaultUvs declares 1 mapping with no mapping bytes.
    let mut uvs = Vec::new();
    push_u16(&mut uvs, 15);
    push_u32(&mut uvs, 25);
    push_u32(&mut uvs, 1);
    push_u24(&mut uvs, 0x0000_FE00);
    push_u32(&mut uvs, 0);
    push_u32(&mut uvs, 21);
    push_u32(&mut uvs, 1);
    with_replaced_table(*b"cmap", build_cmap_with_uvs_subtable(&uvs))
}

pub fn synthetic_ttf_with_stat_and_gsub_feature_params_names(
    records: &[(u16, u16, u16, u16, &str)],
) -> Vec<u8> {
    // STAT v1.1: axis nameID=257, axisValue nameID=258, elidedFallbackNameID=259.
    let mut stat = Vec::new();
    push_u16(&mut stat, 1);
    push_u16(&mut stat, 1);
    push_u16(&mut stat, 8);
    push_u16(&mut stat, 1);
    push_u32(&mut stat, 20);
    push_u16(&mut stat, 1);
    push_u32(&mut stat, 28);
    push_u16(&mut stat, 259);
    stat.extend_from_slice(b"wght");
    push_u16(&mut stat, 257);
    push_u16(&mut stat, 0);
    push_u16(&mut stat, 2);
    push_u16(&mut stat, 1);
    push_u16(&mut stat, 0);
    push_u16(&mut stat, 0);
    push_u16(&mut stat, 258);
    push_u32(&mut stat, 400 << 16);

    // GSUB v1.0: ss01 feature with StylisticSetParams uiNameID=260.
    let mut gsub = Vec::new();
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 10);
    push_u16(&mut gsub, 30);
    push_u16(&mut gsub, 48);
    // ScriptList (offset 10, ends at 30).
    push_u16(&mut gsub, 1);
    gsub.extend_from_slice(b"DFLT");
    push_u16(&mut gsub, 8);
    push_u16(&mut gsub, 4);
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 0xFFFF);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);
    // FeatureList (offset 30, ends at 48).
    push_u16(&mut gsub, 1);
    gsub.extend_from_slice(b"ss01");
    push_u16(&mut gsub, 8);
    push_u16(&mut gsub, 6);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);
    // StylisticSetParams (offset 44).
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 260);
    // LookupList (offset 48).
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 4);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 0);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 8);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 6);
    push_i16(&mut gsub, 1);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 1);
    push_u16(&mut gsub, 1);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"name" {
            *data = build_name_table(records);
            break;
        }
    }
    tables.push((b"GSUB", gsub));
    tables.push((b"STAT", stat));
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_duplicate_uvs_subtables(format14_first: bool) -> Vec<u8> {
    let mut fmt12 = Vec::new();
    push_u16(&mut fmt12, 12);
    push_u16(&mut fmt12, 0);
    push_u32(&mut fmt12, 28);
    push_u32(&mut fmt12, 0);
    push_u32(&mut fmt12, 1);
    push_u32(&mut fmt12, 0x0041);
    push_u32(&mut fmt12, 0x0042);
    push_u32(&mut fmt12, 1);

    let build_default_uvs = |format: u16| {
        let mut uvs = Vec::new();
        push_u16(&mut uvs, format);
        push_u32(&mut uvs, 29);
        push_u32(&mut uvs, 1);
        push_u24(&mut uvs, 0x0000_FE00);
        push_u32(&mut uvs, 21);
        push_u32(&mut uvs, 0);
        push_u32(&mut uvs, 1);
        push_u24(&mut uvs, 0x0000_0041);
        uvs.push(0);
        uvs
    };

    let (first_uvs, second_uvs) = if format14_first {
        (build_default_uvs(14), build_default_uvs(15))
    } else {
        (build_default_uvs(15), build_default_uvs(14))
    };

    let first_off = 4_u32 + 3 * 8;
    let second_off = first_off + u32::try_from(first_uvs.len()).expect("uvs len fits u32");
    let fmt12_off = second_off + u32::try_from(second_uvs.len()).expect("uvs len fits u32");

    let mut cmap = Vec::new();
    push_u16(&mut cmap, 0);
    push_u16(&mut cmap, 3);
    for (plat, enc, off) in [(0, 5, first_off), (0, 5, second_off), (3, 10, fmt12_off)] {
        push_u16(&mut cmap, plat);
        push_u16(&mut cmap, enc);
        push_u32(&mut cmap, off);
    }
    cmap.extend_from_slice(&first_uvs);
    cmap.extend_from_slice(&second_uvs);
    cmap.extend_from_slice(&fmt12);
    with_replaced_table(*b"cmap", cmap)
}

pub fn synthetic_ttf_with_corrupt_preferred_name() -> Vec<u8> {
    let valid_records = [
        (3_u16, 1_u16, 0x0409_u16, 1_u16, "Var Family"),
        (3, 1, 0x0409, 2, "Regular"),
        (3, 1, 0x0409, 4, "Var Family Regular"),
        (3, 1, 0x0409, 6, "VarFamily-Regular"),
        (3, 1, 0x0411, 256, "ウェイト"),
    ];
    let mut rows: Vec<(u16, u16, u16, u16, u16, u16)> = Vec::new();
    let mut string_data = Vec::new();
    for (plat, enc, lang, id, text) in valid_records {
        let off = u16::try_from(string_data.len()).expect("offset fits u16");
        for unit in text.encode_utf16() {
            push_u16(&mut string_data, unit);
        }
        let len = u16::try_from(string_data.len()).expect("len fits u16") - off;
        rows.push((plat, enc, lang, id, len, off));
    }
    // Corrupt English ID 256 record pointing out of bounds (0xFFFE).
    rows.push((3, 1, 0x0409, 256, 4, 0xFFFE));
    rows.sort_by_key(|(plat, enc, lang, id, _, _)| (*plat, *enc, *lang, *id));

    let count = u16::try_from(rows.len()).expect("count fits u16");
    let storage_offset = 6 + count * 12;
    let mut name = Vec::new();
    push_u16(&mut name, 0);
    push_u16(&mut name, count);
    push_u16(&mut name, storage_offset);
    for (plat, enc, lang, id, len, off) in rows {
        push_u16(&mut name, plat);
        push_u16(&mut name, enc);
        push_u16(&mut name, lang);
        push_u16(&mut name, id);
        push_u16(&mut name, len);
        push_u16(&mut name, off);
    }
    name.extend_from_slice(&string_data);

    let mut fvar = Vec::new();
    push_u16(&mut fvar, 1);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 16);
    push_u16(&mut fvar, 2);
    push_u16(&mut fvar, 1);
    push_u16(&mut fvar, 20);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 8);
    fvar.extend_from_slice(b"wght");
    push_u32(&mut fvar, 100 << 16);
    push_u32(&mut fvar, 400 << 16);
    push_u32(&mut fvar, 900 << 16);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 256);

    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"name" {
            *data = name;
            break;
        }
    }
    tables.push((b"fvar", fvar));
    assemble_sfnt(tables)
}

fn build_wght_fvar() -> Vec<u8> {
    let mut fvar = Vec::new();
    push_u16(&mut fvar, 1);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 16);
    push_u16(&mut fvar, 2);
    push_u16(&mut fvar, 1);
    push_u16(&mut fvar, 20);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 8);
    fvar.extend_from_slice(b"wght");
    push_u32(&mut fvar, 100 << 16);
    push_u32(&mut fvar, 400 << 16);
    push_u32(&mut fvar, 900 << 16);
    push_u16(&mut fvar, 0);
    push_u16(&mut fvar, 256);
    fvar
}

type RawNameSpec<'a> = (u16, u16, u16, u16, Option<&'a str>, u16, u16);

fn build_raw_name_table(records: &[RawNameSpec<'_>]) -> Vec<u8> {
    let mut rows: Vec<(u16, u16, u16, u16, u16, u16)> = Vec::new();
    let mut string_data = Vec::new();
    for &(plat, enc, lang, id, text, raw_len, raw_off) in records {
        if let Some(text) = text {
            let off = u16::try_from(string_data.len()).expect("offset fits u16");
            for unit in text.encode_utf16() {
                push_u16(&mut string_data, unit);
            }
            let len = u16::try_from(string_data.len()).expect("len fits u16") - off;
            rows.push((plat, enc, lang, id, len, off));
        } else {
            rows.push((plat, enc, lang, id, raw_len, raw_off));
        }
    }
    rows.sort_by_key(|(plat, enc, lang, id, _, _)| (*plat, *enc, *lang, *id));

    let count = u16::try_from(rows.len()).expect("count fits u16");
    let storage_offset = 6 + count * 12;
    let mut name = Vec::new();
    push_u16(&mut name, 0);
    push_u16(&mut name, count);
    push_u16(&mut name, storage_offset);
    for (plat, enc, lang, id, len, off) in rows {
        push_u16(&mut name, plat);
        push_u16(&mut name, enc);
        push_u16(&mut name, lang);
        push_u16(&mut name, id);
        push_u16(&mut name, len);
        push_u16(&mut name, off);
    }
    name.extend_from_slice(&string_data);
    name
}

pub fn synthetic_ttf_with_duplicate_name_keys_fvar() -> Vec<u8> {
    let name = build_raw_name_table(&[
        (3, 1, 0x0409, 1, Some(""), 0, 0),
        (3, 1, 0x0409, 1, Some("Dup Family"), 0, 0),
        (3, 1, 0x0409, 2, Some("Regular"), 0, 0),
        (3, 1, 0x0409, 4, Some("Dup Family Regular"), 0, 0),
        (3, 1, 0x0409, 6, Some("DupFamily-Regular"), 0, 0),
        (3, 1, 0x0409, 256, Some(""), 0, 0),
        (3, 1, 0x0409, 256, Some("Weight"), 0, 0),
        (3, 1, 0x0411, 1, Some("重複"), 0, 0),
        (3, 1, 0x0411, 256, Some("ウェイト"), 0, 0),
    ]);
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"name" {
            *data = name;
            break;
        }
    }
    tables.push((b"fvar", build_wght_fvar()));
    assemble_sfnt(tables)
}

pub fn synthetic_ttf_with_duplicate_corrupt_name_key_fvar() -> Vec<u8> {
    let name = build_raw_name_table(&[
        (3, 1, 0x0409, 1, Some("Dup Family"), 0, 0),
        (3, 1, 0x0409, 2, Some("Regular"), 0, 0),
        (3, 1, 0x0409, 4, Some("Dup Family Regular"), 0, 0),
        (3, 1, 0x0409, 6, Some("DupFamily-Regular"), 0, 0),
        (3, 1, 0x0409, 256, None, 4, 0xFFFE),
        (3, 1, 0x0409, 256, Some("Weight"), 0, 0),
        (3, 1, 0x0411, 256, Some("ウェイト"), 0, 0),
    ]);
    let mut tables = base_tables();
    for (tag, data) in &mut tables {
        if *tag == b"name" {
            *data = name;
            break;
        }
    }
    tables.push((b"fvar", build_wght_fvar()));
    assemble_sfnt(tables)
}

#[derive(Clone, Copy)]
enum Format1Payload<'a> {
    Utf16(&'a str),
    Raw(&'a [u8]),
}

fn build_format1_name_table(
    entries: &[(u16, u16, u16, u16, Format1Payload<'_>)],
    lang_tag: &str,
) -> Vec<u8> {
    let mut string_data = Vec::new();
    let mut rows: Vec<(u16, u16, u16, u16, u16, u16)> = Vec::new();
    for &(plat, enc, lang, id, ref payload) in entries {
        let off = u16::try_from(string_data.len()).expect("offset fits u16");
        match payload {
            Format1Payload::Utf16(text) => {
                for unit in text.encode_utf16() {
                    push_u16(&mut string_data, unit);
                }
            }
            Format1Payload::Raw(bytes) => string_data.extend_from_slice(bytes),
        }
        let len = u16::try_from(string_data.len()).expect("len fits u16") - off;
        rows.push((plat, enc, lang, id, len, off));
    }
    rows.sort_by_key(|(plat, enc, lang, id, _, _)| (*plat, *enc, *lang, *id));

    let tag_off = u16::try_from(string_data.len()).expect("offset fits u16");
    for unit in lang_tag.encode_utf16() {
        push_u16(&mut string_data, unit);
    }
    let tag_len = u16::try_from(string_data.len()).expect("len fits u16") - tag_off;

    let count = u16::try_from(rows.len()).expect("count fits u16");
    let storage_offset = 6 + count * 12 + 2 + 4;
    let mut name = Vec::new();
    push_u16(&mut name, 1);
    push_u16(&mut name, count);
    push_u16(&mut name, storage_offset);
    for (plat, enc, lang, id, len, off) in rows {
        push_u16(&mut name, plat);
        push_u16(&mut name, enc);
        push_u16(&mut name, lang);
        push_u16(&mut name, id);
        push_u16(&mut name, len);
        push_u16(&mut name, off);
    }
    push_u16(&mut name, 1);
    push_u16(&mut name, tag_len);
    push_u16(&mut name, tag_off);
    name.extend_from_slice(&string_data);
    with_replaced_table(*b"name", name)
}

pub fn synthetic_ttf_with_format1_lang_tag_names(include_english: bool, lang_tag: &str) -> Vec<u8> {
    let mut entries = vec![(
        3_u16,
        1_u16,
        0x8000_u16,
        1_u16,
        Format1Payload::Utf16("글리포 테스트"),
    )];
    if include_english {
        entries.push((3, 1, 0x0409, 1, Format1Payload::Utf16("Glyfo Test")));
    }
    entries.extend_from_slice(&[
        (3, 1, 0x0409, 2, Format1Payload::Utf16("Regular")),
        (3, 1, 0x0409, 4, Format1Payload::Utf16("Glyfo Test Regular")),
        (3, 1, 0x0409, 6, Format1Payload::Utf16("GlyfoTest-Regular")),
    ]);
    build_format1_name_table(&entries, lang_tag)
}

pub fn synthetic_ttf_with_format1_and_opaque_mac_japanese(lang_tag: &str) -> Vec<u8> {
    build_format1_name_table(
        &[
            (1, 1, 11, 1, Format1Payload::Raw(b"MacJP")),
            (3, 1, 0x8000, 1, Format1Payload::Utf16("Example")),
            (3, 1, 0x0409, 2, Format1Payload::Utf16("Regular")),
            (3, 1, 0x0409, 4, Format1Payload::Utf16("Example Regular")),
            (3, 1, 0x0409, 6, Format1Payload::Utf16("Example-Regular")),
        ],
        lang_tag,
    )
}

pub fn synthetic_ttf_with_format1_ko_and_windows_ucs4_ko() -> Vec<u8> {
    build_format1_name_table(
        &[
            (3, 1, 0x0409, 1, Format1Payload::Utf16("Glyfo Test")),
            (3, 1, 0x0409, 2, Format1Payload::Utf16("Regular")),
            (3, 1, 0x0409, 4, Format1Payload::Utf16("Glyfo Test Regular")),
            (3, 1, 0x0409, 6, Format1Payload::Utf16("GlyfoTest-Regular")),
            (3, 10, 0x0412, 1, Format1Payload::Utf16("기본")),
            (3, 1, 0x8000, 1, Format1Payload::Utf16("태그")),
        ],
        "ko-KR",
    )
}

pub fn synthetic_ttf_with_mixed_case_format1_ko_id16(lang_tag: &str) -> Vec<u8> {
    build_format1_name_table(
        &[
            (3, 1, 0x0409, 1, Format1Payload::Utf16("Glyfo Test")),
            (3, 1, 0x0412, 1, Format1Payload::Utf16("기본 미디엄")),
            (3, 1, 0x0409, 2, Format1Payload::Utf16("Regular")),
            (3, 1, 0x0409, 4, Format1Payload::Utf16("Glyfo Test Regular")),
            (3, 1, 0x0409, 6, Format1Payload::Utf16("GlyfoTest-Regular")),
            (3, 1, 0x8000, 16, Format1Payload::Utf16("기본")),
        ],
        lang_tag,
    )
}
