import { useEffect, useMemo, useRef, useState } from 'react';
import { drawShape, type DoodleTool, type Shape } from '../lib/shapes';
import { downloadDataUrl, exportCanvasAsPng } from '../lib/exportImage';

type Tool = 'browse' | DoodleTool;

// Must mirror server/src/lib/browserSession.ts DEVICE_PRESETS. viewport is
// the logical layout size the live page/CDP input events use; deviceScaleFactor
// renders at higher pixel density for crispness (frameSize = viewport * scale).
const DEVICE_PRESETS = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 },
} as const;
type DeviceMode = keyof typeof DEVICE_PRESETS;

const COLORS = ['#dc2626', '#e9520e', '#0ea5e9', '#16a34a'];
const DOODLE_TOOLS: { key: DoodleTool; label: string; icon: string }[] = [
  { key: 'rect', label: 'Box', icon: '▭' },
  { key: 'arrow', label: 'Arrow', icon: '↗' },
  { key: 'pin', label: 'Pin', icon: '📍' },
  { key: 'text', label: 'Text', icon: 'T' },
];

export default function BrowsePage() {
  const [addressInput, setAddressInput] = useState('');
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [tool, setTool] = useState<Tool>('browse');
  const [color, setColor] = useState(COLORS[0]);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [note, setNote] = useState('');

  const [deviceMode, setDeviceMode] = useState<DeviceMode>('desktop');
  const { viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR } = DEVICE_PRESETS[deviceMode];
  const FRAME_SIZE = { width: VIEWPORT.width * DEVICE_SCALE_FACTOR, height: VIEWPORT.height * DEVICE_SCALE_FACTOR };

  const [downloaded, setDownloaded] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameImgRef = useRef<HTMLImageElement>(new Image());
  const keyCaptureRef = useRef<HTMLInputElement>(null);
  const draggingRef = useRef<{ x: number; y: number } | null>(null);
  const [previewShape, setPreviewShape] = useState<Shape | null>(null);
  const isMouseDownRef = useRef(false);
  const lastMoveSentRef = useRef(0);
  const pendingMoveRef = useRef<number | null>(null);

  const nextPinLabel = useMemo(() => shapes.filter(s => s.type === 'pin').length + 1, [shapes]);

  // Redraw whenever a new frame lands or the doodle layer changes.
  function draw() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(frameImgRef.current, 0, 0, FRAME_SIZE.width, FRAME_SIZE.height);
    for (const shape of shapes) drawShape(ctx, shape);
    if (previewShape) drawShape(ctx, previewShape);
  }

  // frameImgRef's onload is bound once, but new video frames keep arriving
  // continuously — route it through a ref so it always calls the CURRENT
  // draw() (with up-to-date shapes), not a stale closure from mount.
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    frameImgRef.current.onload = () => drawRef.current();
  }, []);
  useEffect(draw, [shapes, previewShape]);

  useEffect(() => () => wsRef.current?.close(), []);

  function connect(url: string) {
    setStatus('connecting');
    setStatusMessage(null);
    setDownloaded(false);

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    // Dev: client (5173) and server (4000) are separate processes, so we
    // connect directly to the backend port. Production: the server also
    // serves the built client, so it's the same origin — no port needed.
    const wsHost = import.meta.env.DEV ? `${window.location.hostname}:4000` : window.location.host;
    const wsUrl = `${proto}://${wsHost}/ws/browse?url=${encodeURIComponent(url)}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onmessage = e => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'ready') {
        setStatus('connected');
        setCurrentUrl(msg.url);
      } else if (msg.type === 'navigated') {
        setCurrentUrl(msg.url);
      } else if (msg.type === 'deviceChanged') {
        setDeviceMode(msg.mode);
      } else if (msg.type === 'frame') {
        frameImgRef.current.src = `data:image/jpeg;base64,${msg.data}`;
      } else if (msg.type === 'error') {
        setStatus('error');
        setStatusMessage(msg.message);
      }
    };
    ws.onerror = () => {
      setStatus('error');
      setStatusMessage('Connection to the browsing server failed.');
    };
    ws.onclose = () => {
      if (status !== 'error') setStatus('idle');
    };
  }

  function handleGo() {
    if (!addressInput.trim()) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'navigate', url: addressInput }));
    } else {
      connect(addressInput);
    }
  }

  function switchDevice(mode: DeviceMode) {
    if (mode === deviceMode) return;
    setDeviceMode(mode); // optimistic — server confirms via 'deviceChanged'
    sendInput({ type: 'setDevice', mode });
  }

  function sendInput(msg: unknown) {
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(msg));
  }

  // The browser fires pointermove far faster than the remote page needs to
  // track it (100+/sec) — sending every one floods the CDP session on the
  // server and backs up the screencast, which is what shows up as lag.
  // Leading+trailing throttle keeps motion smooth at ~30fps while still
  // guaranteeing the final position (e.g. right before a drag release) gets sent.
  const MOUSE_MOVE_THROTTLE_MS = 33;
  function sendMouseMoveThrottled(x: number, y: number, buttons: number) {
    if (pendingMoveRef.current !== null) {
      window.clearTimeout(pendingMoveRef.current);
      pendingMoveRef.current = null;
    }
    const elapsed = performance.now() - lastMoveSentRef.current;
    if (elapsed >= MOUSE_MOVE_THROTTLE_MS) {
      lastMoveSentRef.current = performance.now();
      sendInput({ type: 'mouseMove', x, y, buttons });
    } else {
      pendingMoveRef.current = window.setTimeout(() => {
        lastMoveSentRef.current = performance.now();
        sendInput({ type: 'mouseMove', x, y, buttons });
        pendingMoveRef.current = null;
      }, MOUSE_MOVE_THROTTLE_MS - elapsed);
    }
  }

  function toCanvasPoint(e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  }

  // toCanvasPoint returns device-pixel (FRAME_SIZE) coordinates — correct
  // for placing doodle shapes, but CDP input events expect logical/CSS
  // pixel coordinates (VIEWPORT space), so browse-mode forwarding scales down.
  function toLogicalPoint(p: { x: number; y: number }): { x: number; y: number } {
    return { x: p.x / DEVICE_SCALE_FACTOR, y: p.y / DEVICE_SCALE_FACTOR };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const p = toCanvasPoint(e);

    if (tool === 'browse') {
      // Canvas isn't natively focusable, so without preventDefault() the
      // browser's own default mousedown handling blurs whatever we just
      // focused (right after our focus() call runs) — silently breaking
      // all keyboard forwarding.
      e.preventDefault();
      const lp = toLogicalPoint(p);
      isMouseDownRef.current = true;
      keyCaptureRef.current?.focus();
      sendInput({ type: 'mouseMove', x: lp.x, y: lp.y, buttons: 0 });
      sendInput({ type: 'mouseDown', x: lp.x, y: lp.y, button: 'left' });
      return;
    }
    if (tool === 'pin') {
      setShapes(prev => [...prev, { type: 'pin', x: p.x, y: p.y, label: nextPinLabel, color }]);
      return;
    }
    if (tool === 'text') {
      const text = window.prompt('Note text:');
      if (text && text.trim()) setShapes(prev => [...prev, { type: 'text', x: p.x, y: p.y, text: text.trim(), color }]);
      return;
    }
    draggingRef.current = p; // rect / arrow
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const p = toCanvasPoint(e);

    if (tool === 'browse') {
      const lp = toLogicalPoint(p);
      sendMouseMoveThrottled(lp.x, lp.y, isMouseDownRef.current ? 1 : 0);
      return;
    }
    if (!draggingRef.current || (tool !== 'rect' && tool !== 'arrow')) return;
    const start = draggingRef.current;
    if (tool === 'rect') {
      setPreviewShape({ type: 'rect', x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y), color });
    } else {
      setPreviewShape({ type: 'arrow', x1: start.x, y1: start.y, x2: p.x, y2: p.y, color });
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (tool === 'browse') {
      const lp = toLogicalPoint(toCanvasPoint(e));
      isMouseDownRef.current = false;
      sendInput({ type: 'mouseUp', x: lp.x, y: lp.y, button: 'left' });
      return;
    }
    if (previewShape) setShapes(prev => [...prev, previewShape]);
    draggingRef.current = null;
    setPreviewShape(null);
  }

  function handleWheel(e: React.WheelEvent<HTMLCanvasElement>) {
    if (tool !== 'browse') return;
    e.preventDefault();
    sendInput({ type: 'wheel', x: VIEWPORT.width / 2, y: VIEWPORT.height / 2, deltaX: e.deltaX, deltaY: e.deltaY });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (tool !== 'browse') return;
    e.preventDefault();
    sendInput({
      type: 'keyDown',
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
      text: e.key.length === 1 ? e.key : undefined,
    });
  }

  function handleKeyUp(e: React.KeyboardEvent<HTMLInputElement>) {
    if (tool !== 'browse') return;
    e.preventDefault();
    sendInput({ type: 'keyUp', key: e.key, code: e.code, keyCode: e.keyCode });
  }

  function undo() {
    setShapes(prev => prev.slice(0, -1));
  }

  function handleSave() {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dataUrl = exportCanvasAsPng(canvas, note, currentUrl ?? '');

    let hostname = 'page';
    try {
      if (currentUrl) hostname = new URL(currentUrl).hostname;
    } catch {
      // keep default
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    downloadDataUrl(dataUrl, `redoit-${hostname}-${stamp}.png`);

    // Clear the markup so the next capture starts fresh — but keep the live
    // browsing session (currentUrl / WS connection) exactly where it is.
    setShapes([]);
    setNote('');

    setDownloaded(true);
    setTimeout(() => setDownloaded(false), 2500);
  }

  return (
    <div style={s.page}>
      <div style={s.toolbar}>
        <div style={s.toolbarGroup}>
          <button style={s.textBtn} onClick={() => sendInput({ type: 'goBack' })} title="Back">←</button>
          <button style={s.textBtn} onClick={() => sendInput({ type: 'goForward' })} title="Forward">→</button>
          <button style={s.textBtn} onClick={() => sendInput({ type: 'reload' })} title="Reload">⟳</button>
        </div>

        <input
          style={s.addressBar}
          placeholder="Enter a URL to start browsing — e.g. yourproduct.com"
          value={addressInput || currentUrl || ''}
          onChange={e => setAddressInput(e.target.value)}
          onFocus={() => setAddressInput(currentUrl ?? '')}
          onKeyDown={e => e.key === 'Enter' && handleGo()}
          autoFocus
        />
        <button style={s.goBtn} onClick={handleGo}>Go</button>

        <div style={{ width: 1, alignSelf: 'stretch', background: '#e5e7eb' }} />

        <div style={s.toolbarGroup}>
          <button
            style={{ ...s.toolBtn, ...(deviceMode === 'desktop' ? s.toolBtnActive : {}) }}
            onClick={() => switchDevice('desktop')}
            title="View as desktop"
          >
            🖥 Desktop
          </button>
          <button
            style={{ ...s.toolBtn, ...(deviceMode === 'mobile' ? s.toolBtnActive : {}) }}
            onClick={() => switchDevice('mobile')}
            title="View as mobile"
          >
            📱 Mobile
          </button>
        </div>

        <div style={{ width: 1, alignSelf: 'stretch', background: '#e5e7eb' }} />

        <div style={s.toolbarGroup}>
          <button
            style={{ ...s.toolBtn, ...(tool === 'browse' ? s.toolBtnActive : {}) }}
            onClick={() => setTool('browse')}
          >
            🖱 Browse
          </button>
          {DOODLE_TOOLS.map(t => (
            <button
              key={t.key}
              style={{ ...s.toolBtn, ...(tool === t.key ? s.toolBtnActive : {}) }}
              onClick={() => setTool(t.key)}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        <div style={s.toolbarGroup}>
          {COLORS.map(c => (
            <button
              key={c}
              onClick={() => setColor(c)}
              style={{ ...s.swatch, background: c, outline: color === c ? '2px solid #111827' : 'none', outlineOffset: 2 }}
            />
          ))}
        </div>

        <div style={s.toolbarGroup}>
          <button style={s.textBtn} onClick={undo} disabled={shapes.length === 0}>↺ Undo</button>
          <button style={s.textBtn} onClick={() => setShapes([])} disabled={shapes.length === 0}>Clear</button>
        </div>
      </div>

      <div style={s.body}>
        <div style={s.canvasWrap}>
          {status === 'idle' && (
            <div style={s.overlayMsg}>
              <div style={s.idleContent}>
                <div style={s.idleTitle}>Find a page, mark it up, download it.</div>
                <p style={s.idleSubtitle}>Enter a URL in the address bar above and hit Go to start browsing live.</p>
              </div>
            </div>
          )}
          {status === 'connecting' && <div style={s.overlayMsg}>Starting browsing session…</div>}
          {status === 'error' && <div style={s.overlayMsgError}>⚠ {statusMessage}</div>}

          <input
            ref={keyCaptureRef}
            style={s.hiddenKeyInput}
            onKeyDown={handleKeyDown}
            onKeyUp={handleKeyUp}
          />
          <canvas
            ref={canvasRef}
            width={FRAME_SIZE.width}
            height={FRAME_SIZE.height}
            style={{ height: '100vh', width: 'auto', maxWidth: '100%', display: 'block', margin: '0 auto', cursor: tool === 'browse' ? 'default' : 'crosshair', touchAction: 'none' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onWheel={handleWheel}
          />
        </div>

        <div style={s.sidePanel}>
          <div style={s.panelLabel}>Instructions for the team</div>
          <textarea
            style={s.textarea}
            placeholder="Optional — add written context to go with your markup…"
            value={note}
            onChange={e => setNote(e.target.value)}
          />

          {downloaded && <p style={s.successLabel}>✓ Downloaded to your computer</p>}

          <button style={s.saveBtn} onClick={handleSave} disabled={status !== 'connected'}>
            Save image ↓
          </button>
        </div>
      </div>
    </div>
  );
}

const s: Record<string, React.CSSProperties> = {
  page: { minHeight: '100vh', display: 'flex', flexDirection: 'column', background: '#f3f4f6', fontFamily: "'DM Sans', -apple-system, sans-serif" },
  toolbar: { display: 'flex', alignItems: 'center', gap: 10, padding: '10px 16px', background: '#fff', borderBottom: '1px solid #e5e7eb', flexWrap: 'wrap' },
  toolbarGroup: { display: 'flex', alignItems: 'center', gap: 6 },
  addressBar: { flex: 1, minWidth: 200, padding: '8px 12px', borderRadius: 8, border: '1.5px solid #e5e7eb', fontSize: 13, fontFamily: 'monospace' },
  goBtn: { padding: '8px 16px', borderRadius: 8, border: 'none', background: '#111827', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' },
  toolBtn: { display: 'flex', alignItems: 'center', gap: 6, padding: '7px 12px', borderRadius: 8, border: '1.5px solid #e5e7eb', background: '#fff', fontSize: 13, fontWeight: 600, color: '#374151', cursor: 'pointer', whiteSpace: 'nowrap' },
  toolBtnActive: { borderColor: '#111827', background: '#111827', color: '#fff' },
  swatch: { width: 24, height: 24, borderRadius: '50%', border: 'none', cursor: 'pointer' },
  textBtn: { padding: '7px 12px', borderRadius: 8, border: '1.5px solid #e5e7eb', background: '#fff', fontSize: 13, fontWeight: 600, color: '#374151', cursor: 'pointer' },

  body: { flex: 1, display: 'flex', gap: 20, padding: 20, alignItems: 'flex-start' },
  canvasWrap: { flex: 1, position: 'relative', background: '#fff', borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.06)', overflow: 'hidden', border: '1px solid #e5e7eb' },
  overlayMsg: { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,0.9)', color: '#6b7280', fontSize: 14, zIndex: 2 },
  overlayMsgError: { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,0.95)', color: '#dc2626', fontSize: 14, fontWeight: 600, padding: 24, textAlign: 'center', zIndex: 2 },
  hiddenKeyInput: { position: 'absolute', opacity: 0, pointerEvents: 'none', width: 1, height: 1, top: 0, left: 0 },

  sidePanel: { width: 320, flexShrink: 0, background: '#fff', borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.06)', border: '1px solid #e5e7eb', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 },
  panelLabel: { fontSize: 12, fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em' },
  textarea: { minHeight: 400, padding: 12, borderRadius: 8, border: '1.5px solid #e5e7eb', fontSize: 14, fontFamily: 'inherit', resize: 'vertical' },
  saveBtn: { padding: '12px 16px', borderRadius: 10, border: 'none', background: '#111827', color: '#fff', fontSize: 14, fontWeight: 700, cursor: 'pointer' },
  successLabel: { fontSize: 13, fontWeight: 700, color: '#16a34a', margin: 0 },
};
