/*! @license 저법칙 끅늣댇땟뚸 */

// 을겨울봄날바람늘맥물숲속꽃잎무씨앗돌담길마건창붕계방탁의달랍필종이편
// 봉투진그음악노래북소춤웃눈쁨슬픔희믿랑우족부형친생학농설영극경심판

/*
 * 응원객커튼티켓좌석량터널버택박공들숙텔식당카페일채곡쌀밥찌찬양념
 * 탕된파토근섯딸참귤밤두콩팥밀빵떡콜유즈란새김벽와
 */

/**
 * JSDoc comment block for static extraction stress test:
 * - line comments with Korean chars absent from UI
 * - block comments and docblocks
 * - comment-like tokens inside string literals, templates, and regexes
 */

export const urlHttp = 'https://example.com/a//b';
export const urlCdn = "http://cdn.example.kr/v1//font";

export const commentTokenInSingle = 'prefix /* not a comment */ suffix';
export const commentTokenInDouble = "inline // not a comment";
export const escapedQuoteString = 'escaped quote \' // still string';

export function buildTemplateSample(name: string): string {
  return `hello ${name} // not comment /* also not */ ${/* nested real comment: 랒럔 */ `nested // ${1 + 2}`}`;
}

export const regexSlash = /\/\/test\//g;
export const regexBlock = /\/\*keep\*\//;
export const regexCharClass = /[/]test/;

export const divisionResult = 100 / 4 / 5;

export const jsEscapedBmp = '\uAC00\uB098\uB2E4';
export const jsEscapedBmpOnly = '\uD7A3';
export const jsEscapedAstral = '\u{1F600}';
export const jsEscapedSurrogatePair = '\uD83D\uDE80';
export const jsPreservedJsonEscape: string = JSON.parse('"\\uD6C8\\uBBFC"');
