// FIRST: boots the Typst core (wasm fetch/compile + workers) before the rest
// of the module graph evaluates — see boot.ts.
import './boot.js';
import React from 'react';
import '../../backend/shared/typst-app.css';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';

ReactDOM.createRoot(document.getElementById('app-root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);


