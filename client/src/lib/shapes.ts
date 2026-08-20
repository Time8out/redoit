export type Shape =
  | { type: 'rect'; x: number; y: number; w: number; h: number; color: string }
  | { type: 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string }
  | { type: 'pin'; x: number; y: number; label: number; color: string }
  | { type: 'text'; x: number; y: number; text: string; color: string };

export type DoodleTool = 'rect' | 'arrow' | 'pin' | 'text';

function drawArrow(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  const headLength = 16;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - headLength * Math.cos(angle - Math.PI / 6), y2 - headLength * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(x2 - headLength * Math.cos(angle + Math.PI / 6), y2 - headLength * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
}

export function drawShape(ctx: CanvasRenderingContext2D, shape: Shape) {
  ctx.strokeStyle = shape.color;
  ctx.fillStyle = shape.color;
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (shape.type === 'rect') {
    ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);
  } else if (shape.type === 'arrow') {
    drawArrow(ctx, shape.x1, shape.y1, shape.x2, shape.y2);
  } else if (shape.type === 'pin') {
    ctx.beginPath();
    ctx.arc(shape.x, shape.y, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 18px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(shape.label), shape.x, shape.y + 1);
  } else if (shape.type === 'text') {
    ctx.font = 'bold 22px Arial, sans-serif';
    ctx.textBaseline = 'top';
    const metrics = ctx.measureText(shape.text);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(shape.x - 4, shape.y - 2, metrics.width + 8, 28);
    ctx.fillStyle = shape.color;
    ctx.fillText(shape.text, shape.x, shape.y);
  }
}
