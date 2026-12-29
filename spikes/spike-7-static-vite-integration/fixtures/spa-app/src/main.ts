import '@app-styles';
import { deadDevBanner } from './unused';

// 한글 주석 제거 검증용 센티넬: 릫몺뮼벶붸뺪뾷
/*
 * 대량 한국어 블록 주석: 릫몺뮼벶붸뺪뾷
 * 최종 번들 추출 시 이 주석의 문자는 반드시 제외되어야 합니다.
 */
if (import.meta.env.DEV) {
  console.log(deadDevBanner);
}

export const APP_REGISTRY: string[] = [];

export function formatCircularBadge(tag: string): string {
  APP_REGISTRY.push(tag);
  return `[순환-${APP_REGISTRY.length}] ${tag}`;
}

declare global {
  interface Window {
    __SPIKE7_READY__?: boolean;
    __SPIKE7_CIRCULAR_COUNT__?: number;
    __SPIKE7_BADGE__?: string;
  }
}

const app = document.getElementById('app');
if (app) {
  const heading = document.createElement('h2');
  heading.id = 'main-heading';
  const mainBadge = formatCircularBadge('메인');
  heading.textContent = `안녕하세요반갑습니다 ${mainBadge}`;
  app.appendChild(heading);

  const extra = document.createElement('p');
  extra.id = 'extra-sample';
  // Runtime parameter ensures B1->B2 extraChars test glyphs are NOT leaked into static JS.
  const runtimeExtra = new URLSearchParams(window.location.search).get('extra') ?? '';
  extra.textContent = `가나다${runtimeExtra}`;
  app.appendChild(extra);

  const lazySlot = document.createElement('div');
  lazySlot.id = 'lazy-slot';
  app.appendChild(lazySlot);

  import('./LazyPanel').then(({ mountLazyPanel }) => {
    mountLazyPanel(lazySlot);
    window.__SPIKE7_CIRCULAR_COUNT__ = APP_REGISTRY.length;
    window.__SPIKE7_BADGE__ = mainBadge;
    window.__SPIKE7_READY__ = true;
  });
}
