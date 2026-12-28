import { Suspense, lazy, useState } from 'react';
import { Header } from './components/Header';
import { navTitle, ctaLabel, statusReady, noticeBody } from './i18n/ko.json';
import { deadDevBanner, pureUnusedDiagnostic } from './unused';
import {
  urlHttp,
  urlCdn,
  commentTokenInSingle,
  commentTokenInDouble,
  escapedQuoteString,
  buildTemplateSample,
  regexSlash,
  regexBlock,
  regexCharClass,
  divisionResult,
  jsEscapedBmp,
  jsEscapedBmpOnly,
  jsEscapedAstral,
  jsEscapedSurrogatePair,
  jsPreservedJsonEscape,
} from './escape-cases';

const LazyBanner = lazy(() => import('./components/LazyBanner'));

// Legitimately tree-shaken in production builds (import.meta.env.DEV === false and PURE call).
const _unusedDiagnostic = /*#__PURE__*/ pureUnusedDiagnostic();

export function App() {
  const [userInput, setUserInput] = useState('사용자 입력 예시');

  if (import.meta.env.DEV) {
    console.debug(deadDevBanner, _unusedDiagnostic);
  }

  return (
    <main>
      <Header navTitle={navTitle} />
      <section>
        <p>상태: 준비 완료</p>
        <p>실행 모드 안내 — {statusReady}</p>
        <p>{noticeBody}</p>
        <button type="button">{ctaLabel}</button>
      </section>
      <section>
        <p>{urlHttp}</p>
        <p>{urlCdn}</p>
        <p>{commentTokenInSingle}</p>
        <p>{commentTokenInDouble}</p>
        <p>{escapedQuoteString}</p>
        <p>{buildTemplateSample('문자열 미리보기')}</p>
        <p>{String(regexSlash)} | {String(regexBlock)} | {String(regexCharClass)}</p>
        <p>변환 결과: {divisionResult}</p>
        <p>
          {jsEscapedBmp} {jsEscapedBmpOnly} {jsEscapedAstral}{' '}
          {jsEscapedSurrogatePair} {jsPreservedJsonEscape}
        </p>
        <span className="icon-star-literal" />
        <span className="icon-star-escape" />
        <span className="css-hangul-ga" />
        <span className="css-hangul-na-padded" />
        <span className="css-hangul-heulk-only" />
        <span className="css-chained-escape" />
      </section>
      <section>
        <label htmlFor="dynamic-input">동적 입력 테스트</label>
        <input
          id="dynamic-input"
          value={userInput}
          onChange={(e) => setUserInput(e.target.value)}
        />
        <p>{userInput}</p>
      </section>
      <Suspense fallback={<p>지연 로딩</p>}>
        <LazyBanner />
      </Suspense>
    </main>
  );
}
