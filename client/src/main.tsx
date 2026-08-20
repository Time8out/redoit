import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* import.meta.env.BASE_URL mirrors vite.config.ts's `base` — "/" in
        dev/Render (served from the domain root), "/redoit/" on GitHub
        Pages (served from a repo subpath). Without this, BrowserRouter
        looks for routes at the root path and finds no match under a
        subpath, silently rendering nothing. */}
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
