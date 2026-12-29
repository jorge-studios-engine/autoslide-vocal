import { applyTheme, loadTheme } from './services/storage.js';
import { mountOperatorView } from './ui/operatorView.js';
import { mountProjectionView } from './ui/projectionView.js';
import { initBootSplash } from './ui/splashScreen.js';

applyTheme(loadTheme());
initBootSplash();

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // ignora em contextos sem suporte (ex.: certificado autoassinado recusado)
    });
  });
}

const root = document.getElementById('app');
const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') === 'projection' ? 'projection' : 'operator';

document.title =
  mode === 'projection' ? 'AutoSlide Vocal — Projeção' : 'AutoSlide Vocal — Operador';

if (root) {
  if (mode === 'projection') {
    mountProjectionView(root);
  } else {
    mountOperatorView(root);
  }
}
