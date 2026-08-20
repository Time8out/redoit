import { chromium, type Browser, type Page, type CDPSession } from 'playwright';
import type { WebSocket, RawData } from 'ws';
import { normalizeUrl } from './screenshot.js';

// viewport is the LOGICAL layout size (what the site's responsive CSS sees,
// and the coordinate space CDP input events use). deviceScaleFactor renders
// at higher pixel density on top of that — same layout width, sharper
// pixels — like a Retina display.
export const DEVICE_PRESETS = {
  desktop: {
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    isMobile: false,
    hasTouch: false,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  },
  mobile: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  },
} as const;
export type DeviceMode = keyof typeof DEVICE_PRESETS;

function frameSizeFor(mode: DeviceMode) {
  const p = DEVICE_PRESETS[mode];
  return { width: p.viewport.width * p.deviceScaleFactor, height: p.viewport.height * p.deviceScaleFactor };
}

function send(ws: WebSocket, msg: unknown) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

export async function startBrowseSession(ws: WebSocket, initialUrl: string) {
  let browser: Browser | null = null;
  let page: Page | null = null;
  let cdp: CDPSession | null = null;
  let closed = false;

  async function cleanup() {
    if (closed) return;
    closed = true;
    try {
      await browser?.close();
    } catch {
      // already gone — fine
    }
  }

  let normalized: string;
  try {
    normalized = normalizeUrl(initialUrl);
  } catch (err) {
    send(ws, { type: 'error', message: (err as Error).message });
    ws.close();
    return;
  }

  let deviceMode: DeviceMode = 'desktop';

  try {
    const desktop = DEVICE_PRESETS.desktop;
    // --no-sandbox is required in most containerized hosts (Render, CI
    // runners, etc.) — they don't grant the kernel capabilities Chrome's
    // default sandbox needs, so without this the browser launches but
    // rendering silently fails (blank frames, no error anywhere).
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const context = await browser.newContext({
      viewport: desktop.viewport,
      deviceScaleFactor: desktop.deviceScaleFactor,
      userAgent: desktop.userAgent,
    });
    page = await context.newPage();
    cdp = await context.newCDPSession(page);

    page.on('framenavigated', frame => {
      if (page && frame === page.mainFrame()) send(ws, { type: 'navigated', url: frame.url() });
    });

    cdp.on('Page.screencastFrame', (params: { data: string; sessionId: number }) => {
      send(ws, { type: 'frame', data: params.data });
      cdp?.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
    });

    const desktopFrameSize = frameSizeFor('desktop');
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 80,
      maxWidth: desktopFrameSize.width,
      maxHeight: desktopFrameSize.height,
    });

    // Don't fail the whole session if the first navigation is slow/errors —
    // the PM can still see the error state rendered in the stream and retry
    // via the address bar.
    await page.goto(normalized, { waitUntil: 'load', timeout: 25000 }).catch(() => {});

    send(ws, { type: 'ready', viewport: desktop.viewport, frameSize: desktopFrameSize, mode: deviceMode, url: normalized });
  } catch (err) {
    console.error('[browserSession] failed to start:', err);
    send(ws, { type: 'error', message: 'Could not start a browsing session for that URL.' });
    await cleanup();
    return;
  }

  ws.on('message', async (raw: RawData) => {
    if (!page || !cdp) return;
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    try {
      switch (msg.type) {
        case 'mouseMove':
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: msg.x, y: msg.y, buttons: msg.buttons ?? 0 });
          break;
        case 'mouseDown':
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: msg.x, y: msg.y, button: msg.button ?? 'left', clickCount: 1 });
          break;
        case 'mouseUp':
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: msg.x, y: msg.y, button: msg.button ?? 'left', clickCount: 1 });
          break;
        case 'wheel':
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: msg.x, y: msg.y, deltaX: msg.deltaX, deltaY: msg.deltaY });
          break;
        case 'keyDown':
          // windowsVirtualKeyCode is what Chrome uses to know WHICH action a
          // non-printable key means (Backspace/Delete/Enter/arrows all have
          // no `text`) — without it those keys are silently dropped. But
          // sending it ALONGSIDE `text` breaks plain character insertion
          // (Chrome routes it through key-shortcut handling instead of text
          // insertion) — so only attach it when there's no text to insert.
          await cdp.send('Input.dispatchKeyEvent', msg.text
            ? { type: 'keyDown', key: msg.key, code: msg.code, text: msg.text, unmodifiedText: msg.text }
            : { type: 'keyDown', key: msg.key, code: msg.code, windowsVirtualKeyCode: msg.keyCode, nativeVirtualKeyCode: msg.keyCode });
          break;
        case 'keyUp':
          // keyUp never inserts text, so there's no text-vs-vkeycode
          // conflict here — safe to always include it.
          await cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: msg.key,
            code: msg.code,
            windowsVirtualKeyCode: msg.keyCode,
            nativeVirtualKeyCode: msg.keyCode,
          });
          break;
        case 'navigate': {
          const url = normalizeUrl(msg.url);
          await page.goto(url, { waitUntil: 'load', timeout: 25000 }).catch(() => {});
          break;
        }
        case 'goBack':
          await page.goBack().catch(() => {});
          break;
        case 'goForward':
          await page.goForward().catch(() => {});
          break;
        case 'reload':
          await page.reload().catch(() => {});
          break;
        case 'setDevice': {
          const mode: DeviceMode = msg.mode === 'mobile' ? 'mobile' : 'desktop';
          if (mode === deviceMode) break;
          deviceMode = mode;
          const preset = DEVICE_PRESETS[mode];

          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: preset.viewport.width,
            height: preset.viewport.height,
            deviceScaleFactor: preset.deviceScaleFactor,
            mobile: preset.isMobile,
          });
          await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: preset.hasTouch });
          await cdp.send('Network.setUserAgentOverride', { userAgent: preset.userAgent });

          // Restart the screencast so its frame-size cap matches the new device.
          const newFrameSize = frameSizeFor(mode);
          await cdp.send('Page.stopScreencast').catch(() => {});
          await cdp.send('Page.startScreencast', {
            format: 'jpeg',
            quality: 80,
            maxWidth: newFrameSize.width,
            maxHeight: newFrameSize.height,
          });

          send(ws, { type: 'deviceChanged', mode, viewport: preset.viewport, frameSize: newFrameSize });
          break;
        }
      }
    } catch (err) {
      console.error('[browserSession] input dispatch failed:', err);
    }
  });

  ws.on('close', cleanup);
  ws.on('error', cleanup);
}
