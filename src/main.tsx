import React from 'react';
import ReactDOM from 'react-dom/client';
import { setupMonaco } from './monacoSetup';
import { App } from './App';
import './styles/theme.css';

setupMonaco();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
