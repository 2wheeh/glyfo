import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const SPIKE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const FIXTURES_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
export const PRETENDARD_TTF = path.join(FIXTURES_DIR, 'Pretendard-Regular.ttf');
export const NOTO_OTF = path.join(FIXTURES_DIR, 'NotoSansCJKkr-Regular.otf');
export const FIRACODE_TTF = path.join(FIXTURES_DIR, 'FiraCode-Regular.ttf');
export const RESULTS_PATH = path.join(SPIKE_DIR, 'results.json');
export const WOFF2_MAGIC = 0x774f4632; // "wOF2"

export const KOREAN_SEED_TEXT =
  '가나다라마바사아자차카타파하안녕하세요대한민국서울특별시부산광역시인천대구대전광주울산세종' +
  '웹폰트최적화서브셋팅성능측정벤치마크테스트실행결과확인합니다있는없는되는하는것은을를이가에의' +
  '로으로와과도만까지부터에서에게께처럼보다마다조차밖에든지나이나거나고며면서지만면아서어서해도' +
  '사용자인터페이스디자인시스템컴포넌트레이아웃타이포그래피가독성렌더링속도압축률메모리캐싱워커' +
  '오늘날씨맑음흐림비눈봄여름가을겨울월화수목금토일시간분초년월일가격수량주문결제배송완료취소' +
  '로그인로그아웃회원가입비밀번호이메일전화번호주소검색설정저장삭제수정추가취소확인닫기열기' +
  '다음이전처음마지막상세목록카테고리공지사항자주묻는질문고객센터이용약관개인정보처리방침저작권' +
  '데이터분석리포트그래프차트통계요약비교선택입력출력업로드다운로드복사붙여넣기실행취소다시실행' +
  '프로젝트개발배포빌드번들모듈패키지라이브러리프레임워크서버클라이언트브라우저네트워크보안인증';

export function loadWasm() {
  return require(path.join(SPIKE_DIR, 'pkg/spike2_woff2_bench.js'));
}

export function loadWawoff2() {
  return require('wawoff2');
}

export function hasWoff2Magic(bytes) {
  if (!bytes || bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x77 &&
    bytes[1] === 0x4f &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x32
  );
}

export function buildStatic500Codepoints(mappedCodepoints) {
  const mappedSet = new Set(mappedCodepoints);
  const selected = new Set();

  // 1. All mapped printable ASCII (0x20..=0x7E)
  for (let cp = 0x20; cp <= 0x7e; cp++) {
    if (mappedSet.has(cp)) {
      selected.add(cp);
    }
  }

  // 2. Common Korean prose & UI characters from deterministic seed text
  for (const ch of KOREAN_SEED_TEXT) {
    if (selected.size >= 500) break;
    const cp = ch.codePointAt(0);
    if (mappedSet.has(cp)) {
      selected.add(cp);
    }
  }

  // 3. Fill remaining slots deterministically from mapped Hangul syllables (AC00..=D7A3)
  if (selected.size < 500) {
    const hangul = [];
    for (let i = 0; i < mappedCodepoints.length; i++) {
      const cp = mappedCodepoints[i];
      if (cp >= 0xac00 && cp <= 0xd7a3 && !selected.has(cp)) {
        hangul.push(cp);
      }
    }
    const need = 500 - selected.size;
    const step = Math.max(1, Math.floor(hangul.length / need));
    for (let i = 0; i < hangul.length && selected.size < 500; i += step) {
      selected.add(hangul[i]);
    }
    for (let i = 0; i < hangul.length && selected.size < 500; i++) {
      selected.add(hangul[i]);
    }
  }

  // 4. Fallback if font has fewer Hangul syllables
  if (selected.size < 500) {
    for (let i = 0; i < mappedCodepoints.length && selected.size < 500; i++) {
      selected.add(mappedCodepoints[i]);
    }
  }

  const sorted = Array.from(selected).sort((a, b) => a - b);
  let asciiCount = 0;
  let hangulCount = 0;
  let otherCount = 0;
  for (const cp of sorted) {
    if (cp <= 0x7f) asciiCount++;
    else if (cp >= 0xac00 && cp <= 0xd7a3) hangulCount++;
    else otherCount++;
  }

  return {
    codepoints: new Uint32Array(sorted),
    asciiCount,
    hangulCount,
    otherCount,
  };
}

export function partitionIntoChunks(mappedCodepoints, chunkCount = 100) {
  const n = mappedCodepoints.length;
  const chunks = [];
  for (let i = 0; i < chunkCount; i++) {
    const start = Math.floor((i * n) / chunkCount);
    const end = Math.floor(((i + 1) * n) / chunkCount);
    chunks.push(mappedCodepoints.slice(start, end));
  }
  return chunks;
}

export function inspectSfnt(bytes) {
  if (!bytes || bytes.byteLength < 12) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sfntVersion = view.getUint32(0, false);
  const numTables = view.getUint16(4, false);
  const flavor =
    sfntVersion === 0x00010000
      ? 'ttf'
      : sfntVersion === 0x4f54544f
        ? 'otf-cff'
        : `0x${sfntVersion.toString(16)}`;

  let headOffset = -1;
  let maxpOffset = -1;
  let glyfLength = null;
  let locaLength = null;
  let cffLength = null;
  const tables = [];

  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (rec + 16 > bytes.byteLength) break;
    const tag = String.fromCharCode(
      bytes[rec],
      bytes[rec + 1],
      bytes[rec + 2],
      bytes[rec + 3]
    );
    const offset = view.getUint32(rec + 8, false);
    const length = view.getUint32(rec + 12, false);
    tables.push(tag);
    if (tag === 'head') headOffset = offset;
    if (tag === 'maxp') maxpOffset = offset;
    if (tag === 'glyf') glyfLength = length;
    if (tag === 'loca') locaLength = length;
    if (tag === 'CFF ') cffLength = length;
  }

  let indexToLocFormat = null;
  if (headOffset >= 0 && headOffset + 52 <= bytes.byteLength) {
    indexToLocFormat = view.getInt16(headOffset + 50, false);
  }

  let numGlyphs = null;
  if (maxpOffset >= 0 && maxpOffset + 6 <= bytes.byteLength) {
    numGlyphs = view.getUint16(maxpOffset + 4, false);
  }

  return {
    flavor,
    numTables,
    numGlyphs,
    indexToLocFormat,
    glyfLength,
    locaLength,
    cffLength,
    tables,
  };
}

export function findShortLocaBoundarySubset(cache, mappedCodepoints) {
  // Binary search prefix size k where skera still emits short loca (indexToLocFormat === 0)
  // and glyfLength approaches 131070 bytes.
  let lo = 100;
  let hi = Math.min(mappedCodepoints.length, 4000);
  let best = null;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const cps = mappedCodepoints.slice(0, mid);
    const sfnt = cache.subset(cps);
    const meta = inspectSfnt(sfnt);
    if (meta && meta.indexToLocFormat === 0 && meta.glyfLength !== null && meta.glyfLength <= 131070) {
      best = { prefixLen: mid, codepoints: cps, sfnt, meta };
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export function mean(values) {
  if (!values.length) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

export function round(n, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function mergeResultsJson(partial) {
  let existing = {};
  if (fs.existsSync(RESULTS_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8'));
    } catch {
      existing = {};
    }
  }
  const merged = deepMerge(existing, partial);
  fs.writeFileSync(RESULTS_PATH, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return merged;
}
