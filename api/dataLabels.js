import { drawCheckbox } from '../ui/checkboxMarks.js';
import { fitText } from '../ui/boardRender.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

const LABEL_FONT_FAMILY = 'Atkinson Hyperlegible Next';
const LABEL_SCREEN_PIXELS = 18;
export const LABEL_GAP_SHARE = 0.7;
export const LABEL_HIDE_DISTANCE = 40;
const LABEL_FRONT_SHARE = 0.02;
const LABEL_BOX_SHARE = 1.15;
const BUBBLE_FILL = 'rgba(255, 255, 255, 0.95)';
const BUBBLE_TEXT = '#333333';
const BUBBLE_HEIGHT_SHARE = 1.7;
const BUBBLE_MARGIN_SHARE = 0.6;

export const labelFont = (font = LABEL_SCREEN_PIXELS) =>
  `400 ${font}px "${LABEL_FONT_FAMILY}", sans-serif`;

export const labelPixels = () => LABEL_SCREEN_PIXELS * (flock.displayScale ?? 1);

export const sameContent = (a, b) => a?.text === b?.text && a?.ticked === b?.ticked;

const MAX_LABEL_CHARACTERS = 30;
const MAX_LABEL_PIXELS = 2048;

const CLUSTER =
  /\p{RI}{2}|[^\p{M}‍](?:[\p{M}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]|‍[^\p{M}‍])*|[\s\S]/gu;

export function clusterParts(text) {
  return Array.from(text.matchAll(CLUSTER), ([segment]) => ({ segment }));
}

let graphemes = null;

export function shortLabel(text) {
  const value = String(text ?? '');
  if (value.length <= MAX_LABEL_CHARACTERS) return value;
  graphemes ??= globalThis.Intl?.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : { segment: clusterParts };
  const parts = [];
  for (const { segment } of graphemes.segment(value)) {
    if (parts.length === MAX_LABEL_CHARACTERS) return `${parts.join('').trimEnd()}…`;
    parts.push(segment);
  }
  return value;
}

function roundedRect(context, x, y, width, height, r) {
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

let measureContext = null;

function bubbleLayout(content, font) {
  const box = typeof content.ticked === 'boolean' ? font * LABEL_BOX_SHARE : 0;
  measureContext ??= document.createElement('canvas').getContext('2d');
  measureContext.font = labelFont(font);
  const margin = font * BUBBLE_MARGIN_SHARE;
  const text = fitText(measureContext, content.text, MAX_LABEL_PIXELS - box - margin * 2 - 1);
  const textWidth = measureContext.measureText(text).width;
  const bubbleWidth = Math.ceil(textWidth + box + margin * 2);
  const bubbleHeight = Math.round(font * BUBBLE_HEIGHT_SHARE);
  return {
    text,
    box,
    margin,
    bubbleWidth,
    bubbleHeight,
    width: bubbleWidth,
    height: bubbleHeight,
  };
}

export function paintLabel(label, font) {
  const { content, texture } = label;
  const layout = bubbleLayout(content, font);
  const size = texture.getSize();
  if (size.width !== layout.width || size.height !== layout.height) {
    texture.scaleTo(layout.width, layout.height);
  }
  const { text, box, margin, bubbleWidth, bubbleHeight } = layout;
  const context = texture.getContext();
  context.clearRect(0, 0, layout.width, layout.height);
  roundedRect(context, 0, 0, bubbleWidth, bubbleHeight, bubbleHeight / 2);
  context.fillStyle = BUBBLE_FILL;
  context.fill();
  const middle = bubbleHeight / 2;
  context.fillStyle = BUBBLE_TEXT;
  if (box) drawCheckbox(context, content.ticked, margin, middle, font);
  context.font = labelFont(font);
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.fillText(text, margin + box, middle);
  texture.update();
  label.font = font;
  label.layout = layout;
}

function excludeFromEffects(plane) {
  try {
    flock.highlighter?.addExcludedMesh?.(plane);
  } catch {
    // Highlight layer may not exist yet.
  }
  try {
    flock.glowLayer?.addExcludedMesh?.(plane);
  } catch {
    // Glow layer is created lazily.
  }
}

export function createLabel(name, content, { parent = null, metadata = {} } = {}) {
  const { BABYLON, scene } = flock;
  const texture = new BABYLON.DynamicTexture(
    name,
    { width: 1, height: 1 },
    scene,
    false,
    BABYLON.Texture.BILINEAR_SAMPLINGMODE
  );
  texture.hasAlpha = true;
  const label = { content, texture };
  paintLabel(label, labelPixels());

  const material = new BABYLON.StandardMaterial(name, scene);
  material.diffuseTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.emissiveColor = BABYLON.Color3.White();
  material.specularColor = BABYLON.Color3.Black();
  material.disableLighting = true;
  material.backFaceCulling = false;

  const anchor = new BABYLON.TransformNode(`${name}Anchor`, scene);
  anchor.parent = parent;

  const plane = BABYLON.MeshBuilder.CreatePlane(name, { width: 1, height: 1 }, scene);
  plane.parent = anchor;
  plane.material = material;
  plane.billboardMode = BABYLON.Mesh.BILLBOARDMODE_ALL;
  plane.isPickable = false;
  plane.checkCollisions = false;
  plane.receiveShadows = false;
  plane.metadata = { isTextPlane: true, ...metadata };
  excludeFromEffects(plane);
  return Object.assign(label, { anchor, plane, material });
}

export function disposeLabel(label) {
  if (!label.plane.isDisposed()) label.plane.dispose();
  if (!label.anchor.isDisposed()) label.anchor.dispose();
  label.material.dispose();
  label.texture.dispose();
}

let viewPoint = null;

export function worldPerPixel(camera, engine, point) {
  const { Camera, Vector3 } = flock.BABYLON;
  const viewport = camera.viewport;
  if (camera.mode === Camera.ORTHOGRAPHIC_CAMERA) {
    const pixels = engine.getRenderHeight() * viewport.height;
    if (!pixels) return null;
    const half = engine.getRenderHeight() / 2;
    const top = camera.orthoTop ?? half;
    const bottom = camera.orthoBottom ?? -half;
    return { unit: Math.abs(top - bottom) / pixels, depth: 0 };
  }
  const horizontal = camera.fovMode === Camera.FOVMODE_HORIZONTAL_FIXED;
  const pixels = horizontal
    ? engine.getRenderWidth() * viewport.width
    : engine.getRenderHeight() * viewport.height;
  if (!pixels) return null;
  viewPoint ??= new Vector3();
  Vector3.TransformCoordinatesToRef(point, camera.getViewMatrix(), viewPoint);
  if (!(viewPoint.z > 0)) return null;
  return { unit: (2 * viewPoint.z * Math.tan(camera.fov / 2)) / pixels, depth: viewPoint.z };
}

// Scales the label so one texture pixel covers one screen pixel; a label in
// front moves a little towards the camera and shrinks to keep that size.
export function fitLabel(label, { unit, front, camera, perspective, scale }) {
  let size = unit;
  if (front) {
    label.anchor.computeWorldMatrix(true);
    const at = label.anchor.getAbsolutePosition();
    const toCamera = camera.globalPosition.subtract(at).scaleInPlace(LABEL_FRONT_SHARE);
    label.anchor.setAbsolutePosition(at.add(toCamera));
    if (perspective) size = unit * (1 - LABEL_FRONT_SHARE);
  }
  const { width, height } = label.layout;
  label.plane.scaling.set(
    (width * size) / (scale?.x || 1),
    (height * size) / (scale?.y || 1),
    (height * size) / (scale?.z || 1)
  );
}

export function whenLabelFontReady(callback) {
  const fonts = globalThis.document?.fonts;
  if (!fonts?.load || fonts.check?.(labelFont())) return;
  fonts
    .load(labelFont())
    .then(callback)
    .catch(() => {});
}
