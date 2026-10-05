import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initRustLogListener, logInfo } from './lib/logger';
import './index.css';

if (import.meta.env.VITE_LOTUS_E2E === '1') {
  void import('./e2eBridge').then(({ installE2eBridge }) => installE2eBridge());
}

logInfo('App started');
void initRustLogListener();

// Cmd+Plus / Cmd+Minus / Cmd+0 zoom
const ZOOM_STEP = 0.1;
window.addEventListener('keydown', (event) => {
  if (!event.metaKey) return;
  const style = document.documentElement.style;
  const current = parseFloat(style.getPropertyValue('--app-zoom') || '1');
  let next: number;
  if (event.key === '=' || event.key === '+') next = Math.min(current + ZOOM_STEP, 2);
  else if (event.key === '-') next = Math.max(current - ZOOM_STEP, 0.5);
  else if (event.key === '0') next = 1;
  else return;
  event.preventDefault();
  style.setProperty('--app-zoom', String(next));
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
