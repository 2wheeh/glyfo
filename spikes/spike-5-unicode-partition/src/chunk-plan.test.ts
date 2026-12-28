import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  buildSubsetChunkPlan,
  formatUnicodeRange,
  parseUnicodeRange,
  renderFontFaceCss,
  validateChunkPlan,
} from './chunk-plan.js';
import { extractMappedCodepoints } from './cmap.js';
import {
  HANGUL_SYLLABLE_END,
  HANGUL_SYLLABLE_START,
  getHangulTier,
  getKsx1001Syllables,
} from './hangul-freq.js';

const PRETENDARD_TTF =
  '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts/Pretendard-Regular.ttf';

describe('hangul-freq', () => {
  it('decodes exact KS X 1001 2,350 Hangul syllables and partitions all 11,172 modern Hangul', () => {
    const ksx = getKsx1001Syllables();
    assert.equal(ksx.length, 2350);
    assert.equal(new Set(ksx).size, 2350);
    assert.equal(String.fromCodePoint(ksx[0]), '가');
    assert.equal(String.fromCodePoint(ksx[ksx.length - 1]), '힝');

    let high = 0;
    let mid = 0;
    let low = 0;
    let ext = 0;
    for (let cp = HANGUL_SYLLABLE_START; cp <= HANGUL_SYLLABLE_END; cp++) {
      const tier = getHangulTier(cp);
      if (tier === 'hangul-ksx1001-high') high++;
      else if (tier === 'hangul-ksx1001-mid') mid++;
      else if (tier === 'hangul-ksx1001-low') low++;
      else if (tier === 'hangul-extended') ext++;
      else assert.fail(`Unexpected tier ${String(tier)} for U+${cp.toString(16)}`);
    }
    assert.equal(high, 500);
    assert.equal(mid, 1000);
    assert.equal(low, 850);
    assert.equal(ext, 8822);
    assert.equal(high + mid + low + ext, 11172);
  });
});

describe('formatUnicodeRange & parseUnicodeRange', () => {
  it('round-trips singletons, contiguous ranges, supplementary plane, and wildcards', () => {
    assert.equal(formatUnicodeRange([]), '');
    assert.deepEqual(parseUnicodeRange(''), []);

    const input = [0x41, 0x42, 0x43, 0x20, 0xac00, 0x1f100, 0x1f101, 0x1f103];
    const formatted = formatUnicodeRange(input);
    assert.equal(formatted, 'U+0020, U+0041-0043, U+AC00, U+1F100-1F101, U+1F103');
    assert.deepEqual(parseUnicodeRange(formatted), [
      0x20, 0x41, 0x42, 0x43, 0xac00, 0x1f100, 0x1f101, 0x1f103,
    ]);

    const wildcard = parseUnicodeRange('U+04??');
    assert.equal(wildcard.length, 256);
    assert.equal(wildcard[0], 0x0400);
    assert.equal(wildcard[wildcard.length - 1], 0x04ff);
  });
});

describe('buildSubsetChunkPlan', () => {
  it('builds a single canonical chunk in static mode and renders valid @font-face CSS', () => {
    const plan = buildSubsetChunkPlan({
      mode: 'static',
      codepoints: [0xac00, 0x41, 0x42, 0x41, 0x43, 0x20, 0x20a9],
      fontBaseName: 'pretendard',
      pipelineFingerprint: 'skera-0.10.0',
    });

    assert.equal(plan.mode, 'static');
    assert.equal(plan.strategy, 'static');
    assert.equal(plan.chunkCount, 1);
    assert.equal(plan.totalCodepoints, 6);
    assert.deepEqual(plan.chunks[0].codepoints, [0x20, 0x41, 0x42, 0x43, 0x20a9, 0xac00]);
    assert.equal(plan.chunks[0].unicodeRange, 'U+0020, U+0041-0043, U+20A9, U+AC00');

    const validation = validateChunkPlan(plan, [0x20, 0x41, 0x42, 0x43, 0x20a9, 0xac00]);
    assert.equal(validation.valid, true);
    assert.deepEqual(validation.errors, []);

    const css = renderFontFaceCss(plan, {
      fontFamily: 'Pretendard Subset',
      baseUrl: '/assets/fonts',
      fontWeight: '400',
      fontDisplay: 'swap',
      sizeAdjust: '101.2%',
      ascentOverride: '93.5%',
      descentOverride: '22.8%',
      lineGapOverride: '0%',
      includeComments: true,
    });
    assert.match(css, /@font-face \{/);
    assert.match(css, /font-family: 'Pretendard Subset';/);
    assert.match(css, /size-adjust: 101\.2%;/);
    assert.match(css, /src: url\('\/assets\/fonts\/pretendard\.static-0\.[0-9a-f]{12}\.woff2'\) format\('woff2'\);/);
    assert.match(css, /unicode-range: U\+0020, U\+0041-0043, U\+20A9, U\+AC00;/);

    const customCss = renderFontFaceCss(plan, {
      fontFamily: 'Custom',
      resolveUrl: (chunk) => `https://cdn.example.com/${chunk.id}.woff2`,
    });
    assert.match(customCss, /url\('https:\/\/cdn\.example\.com\/static-0\.woff2'\)/);
  });

  it('partitions synthetic mixed-script codepoints (incl. Hanja) with zero loss or overlap', () => {
    const sample =
      'Hello World! 12345 · ₩ “인용” 가나다라마바사 뷁쀍 ㅋㅋㅎㅎ 半導體人工知能 ひらがな カタカナ 「」 ＡＢＣ αβγД';
    const cps = Array.from(sample).map((ch) => ch.codePointAt(0)!);
    const unique = Array.from(new Set(cps));

    const configs = [
      { mode: 'dynamic' as const, strategy: 'naive-unicode' as const, targetChunkCount: 7 },
      { mode: 'dynamic' as const, strategy: 'hangul-frequency' as const, preset: 'fine' as const },
      { mode: 'dynamic' as const, strategy: 'hangul-frequency' as const, preset: 'balanced' as const },
      { mode: 'dynamic' as const, strategy: 'hangul-frequency' as const, preset: 'coarse' as const },
      { mode: 'dynamic' as const, strategy: 'google-inspired' as const },
    ];

    for (const cfg of configs) {
      const plan = buildSubsetChunkPlan({ ...cfg, codepoints: cps });
      const validation = validateChunkPlan(plan, unique);
      assert.equal(
        validation.valid,
        true,
        `${cfg.strategy} failed validation: ${validation.errors.join('; ')}`,
      );
      if (cfg.strategy === 'hangul-frequency' || cfg.strategy === 'google-inspired') {
        assert.ok(plan.chunks.some((c) => c.group === 'hanja'));
        assert.ok(plan.chunks.some((c) => c.group === 'kana'));
        assert.ok(plan.chunks.some((c) => c.group === 'hangul-jamo'));
        assert.ok(plan.chunks.some((c) => c.group === 'latin-basic'));
      }
    }
  });

  it('extracts 14,336 codepoints from Pretendard-Regular.ttf and validates every dynamic strategy', () => {
    const fontBytes = new Uint8Array(fs.readFileSync(PRETENDARD_TTF));
    const mapped = extractMappedCodepoints(fontBytes);
    assert.equal(mapped.length, 14336);

    const configs = [
      { mode: 'dynamic' as const, strategy: 'naive-unicode' as const, targetChunkCount: 60 },
      { mode: 'dynamic' as const, strategy: 'naive-unicode' as const, targetChunkCount: 100 },
      { mode: 'dynamic' as const, strategy: 'naive-unicode' as const, targetChunkCount: 120 },
      { mode: 'dynamic' as const, strategy: 'hangul-frequency' as const, preset: 'fine' as const },
      { mode: 'dynamic' as const, strategy: 'hangul-frequency' as const, preset: 'balanced' as const },
      { mode: 'dynamic' as const, strategy: 'hangul-frequency' as const, preset: 'coarse' as const },
      { mode: 'dynamic' as const, strategy: 'google-inspired' as const },
    ];

    for (const cfg of configs) {
      const plan = buildSubsetChunkPlan({ ...cfg, codepoints: mapped });
      const validation = validateChunkPlan(plan, mapped);
      assert.equal(
        validation.valid,
        true,
        `${JSON.stringify(cfg)} failed validation: ${validation.errors.join('; ')}`,
      );
      assert.equal(plan.totalCodepoints, 14336);
      assert.ok(plan.chunkCount > 10);
    }
  });

  it('produces deterministic cacheKey & JSON across shuffled/duplicate inputs', () => {
    const base = [0x20, 0x41, 0x42, 0xac00, 0xb098, 0xb2e4, 0xc774, 0xd558, 0x314b];
    const shuffledDup = [0x314b, 0xac00, 0x20, 0xc774, 0x41, 0xac00, 0xd558, 0x42, 0xb2e4, 0xb098, 0x20];

    const planA = buildSubsetChunkPlan({
      mode: 'dynamic',
      strategy: 'hangul-frequency',
      preset: 'balanced',
      codepoints: base,
      pipelineFingerprint: 'v1',
    });
    const planB = buildSubsetChunkPlan({
      mode: 'dynamic',
      strategy: 'hangul-frequency',
      preset: 'balanced',
      codepoints: shuffledDup,
      pipelineFingerprint: 'v1',
    });
    assert.deepEqual(planA, planB);
    assert.equal(JSON.stringify(planA), JSON.stringify(planB));
    assert.equal(planA.cacheKey, planB.cacheKey);

    const planCoarse = buildSubsetChunkPlan({
      mode: 'dynamic',
      strategy: 'hangul-frequency',
      preset: 'coarse',
      codepoints: base,
      pipelineFingerprint: 'v1',
    });
    const planStatic = buildSubsetChunkPlan({
      mode: 'static',
      codepoints: base,
      pipelineFingerprint: 'v1',
    });
    const planOtherStrategy = buildSubsetChunkPlan({
      mode: 'dynamic',
      strategy: 'google-inspired',
      codepoints: base,
      pipelineFingerprint: 'v1',
    });
    const planOtherFp = buildSubsetChunkPlan({
      mode: 'dynamic',
      strategy: 'hangul-frequency',
      preset: 'balanced',
      codepoints: base,
      pipelineFingerprint: 'v2',
    });

    assert.notEqual(planA.cacheKey, planCoarse.cacheKey);
    assert.notEqual(planA.cacheKey, planStatic.cacheKey);
    assert.notEqual(planA.cacheKey, planOtherStrategy.cacheKey);
    assert.notEqual(planA.cacheKey, planOtherFp.cacheKey);
  });

  it('handles empty inputs and rejects invalid codepoints or options', () => {
    const emptyPlan = buildSubsetChunkPlan({
      mode: 'dynamic',
      strategy: 'hangul-frequency',
      codepoints: [],
    });
    assert.equal(emptyPlan.chunkCount, 0);
    assert.equal(emptyPlan.totalCodepoints, 0);
    assert.deepEqual(emptyPlan.chunks, []);
    assert.equal(validateChunkPlan(emptyPlan, []).valid, true);
    assert.equal(renderFontFaceCss(emptyPlan, { fontFamily: 'Empty' }), '');

    for (const bad of [-1, 0x110000, 0xd800, 0xdfff, 1.5, Number.NaN]) {
      assert.throws(
        () => buildSubsetChunkPlan({ mode: 'static', codepoints: [bad] }),
        RangeError,
      );
    }
    assert.throws(
      () =>
        buildSubsetChunkPlan({
          mode: 'dynamic',
          strategy: 'naive-unicode',
          targetChunkCount: 0,
          codepoints: [0x41],
        }),
      RangeError,
    );
    assert.throws(
      () =>
        buildSubsetChunkPlan({
          mode: 'dynamic',
          strategy: 'naive-unicode',
          targetChunkCount: -5,
          codepoints: [0x41],
        }),
      RangeError,
    );
  });

  it('detects corrupted plans (overlap, missing, extra, mismatched unicodeRange)', () => {
    const plan = buildSubsetChunkPlan({
      mode: 'dynamic',
      strategy: 'naive-unicode',
      targetChunkCount: 2,
      codepoints: [0x41, 0x42, 0x43, 0x44],
    });

    const mutated = structuredClone(plan);
    mutated.chunks[1].codepoints = [0x42, 0x43, 0x45];
    mutated.chunks[1].unicodeRange = 'U+0042-0043';

    const result = validateChunkPlan(mutated, [0x41, 0x42, 0x43, 0x44]);
    assert.equal(result.valid, false);
    assert.deepEqual(result.duplicateCodepoints, [0x42]);
    assert.deepEqual(result.missingCodepoints, [0x44]);
    assert.deepEqual(result.extraCodepoints, [0x45]);
    assert.ok(result.errors.some((e) => e.includes('unicodeRange')));
  });
});
