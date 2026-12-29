import '@app-lazy-styles';
import { APP_REGISTRY, formatCircularBadge } from './entry-app';

// 지연 로딩 청크 한글 주석 센티넬: 릫몺뮼벶붸뺪뾷
/* 상호 순환 참조 검증 모듈: entry-app.ts <-> LazyPanel.ts (릫몺뮼벶붸뺪뾷) */
export function mountLazyPanel(el: HTMLElement): void {
  const panel = document.createElement('section');
  panel.id = 'lazy-panel';
  panel.className = 'lazy-panel';
  const lazyBadge = formatCircularBadge('지연');
  panel.dataset.registryLen = String(APP_REGISTRY.length);
  panel.textContent = `지연패널로드완료 ${lazyBadge}`;
  el.appendChild(panel);
}
