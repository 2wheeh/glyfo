import './style.css';

const app = document.querySelector('#app');
app.innerHTML = `<h1 id="heading">Hello Skera 안녕하세요</h1><div id="lazy-mount"></div>`;

(async () => {
  const { renderLazy } = await import('./LazyPage.js');
  renderLazy(document.querySelector('#lazy-mount'));
  window.__FONT_META__ = { expectedFamilies: ['TestPretendard'] };
  window.__APP_READY__ = true;
})();
