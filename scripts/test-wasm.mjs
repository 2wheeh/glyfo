import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as wasmMod from '../crates/glyfo-wasm/pkg/glyfo_wasm.js';

const { default: init, FontSession } = wasmMod;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WASM_PATH = path.join(REPO_ROOT, 'crates', 'glyfo-wasm', 'pkg', 'glyfo_wasm_bg.wasm');

const SYNTHETIC_WOFF2 = new Uint8Array(
  Buffer.from(
    'd09GMgABAAAAAAG4AAoAAAAABBgAAAFwAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAAgQAKcFoLGAABNgIkAxQEIAWCUgcgGzkDyI7UVveLlYgHau7zbXYPUeeuxJlKREUEsuqryrJQv1UI41lYQEmQxCEthcidJm1pgK0dSaSJtkQeJJIsyyjxALM4STDQ9GQ7sxczXRAeJRNSdiqcVUNWyZZjfg3DWoXfJCHgBrMXrJjlsallGfMScaHf6gUIX7P7yAUkRAxEwgJRwEBRIxZIhqJWEmSmVZUlpmJb+XhxFADNYDwgYiqmIVBFFaLwna8kgRoBjUhoRzcgAYKZlKSppg1ual1HbVMp7g++L1T9MQcmzZmkyM/kQEDg8PMvr2ub8K2+KX4AAKB8Fm/GHPUyAYGvygcQxwoAgJrwlayiyHYr4jlD4weFgBpJAAEAAE0qopAaBN0MmVbdJAP1U6vfLNp12+47tDptOwVdIVPrHEmvK7Rrdf3XHWo9NdtuJ2y1T26xLQ45bKEttjlitw0OyracGYFRlRdPXHOn+vqL/OWCp726fbv+6ptbX3ZXzgQRday8pAA=',
    'base64',
  ),
);

const ALL_CODEPOINTS = [0x0041, 0x0042, 0xac00, 0x1f600];

function buildMinimalSfnt(tables) {
  const sorted = [...tables].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const header = Buffer.alloc(12 + sorted.length * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(sorted.length, 4);
  let offset = header.length;
  const chunks = [header];
  sorted.forEach(([tag, data], index) => {
    const recOff = 12 + index * 16;
    header.write(tag, recOff, 'ascii');
    header.writeUInt32BE(offset, recOff + 8);
    header.writeUInt32BE(data.length, recOff + 12);
    const pad = (4 - (data.length % 4)) % 4;
    chunks.push(data, Buffer.alloc(pad));
    offset += data.length + pad;
  });
  return new Uint8Array(Buffer.concat(chunks));
}

function buildValidHead() {
  const head = Buffer.alloc(54);
  head.writeUInt16BE(1, 0);
  head.writeUInt32BE(0x5f0f3cf5, 12);
  head.writeUInt16BE(1000, 18);
  return head;
}

// Verify minimal export surface (only FontSession, SubsetOutput, and wasm-bindgen init helpers).
assert.deepEqual(Object.keys(wasmMod).sort(), [
  'FontSession',
  'SubsetOutput',
  'default',
  'initSync',
]);

await init({ module_or_path: readFileSync(WASM_PATH) });

const session = new FontSession(SYNTHETIC_WOFF2);
try {
  assert.equal(session.input_format(), 'woff2');
  assert.deepEqual(Array.from(session.mapped_codepoints()), ALL_CODEPOINTS);

  const meta = JSON.parse(session.metadata_json());
  assert.equal(meta.format, 'glyf');
  assert.equal(meta.glyphCount, 5);
  assert.equal(meta.names.family, 'Glyfo Test');
  assert.equal(meta.names.familyKo, '글리포 테스트');
  assert.equal(meta.names.subfamily, 'Regular');
  assert.equal(meta.names.fullName, 'Glyfo Test Regular');
  assert.equal(meta.names.postscriptName, 'GlyfoTest-Regular');
  assert.equal(meta.metrics.unitsPerEm, 1000);
  assert.equal(meta.metrics.weightClass, 400);
  assert.equal(meta.metrics.widthClass, 5);
  assert.equal(meta.metrics.isItalic, false);
  assert.equal(meta.metrics.useTypoMetrics, true);
  assert.deepEqual(meta.axes, []);

  const advances = JSON.parse(
    session.glyph_advances_json(new Uint32Array([0x0041, 0xac00, 0x005a])),
  );
  assert.equal(advances[0].advanceWidth, 650);
  assert.equal(advances[1].advanceWidth, 920);
  assert.equal(advances[2].advanceWidth, null);

  // Full match
  const fullOut = session.subset(new Uint32Array([0x0041, 0xac00]));
  let fullBytes;
  try {
    const diag = JSON.parse(fullOut.diagnostics_json());
    fullBytes = fullOut.sfnt_bytes();
    assert.ok(fullBytes.byteLength > 0);
    assert.equal(diag.emptySubset, false);
    assert.equal(diag.inputFormat, 'woff2');
    assert.equal(diag.inputBytes, SYNTHETIC_WOFF2.byteLength);
    assert.equal(diag.decodedSfntBytes, 1048);
    assert.equal(diag.subsetSfntBytes, fullBytes.byteLength);
    assert.equal(diag.matchedCount, 2);
    assert.equal(diag.missingCount, 0);
    assert.equal(diag.warning, null);
  } finally {
    fullOut.free();
  }

  // Roundtrip parity check on emitted SFNT bytes
  const reSession = new FontSession(fullBytes);
  try {
    assert.equal(reSession.input_format(), 'sfnt');
    assert.deepEqual(Array.from(reSession.mapped_codepoints()), [0x0041, 0xac00]);
    const reOut = reSession.subset(new Uint32Array([0x0041, 0x0042, 0xac00]));
    try {
      const diag = JSON.parse(reOut.diagnostics_json());
      assert.equal(diag.mappedCount, 2);
      assert.equal(diag.missingCount, 1);
      assert.deepEqual(diag.missingCodepoints, [0x0042]);
      assert.match(diag.warning, /1\/3/);
    } finally {
      reOut.free();
    }
  } finally {
    reSession.free();
  }

  // Partial missing warning
  const partialOut = session.subset(new Uint32Array([0x0041, 0x005a, 0xac00, 0xb098]));
  try {
    const diag = JSON.parse(partialOut.diagnostics_json());
    assert.equal(diag.emptySubset, false);
    assert.equal(diag.matchedCount, 2);
    assert.equal(diag.missingCount, 2);
    assert.deepEqual(diag.missingCodepoints, [0x005a, 0xb098]);
    assert.equal(diag.missingCodepointsTruncated, false);
    assert.match(diag.warning, /2\/4/);
  } finally {
    partialOut.free();
  }

  // Truncated missing sample (> 64 missing codepoints)
  const many = [0x0041];
  for (let cp = 0x4e00; cp < 0x4e46; cp += 1) many.push(cp);
  const truncOut = session.subset(new Uint32Array(many));
  try {
    const diag = JSON.parse(truncOut.diagnostics_json());
    assert.equal(diag.missingCount, 70);
    assert.equal(diag.missingCodepoints.length, 64);
    assert.equal(diag.missingCodepointsTruncated, true);
  } finally {
    truncOut.free();
  }

  // Empty request
  const emptyReqOut = session.subset(new Uint32Array([]));
  try {
    const diag = JSON.parse(emptyReqOut.diagnostics_json());
    assert.equal(diag.emptySubset, true);
    assert.equal(emptyReqOut.sfnt_bytes().byteLength, 0);
    assert.ok(diag.warning);
  } finally {
    emptyReqOut.free();
  }

  // Empty intersection
  const emptyHitOut = session.subset(new Uint32Array([0x005a, 0xb098]));
  try {
    const diag = JSON.parse(emptyHitOut.diagnostics_json());
    assert.equal(diag.emptySubset, true);
    assert.equal(emptyHitOut.sfnt_bytes().byteLength, 0);
    assert.ok(diag.warning);
  } finally {
    emptyHitOut.free();
  }

  // Custom options
  const customOut = session.subset(
    new Uint32Array([0xac00]),
    JSON.stringify({ preserveAllFeatures: false, extraFeatures: ['ss02'] }),
  );
  try {
    assert.ok(customOut.sfnt_bytes().byteLength > 0);
  } finally {
    customOut.free();
  }

  // Invalid option inputs (unknown fields, duplicate keys, arrays, primitives, malformed JSON, bad tag)
  for (const raw of [
    JSON.stringify({ retainGids: true }),
    '{"preserveAllFeatures":true,"preserveAllFeatures":false}',
    '[]',
    '[true]',
    '[true,["ss02"]]',
    'null',
    '123',
    '{bad json',
  ]) {
    assert.throws(
      () => session.subset(new Uint32Array([0x0041]), raw),
      /Invalid subset options JSON/,
    );
  }
  assert.throws(
    () => session.subset(new Uint32Array([]), JSON.stringify({ extraFeatures: ['bad'] })),
    /Invalid OpenType feature tag/,
  );
} finally {
  session.free();
}

// Container & malformed table error paths (must not trap WASM runtime).
assert.throws(() => new FontSession(new Uint8Array([0, 1, 2])), /too short/i);
assert.throws(() => new FontSession(Buffer.from('wOFFxxxx')), /WOFF1/i);
assert.throws(() => new FontSession(Buffer.from('ttcf\x00\x01\x00\x00')), /Collection/i);
assert.throws(() => new FontSession(Buffer.from('wOF2broken')), /WOFF2/i);

const truncatedMaxpSfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', Buffer.from([0x00, 0x01])],
]);
assert.throws(() => new FontSession(truncatedMaxpSfnt), /`maxp`/);

const v1ShortMaxpSfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x05])],
]);
assert.throws(() => new FontSession(v1ShortMaxpSfnt), /`maxp`/);

const validMaxp = Buffer.alloc(6);
validMaxp.writeUInt32BE(0x00005000, 0);
validMaxp.writeUInt16BE(1, 4);
const missingCmapSfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', validMaxp],
]);
assert.throws(() => new FontSession(missingCmapSfnt), /`cmap`/);

const truncatedCmap = Buffer.alloc(16);
truncatedCmap.writeUInt16BE(0, 0);
truncatedCmap.writeUInt16BE(1, 2);
truncatedCmap.writeUInt16BE(3, 4);
truncatedCmap.writeUInt16BE(1, 6);
truncatedCmap.writeUInt32BE(12, 8);
truncatedCmap.writeUInt16BE(4, 12);
truncatedCmap.writeUInt16BE(32, 14);
const truncatedCmapSfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', validMaxp],
  ['cmap', truncatedCmap],
]);
assert.throws(() => new FontSession(truncatedCmapSfnt), /`cmap`/);

// Format 12 OOB bidi mirror ('(' -> gid 1, ')' -> gid 99) must fail cleanly without trapping WASM.
const maxpFive = Buffer.alloc(6);
maxpFive.writeUInt32BE(0x00005000, 0);
maxpFive.writeUInt16BE(5, 4);
const oobFmt12Cmap = Buffer.alloc(12 + 16 + 24);
oobFmt12Cmap.writeUInt16BE(0, 0);
oobFmt12Cmap.writeUInt16BE(1, 2);
oobFmt12Cmap.writeUInt16BE(3, 4);
oobFmt12Cmap.writeUInt16BE(10, 6);
oobFmt12Cmap.writeUInt32BE(12, 8);
oobFmt12Cmap.writeUInt16BE(12, 12);
oobFmt12Cmap.writeUInt32BE(40, 16);
oobFmt12Cmap.writeUInt32BE(2, 24);
// Group 0: '(' -> gid 1
oobFmt12Cmap.writeUInt32BE(0x0028, 28);
oobFmt12Cmap.writeUInt32BE(0x0028, 32);
oobFmt12Cmap.writeUInt32BE(1, 36);
// Group 1: ')' -> gid 99 (out of range)
oobFmt12Cmap.writeUInt32BE(0x0029, 40);
oobFmt12Cmap.writeUInt32BE(0x0029, 44);
oobFmt12Cmap.writeUInt32BE(99, 48);
const oobFmt12Sfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', oobFmt12Cmap],
]);
assert.throws(() => new FontSession(oobFmt12Sfnt), /`cmap`/);

// Truncated Format 12 (numGroups = 1, no group bytes) must fail cleanly.
const truncatedFmt12Cmap = Buffer.alloc(12 + 16);
truncatedFmt12Cmap.writeUInt16BE(0, 0);
truncatedFmt12Cmap.writeUInt16BE(1, 2);
truncatedFmt12Cmap.writeUInt16BE(3, 4);
truncatedFmt12Cmap.writeUInt16BE(10, 6);
truncatedFmt12Cmap.writeUInt32BE(12, 8);
truncatedFmt12Cmap.writeUInt16BE(12, 12);
truncatedFmt12Cmap.writeUInt32BE(16, 16);
truncatedFmt12Cmap.writeUInt32BE(1, 24);
const truncatedFmt12Sfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', truncatedFmt12Cmap],
]);
assert.throws(() => new FontSession(truncatedFmt12Sfnt), /`cmap`/);

// Truncated Format 4 with idRangeOffset pointing into adjacent Format 2 header must fail cleanly.
const truncatedFmt4 = Buffer.alloc(32);
truncatedFmt4.writeUInt16BE(4, 0);
truncatedFmt4.writeUInt16BE(32, 2);
truncatedFmt4.writeUInt16BE(4, 6);
truncatedFmt4.writeUInt16BE(4, 8);
truncatedFmt4.writeUInt16BE(1, 10);
truncatedFmt4.writeUInt16BE(0x0041, 14);
truncatedFmt4.writeUInt16BE(0xffff, 16);
truncatedFmt4.writeUInt16BE(0x0041, 20);
truncatedFmt4.writeUInt16BE(0xffff, 22);
truncatedFmt4.writeInt16BE(0, 24);
truncatedFmt4.writeInt16BE(1, 26);
truncatedFmt4.writeUInt16BE(4, 28);
const adjFmt2 = Buffer.alloc(524);
adjFmt2.writeUInt16BE(2, 0);
adjFmt2.writeUInt16BE(524, 2);
const fmt4AdjFmt2Cmap = Buffer.alloc(20 + truncatedFmt4.length + adjFmt2.length);
fmt4AdjFmt2Cmap.writeUInt16BE(0, 0);
fmt4AdjFmt2Cmap.writeUInt16BE(2, 2);
fmt4AdjFmt2Cmap.writeUInt16BE(1, 4);
fmt4AdjFmt2Cmap.writeUInt16BE(1, 6);
fmt4AdjFmt2Cmap.writeUInt32BE(20 + truncatedFmt4.length, 8);
fmt4AdjFmt2Cmap.writeUInt16BE(3, 12);
fmt4AdjFmt2Cmap.writeUInt16BE(1, 14);
fmt4AdjFmt2Cmap.writeUInt32BE(20, 16);
truncatedFmt4.copy(fmt4AdjFmt2Cmap, 20);
adjFmt2.copy(fmt4AdjFmt2Cmap, 20 + truncatedFmt4.length);
const fmt4AdjFmt2Sfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', fmt4AdjFmt2Cmap],
]);
assert.throws(() => new FontSession(fmt4AdjFmt2Sfnt), /`cmap`/);

// Format 13-only font parses, but subsetting must reject instead of silently dropping cmap.
const fmt13Cmap = Buffer.alloc(12 + 16 + 12);
fmt13Cmap.writeUInt16BE(0, 0);
fmt13Cmap.writeUInt16BE(1, 2);
fmt13Cmap.writeUInt16BE(3, 4);
fmt13Cmap.writeUInt16BE(10, 6);
fmt13Cmap.writeUInt32BE(12, 8);
fmt13Cmap.writeUInt16BE(13, 12);
fmt13Cmap.writeUInt32BE(28, 16);
fmt13Cmap.writeUInt32BE(1, 24);
fmt13Cmap.writeUInt32BE(0x0041, 28);
fmt13Cmap.writeUInt32BE(0x0041, 32);
fmt13Cmap.writeUInt32BE(1, 36);
const fmt13Sfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', fmt13Cmap],
]);
const fmt13Session = new FontSession(fmt13Sfnt);
try {
  assert.throws(() => fmt13Session.subset(new Uint32Array([0x0041])), /Subset failed/);
} finally {
  fmt13Session.free();
}

// Duplicate (0,5) Format 14 + Format 15 default UVS subtables must reject rather than emit truncated UVS.
const buildDefaultUvsSub = (format) => {
  const buf = Buffer.alloc(29);
  buf.writeUInt16BE(format, 0);
  buf.writeUInt32BE(29, 2);
  buf.writeUInt32BE(1, 6);
  buf.writeUInt8(0x00, 10);
  buf.writeUInt16BE(0xfe00, 11);
  buf.writeUInt32BE(21, 13);
  buf.writeUInt32BE(1, 21);
  buf.writeUInt8(0x00, 25);
  buf.writeUInt16BE(0x0041, 26);
  return buf;
};
const dupUvs14 = buildDefaultUvsSub(14);
const dupUvs15 = buildDefaultUvsSub(15);
const dupFmt12 = Buffer.alloc(28);
dupFmt12.writeUInt16BE(12, 0);
dupFmt12.writeUInt32BE(28, 4);
dupFmt12.writeUInt32BE(1, 12);
dupFmt12.writeUInt32BE(0x0041, 16);
dupFmt12.writeUInt32BE(0x0042, 20);
dupFmt12.writeUInt32BE(1, 24);
const dupCmap = Buffer.alloc(28 + dupUvs14.length + dupUvs15.length + dupFmt12.length);
dupCmap.writeUInt16BE(0, 0);
dupCmap.writeUInt16BE(3, 2);
dupCmap.writeUInt16BE(0, 4);
dupCmap.writeUInt16BE(5, 6);
dupCmap.writeUInt32BE(28, 8);
dupCmap.writeUInt16BE(0, 12);
dupCmap.writeUInt16BE(5, 14);
dupCmap.writeUInt32BE(28 + dupUvs14.length, 16);
dupCmap.writeUInt16BE(3, 20);
dupCmap.writeUInt16BE(10, 22);
dupCmap.writeUInt32BE(28 + dupUvs14.length + dupUvs15.length, 24);
dupUvs14.copy(dupCmap, 28);
dupUvs15.copy(dupCmap, 28 + dupUvs14.length);
dupFmt12.copy(dupCmap, 28 + dupUvs14.length + dupUvs15.length);
const dupUvsSfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', dupCmap],
]);
const dupUvsSession = new FontSession(dupUvsSfnt);
try {
  assert.throws(() => dupUvsSession.subset(new Uint32Array([0x0041, 0xfe00])), /Subset failed/);
} finally {
  dupUvsSession.free();
}

const dupCmapRev = Buffer.alloc(28 + dupUvs15.length + dupUvs14.length + dupFmt12.length);
dupCmapRev.writeUInt16BE(0, 0);
dupCmapRev.writeUInt16BE(3, 2);
dupCmapRev.writeUInt16BE(0, 4);
dupCmapRev.writeUInt16BE(5, 6);
dupCmapRev.writeUInt32BE(28, 8);
dupCmapRev.writeUInt16BE(0, 12);
dupCmapRev.writeUInt16BE(5, 14);
dupCmapRev.writeUInt32BE(28 + dupUvs15.length, 16);
dupCmapRev.writeUInt16BE(3, 20);
dupCmapRev.writeUInt16BE(10, 22);
dupCmapRev.writeUInt32BE(28 + dupUvs15.length + dupUvs14.length, 24);
dupUvs15.copy(dupCmapRev, 28);
dupUvs14.copy(dupCmapRev, 28 + dupUvs15.length);
dupFmt12.copy(dupCmapRev, 28 + dupUvs15.length + dupUvs14.length);
const dupUvsRevSession = new FontSession(
  buildMinimalSfnt([
    ['head', buildValidHead()],
    ['maxp', maxpFive],
    ['cmap', dupCmapRev],
  ]),
);
try {
  assert.throws(() => dupUvsRevSession.subset(new Uint32Array([0x0041, 0xfe00])), /Subset failed/);
} finally {
  dupUvsRevSession.free();
}

// Corrupt preferred English ID 256 (offset 0xFFFE) must be excluded without dropping `name`.
const encodeUtf16Be = (text) => {
  const out = Buffer.alloc(text.length * 2);
  for (let i = 0; i < text.length; i += 1) out.writeUInt16BE(text.charCodeAt(i), i * 2);
  return out;
};
const buildNameTableRaw = (entries) => {
  const sorted = [...entries].sort(
    (a, b) => a.plat - b.plat || a.enc - b.enc || a.lang - b.lang || a.id - b.id,
  );
  const strings = [];
  let cursor = 0;
  const header = Buffer.alloc(6 + sorted.length * 12);
  header.writeUInt16BE(sorted.length, 2);
  header.writeUInt16BE(header.length, 4);
  sorted.forEach((entry, idx) => {
    const recOff = 6 + idx * 12;
    let len = entry.rawLen ?? 0;
    let off = entry.rawOff ?? cursor;
    if (entry.text !== undefined) {
      const encoded = encodeUtf16Be(entry.text);
      strings.push(encoded);
      len = encoded.length;
      off = cursor;
      cursor += encoded.length;
    }
    header.writeUInt16BE(entry.plat, recOff);
    header.writeUInt16BE(entry.enc, recOff + 2);
    header.writeUInt16BE(entry.lang, recOff + 4);
    header.writeUInt16BE(entry.id, recOff + 6);
    header.writeUInt16BE(len, recOff + 8);
    header.writeUInt16BE(off, recOff + 10);
  });
  return Buffer.concat([header, ...strings]);
};
const fvarOneAxis = Buffer.alloc(36);
fvarOneAxis.writeUInt16BE(1, 0);
fvarOneAxis.writeUInt16BE(16, 4);
fvarOneAxis.writeUInt16BE(2, 6);
fvarOneAxis.writeUInt16BE(1, 8);
fvarOneAxis.writeUInt16BE(20, 10);
fvarOneAxis.write('wght', 16, 'ascii');
fvarOneAxis.writeUInt32BE(100 << 16, 20);
fvarOneAxis.writeUInt32BE(400 << 16, 24);
fvarOneAxis.writeUInt32BE(900 << 16, 28);
fvarOneAxis.writeUInt16BE(256, 34);
const validFmt12A = Buffer.alloc(12 + 16 + 12);
validFmt12A.writeUInt16BE(12, 12);
validFmt12A.writeUInt32BE(28, 16);
validFmt12A.writeUInt32BE(1, 24);
validFmt12A.writeUInt32BE(0x0041, 28);
validFmt12A.writeUInt32BE(0x0041, 32);
validFmt12A.writeUInt32BE(1, 36);
validFmt12A.writeUInt16BE(1, 2);
validFmt12A.writeUInt16BE(3, 4);
validFmt12A.writeUInt16BE(10, 6);
validFmt12A.writeUInt32BE(12, 8);
const corruptNameSfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', validFmt12A],
  ['fvar', fvarOneAxis],
  [
    'name',
    buildNameTableRaw([
      { plat: 3, enc: 1, lang: 0x0409, id: 1, text: 'Var Family' },
      { plat: 3, enc: 1, lang: 0x0409, id: 2, text: 'Regular' },
      { plat: 3, enc: 1, lang: 0x0409, id: 256, rawLen: 4, rawOff: 0xfffe },
      { plat: 3, enc: 1, lang: 0x0411, id: 256, text: 'ウェイト' },
    ]),
  ],
]);
const corruptNameSession = new FontSession(corruptNameSfnt);
try {
  const out = corruptNameSession.subset(new Uint32Array([0x0041]));
  try {
    const outBytes = out.sfnt_bytes();
    const reopened = new FontSession(outBytes);
    try {
      const meta = JSON.parse(reopened.metadata_json());
      assert.equal(meta.names.family, 'Var Family');
    } finally {
      reopened.free();
    }
  } finally {
    out.free();
  }
} finally {
  corruptNameSession.free();
}

// Empty English family must fall back to populated Japanese family in metadata.
const emptyEnFamilySfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', validFmt12A],
  [
    'name',
    buildNameTableRaw([
      { plat: 3, enc: 1, lang: 0x0409, id: 1, text: '' },
      { plat: 3, enc: 1, lang: 0x0411, id: 1, text: '日本語' },
    ]),
  ],
]);
const emptyEnSession = new FontSession(emptyEnFamilySfnt);
try {
  const meta = JSON.parse(emptyEnSession.metadata_json());
  assert.equal(meta.names.family, '日本語');
} finally {
  emptyEnSession.free();
}

// Duplicate empty + valid English family keys must preserve the valid English family name.
const dupFamilySfnt = buildMinimalSfnt([
  ['head', buildValidHead()],
  ['maxp', maxpFive],
  ['cmap', validFmt12A],
  [
    'name',
    buildNameTableRaw([
      { plat: 3, enc: 1, lang: 0x0409, id: 1, text: '' },
      { plat: 3, enc: 1, lang: 0x0409, id: 1, text: 'Dup Family' },
      { plat: 3, enc: 1, lang: 0x0411, id: 1, text: '重複' },
    ]),
  ],
]);
const dupFamilySession = new FontSession(dupFamilySfnt);
try {
  const out = dupFamilySession.subset(new Uint32Array([0x0041]));
  try {
    const reopened = new FontSession(out.sfnt_bytes());
    try {
      const meta = JSON.parse(reopened.metadata_json());
      assert.equal(meta.names.family, 'Dup Family');
    } finally {
      reopened.free();
    }
  } finally {
    out.free();
  }
} finally {
  dupFamilySession.free();
}

// Format 1 language-tagged ko-KR names preserve familyKo with and without English family.
const buildFormat1NameEntries = (entries, langTag) => {
  const rows = [...entries].sort(
    (a, b) => a.plat - b.plat || a.enc - b.enc || a.lang - b.lang || a.id - b.id,
  );
  const strings = [];
  let cursor = 0;
  const header = Buffer.alloc(6 + rows.length * 12 + 2 + 4);
  header.writeUInt16BE(1, 0);
  header.writeUInt16BE(rows.length, 2);
  header.writeUInt16BE(header.length, 4);
  rows.forEach((entry, idx) => {
    const recOff = 6 + idx * 12;
    const enc = entry.rawBytes ?? encodeUtf16Be(entry.text);
    strings.push(enc);
    header.writeUInt16BE(entry.plat, recOff);
    header.writeUInt16BE(entry.enc, recOff + 2);
    header.writeUInt16BE(entry.lang, recOff + 4);
    header.writeUInt16BE(entry.id, recOff + 6);
    header.writeUInt16BE(enc.length, recOff + 8);
    header.writeUInt16BE(cursor, recOff + 10);
    cursor += enc.length;
  });
  const tagEnc = encodeUtf16Be(langTag);
  strings.push(tagEnc);
  const tagBase = 6 + rows.length * 12;
  header.writeUInt16BE(1, tagBase);
  header.writeUInt16BE(tagEnc.length, tagBase + 2);
  header.writeUInt16BE(cursor, tagBase + 4);
  return Buffer.concat([header, ...strings]);
};
for (const [includeEn, expectedFamily] of [
  [true, 'Glyfo Test'],
  [false, '글리포 테스트'],
]) {
  const entries = [{ plat: 3, enc: 1, lang: 0x8000, id: 1, text: '글리포 테스트' }];
  if (includeEn) entries.push({ plat: 3, enc: 1, lang: 0x0409, id: 1, text: 'Glyfo Test' });
  const f1Session = new FontSession(
    buildMinimalSfnt([
      ['head', buildValidHead()],
      ['maxp', maxpFive],
      ['cmap', validFmt12A],
      ['name', buildFormat1NameEntries(entries, 'ko-KR')],
    ]),
  );
  try {
    const out = f1Session.subset(new Uint32Array([0x0041]));
    try {
      const reopened = new FontSession(out.sfnt_bytes());
      try {
        const meta = JSON.parse(reopened.metadata_json());
        assert.equal(meta.names.family, expectedFamily);
        assert.equal(meta.names.familyKo, '글리포 테스트');
      } finally {
        reopened.free();
      }
    } finally {
      out.free();
    }
  } finally {
    f1Session.free();
  }
}

// Mixed-case BCP-47 tags match case-insensitively across ID 16 and ID 1.
for (const langTag of ['ko-KR', 'ko-kr', 'KO-KR']) {
  const caseSession = new FontSession(
    buildMinimalSfnt([
      ['head', buildValidHead()],
      ['maxp', maxpFive],
      ['cmap', validFmt12A],
      [
        'name',
        buildFormat1NameEntries(
          [
            { plat: 3, enc: 1, lang: 0x0409, id: 1, text: 'Glyfo Test' },
            { plat: 3, enc: 1, lang: 0x0412, id: 1, text: '기본 미디엄' },
            { plat: 3, enc: 1, lang: 0x8000, id: 16, text: '기본' },
          ],
          langTag,
        ),
      ],
    ]),
  );
  try {
    assert.equal(JSON.parse(caseSession.metadata_json()).names.familyKo, '기본');
    const out = caseSession.subset(new Uint32Array([0x0041]));
    try {
      const reopened = new FontSession(out.sfnt_bytes());
      try {
        assert.equal(JSON.parse(reopened.metadata_json()).names.familyKo, '기본');
      } finally {
        reopened.free();
      }
    } finally {
      out.free();
    }
  } finally {
    caseSession.free();
  }
}

// Ensure WASM instance remains healthy after rejected malformed inputs.

// Unmapped Format 1 family + opaque Mac Japanese must reject rather than lose readable family.
const opaqueUnmappedSession = new FontSession(
  buildMinimalSfnt([
    ['head', buildValidHead()],
    ['maxp', maxpFive],
    ['cmap', validFmt12A],
    [
      'name',
      buildFormat1NameEntries(
        [
          { plat: 1, enc: 1, lang: 11, id: 1, rawBytes: Buffer.from('MacJP') },
          { plat: 3, enc: 1, lang: 0x8000, id: 1, text: 'Example' },
        ],
        'tlh-Qaak',
      ),
    ],
  ]),
);
try {
  assert.throws(() => opaqueUnmappedSession.subset(new Uint32Array([0x0041])), /Subset failed/);
} finally {
  opaqueUnmappedSession.free();
}

// Format 1 en-GB normalizes cleanly even when an opaque Mac Japanese record shares the ID.
const opaqueEnGbSession = new FontSession(
  buildMinimalSfnt([
    ['head', buildValidHead()],
    ['maxp', maxpFive],
    ['cmap', validFmt12A],
    [
      'name',
      buildFormat1NameEntries(
        [
          { plat: 1, enc: 1, lang: 11, id: 1, rawBytes: Buffer.from('MacJP') },
          { plat: 3, enc: 1, lang: 0x8000, id: 1, text: 'Example' },
        ],
        'en-GB',
      ),
    ],
  ]),
);
try {
  const out = opaqueEnGbSession.subset(new Uint32Array([0x0041]));
  try {
    const reopened = new FontSession(out.sfnt_bytes());
    try {
      const meta = JSON.parse(reopened.metadata_json());
      assert.equal(meta.names.family, 'Example');
    } finally {
      reopened.free();
    }
  } finally {
    out.free();
  }
} finally {
  opaqueEnGbSession.free();
}

// Existing Windows UCS-4 (3, 10, 0x0412) Korean family takes precedence over Format 1 ko-KR.
const ucs4KoSession = new FontSession(
  buildMinimalSfnt([
    ['head', buildValidHead()],
    ['maxp', maxpFive],
    ['cmap', validFmt12A],
    [
      'name',
      buildFormat1NameEntries(
        [
          { plat: 3, enc: 1, lang: 0x0409, id: 1, text: 'Glyfo Test' },
          { plat: 3, enc: 10, lang: 0x0412, id: 1, text: '기본' },
          { plat: 3, enc: 1, lang: 0x8000, id: 1, text: '태그' },
        ],
        'ko-KR',
      ),
    ],
  ]),
);
try {
  const out = ucs4KoSession.subset(new Uint32Array([0x0041]));
  try {
    const reopened = new FontSession(out.sfnt_bytes());
    try {
      const meta = JSON.parse(reopened.metadata_json());
      assert.equal(meta.names.family, 'Glyfo Test');
      assert.equal(meta.names.familyKo, '기본');
    } finally {
      reopened.free();
    }
  } finally {
    out.free();
  }
} finally {
  ucs4KoSession.free();
}
const recoverySession = new FontSession(SYNTHETIC_WOFF2);
try {
  assert.deepEqual(Array.from(recoverySession.mapped_codepoints()), ALL_CODEPOINTS);
} finally {
  recoverySession.free();
}

// Optional local CJK corpus check
const pretendardPath = path.join(REPO_ROOT, '.fixtures', 'fonts', 'PretendardVariable.ttf');
if (existsSync(pretendardPath)) {
  const pretendard = readFileSync(pretendardPath);
  const pSession = new FontSession(pretendard);
  try {
    const meta = JSON.parse(pSession.metadata_json());
    assert.equal(meta.format, 'glyf');
    assert.ok(meta.axes.some((axis) => axis.tag === 'wght'));
    const cps = Array.from('안녕하세요 glyfo', (ch) => ch.codePointAt(0));
    const out = pSession.subset(new Uint32Array(cps));
    try {
      const diag = JSON.parse(out.diagnostics_json());
      const outBytes = out.sfnt_bytes();
      assert.equal(diag.emptySubset, false);
      assert.equal(diag.missingCount, 0);
      assert.ok(outBytes.byteLength > 0);
      assert.ok(outBytes.byteLength < pretendard.byteLength);
    } finally {
      out.free();
    }
  } finally {
    pSession.free();
  }
  console.log('test-wasm: verified local PretendardVariable.ttf');
}

console.log('test-wasm: all assertions passed');
