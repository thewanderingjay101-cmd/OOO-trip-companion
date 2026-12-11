import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

async function start() {
  // local development only: `npm run dev`, then open /beta/ops/?sample to see the screens on made-up rows.
  // import.meta.env.DEV is false in the build, so the sample rows never ship.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('sample')) {
    const { installSample } = await import('./dev/sample.ts');
    installSample();
  }
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
void start();
