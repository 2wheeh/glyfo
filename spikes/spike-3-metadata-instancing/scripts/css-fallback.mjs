function round2(n) {
  return Number(n.toFixed(2));
}

function effectiveVerticalMetrics(meta) {
  const upem = meta.head.unitsPerEm;
  if (meta.os2?.fsSelection?.useTypoMetrics) {
    return {
      source: 'OS/2.typo',
      upem,
      ascent: Math.abs(meta.os2.sTypoAscender),
      descent: Math.abs(meta.os2.sTypoDescender),
      lineGap: Math.max(0, meta.os2.sTypoLineGap),
    };
  }
  if (meta.hhea) {
    return {
      source: 'hhea',
      upem,
      ascent: Math.abs(meta.hhea.ascender),
      descent: Math.abs(meta.hhea.descender),
      lineGap: Math.max(0, meta.hhea.lineGap),
    };
  }
  return {
    source: 'OS/2.win',
    upem,
    ascent: Math.abs(meta.os2?.usWinAscent ?? 0),
    descent: Math.abs(meta.os2?.usWinDescent ?? 0),
    lineGap: 0,
  };
}

export function computeFallbackMetrics(webfontMeta, fallbackMeta, strategy) {
  const w = effectiveVerticalMetrics(webfontMeta);
  const wAdv = webfontMeta.glyphAdvanceMetrics;
  const fAdv = fallbackMeta.glyphAdvanceMetrics;

  let webRatio;
  let fbRatio;
  let basis;

  switch (strategy) {
    case 'hangul':
      webRatio = wAdv.hangulCommon.ratioToUpem;
      fbRatio = fAdv.hangulCommon.ratioToUpem;
      basis = 'skrifa hangulCommon mean advance / upem';
      break;
    case 'latin':
      webRatio = wAdv.latinWeightedEn.ratioToUpem;
      fbRatio = fAdv.latinWeightedEn.ratioToUpem;
      basis = 'skrifa latinWeightedEn advance / upem';
      break;
    case 'mixed_ko_en':
      if (!wAdv.mixedKoEn || !fAdv.mixedKoEn) return null;
      webRatio = wAdv.mixedKoEn.ratioToUpem;
      fbRatio = fAdv.mixedKoEn.ratioToUpem;
      basis = 'skrifa 0.70*hangulCommon + 0.20*latinPlainAz + 0.10*space / upem';
      break;
    case 'os2_xAvgCharWidth':
      if (!wAdv.os2XAvgCharWidth || !fAdv.os2XAvgCharWidth) return null;
      webRatio = wAdv.os2XAvgCharWidth.ratioToUpem;
      fbRatio = fAdv.os2XAvgCharWidth.ratioToUpem;
      basis = 'OS/2.xAvgCharWidth / upem (Fontaine/naive baseline)';
      break;
    default:
      throw new Error(`Unknown strategy: ${strategy}`);
  }

  if (!webRatio || !fbRatio) return null;

  const sizeAdjust = (webRatio / fbRatio) * 100;
  const s = sizeAdjust / 100;

  return {
    strategy,
    basis,
    metricSource: w.source,
    webfontRatioToUpem: webRatio,
    fallbackRatioToUpem: fbRatio,
    sizeAdjustPct: round2(sizeAdjust),
    ascentOverridePct: round2(((w.ascent / w.upem) / s) * 100),
    descentOverridePct: round2(((w.descent / w.upem) / s) * 100),
    lineGapOverridePct: round2(((w.lineGap / w.upem) / s) * 100),
  };
}

export function generateFallbackCss({
  webfontFamily,
  webfontUrl,
  fallbackFamilyName,
  localSrcNames,
  metrics,
  fontWeight = '400',
  includeWebfontRule = true,
}) {
  const localSrc = localSrcNames.map((n) => `local('${n}')`).join(', ');
  const fallbackRule = [
    `@font-face {`,
    `  font-family: '${fallbackFamilyName}';`,
    `  src: ${localSrc};`,
    `  size-adjust: ${metrics.sizeAdjustPct.toFixed(2)}%;`,
    `  ascent-override: ${metrics.ascentOverridePct.toFixed(2)}%;`,
    `  descent-override: ${metrics.descentOverridePct.toFixed(2)}%;`,
    `  line-gap-override: ${metrics.lineGapOverridePct.toFixed(2)}%;`,
    `}`,
  ].join('\n');

  if (!includeWebfontRule) return fallbackRule;

  const webfontRule = [
    `@font-face {`,
    `  font-family: '${webfontFamily}';`,
    `  src: url('${webfontUrl}') format('woff2');`,
    `  font-weight: ${fontWeight};`,
    `  font-style: normal;`,
    `  font-display: swap;`,
    `}`,
  ].join('\n');

  return `${webfontRule}\n\n${fallbackRule}`;
}
