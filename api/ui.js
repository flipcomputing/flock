import { getBoundKeys } from '../input/bindings.js';
import { isVector } from './math.js';
import { isTableRow, tableRowText } from './tables.js';
import { JoystickSource } from '../input/joystickSource.js';
import {
  registerUIButton,
  registerUISlider,
  registerUIInput,
  registerUIText,
  unregisterUIControl,
} from '../accessibility/uiA11y.js';
import { setInteractIndicatorEnabled } from '../ui/interactIndicator.js';
import { getPlayerControlsEnabled, onControlPreferenceChange } from '../ui/controlPreferences.js';
import { normaliseColourInput } from '../blocks/colourvalidation.js';

let flock;
//let fontFamily = "Asap";
let fontFamily = 'Atkinson Hyperlegible Next';

// On-screen control geometry, in unscaled px. Each grid cell holds one button
// plus a gutter, and the whole grid is inset from the canvas edge by the margin.
const CONTROL_BUTTON_SIZE = 62;
const CONTROL_CELL_SIZE = 72;
const CONTROLS_EDGE_MARGIN = 5;
// Distance from the canvas edge to the nearest button face.
const CONTROLS_EDGE_INSET = CONTROLS_EDGE_MARGIN + (CONTROL_CELL_SIZE - CONTROL_BUTTON_SIZE) / 2;
// Minimum space kept between the movement and action grids when the canvas is
// too narrow and the controls shrink to fit.
const CONTROLS_MIN_GAP = 16;

// Canvas-painted GUI text can't inherit the browser's font-size preferences,
// so approximate them from the root font-size. baseCssPx is the size at a 16px
// root.
function uiFontSizePx(baseCssPx = 16) {
  const hardwareScaling = flock?.engine?.getHardwareScalingLevel?.();
  const dpr = hardwareScaling
    ? 1 / hardwareScaling
    : (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  let rootPx = 16;
  try {
    const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (Number.isFinite(px) && px > 0) rootPx = px;
  } catch {
    /* non-DOM env (e.g. tests) — fall back to the 16px default */
  }
  // Clamped to 1×–2×: small preferences must not shrink captions, extreme ones
  // must not blow out the layout.
  const prefScale = Math.min(2, Math.max(1, rootPx / 16));
  return Math.round(baseCssPx * prefScale * dpr);
}

// A fullscreen GUI layer is not rendered inside an immersive session, so the controls
// ride on the XR HUD plane instead while one is running.
function controlsHost() {
  return flock._xrHUDActive && flock.meshTexture ? flock.meshTexture : flock.controlsTexture;
}

function addControlsRoot(control) {
  const host = controlsHost();
  host.addControl(control);
  if (host !== flock.controlsTexture) flock._xrHUDControlRoots.push(control);
}

function disposeControls() {
  flock._xrHUDControlRoots.forEach((control) => control.dispose());
  flock._xrHUDControlRoots = [];
  flock.controlsTexture?.dispose();
  flock.controlsTexture = null;
}

function currentControlsScale() {
  const baseDisplayScale = flock._controlsBaseDisplayScale ?? flock.displayScale;
  const baseHardwareScaling = flock._controlsBaseHardwareScaling ?? 1;
  const hardwareScaling = flock.engine?.getHardwareScalingLevel?.() ?? baseHardwareScaling;
  return baseDisplayScale * (baseHardwareScaling / hardwareScaling);
}

function controlsSides(layout) {
  if (layout.kind === 'buttons') {
    return {
      movement: layout.control === 'ARROWS' || layout.control === 'BOTH',
      actions: layout.control === 'ACTIONS' || layout.control === 'BOTH',
    };
  }
  return {
    movement: ['ARROWS', 'WASD', 'JOYSTICK'].includes(layout.movement),
    actions: !!actionButtonLabels(layout.actions),
  };
}

// Shrinks the controls on a narrow canvas (e.g. a portrait phone) so the
// movement and action grids never overlap or run off the edge.
function fitControlsScale(layout, scale) {
  if (!layout || controlsHost() !== flock.controlsTexture) return scale;
  const renderWidth = flock.engine?.getRenderWidth?.();
  if (!renderWidth) return scale;
  const { movement, actions } = controlsSides(layout);
  let needed = 0;
  if (movement) needed += CONTROLS_EDGE_MARGIN + 3 * CONTROL_CELL_SIZE;
  if (actions) needed += CONTROLS_EDGE_MARGIN + 2 * CONTROL_CELL_SIZE;
  if (movement && actions) needed += CONTROLS_MIN_GAP;
  if (!needed) return scale;
  return Math.min(scale, renderWidth / needed);
}

// AUTO defers to the Tools panel preference, so the layout keeps the mode and
// re-derives visibility per render rather than caching an answer.
function controlsShouldShow(mode) {
  return mode === 'ENABLED' || (mode === 'AUTO' && getPlayerControlsEnabled());
}

// What the four action buttons show. 'LETTERS' matches the r/e/f/space key
// bindings (with the usual spacebar glyph); 'NUMBERS' is the 1-4 pad. The block
// keeps the old field values, so 'YES' means the number pad and 'NO' means no
// action buttons; 'NUMBERS'/'NONE' are accepted too for direct script calls.
const ACTION_BUTTON_LABELS = {
  YES: ['1', '2', '3', '4'],
  NUMBERS: ['1', '2', '3', '4'],
  LETTERS: ['R', 'E', 'F', '␣'],
};
function actionButtonLabels(actions) {
  return Object.hasOwn(ACTION_BUTTON_LABELS, actions) ? ACTION_BUTTON_LABELS[actions] : null;
}

function renderControls(layout, scale) {
  flock._onScreenSource?.releaseAll();
  if (flock._joystickSource) {
    flock._joystickSource.stop();
    flock._joystickSource = null;
  }
  disposeControls();
  flock._controlsRenderedScale = null;
  if (!layout || !controlsShouldShow(layout.mode)) return;

  const previousDisplayScale = flock.displayScale;
  flock.displayScale = fitControlsScale(layout, scale);
  flock._controlsRenderedScale = flock.displayScale;
  try {
    flock.controlsTexture = flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
      'VirtualControls',
      true,
      flock.scene
    );
    // A gizmo HUD hides the player controls for its lifetime, rebuilds included.
    flock.controlsTexture.rootContainer.isVisible = !flock._playerControlsSuppressed;

    // color/background may each be a single value or a [movement, actions] pair.
    const moveColor = controlSideColor(layout.color, 0, '#ffffff');
    const actionColor = controlSideColor(layout.color, 1, '#ffffff');
    const moveBackground = controlsButtonBackground(layout, 0);
    const actionBackground = controlsButtonBackground(layout, 1);

    if (layout.kind === 'buttons') {
      if (layout.control === 'ARROWS' || layout.control === 'BOTH') {
        flock.createArrowControls(moveColor, moveBackground);
      }
      if (layout.control === 'ACTIONS' || layout.control === 'BOTH') {
        flock.createButtonControls(actionColor, actionBackground);
      }
      return;
    }

    // The joystick tracks canvas pointer events, which an immersive session never delivers.
    const onXRHUD = controlsHost() !== flock.controlsTexture;
    const movement =
      onXRHUD && (layout.movement === 'JOYSTICK' || layout.movement === 'WASD')
        ? 'ARROWS'
        : layout.movement;
    if (movement === 'ARROWS') {
      flock.createArrowControls(moveColor, moveBackground);
    } else if (movement === 'WASD') {
      flock.createWASDControls(moveColor, moveBackground);
    } else if (movement === 'JOYSTICK') {
      flock._joystickSource = flock.createJoystickControls(moveColor, moveBackground);
      flock._joystickSource?.start();
    }
    const actionLabels = actionButtonLabels(layout.actions);
    if (actionLabels) flock.createButtonControls(actionColor, actionBackground, actionLabels);
  } finally {
    flock.displayScale = previousDisplayScale;
  }
}

// color/background inputs accept a [movement/joystick, actions] pair. A single
// value (or a one-item list) applies to both sides; an empty list falls back to
// the default so the controls never lose their colour.
function controlSideColor(color, index, fallback) {
  if (Array.isArray(color)) return color[index] || color[0] || fallback;
  return color || fallback;
}

// The fill painted inside each control's border. Resolves to 'transparent'
// unless alpha is above 0, so older saved projects (which can only produce
// alpha 0) render exactly as before.
function controlsButtonBackground(layout, index) {
  const alpha = Number(layout?.alpha);
  if (!isFinite(alpha) || alpha <= 0) return 'transparent';
  const hex = controlSideColor(layout.background, index, '#000000');
  return flock.hexToRgba(hex, Math.min(alpha, 1));
}

function sayAlpha(alpha) {
  return isFinite(Number(alpha)) ? Math.min(Math.max(Number(alpha), 0), 1) : 0.7;
}

function saySize(size) {
  return isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 16;
}

function configureControlsResizeHandling() {
  const engine = flock.engine;
  if (!engine || flock._controlsResizeEngine === engine) return;

  if (flock._controlsResizeEngine && flock._controlsResizeObserver) {
    flock._controlsResizeEngine.onResizeObservable.remove(flock._controlsResizeObserver);
  }

  flock._controlsResizeEngine = engine;
  flock._controlsBaseHardwareScaling = engine.getHardwareScalingLevel();
  flock._controlsLastHardwareScaling = flock._controlsBaseHardwareScaling;
  flock._controlsResizeObserver = engine.onResizeObservable.add(() => {
    const hardwareScaling = engine.getHardwareScalingLevel();
    const scale =
      flock._controlsBaseDisplayScale * (flock._controlsBaseHardwareScaling / hardwareScaling);
    if (
      hardwareScaling === flock._controlsLastHardwareScaling &&
      (flock._controlsRenderedScale == null ||
        fitControlsScale(flock._controlsLayout, scale) === flock._controlsRenderedScale)
    ) {
      return;
    }

    flock._controlsLastHardwareScaling = hardwareScaling;
    renderControls(flock._controlsLayout, scale);
  });
}

// The Tools panel can flip the preference between block runs.
onControlPreferenceChange(() => {
  if (!flock?._controlsLayout) return;
  renderControls(flock._controlsLayout, currentControlsScale());
});

export function setFlockReference(ref) {
  flock = ref;
}

export function anchorAxis(offset, align, endName) {
  const value = String(align ?? '').toUpperCase();
  if (value === 'CENTER') return { edge: 'center', px: offset };
  if (value === endName) return { edge: 'end', px: -offset };
  return offset < 0 ? { edge: 'end', px: offset } : { edge: 'start', px: offset };
}

function placeControl(control, h, v) {
  const { Control } = flock.GUI;
  control.left = `${h.px}px`;
  control.top = `${v.px}px`;
  control.horizontalAlignment = {
    start: Control.HORIZONTAL_ALIGNMENT_LEFT,
    center: Control.HORIZONTAL_ALIGNMENT_CENTER,
    end: Control.HORIZONTAL_ALIGNMENT_RIGHT,
  }[h.edge];
  control.verticalAlignment = {
    start: Control.VERTICAL_ALIGNMENT_TOP,
    center: Control.VERTICAL_ALIGNMENT_CENTER,
    end: Control.VERTICAL_ALIGNMENT_BOTTOM,
  }[v.edge];
}

export function anchorControl(control, x, y, { hAlign, vAlign } = {}) {
  const h = anchorAxis(x, hAlign, 'RIGHT');
  const v = anchorAxis(y, vAlign, 'BOTTOM');
  placeControl(control, h, v);
  return { h, v };
}

function a11yRect(h, v, w, height) {
  return { x: h.px, y: v.px, w, h: height, hEdge: h.edge, vEdge: v.edge };
}

export function storeLayout(control, options) {
  const layout = { ...options, x: Number(options.x || 0), y: Number(options.y || 0) };
  control.metadata = { ...control.metadata, layout };
  return layout;
}

function sanitizeInputText(val, { maxLen = 500 } = {}) {
  if (val == null) return '';
  let s = String(val);
  s = s.normalize('NFKC');
  s = s.replace(/\p{Cc}/gu, '');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

function uiColour(value, fallback) {
  if (Array.isArray(value)) return uiColour(value[0], fallback);
  if (value !== null && typeof value === 'object') {
    return uiColour(value.color ?? value.baseColor, fallback);
  }
  return (typeof value === 'string' && normaliseColourInput(value)) || fallback;
}

function layoutUIText(bg, options, { announce = true } = {}) {
  const textBlock = bg.children[0];
  const { text, fontSize, color, backgroundColor, alpha } = options;
  const { x, y } = storeLayout(bg, options);
  const resolvedAlpha = isFinite(Number(alpha)) ? Math.min(Math.max(Number(alpha), 0), 1) : 1;
  const paddingV = 6 * flock.displayScale;

  bg.background = flock.hexToRgba(uiColour(backgroundColor, '#ffffff'), resolvedAlpha);

  textBlock.text = text;
  textBlock.color = uiColour(color, 'white');

  const px = Number(fontSize || 24) * flock.displayScale;
  textBlock.fontSize = px;
  const linePx = Math.max(1, Math.round(px * 1.2));
  textBlock.lineHeight = `${linePx}px`;
  textBlock.height = `${Math.max(linePx, px + 4) + paddingV * 2}px`;

  const { h, v } = anchorControl(bg, x, y, options);
  textBlock.textHorizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;

  registerUIText(
    textBlock.name,
    textBlock.text,
    a11yRect(h, v, 200, Math.max(linePx, px + 4) + paddingV * 2),
    { announce }
  );
}

const BUTTON_SIZES = {
  SMALL: { width: 100, height: 40 },
  MEDIUM: { width: 150, height: 50 },
  LARGE: { width: 200, height: 60 },
};

function layoutUIButton(button, options) {
  const { text, width, textSize, textColor, backgroundColor } = options;
  const { x, y } = storeLayout(button, options);
  const size = BUTTON_SIZES[String(width).toUpperCase()] || BUTTON_SIZES.SMALL;
  const scaledWidth = Math.round(size.width * flock.displayScale);
  const scaledHeight = Math.round(size.height * flock.displayScale);
  button.width = `${scaledWidth}px`;
  button.height = `${scaledHeight}px`;

  if (button.textBlock) {
    button.textBlock.text = text;
    button.textBlock.textWrapping = true;
    button.textBlock.resizeToFit = true;
    button.textBlock.fontSize = Math.round((parseInt(textSize) || 20) * flock.displayScale);
  }

  button.color = uiColour(textColor, 'white');
  button.background = uiColour(backgroundColor, 'blue');
  const { h, v } = anchorControl(button, x, y, options);

  registerUIButton(button.name, text, button, a11yRect(h, v, scaledWidth, scaledHeight));
}

const INPUT_SIZES = {
  SMALL: { width: 200, height: 40 },
  MEDIUM: { width: 300, height: 50 },
  LARGE: { width: 400, height: 60 },
};

function layoutUIInput(input, options) {
  const button = input.metadata.submit;
  const { text, size, fontSize, textColor, backgroundColor } = options;
  const { x, y } = storeLayout(input, options);
  const resolvedSize = INPUT_SIZES[(size || '').toUpperCase()] || INPUT_SIZES.MEDIUM;
  const scaledInputWidth = Math.round(resolvedSize.width * flock.displayScale);
  const scaledInputHeight = Math.round(resolvedSize.height * flock.displayScale);
  const buttonWidth = Math.round(50 * flock.displayScale);
  const spacing = Math.round(10 * flock.displayScale);
  const scaledFontSize = Math.round((fontSize || 24) * flock.displayScale);

  input.placeholderText = sanitizeInputText(text);
  input.width = `${scaledInputWidth}px`;
  input.height = `${scaledInputHeight}px`;
  input.color = uiColour(textColor, 'black');
  input.placeholderColor = input.color;
  input.background = uiColour(backgroundColor, 'white');
  input.focusedBackground = input.background;
  input.fontSize = scaledFontSize;
  const pair = anchorAxis(x, options.hAlign, 'RIGHT');
  const v = anchorAxis(y, options.vAlign, 'BOTTOM');
  const inputH = { ...pair };
  const submitH = { ...pair };
  if (pair.edge === 'start') submitH.px = pair.px + scaledInputWidth + spacing;
  else if (pair.edge === 'end') inputH.px = pair.px - buttonWidth - spacing;
  else {
    inputH.px = pair.px - (buttonWidth + spacing) / 2;
    submitH.px = pair.px + (scaledInputWidth + spacing) / 2;
  }
  placeControl(input, inputH, v);

  button.width = `${buttonWidth}px`;
  button.height = `${scaledInputHeight}px`;
  button.color = uiColour(backgroundColor, 'gray');
  button.background = uiColour(textColor, 'white');
  button.fontSize = scaledFontSize;
  placeControl(button, submitH, v);

  registerUIInput(
    input.name,
    button.name,
    input,
    button,
    a11yRect(inputH, v, scaledInputWidth, scaledInputHeight),
    a11yRect(submitH, v, buttonWidth, scaledInputHeight)
  );
}

const SLIDER_SIZES = {
  SMALL: { width: 100, height: 20 },
  MEDIUM: { width: 200, height: 30 },
  LARGE: { width: 300, height: 40 },
};

function layoutUISlider(slider, options, { previous } = {}) {
  const { size, textColor, backgroundColor, min, max, value } = options;
  const { x, y } = storeLayout(slider, options);
  if (Number.isFinite(Number(min))) slider.minimum = Number(min);
  if (Number.isFinite(Number(max))) slider.maximum = Number(max);
  if (value !== previous?.value && Number.isFinite(Number(value))) slider.value = Number(value);
  const resolvedSize = SLIDER_SIZES[(size || 'MEDIUM').toUpperCase()] || SLIDER_SIZES.MEDIUM;
  const scaledWidth = Math.round(resolvedSize.width * flock.displayScale);
  const scaledHeight = Math.round(resolvedSize.height * flock.displayScale);

  slider.color = uiColour(textColor, '#000000');
  slider.background = uiColour(backgroundColor, '#ffffff');
  slider.height = `${scaledHeight}px`;
  slider.width = `${scaledWidth}px`;
  const { h, v } = anchorControl(slider, x, y, options);

  registerUISlider(slider.name, slider, a11yRect(h, v, scaledWidth, scaledHeight));
}

const UI_LAYOUTS = {
  text: layoutUIText,
  button: layoutUIButton,
  input: layoutUIInput,
  slider: layoutUISlider,
};

function tagUIControl(control, uiKind, blockKey) {
  control.metadata = { ...control.metadata, uiKind, blockKey };
}

function adoptEditorPreview(blockKey) {
  if (!blockKey) return null;
  const preview = flock.scene.UITexture.rootContainer.children.find(
    (control) => control.metadata?.blockKey === blockKey && control.metadata.editorPreview
  );
  if (!preview) return null;
  preview.metadata.editorPreview = false;
  return preview.metadata.controlId;
}

function discardEditorPreview(blockKey) {
  if (!blockKey) return;
  for (const control of [...flock.scene.UITexture.rootContainer.children]) {
    if (control.metadata?.blockKey === blockKey && control.metadata.editorPreview) {
      flock._removeUIControl(control);
    }
  }
}

function markEditorPreview(control, editorPreview) {
  if (editorPreview) control.metadata.editorPreview = true;
  else discardEditorPreview(control.metadata.blockKey);
}

export function registerUILayout(uiKind, layout) {
  UI_LAYOUTS[uiKind] = layout;
}

export function ensureUITexture() {
  flock.scene.UITexture ??= flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
    'UI',
    true,
    flock.scene
  );
  return flock.scene.UITexture;
}

export function claimUIControl(control, uiKind, blockKey, editorPreview) {
  tagUIControl(control, uiKind, blockKey);
  markEditorPreview(control, editorPreview);
}

export const flockUI = {
  _restyleUIControl(control, changes) {
    const layout = UI_LAYOUTS[control?.metadata?.uiKind];
    if (!layout || !control.parent) return;
    const previous = control.metadata.layout;
    const announce = changes.text !== undefined && changes.text !== previous.text;
    layout(control, { ...previous, ...changes }, { announce, previous });
  },
  _relayoutUIControls() {
    for (const control of flock.scene?.UITexture?.rootContainer.children ?? []) {
      flock._restyleUIControl(control, {});
    }
  },
  _sayBubblesForBlock(blockKey) {
    if (!flock.scene || !blockKey) return [];
    return flock.scene.meshes.flatMap(
      (mesh) =>
        mesh.advancedTexture
          ?.getControlByName('stackPanel')
          ?.children.filter((bg) => bg.metadata?.blockKey === blockKey) ?? []
    );
  },
  _restyleSayBubble(bg, changes) {
    const textBlock = bg.children[0];
    if (!textBlock) return;
    const style = { ...bg.metadata.sayStyle, ...changes };
    style.alpha = sayAlpha(style.alpha);
    style.size = saySize(style.size);
    bg.metadata.sayStyle = style;
    bg.background = flock.hexToRgba(style.backgroundColor, style.alpha);
    if (changes.text !== undefined) textBlock.text = String(changes.text);
    textBlock.color = style.textColor;
    textBlock.fontSize = style.size * 8 * bg.metadata.uiScale;
  },
  _removeUIControl(control) {
    control.metadata?.submit?.dispose();
    control.dispose();
    if (control.metadata?.uiKind === 'text') unregisterUIControl(control.metadata.controlId);
  },
  UIText({
    text,
    x,
    y,
    fontSize,
    color,
    backgroundColor = '#ffffff',
    alpha = 1,
    duration,
    id = null,
    hAlign = 'LEFT',
    vAlign = 'TOP',
    blockKey = null,
    editorPreview = false,
  } = {}) {
    if (!flock.scene || !flock.GUI) return;

    const __owningSection = flock._currentSection;

    flock.scene.UITexture ??= flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
      'UI',
      true,
      flock.scene
    );

    const textBlockId =
      id ||
      (!editorPreview && adoptEditorPreview(blockKey)) ||
      `textBlock_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const bgId = `${textBlockId}_bg`;

    const paddingH = 12 * flock.displayScale;
    const paddingV = 6 * flock.displayScale;

    let bg = flock.scene.UITexture.getControlByName(bgId);
    let textBlock = flock.scene.UITexture.getControlByName(textBlockId);

    if (!bg) {
      bg = new flock.GUI.Rectangle(bgId);
      bg.thickness = 0;
      bg.cornerRadius = 4;
      bg.adaptWidthToChildren = true;
      bg.adaptHeightToChildren = true;
      bg.isPointerBlocker = false;
      flock.scene.UITexture.addControl(bg);

      textBlock = new flock.GUI.TextBlock(textBlockId);
      textBlock.name = textBlockId;
      textBlock.resizeToFit = true;
      textBlock.forceResizeWidth = true;
      textBlock.paddingLeft = `${paddingH}px`;
      textBlock.paddingRight = `${paddingH}px`;
      textBlock.paddingTop = `${paddingV}px`;
      textBlock.paddingBottom = `${paddingV}px`;
      bg.addControl(textBlock);

      textBlock.textWrapping = false;
      textBlock.isPointerBlocker = false;
      textBlock.textHorizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;
      textBlock.textVerticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_CENTER;

      // Hiding/showing the text block (e.g. via flock.hide/flock.show, which
      // look up the control by textBlockId) should hide/show its background too.
      textBlock.onIsVisibleChangedObservable.add((visible) => {
        bg.isVisible = visible;
      });
    }

    bg.sectionOwner = __owningSection;
    tagUIControl(bg, 'text', blockKey);
    bg.metadata.controlId = textBlockId;
    if (editorPreview) bg.metadata.editorPreview = true;

    textBlock.isVisible = true;
    layoutUIText(bg, { text, x, y, fontSize, color, backgroundColor, alpha, hAlign, vAlign });

    if (document.fonts && document.fonts.status !== 'loaded') {
      bg.alpha = 0;
      document.fonts.ready.then(() => {
        if (!bg.isDisposed) {
          bg._markAsDirty();
          bg.alpha = 1;
        }
      });
    } else {
      Promise.resolve().then(() => bg._markAsDirty());
    }

    if (duration > 0) {
      const expireTimer = flock.freezeAwareTimeout(() => {
        const ctl = flock.scene.UITexture.getControlByName(bgId);
        if (ctl) {
          ctl.dispose();
        }
        unregisterUIControl(textBlockId);
      }, duration * 1000);

      flock.abortController?.signal.addEventListener('abort', () => expireTimer.cancel(), {
        once: true,
      });
    }

    return textBlockId;
  },
  UIButton({
    text,
    x,
    y,
    width,
    textSize,
    textColor,
    backgroundColor,
    buttonId,
    hAlign = 'LEFT',
    vAlign = 'TOP',
    blockKey = null,
    editorPreview = false,
  } = {}) {
    if (!flock.scene || !flock.GUI) {
      throw new Error('flock.scene or flock.GUI is not initialized.');
    }

    const __owningSection = flock._currentSection;

    flock.scene.UITexture ??= flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
      'UI',
      true,
      flock.scene
    );

    if (!buttonId || typeof buttonId !== 'string') {
      throw new Error('buttonId must be a valid non-empty string.');
    }

    const existing = flock.scene.UITexture.getControlByName(buttonId);
    if (existing) {
      existing.dispose();
    }

    if (typeof width !== 'string') {
      throw new Error("Invalid button size. Use 'SMALL', 'MEDIUM', or 'LARGE'.");
    }

    const button = flock.GUI.Button.CreateSimpleButton(buttonId, text);
    button.sectionOwner = __owningSection;
    tagUIControl(button, 'button', blockKey);
    markEditorPreview(button, editorPreview);
    flock.scene.UITexture.addControl(button);
    layoutUIButton(button, {
      text,
      x,
      y,
      width,
      textSize,
      textColor,
      backgroundColor,
      hAlign,
      vAlign,
    });

    const buttonFamily = flock._familyOf(buttonId);
    if (!flock._isTag(buttonFamily)) flock._flushPendingTriggers(buttonId, buttonFamily);

    return buttonId;
  },
  async UIInput({
    text,
    x,
    y,
    size,
    fontSize,
    textColor,
    backgroundColor,
    id = null,
    mode = 'AWAIT',
    hAlign = 'LEFT',
    vAlign = 'TOP',
    blockKey = null,
    editorPreview = false,
  } = {}) {
    if (!flock.scene || !flock.GUI) {
      throw new Error('flock.scene or flock.GUI is not initialized.');
    }
    const __owningSection = flock._currentSection;
    flock.scene.UITexture ??= flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
      'UI',
      true,
      flock.scene
    );

    const sanitize = sanitizeInputText;

    const inputId = id
      ? sanitize(id, { maxLen: 100 })
      : `input_${Date.now()}_${crypto.randomUUID()}`;
    const submitId = `submit_${inputId}`;

    const existingInput = flock.scene.UITexture.getControlByName(inputId);
    const existingSubmit = flock.scene.UITexture.getControlByName(submitId);
    if (existingInput) existingInput.dispose();
    if (existingSubmit) existingSubmit.dispose();

    const input = new flock.GUI.InputText(inputId);
    input.text = '';
    const button = flock.GUI.Button.CreateSimpleButton(submitId, '✓');

    input.sectionOwner = __owningSection;
    button.sectionOwner = __owningSection;
    tagUIControl(input, 'input', blockKey);
    input.metadata.submit = button;
    markEditorPreview(input, editorPreview);

    flock.scene.UITexture.addControl(input);
    flock.scene.UITexture.addControl(button);
    layoutUIInput(input, {
      text,
      x,
      y,
      size,
      fontSize,
      textColor,
      backgroundColor,
      hAlign,
      vAlign,
    });

    if (mode === 'START') {
      input.onFocusObservable.add(() => flock._showXRKeyboardForInput?.(input));
      return inputId;
    }

    return new Promise((resolve) => {
      let settled = false;
      const submit = () => {
        if (settled) return;
        settled = true;
        const cleanValue = sanitize(input.text);
        input.dispose();
        button.dispose();
        resolve(cleanValue);
      };
      input.onFocusObservable.add(() => flock._showXRKeyboardForInput?.(input, submit));
      button.onPointerUpObservable.add(submit);
      input.onKeyboardEventProcessedObservable.add((event) => {
        if (event.type === 'keydown' && event.key === 'Enter') {
          submit();
        }
      });
    });
  },
  UISlider({
    id,
    min,
    max,
    value,
    x,
    y,
    size,
    textColor,
    backgroundColor,
    onChange,
    getValue,
    hAlign = 'LEFT',
    vAlign = 'TOP',
    blockKey = null,
    editorPreview = false,
  } = {}) {
    if (!flock.scene || !flock.GUI) {
      throw new Error('flock.scene or flock.GUI is not initialized.');
    }

    const __owningSection = flock._currentSection;

    flock.scene.UITexture ??= flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
      'UI',
      true,
      flock.scene
    );

    const existing = flock.scene.UITexture.getControlByName(id);
    if (existing) existing.dispose();

    const slider = new flock.GUI.Slider(id);
    slider.thickness = 0;
    slider.borderColor = 'transparent';

    slider.isPointerBlocker = true;
    slider.thumbWidth = `${Math.round(20 * flock.displayScale)}px`;
    slider.isFocusLinker = true;

    slider.zIndex = 1000;
    slider.sectionOwner = __owningSection;
    tagUIControl(slider, 'slider', blockKey);
    markEditorPreview(slider, editorPreview);

    flock.scene.UITexture.addControl(slider);
    layoutUISlider(slider, {
      x,
      y,
      size,
      textColor,
      backgroundColor,
      min,
      max,
      value,
      hAlign,
      vAlign,
    });
    let syncing = false;
    if (typeof onChange === 'function') {
      slider.onValueChangedObservable.add((newValue) => {
        if (!syncing) onChange(newValue);
      });
    }
    if (typeof getValue === 'function') {
      let last = value;
      const follow = flock.scene.onBeforeRenderObservable.add(() => {
        let current;
        try {
          current = getValue();
        } catch {
          return;
        }
        if (typeof current !== 'number' && typeof current !== 'string') return;
        if (current === last) return;
        last = current;
        const number = Number(current);
        if (typeof current === 'string' && current.trim() === '') return;
        if (!Number.isFinite(number)) return;
        syncing = true;
        try {
          slider.value = number;
        } finally {
          syncing = false;
        }
      });
      slider.onDisposeObservable.add(() => flock.scene?.onBeforeRenderObservable.remove(follow));
    }

    return id;
  },
  createSmallButton(
    text,
    keys,
    color,
    { thickness = 3, fontSize = 36, cornerRadius = 8, background = 'transparent' } = {}
  ) {
    if (!flock.controlsTexture) return;

    const keyList = Array.isArray(keys) ? keys : [keys];
    const uniqueKeys = Array.from(new Set(keyList.filter((k) => k != null && k !== '')));

    const buttonId = `small-${text}-${Math.random().toString(36).slice(2)}`;
    const button = flock.GUI.Button.CreateSimpleButton(buttonId, text);

    const size = CONTROL_BUTTON_SIZE * flock.displayScale;
    button.width = `${size}px`;
    button.height = `${size}px`;
    button.color = color;
    button.thickness = thickness * flock.displayScale;
    button.cornerRadius = cornerRadius * flock.displayScale;
    button.background = background;
    button.fontSize = `${fontSize * flock.displayScale}px`;
    button.fontFamily = fontFamily;

    if (button.textBlock) {
      button.textBlock.textHorizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER;
      button.textBlock.textVerticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_CENTER;
      if (text === '1') {
        button.textBlock.left = `${-2 * flock.displayScale}px`;
      }
    }

    const releaseKeys = () => {
      uniqueKeys.forEach((key) => {
        flock._onScreenSource.release(key);
      });
    };

    let isPointerTouch = false;

    button.onPointerDownObservable.add((info) => {
      isPointerTouch = info.pointerType === 'touch';
      uniqueKeys.forEach((key) => {
        flock._onScreenSource.press(key);
      });
    });

    // Release on pointer up
    button.onPointerUpObservable.add(releaseKeys);
    // For touch only: also release if finger slides out of button area
    button.onPointerOutObservable.add(() => {
      if (isPointerTouch) {
        releaseKeys();
      }
    });

    return button;
  },
  createArrowControls(color, background = 'transparent') {
    if (!flock.controlsTexture) return;

    const grid = new flock.GUI.Grid();
    grid.width = `${3 * CONTROL_CELL_SIZE * flock.displayScale}px`;
    grid.height = `${2 * CONTROL_CELL_SIZE * flock.displayScale}px`;
    grid.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;
    grid.verticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM;
    grid.left = `${CONTROLS_EDGE_MARGIN * flock.displayScale}px`;
    grid.top = `-${CONTROLS_EDGE_MARGIN * flock.displayScale}px`;
    grid.addRowDefinition(1);
    grid.addRowDefinition(1);
    grid.addColumnDefinition(1);
    grid.addColumnDefinition(1);
    grid.addColumnDefinition(1);

    addControlsRoot(grid);

    const upButton = flock.createSmallButton('△', ['w', 'ArrowUp'], color, { background });
    const downButton = flock.createSmallButton('▽', ['s', 'ArrowDown'], color, { background });
    const leftButton = flock.createSmallButton('◁', ['a', 'ArrowLeft'], color, { background });
    const rightButton = flock.createSmallButton('▷', ['d', 'ArrowRight'], color, { background });

    grid.addControl(upButton, 0, 1);
    grid.addControl(leftButton, 1, 0);
    grid.addControl(downButton, 1, 1);
    grid.addControl(rightButton, 1, 2);
  },
  createWASDControls(color, background = 'transparent') {
    if (!flock.controlsTexture) return;

    // Same behaviour as the arrows, only the faces differ: WASD on QWERTY,
    // ZQSD on AZERTY (French). Each button presses its letter keys (both
    // layouts) plus the matching arrow key, so key and action events fire
    // exactly as they do for the arrow pad.
    let labels = ['W', 'A', 'S', 'D'];
    try {
      if (localStorage.getItem('flock-language') === 'fr') labels = ['Z', 'Q', 'S', 'D'];
    } catch {
      /* non-DOM env (e.g. tests) — fall back to WASD */
    }

    const grid = new flock.GUI.Grid();
    grid.width = `${3 * CONTROL_CELL_SIZE * flock.displayScale}px`;
    grid.height = `${2 * CONTROL_CELL_SIZE * flock.displayScale}px`;
    grid.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;
    grid.verticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM;
    grid.left = `${CONTROLS_EDGE_MARGIN * flock.displayScale}px`;
    grid.top = `-${CONTROLS_EDGE_MARGIN * flock.displayScale}px`;
    grid.addRowDefinition(1);
    grid.addRowDefinition(1);
    grid.addColumnDefinition(1);
    grid.addColumnDefinition(1);
    grid.addColumnDefinition(1);

    addControlsRoot(grid);

    const style = { background, fontSize: 30 };
    const upButton = flock.createSmallButton(labels[0], ['w', 'z', 'ArrowUp'], color, style);
    const downButton = flock.createSmallButton(labels[2], ['s', 'ArrowDown'], color, style);
    const leftButton = flock.createSmallButton(labels[1], ['a', 'q', 'ArrowLeft'], color, style);
    const rightButton = flock.createSmallButton(labels[3], ['d', 'ArrowRight'], color, style);

    grid.addControl(upButton, 0, 1);
    grid.addControl(leftButton, 1, 0);
    grid.addControl(downButton, 1, 1);
    grid.addControl(rightButton, 1, 2);
  },
  createButtonControls(color, background = 'transparent', labels = ['1', '2', '3', '4']) {
    if (!flock.controlsTexture) return;

    const rightGrid = new flock.GUI.Grid();
    rightGrid.width = `${2 * CONTROL_CELL_SIZE * flock.displayScale}px`;
    rightGrid.height = `${2 * CONTROL_CELL_SIZE * flock.displayScale}px`;
    rightGrid.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_RIGHT;
    rightGrid.verticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM;
    rightGrid.left = `-${CONTROLS_EDGE_MARGIN * flock.displayScale}px`;
    rightGrid.top = `-${CONTROLS_EDGE_MARGIN * flock.displayScale}px`;
    rightGrid.addRowDefinition(1);
    rightGrid.addRowDefinition(1);
    rightGrid.addColumnDefinition(1);
    rightGrid.addColumnDefinition(1);

    addControlsRoot(rightGrid);

    const actionStyle = {
      thickness: 3,
      fontSize: 30,
      cornerRadius: CONTROL_BUTTON_SIZE / 2,
      background,
    };
    const button1 = flock.createSmallButton(
      labels[0],
      [...getBoundKeys('BUTTON1'), 'PageUp'],
      color,
      actionStyle
    );
    const button2 = flock.createSmallButton(labels[1], getBoundKeys('BUTTON2'), color, actionStyle);
    const button3 = flock.createSmallButton(
      labels[2],
      [...getBoundKeys('BUTTON3'), 'PageDown'],
      color,
      actionStyle
    );
    const button4 = flock.createSmallButton(labels[3], getBoundKeys('BUTTON4'), color, actionStyle);

    rightGrid.addControl(button1, 0, 0);
    rightGrid.addControl(button2, 0, 1);
    rightGrid.addControl(button3, 1, 0);
    rightGrid.addControl(button4, 1, 1);
  },
  buttonControls(control = 'BOTH', mode = 'AUTO', color = '#ffffff') {
    configureControlsResizeHandling();
    flock._controlsBaseDisplayScale = flock.displayScale;
    flock._controlsLayout = { kind: 'buttons', control, color, mode };
    renderControls(flock._controlsLayout, currentControlsScale());
  },
  createJoystickControls(color, background = 'transparent') {
    if (!flock.controlsTexture) return;

    const baseRadius = 55 * flock.displayScale;
    const thumbRadius = 30 * flock.displayScale;
    const edgeInset = CONTROLS_EDGE_INSET * flock.displayScale;

    const base = new flock.GUI.Ellipse();
    base.width = `${baseRadius * 2}px`;
    base.height = `${baseRadius * 2}px`;
    base.color = color;
    base.thickness = 3 * flock.displayScale;
    base.background = background;
    base.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;
    base.verticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM;
    base.left = `${edgeInset}px`;
    base.top = `-${edgeInset}px`;

    const thumb = new flock.GUI.Ellipse();
    thumb.width = `${thumbRadius * 2}px`;
    thumb.height = `${thumbRadius * 2}px`;
    thumb.color = color;
    thumb.background = color;
    thumb.thickness = 0;

    base.addControl(thumb);
    addControlsRoot(base);

    return new JoystickSource(flock.inputManager, flock._onScreenSource, {
      canvas: flock.canvas,
      baseEllipse: base,
      thumbEllipse: thumb,
      baseRadius,
      thumbRadius,
      edgeInset,
      scene: flock.scene,
    });
  },
  onScreenControls(
    movement = 'ARROWS',
    actions = 'YES',
    mode = 'AUTO',
    color = '#ffffff',
    background = '#000000',
    alpha = 0
  ) {
    configureControlsResizeHandling();
    flock._controlsBaseDisplayScale = flock.displayScale;
    flock._controlsLayout = { kind: 'onscreen', movement, actions, color, background, alpha, mode };
    renderControls(flock._controlsLayout, currentControlsScale());

    window.__flockSizeDebug?.sample('controls-created');
  },
  // XR entry and exit swap the texture the controls live on, so they have to be rebuilt.
  _refreshOnScreenControls() {
    if (!flock._controlsLayout) return;
    renderControls(flock._controlsLayout, currentControlsScale());
  },
  canvasControls(setting) {
    flock._canvasControlsEnabled = !!setting;
    flock._applyXRInputState?.();
    flock._applyTeleportationState?.();
    if (setting) {
      flock.scene?.activeCamera?.attachControl(flock.canvas, false);
    } else {
      flock.scene?.activeCamera?.detachControl();
    }
  },
  interactIndicator(setting) {
    setInteractIndicatorEnabled(!!setting);
  },
  say(meshName, options = {}) {
    let {
      text,
      duration,
      textColor = '#ffffff',
      backgroundColor = '#000000',
      alpha = 1,
      size = 24,
      mode = 'ADD',
      blockKey = null,
    } = options;

    // Validate duration
    duration = isFinite(Number(duration)) && Number(duration) >= 0 ? Number(duration) : 0;
    alpha = sayAlpha(alpha);
    size = saySize(size);

    if (!flock.scene) {
      console.error('Scene is not available.');
      return Promise.reject('Scene is not available.');
    }

    const mesh = flock.scene.getMeshByName(meshName);

    if (mesh) {
      return handleMesh(mesh);
    } else {
      return new Promise((resolve, reject) => {
        flock.whenModelReady(meshName, function (readyMesh) {
          if (readyMesh) {
            handleMesh(readyMesh).then(resolve).catch(reject);
          } else {
            console.error('Mesh is not defined.');
            reject('Mesh is not defined.');
          }
        });
      });
    }

    function handleMesh(targetMesh) {
      return new Promise((resolve) => {
        let plane;
        let background = 'transparent';
        let originalPlaneAlpha = 1;

        if (targetMesh.metadata && targetMesh.metadata.shape == 'plane') {
          plane = targetMesh;
          const savedBackground = plane.metadata?.sayBackground;
          background = savedBackground?.color ?? plane.material.diffuseColor.toHexString();
          originalPlaneAlpha = savedBackground?.alpha ?? plane.material.alpha ?? 1;
          flock.setDepthPrePass(plane.material, true);
          plane.metadata = {
            ...(plane.metadata || {}),
            hasSayTexture: true,
            originalPlaneColor: plane.material?.diffuseColor?.toHexString?.() || '#ffffff',
            sayBackground: { color: background, alpha: originalPlaneAlpha },
          };
          flock.setPlaneUnitUVs(plane);
        } else {
          const cachedPlane = targetMesh.metadata?.sayPlane;
          plane =
            cachedPlane &&
            !cachedPlane.isDisposed?.() &&
            cachedPlane.metadata?.sayTarget === targetMesh
              ? cachedPlane
              : null;
          if (!plane) {
            plane = flock.scene.meshes.find(
              (child) =>
                child.name === 'textPlane' &&
                (child.parent === targetMesh || child.metadata?.sayTarget === targetMesh)
            );
          }
        }

        if (!plane) {
          plane = flock.BABYLON.MeshBuilder.CreatePlane(
            'textPlane',
            { width: 4, height: 4 },
            flock.scene
          );
          plane.name = 'textPlane';
          plane.parent = targetMesh;
          plane.metadata = {
            ...(plane.metadata || {}),
            isTextPlane: true,
            sayTarget: targetMesh,
            isXREmbodiedHUD: flock._isXREmbodiedTarget?.(targetMesh) ?? false,
          };
          plane.checkCollisions = false;
          plane.isPickable = false;
          plane.billboardMode = flock.BABYLON.Mesh.BILLBOARDMODE_ALL;

          const parentScale = new flock.BABYLON.Vector3();
          // FIX: Cleanup observer to prevent memory leak
          const observer = flock.scene.onBeforeRenderObservable.add(() => {
            if (targetMesh.isDisposed()) {
              flock.scene.onBeforeRenderObservable.remove(observer);
              plane.dispose();
              return;
            }
            const xrCamera = flock.xrHelper?.baseExperience?.camera;
            if (flock._isXREmbodiedTarget?.(targetMesh) && xrCamera) {
              plane.metadata.isXREmbodiedHUD = true;
              flock._xrEmbodiedVisibility?.delete(plane);
              if (plane.parent !== xrCamera) plane.parent = xrCamera;
              plane.billboardMode = 0;
              plane.position.set(0, -0.35, 2);
              plane.rotation?.set?.(0, 0, 0);
              plane.scaling.set(0.22, 0.22, 0.22);
              plane.isVisible = true;
              return;
            }
            plane.metadata.isXREmbodiedHUD = false;
            if (plane.parent !== targetMesh) plane.parent = targetMesh;
            plane.billboardMode = flock.BABYLON.Mesh.BILLBOARDMODE_ALL;
            // A billboard child sees only its parent's decomposed scale and
            // translation, and decompose moves a mirror's negative sign to y,
            // so size and lift the plane by that rather than mesh.scaling.
            const world = targetMesh.getWorldMatrix();
            world.decompose(parentScale);
            plane.scaling.set(1 / parentScale.x, 1 / parentScale.y, 1 / parentScale.z);
            const top = targetMesh.getBoundingInfo().boundingBox.maximumWorld.y - world.m[13];
            plane.position.y = (top + 2.1) / parentScale.y;
          });

          plane.onDisposeObservable.add(() => {
            flock.scene.onBeforeRenderObservable.remove(observer);
            if (targetMesh.metadata?.sayPlane === plane) {
              targetMesh.metadata.sayPlane = null;
            }
          });
        }

        if (plane !== targetMesh) {
          targetMesh.metadata = { ...(targetMesh.metadata || {}), sayPlane: plane };
        }

        // Say surfaces are labels, not scene geometry: keep the selected plane
        // out of both effect layers in every case (new helper, reused helper,
        // or plane target carrying a say texture). Removal first so a plane
        // highlighted before say() stops receiving the effect.
        try {
          flock.highlighter?.removeMesh?.(plane);
        } catch {
          // Highlight layer may be unavailable in some pass-throughs.
        }
        try {
          flock.highlighter?.addExcludedMesh?.(plane);
        } catch {
          // Older Babylon pass-throughs may not expose exclusions; the
          // highlight()/tint() guards still skip these helpers.
        }
        try {
          flock.glowLayer?.addExcludedMesh?.(plane);
        } catch {
          // Glow layer is created lazily; glowMesh() also skips helpers.
        }

        let advancedTexture;
        let uiScale = 1;
        if (!plane.advancedTexture) {
          const planeBoundingInfo = plane.getBoundingInfo();
          const planeWidth = planeBoundingInfo.boundingBox.extendSize.x * 2;
          const planeHeight = planeBoundingInfo.boundingBox.extendSize.y * 2;
          const aspectRatio = planeWidth / planeHeight;
          // Size the canvas to the plane's world size so a small label doesn't
          // each cost a full 1024px texture. Pixel metrics below scale with
          // uiScale so the layout stays proportionally identical.
          plane.computeWorldMatrix(true);
          const worldBox = plane.getBoundingInfo().boundingBox;
          const worldSize = Math.max(
            worldBox.maximumWorld.x - worldBox.minimumWorld.x,
            worldBox.maximumWorld.y - worldBox.minimumWorld.y,
            worldBox.maximumWorld.z - worldBox.minimumWorld.z
          );
          const baseResolution =
            Number.isFinite(worldSize) && worldSize > 0
              ? Math.min(1024, Math.max(256, Math.round(worldSize * 512)))
              : 1024;
          uiScale = baseResolution / 1024;
          const textureWidth = Math.round(baseResolution * (aspectRatio > 1 ? 1 : aspectRatio));
          const textureHeight = Math.round(
            baseResolution * (aspectRatio > 1 ? 1 / aspectRatio : 1)
          );

          advancedTexture = flock.GUI.AdvancedDynamicTexture.CreateForMesh(
            plane,
            textureWidth,
            textureHeight,
            true,
            false,
            undefined,
            undefined,
            flock.BABYLON.Texture.LINEAR_LINEAR_MIPNEAREST
          );
          advancedTexture.isTransparent = true;
          plane.advancedTexture = advancedTexture;

          if (targetMesh.metadata && targetMesh.metadata.shape == 'plane') {
            let fullScreenRect = new flock.GUI.Rectangle();
            fullScreenRect.width = '100%';
            fullScreenRect.height = '100%';
            fullScreenRect.background = flock.hexToRgba(background, originalPlaneAlpha);
            fullScreenRect.color = 'transparent';
            advancedTexture.addControl(fullScreenRect);
          }

          const stackPanel = new flock.GUI.StackPanel('stackPanel');
          stackPanel.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER;
          stackPanel.verticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM;
          stackPanel.isVertical = true;
          stackPanel.width = '100%';
          stackPanel.adaptHeightToChildren = true;
          stackPanel.resizeToFit = true;
          stackPanel.forceResizeWidth = true;
          stackPanel.forceResizeHeight = true;
          stackPanel.spacing = 4 * uiScale;
          advancedTexture.addControl(stackPanel);
        } else {
          advancedTexture = plane.advancedTexture;
          const existingSize = advancedTexture.getSize?.();
          if (existingSize && existingSize.width > 0 && existingSize.height > 0) {
            uiScale = Math.max(existingSize.width, existingSize.height) / 1024;
          }
        }

        const stackPanel = advancedTexture.getControlByName('stackPanel');
        if (mode === 'REPLACE') {
          stackPanel.clearControls();
        }

        if (text) {
          const bg = new flock.GUI.Rectangle('textBackground');
          bg.background = flock.hexToRgba(backgroundColor, alpha);
          bg.adaptWidthToChildren = true;
          bg.adaptHeightToChildren = true;
          bg.cornerRadius = 30 * uiScale;
          bg.thickness = 0;
          bg.resizeToFit = true;
          bg.forceResizeWidth = true;
          bg.checkCollisions = false;
          bg.isPickable = false;
          bg.metadata = {
            blockKey,
            uiScale,
            sayStyle: { textColor, backgroundColor, alpha, size },
          };
          stackPanel.addControl(bg);

          const scale = 8 * uiScale;
          const textBlock = new flock.GUI.TextBlock();
          textBlock.text = String(text);
          textBlock.color = textColor;
          textBlock.fontSize = size * scale;
          textBlock.fontFamily = fontFamily;
          textBlock.textWrapping = flock.GUI.TextWrapping.WordWrap;
          textBlock.resizeToFit = true;
          textBlock.forceResizeWidth = true;
          textBlock.paddingLeft = 50 * uiScale;
          textBlock.paddingRight = 50 * uiScale;
          textBlock.paddingTop = 20 * uiScale;
          textBlock.paddingBottom = 20 * uiScale;
          textBlock.textVerticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_TOP;
          textBlock.textHorizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER;
          bg.addControl(textBlock);

          if (duration > 0) {
            const sayTimer = flock.freezeAwareTimeout(() => {
              stackPanel.removeControl(bg);
              bg.dispose();
              textBlock.dispose();
              resolve();
            }, duration * 1000);

            flock.abortController?.signal.addEventListener(
              'abort',
              () => {
                sayTimer.cancel();
                bg.dispose();
                textBlock.dispose();
                resolve();
              },
              { once: true }
            );
          } else {
            resolve();
          }
        } else {
          resolve();
        }
      });
    }
  },
  printText({ text, duration = 30, color = 'white' } = {}) {
    if (isVector(text)) text = `(${text.x}, ${text.y}, ${text.z})`;
    if (isTableRow(text)) text = tableRowText(text);
    console.log(text);

    if (!flock.scene || !flock.stackPanel) return;

    const safeDuration = isFinite(Number(duration)) && Number(duration) >= 0 ? Number(duration) : 0;

    try {
      const bg = new flock.GUI.Rectangle('textBackground');
      bg.background = 'rgba(255, 255, 255, 0.5)';
      bg.adaptWidthToChildren = true;
      bg.adaptHeightToChildren = true;
      bg.cornerRadius = 2;
      bg.thickness = 0;
      bg.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;
      bg.verticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_TOP;
      bg.left = '5px';
      bg.top = '5px';

      const textBlock = new flock.GUI.TextBlock('textBlock', text);
      const fontSize = uiFontSizePx(16);
      textBlock.color = color;
      textBlock.fontSize = fontSize;
      textBlock.fontFamily = fontFamily;
      textBlock.height = `${Math.round(fontSize * 1.6)}px`;
      textBlock.paddingLeft = '10px';
      textBlock.paddingRight = '10px';
      textBlock.paddingTop = '2px';
      textBlock.paddingBottom = '2px';
      textBlock.textHorizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;
      textBlock.textVerticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_CENTER;
      textBlock.textWrapping = flock.GUI.TextWrapping.WordWrap;
      textBlock.resizeToFit = true;
      textBlock.forceResizeWidth = true;

      bg.addControl(textBlock);
      flock.stackPanel.addControl(bg);

      const fadeOut = () => {
        const anim = new flock.BABYLON.Animation(
          'fadeOut',
          'alpha',
          30,
          flock.BABYLON.Animation.ANIMATIONTYPE_FLOAT,
          flock.BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT
        );

        anim.setKeys([
          { frame: 0, value: 1 },
          { frame: 30, value: 0 },
        ]);

        bg.animations = [];
        bg.animations.push(anim);

        flock.scene.beginAnimation(bg, 0, 30, false, 1.0, () => {
          flock.stackPanel.removeControl(bg);
          bg.dispose();
        });
      };

      let fadeTimer = null;
      if (safeDuration > 0) {
        fadeTimer = flock.freezeAwareTimeout(fadeOut, safeDuration * 1000);
      }

      flock.abortController?.signal.addEventListener(
        'abort',
        () => {
          fadeTimer?.cancel();
          if (flock.stackPanel) {
            flock.stackPanel.removeControl(bg);
            bg.dispose();
          }
        },
        { once: true }
      );
    } catch (error) {
      console.warn('Unable to print text:', error);
    }
  },

  clearText() {
    if (!flock.stackPanel) return;
    const toRemove = flock.stackPanel.children.filter((c) => c.name === 'textBackground');
    for (const bg of toRemove) {
      flock.stackPanel.removeControl(bg);
      bg.dispose();
    }
  },

  enableSubtitles({ enabled = true } = {}) {
    flock.subtitlesEnabled = !!enabled;
    // Turning subtitles off should also clear anything currently on screen.
    if (!enabled) flock.clearSubtitle();
  },

  // duration: seconds before the caption auto-clears; 0 keeps it until the next
  // subtitle replaces it (or the run ends), like printText.
  showSubtitle(text, duration = 0) {
    if (!flock.scene || !flock.advancedTexture) return;
    if (!text || !String(text).trim()) return;

    // Only ever one subtitle on screen at a time.
    flock.clearSubtitle();

    try {
      const fontSize = uiFontSizePx(16);
      const hPad = 24; // per-line box: paddingLeft + paddingRight on the text

      // Width budget for the caption block, measured against the subtitle's own
      // ADT so units match the px sizes used here and by the controls.
      const screenWidth = flock.advancedTexture.getSize?.().width ?? 0;
      // Cap to a comfortable subtitle reading length (~32 chars at this font);
      // on wide screens an 80%-width line is far too long.
      const maxWidth = 320 * flock.displayScale;
      let captionWidth = screenWidth > 0 ? Math.min(0.8 * screenWidth, maxWidth) : maxWidth;

      // Position relative to the on-screen touch controls when they're visible.
      // They sit in the bottom corners: arrows/joystick bottom-left and action
      // buttons bottom-right. If the gap between them is at least a third of the
      // screen width, drop the caption into that gap; otherwise lift it clear
      // above the whole control band.
      let leftOffset = 0;
      let bottomMargin = 20 * flock.displayScale;
      if (flock.controlsTexture) {
        const leftReserve = (3 * CONTROL_CELL_SIZE + CONTROLS_EDGE_MARGIN) * flock.displayScale;
        const rightReserve = (2 * CONTROL_CELL_SIZE + CONTROLS_EDGE_MARGIN) * flock.displayScale;
        const gap = screenWidth - leftReserve - rightReserve;
        if (screenWidth > 0 && gap >= screenWidth / 3) {
          captionWidth = Math.min(gap, maxWidth);
          // Centre the block within the gap (shift toward the narrower right).
          leftOffset = Math.round((leftReserve - rightReserve) / 2);
        } else {
          bottomMargin = (2 * CONTROL_CELL_SIZE + CONTROLS_EDGE_MARGIN + 24) * flock.displayScale;
        }
      }

      // Measure with the ADT's own 2D context (the canvas Babylon renders text
      // into, where the subtitle font is active) so wrapping matches the GUI.
      const measureCtx = flock.advancedTexture.getContext?.();
      const measure = (s) => {
        if (!measureCtx) return s.length * fontSize * 0.6;
        measureCtx.font = `${fontSize}px ${fontFamily}`;
        return measureCtx.measureText(s).width;
      };

      // Greedy word-wrap into lines that fit the caption width.
      const maxTextWidth = Math.max(40, captionWidth - hPad);
      const words = String(text).split(/\s+/).filter(Boolean);
      const lines = [];
      let current = '';
      for (const word of words) {
        const trial = current ? `${current} ${word}` : word;
        if (!current || measure(trial) <= maxTextWidth) {
          current = trial;
        } else {
          lines.push(current);
          current = word;
        }
      }
      if (current) lines.push(current);
      if (lines.length === 0) return;

      // One hugging background box per line (YouTube-style), stacked and
      // left-aligned within a bottom-anchored panel that is centred in the gap.
      let blockWidth = 0;
      const lineWidths = lines.map((line) => {
        const w = Math.min(Math.round(measure(line) + hPad), Math.round(captionWidth));
        if (w > blockWidth) blockWidth = w;
        return w;
      });

      const panel = new flock.GUI.StackPanel('subtitlePanel');
      panel.isVertical = true;
      panel.width = `${blockWidth}px`;
      panel.spacing = 0; // lines abut so the boxes read as one continuous block
      panel.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER;
      panel.verticalAlignment = flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM;
      panel.left = `${leftOffset}px`;
      panel.top = `-${bottomMargin}px`;

      lines.forEach((line, i) => {
        const box = new flock.GUI.Rectangle('subtitleLine');
        box.background = 'rgba(0, 0, 0, 0.6)';
        box.adaptWidthToChildren = true;
        box.adaptHeightToChildren = true;
        // Square corners so stacked line boxes merge with no seam/notch gap.
        box.cornerRadius = 0;
        box.thickness = 0;
        // Left-align each line box to share a common left edge.
        box.horizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;

        const tb = new flock.GUI.TextBlock('subtitleLineText', line);
        tb.color = 'white';
        tb.fontSize = fontSize;
        tb.fontFamily = fontFamily;
        tb.paddingLeft = '12px';
        tb.paddingRight = '12px';
        tb.paddingTop = '4px';
        tb.paddingBottom = '4px';
        tb.textHorizontalAlignment = flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT;
        tb.resizeToFit = true;
        tb.width = `${lineWidths[i]}px`;

        box.addControl(tb);
        panel.addControl(box);
      });

      flock.advancedTexture.addControl(panel);
      flock._subtitleControl = panel;

      // Token identifies this particular caption so a delayed clear (duration
      // timer, speech end, abort) only removes the subtitle it was scheduled
      // for — never a newer one that has since replaced it.
      const token = (flock._subtitleToken || 0) + 1;
      flock._subtitleToken = token;

      const seconds = Number(duration);
      if (isFinite(seconds) && seconds > 0) {
        flock._subtitleTimer = flock.freezeAwareTimeout(() => {
          if (flock._subtitleToken === token) flock.clearSubtitle();
        }, seconds * 1000);
      }

      // Clear on run abort so a stale caption never lingers between runs.
      flock.abortController?.signal.addEventListener('abort', () => flock.clearSubtitle(), {
        once: true,
      });
    } catch (error) {
      console.warn('Unable to show subtitle:', error);
    }
  },

  clearSubtitle() {
    if (flock._subtitleTimer) {
      flock._subtitleTimer.cancel();
      flock._subtitleTimer = null;
    }
    if (!flock._subtitleControl) return;
    flock.advancedTexture?.removeControl(flock._subtitleControl);
    flock._subtitleControl.dispose();
    flock._subtitleControl = null;
  },
};
