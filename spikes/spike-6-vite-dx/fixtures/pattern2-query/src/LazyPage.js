import './lazy.css';
import { fontFamily } from '@fonts/Pretendard-Regular.ttf?subset&family=TestPretendard';

export const lazyFontFamily = fontFamily;

export function renderLazy(container) {
  container.innerHTML = `<p id="lazy-section" style="font-family: '${fontFamily}', sans-serif;">Lazy chunk 웹폰트 테스트 123</p>`;
}
