import React from 'react';
import ReactDOM from 'react-dom/client';
import { initTauriBridgeIfNeeded } from './tauriBridge';
import { setupMonaco } from './monacoSetup';
import { App } from './App';
import './styles/theme.css';

initTauriBridgeIfNeeded();
setupMonaco();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
