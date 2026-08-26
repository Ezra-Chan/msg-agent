import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import BrowserWindowApp from './BrowserWindowApp.jsx';
import AppErrorBoundary from './components/AppErrorBoundary.jsx';
import './styles.css';

const RootApp = new URLSearchParams(window.location.search).get('window') === 'browser'
  ? BrowserWindowApp
  : App;

createRoot(document.getElementById('root')).render(
  <AppErrorBoundary>
    <RootApp />
  </AppErrorBoundary>,
);
