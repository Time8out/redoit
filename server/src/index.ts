import 'dotenv/config';
import { createServer } from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { startBrowseSession } from './lib/browserSession.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// In production, this same server also serves the built client — one
// deployed service, one origin, so the browser's WebSocket connection
// (same-origin) never has to deal with CORS or a separate host/port.
if (process.env.NODE_ENV === 'production') {
  const clientDist = path.resolve(__dirname, '../../client/dist');
  app.use(express.static(clientDist));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

const server = createServer(app);

// Live browsing sessions: one WebSocket connection = one Playwright browser
// tab, streamed to the client via CDP screencast and driven by forwarded
// input events. Lives at /ws/browse?url=<initial-url>. Saving is entirely
// client-side (canvas → local download), so there's no persistence layer.
const wss = new WebSocketServer({ server, path: '/ws/browse' });
wss.on('connection', (ws, req) => {
  const requestUrl = new URL(req.url ?? '', 'http://localhost');
  const initialUrl = requestUrl.searchParams.get('url') ?? '';
  startBrowseSession(ws, initialUrl);
});

const port = Number(process.env.PORT) || 4000;
server.listen(port, () => {
  console.log(`redoit server listening on http://localhost:${port}`);
});
