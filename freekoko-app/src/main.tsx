import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/index.css';
import { App } from './App';
import { onAppearanceChanged } from './lib/ipc';

onAppearanceChanged(({ accent, onAccent }) => {
  const { style } = document.documentElement;
  style.setProperty('--accent', accent);
  style.setProperty('--on-accent', onAccent);
});

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('#root not found in DOM');
}
ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
