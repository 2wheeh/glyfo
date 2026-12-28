export const SENTINELS = {
  htmlOnly: '한국어웹험표탭',
  unusedI18nOnly:
    '관함훼손복절차청불규산오류촉발치명책협위임조항초습득권장회수금폐제승누락갱신만반단번호역독재삭',
  deadImportedOnly:
    '펼침꺾쇠괄빗쐐톱니밧줄굴뚝매듭주름살꺼풀똬뜨개질망못삽대패',
  deadUnrefOnly:
    '철거목여선탑활닻체돛깃팔피해징꽹썰쌍씩찜쩍늪돐빚삯읊흣',
  licenseCommentOnly: '저법칙끅늣댇땟뚸',
  commentOnly:
    '을겨울봄날바람늘맥물숲속꽃잎무씨앗돌담길마건창붕계방탁의달랍필종이편봉투진그음악노래북소춤웃눈쁨슬픔희믿랑우족부형친생학농설영극경심판응원객커튼티켓좌석량터널버택박공들숙텔식당카페일채곡쌀밥찌찬양념탕된파토근섯딸참귤밤두콩팥밀빵떡콜유즈란새김벽와랒럔',
  cssEscapeOnly: '흙', // U+D759 via "\00D759 "
  jsEscapeOnly: '힣훈민', // \uD7A3 and JSON.parse('"\\uD6C8\\uBBFC"')
  extraCharsB1: '0123456789가나다',
  extraCharsB2: '0123456789가나다똠똡',
  extraCharsB2Only: '똠똡',
  unicodeRanges: ['U+0020-007E', 'U+AC00-AC10'],
  unicodeRangeHangulOnly: '각갂갃간갅갆갇갈갉갊갋갌갍갎갏감', // U+AC01..AC10
  requiredLiterals: [
    '★', // U+2605 literal & \2605
    '•', // U+2022 CSS chained \2022
    '가', // \AC00 & \uAC00 & UI
    '나', // \00B098 & \uB098 & UI
    '다', // \b2e4 & \uB2E4 & UI
    '흙', // \00D759 CSS-only
    '힣', // \uD7A3 JS-only
    '훈', // JSON.parse \uD6C8
    '민', // JSON.parse \uBBFC
    '😀', // \u{1F600}
    '🚀', // \uD83D\uDE80
  ],
  requiredUiWords: [
    '정적 서브셋 데모',
    '폰트 추출 비교 도구',
    '상태: 준비 완료',
    '메뉴',
    '시작하기',
    '알림 확인',
    '요약 정보',
    '비동기 배너 컴포넌트',
    '지연 로딩 화면',
    '동적 입력 테스트',
    '사용자 입력 예시',
    '문자열 미리보기',
    '변환 결과',
  ],
  requiredPreservedStrings: [
    'https://example.com/a//b',
    'http://cdn.example.kr/v1//font',
    'prefix /* not a comment */ suffix',
    'inline // not a comment',
    "escaped quote \\' // still string",
    'nested // ',
    'hello ',
  ],
};

export function toCodepointSet(str) {
  const set = new Set();
  for (const ch of str) set.add(ch.codePointAt(0));
  return set;
}
