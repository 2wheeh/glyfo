import './style.css';
import '@fonts/Pretendard-Regular.ttf?subset&family=TestPretendardSideEffect';
import { fontFamily } from '@fonts/Pretendard-Regular.ttf?subset&family=TestPretendard';

const app = document.querySelector('#app');
app.innerHTML = [
  `<h1 id="heading" style="font-family: '${fontFamily}', sans-serif; font-size: 28px;">Hello Skera 안녕하세요</h1>`,
  `<p id="side-effect">Side-effect import 테스트</p>`,
  `<div id="lazy-mount"></div>`,
].join('');

(async () => {
  const { renderLazy, lazyFontFamily } = await import('./LazyPage.js');
  renderLazy(document.querySelector('#lazy-mount'));
  window.__FONT_META__ = {
    fontFamily,
    lazyFontFamily,
    expectedFamilies: ['TestPretendard', 'TestPretendardSideEffect'],
  };
  window.__APP_READY__ = true;
})();
