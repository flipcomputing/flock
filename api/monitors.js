import {
  registerUIText,
  setUIControlHidden,
  unregisterUIControl,
} from '../accessibility/uiA11y.js';
import {
  anchorControl,
  claimUIControl,
  ensureUITexture,
  registerUILayout,
  storeLayout,
} from './ui.js';
import { MONITOR_DEFAULTS } from '../blocks/monitorOptions.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

const FONT_FAMILY = 'Atkinson Hyperlegible Next';
const FONT_SIZE = 20;
const LARGE_FONT_SIZE = 32;
const MAX_TEXT = 200;

const monitors = new WeakMap();

export const monitorId = (name) => `monitor:${name}`;

export function monitorText(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : String(value);
  }
  if (typeof value === 'string') return value.slice(0, MAX_TEXT);
  if (typeof value === 'boolean') return String(value);
  return '';
}

function textColorFor(background) {
  let hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(background ?? ''))?.[1];
  if (!hex) return '#ffffff';
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.5 ? '#1a1a1a' : '#ffffff';
}

function twinText(state) {
  return `${state.labelText}: ${state.text}`;
}

function createMonitor(id) {
  const { Rectangle, StackPanel, TextBlock, Control } = flock.GUI;
  const panel = new Rectangle(id);
  panel.thickness = 0;
  panel.adaptWidthToChildren = true;
  panel.adaptHeightToChildren = true;
  panel.isPointerBlocker = false;

  const row = new StackPanel(`${id}:row`);
  row.isVertical = false;
  row.adaptHeightToChildren = true;
  panel.addControl(row);

  const label = new TextBlock(`${id}:label`);
  const value = new TextBlock(`${id}:value`);
  const pill = new Rectangle(`${id}:pill`);
  pill.thickness = 0;
  pill.adaptWidthToChildren = true;
  pill.adaptHeightToChildren = true;
  pill.addControl(value);
  row.addControl(label);
  row.addControl(pill);

  for (const text of [label, value]) {
    text.resizeToFit = true;
    text.textWrapping = false;
    text.isPointerBlocker = false;
    text.fontFamily = FONT_FAMILY;
    text.textVerticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
  }
  label.color = '#1a1a1a';
  label.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
  pill.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;

  monitors.set(panel, { row, label, value, pill, labelText: '', text: '', getValue: null });

  const scene = flock.scene;
  const follow = scene.onBeforeRenderObservable.add(() => refresh(panel));
  panel.onDisposeObservable.add(() => {
    scene.onBeforeRenderObservable.remove(follow);
    unregisterUIControl(id);
    monitors.delete(panel);
  });
  return panel;
}

function layoutMonitor(panel, options) {
  const state = monitors.get(panel);
  if (!state) return;
  const { x, y } = storeLayout(panel, options);
  const large = options.style === 'LARGE';
  const scale = flock.displayScale;
  const fontSize = Math.round((large ? LARGE_FONT_SIZE : FONT_SIZE) * scale);
  const gap = Math.round(4 * scale);
  const padH = Math.round(8 * scale);
  const padV = Math.round(2 * scale);

  const { label, name } = options;
  const color = options.color || MONITOR_DEFAULTS.color;
  state.labelText = label === '' || label == null ? String(name) : String(label);
  state.label.text = state.labelText;
  state.label.isVisible = !large;
  state.label.fontSize = fontSize;
  state.label.paddingLeft = `${padH}px`;
  state.label.paddingRight = `${gap}px`;

  state.value.fontSize = fontSize;
  state.value.paddingLeft = `${padH}px`;
  state.value.paddingRight = `${padH}px`;
  state.value.paddingTop = `${padV}px`;
  state.value.paddingBottom = `${padV}px`;
  state.value.color = textColorFor(color);
  state.pill.background = color;
  state.pill.cornerRadius = Math.round(fontSize / 2);

  panel.background = large ? 'transparent' : 'rgba(255, 255, 255, 0.9)';
  panel.cornerRadius = Math.round(6 * scale);
  const inset = `${large ? 0 : gap}px`;
  state.row.paddingTop = inset;
  state.row.paddingBottom = inset;
  state.row.paddingRight = inset;

  const { h, v } = anchorControl(panel, x, y, options);
  const height = fontSize + 2 * (padV + gap);
  registerUIText(
    panel.name,
    twinText(state),
    { x: h.px, y: v.px, w: Math.round(160 * scale), h: height, hEdge: h.edge, vEdge: v.edge },
    { live: false }
  );
}

registerUILayout('monitor', layoutMonitor);

function refresh(panel) {
  const state = monitors.get(panel);
  if (!state?.getValue) return;
  let value;
  try {
    value = state.getValue();
  } catch {
    value = undefined;
  }
  const text = monitorText(value);
  if (text === state.text) return;
  state.text = text;
  state.value.text = text;
  registerUIText(panel.name, twinText(state), undefined, { live: false });
}

function whenFontReady(panel) {
  const fonts = globalThis.document?.fonts;
  if (!fonts || fonts.status === 'loaded') return;
  fonts.ready.then(() => {
    if (!panel.isDisposed) panel._markAsDirty();
  });
}

export const flockMonitors = {
  showVariable({
    name,
    label = '',
    getValue,
    style = 'NORMAL',
    color = MONITOR_DEFAULTS.color,
    x = MONITOR_DEFAULTS.x,
    y = MONITOR_DEFAULTS.y,
    hAlign = 'LEFT',
    vAlign = 'TOP',
    blockKey = null,
    editorPreview = false,
  } = {}) {
    if (!flock.scene || !flock.GUI || name == null || name === '') return;
    const id = monitorId(String(name));
    const texture = ensureUITexture();
    let panel = texture.getControlByName(id);
    if (!monitors.has(panel)) {
      panel?.dispose();
      panel = createMonitor(id);
      texture.addControl(panel);
    }
    panel.sectionOwner = flock._currentSection;
    if (!editorPreview && panel.metadata) panel.metadata.editorPreview = false;
    claimUIControl(panel, 'monitor', blockKey, editorPreview);
    monitors.get(panel).getValue = typeof getValue === 'function' ? getValue : null;
    layoutMonitor(panel, {
      name: String(name),
      label,
      style,
      color,
      x,
      y,
      hAlign,
      vAlign,
    });
    panel.isVisible = true;
    setUIControlHidden(id, false);
    refresh(panel);
    whenFontReady(panel);
  },

  hideVariable(name) {
    if (name == null) return;
    const id = monitorId(String(name));
    const panel = flock.scene?.UITexture?.getControlByName(id);
    if (!panel) return;
    panel.isVisible = false;
    setUIControlHidden(id, true);
  },
};
