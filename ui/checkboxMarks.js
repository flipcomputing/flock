const BOX = { x: 0.1, y: 0.1, size: 0.8, radius: 0.14 };
const TICK = [
  [0.27, 0.5],
  [0.43, 0.67],
  [0.75, 0.33],
];

export const isCheckbox = (spec) => spec?.type === 'checkbox';

function boxPath() {
  const { x, y, size, radius: r } = BOX;
  const end = x + size;
  const bottom = y + size;
  return (
    `M${x + r} ${y}H${end - r}Q${end} ${y} ${end} ${y + r}V${bottom - r}` +
    `Q${end} ${bottom} ${end - r} ${bottom}H${x + r}Q${x} ${bottom} ${x} ${bottom - r}` +
    `V${y + r}Q${x} ${y} ${x + r} ${y}Z`
  );
}

const tickPath = () => TICK.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join('');

export function checkboxSvg(ticked) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'table-editor-checkbox');
  svg.setAttribute('viewBox', '0 0 1 1');
  svg.setAttribute('width', '1.1em');
  svg.setAttribute('height', '1.1em');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const box = document.createElementNS(ns, 'path');
  box.setAttribute('class', 'table-editor-checkbox-box');
  box.setAttribute('d', boxPath());
  svg.append(box);
  if (ticked) {
    const tick = document.createElementNS(ns, 'path');
    tick.setAttribute('class', 'table-editor-checkbox-tick');
    tick.setAttribute('d', tickPath());
    svg.append(tick);
  }
  return svg;
}

export function drawCheckbox(ctx, ticked, x, middle, size) {
  const top = middle - size / 2;
  const { x: bx, y: by, size: bs, radius } = BOX;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, size * 0.08);
  ctx.beginPath();
  const box = [x + bx * size, top + by * size, bs * size, bs * size];
  if (ctx.roundRect) ctx.roundRect(...box, radius * size);
  else ctx.rect(...box);
  ctx.stroke();
  if (ticked) {
    ctx.lineWidth = Math.max(1.5, size * 0.13);
    ctx.beginPath();
    TICK.forEach(([tx, ty], i) => {
      const px = x + tx * size;
      const py = top + ty * size;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    });
    ctx.stroke();
  }
  ctx.restore();
}
