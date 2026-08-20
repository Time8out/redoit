const PANEL_WIDTH = 320;
const CARD_MARGIN = 20;
const CARD_PADDING = 20;
const LINE_HEIGHT = 24;
const FONT = '15px Arial, sans-serif';
const LABEL_FONT = 'bold 12px Arial, sans-serif';
const HEADER_HEIGHT = 52;

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

function truncateToWidth(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let truncated = text;
  while (truncated.length > 1 && ctx.measureText(truncated + '…').width > maxWidth) {
    truncated = truncated.slice(0, -1);
  }
  return truncated + '…';
}

/**
 * Composites the source canvas into a presentable "report card": a branded
 * header (source URL + capture time) above the screenshot, with an optional
 * instructions panel to the right (matching the app's own side-panel
 * layout) when a note was written. Instructions travel with the file itself
 * since there's no backend to attach them to separately.
 */
export function exportCanvasAsPng(source: HTMLCanvasElement, note: string, sourceUrl: string): string {
  const trimmed = note.trim();
  const totalWidth = source.width + (trimmed ? PANEL_WIDTH : 0);

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d')!;

  let panelContentHeight = 0;
  let lines: string[] = [];
  const cardWidth = PANEL_WIDTH - CARD_MARGIN * 2;
  if (trimmed) {
    measureCtx.font = FONT;
    lines = wrapText(measureCtx, trimmed, cardWidth - CARD_PADDING * 2);
    const cardHeight = CARD_PADDING * 2 + 22 + lines.length * LINE_HEIGHT;
    panelContentHeight = CARD_MARGIN * 2 + cardHeight;
  }

  const out = document.createElement('canvas');
  out.width = totalWidth;
  out.height = HEADER_HEIGHT + Math.max(source.height, panelContentHeight);
  const ctx = out.getContext('2d')!;

  // ── Header ──
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, totalWidth, HEADER_HEIGHT);

  ctx.fillStyle = '#e9520e';
  ctx.beginPath();
  ctx.arc(20, HEADER_HEIGHT / 2, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = 'bold 14px Arial, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText('redoit', 32, HEADER_HEIGHT / 2);
  const brandWidth = ctx.measureText('redoit').width;

  const timestamp = new Date().toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  ctx.font = '12px Arial, sans-serif';
  ctx.fillStyle = '#9ca3af';
  ctx.textAlign = 'right';
  ctx.fillText(timestamp, totalWidth - 20, HEADER_HEIGHT / 2);
  const timestampWidth = ctx.measureText(timestamp).width;

  ctx.textAlign = 'left';
  ctx.font = '13px Arial, sans-serif';
  ctx.fillStyle = '#9ca3af';
  const urlMaxWidth = totalWidth - (32 + brandWidth + 16) - (timestampWidth + 32) - 20;
  ctx.fillText(truncateToWidth(ctx, sourceUrl, urlMaxWidth), 32 + brandWidth + 16, HEADER_HEIGHT / 2);

  // ── Screenshot + optional instructions card ──
  ctx.fillStyle = '#f3f4f6';
  ctx.fillRect(0, HEADER_HEIGHT, totalWidth, out.height - HEADER_HEIGHT);
  ctx.drawImage(source, 0, HEADER_HEIGHT);

  if (trimmed) {
    const cardX = source.width + CARD_MARGIN;
    const cardY = HEADER_HEIGHT + CARD_MARGIN;
    const cardHeight = CARD_PADDING * 2 + 22 + lines.length * LINE_HEIGHT;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.10)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(cardX, cardY, cardWidth, cardHeight, 14);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(cardX + 0.5, cardY + 0.5, cardWidth - 1, cardHeight - 1, 14);
    ctx.stroke();

    ctx.fillStyle = '#e9520e';
    ctx.beginPath();
    ctx.arc(cardX + CARD_PADDING + 3, cardY + CARD_PADDING + 7, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = LABEL_FONT;
    ctx.fillStyle = '#6b7280';
    ctx.textBaseline = 'top';
    ctx.fillText('INSTRUCTIONS', cardX + CARD_PADDING + 12, cardY + CARD_PADDING);

    ctx.font = FONT;
    ctx.fillStyle = '#111827';
    lines.forEach((line, i) => {
      ctx.fillText(line, cardX + CARD_PADDING, cardY + CARD_PADDING + 22 + i * LINE_HEIGHT);
    });
  }

  return out.toDataURL('image/png');
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mime = header.match(/data:(.*);base64/)?.[1] ?? 'image/png';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

/**
 * Downloads via a Blob object URL rather than a raw data: URL — more
 * reliable for repeated downloads triggered from the same page (Chrome in
 * particular can start silently dropping subsequent data: URL downloads
 * after the first one unless the "multiple downloads" permission is
 * granted; object URLs don't hit that as consistently).
 */
export function downloadDataUrl(dataUrl: string, filename: string) {
  const blob = dataUrlToBlob(dataUrl);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
