import * as Blockly from 'blockly';
import { meshMap, meshBlockIdMap } from '../generators/generators.js';
import { flock } from '../flock.js';
import { translate } from '../main/translation.js';
import {
  getBlockKeyFromBlock,
  getMeshFromBlockKey,
  getMeshFromBlock,
  getRootMesh,
  getOwnVar,
  getXYZFromBlock,
  clonePrefabInstanceForDuplicate,
  updateBlockColorAndHighlight,
  suppressBlockLiveUpdates,
  unsuppressBlockLiveUpdates,
  getSuppressedHitCount,
  setGroupSelectionFollower,
  setGroupActiveToggleListener,
  setCloneInUseCheck,
  writeClonePosition,
} from './blockmesh.js';
import {
  highlightBlockById,
  getCanvasXAndCanvasYValues,
  setBlockXYZ,
  duplicateBlockAndInsert,
  insertBlockSnapshot,
  captureStackAnchor,
  reattachBlockToAnchor,
  chainBlockAfter,
  findParentWithBlockId,
  findOwnerWithBlockId,
  setNumberInputs,
  getNumberInput,
  isBlockLocked,
  stripLockState,
  isDoOpen,
} from './blocklyutil.js';
import {
  getMeshRotationInDegrees,
  roundToOneDecimal,
  pickLeafFromRay,
  isPlacementSurface,
  SELECTED_HIDDEN_VISIBILITY,
} from './meshhelpers.js';
import {
  startCanvasKeyboardMode,
  stopCanvasKeyboardMode,
  isCanvasKeyboardModeActive,
  getCanvasCircle,
  getCanvasCirclePosition,
  setCrosshairCursor,
  setDefaultCursor,
} from './canvas-utils.js';
import { startCentreHandle } from './alignBlobs.js';
import { createAxisKeyboardHandler } from './axis-keyboard.js';
import { showStatus, clearStatus } from './status.js';
import { createGizmoMobileHud } from './gizmo-mobile-hud.js';
import { KeyboardDispatcher } from '../main/keyboardDispatcher.js';
import { announceToScreenReader } from '../main/input.js';
import { GizmoMenuManager } from '../accessibility/keyboardui.js';
import { driveBody, isBodyAlive } from '../api/physics.js';
import { markerArrowVertexData } from '../api/shapes.js';
import { hideFromInspector } from './inspectorVisibility.js';
import {
  groundYAt,
  hasGroundLevelY,
  readBlockY,
  setNumberY,
  syncGroundLevelY,
} from './groundLevel.js';
import { isPositionPickActive, startPositionPick } from './pickposition.js';
import { shapeError } from '../api/freeformgeometry.js';
import {
  deleteSelectedPoint,
  freeformEditorFor,
  freeformHandleAt,
  FREEFORM_STEP,
} from './freeformedit.js';
import {
  uiControlAt,
  selectUIControl,
  selectedUIControl,
  dragSelectedUIControl,
  deselectUIControl,
  uiColourTargetAt,
  showColourTarget,
  hideColourTarget,
  applyColourToUIControl,
} from './uicontrolgizmo.js';
import {
  supportsInitialSize,
  findInitialSize,
  ensureInitialRotation,
  ensureInitialSize,
  measureInitialSize,
  usesAnchorPosition,
  readBlockPosition,
  placeAtBlockPosition,
  writeMovedPosition,
  getInitialRotationValues,
  setInitialRotationValues,
  getInitialSizeValues,
  setInitialSizeValues,
  placeMoveAfterInitialTransforms,
  writeClonePositionAxes,
  hasInitialTransformRows,
} from './initialTransform.js';
import { whenDomReady } from '../main/domReady.js';
import { CustomColorPicker } from './colourpicker.js';
export let gizmoManager;

// Enable debug messages
const DEBUG = true;

const AXIS_HEX = { x: '#0072B2', y: '#009E73', z: '#D55E00' };

const blueColor = flock.BABYLON.Color3.FromHexString(AXIS_HEX.x); // Colour for X-axis
const greenColor = flock.BABYLON.Color3.FromHexString(AXIS_HEX.y); // Colour for Y-axis
const orangeColor = flock.BABYLON.Color3.FromHexString(AXIS_HEX.z); // Colour for Z-axis

// Matches --color-light-icon-bar in style.css (the light purple behind the
// gizmo buttons), so the orbit-view box reads as "in orbit" rather than
// "selected" at a glance.
const ORBIT_BOUNDING_BOX_COLOR = flock.BABYLON.Color3.FromHexString('#cec0e0');
let defaultBoundingBoxColors = null; // Babylon's own colours, captured once per scene
let boundingBoxColorHookScene = null; // Scene the per-box colour hook is installed on

// Babylon's BoundingBoxRenderer colour is normally scene-global — one
// frontColor/backColor shared by every mesh with showBoundingBox=true — but
// its onBeforeBoxRenderingObservable fires once per box, right before that
// box's colour is read, with the exact BoundingBox instance being drawn
// (mesh.getBoundingInfo().boundingBox — reused in place per mesh, not
// recreated, so `===` identifies which mesh it belongs to). Swapping
// frontColor/backColor in that hook tints only the orbited mesh's own box
// purple, leaving every other box (select, transform gizmos, ...) at
// Babylon's default colour — even while both are visible at once.
function ensureOrbitBoundingBoxColorHook() {
  const renderer = flock.scene?.getBoundingBoxRenderer?.();
  if (!renderer || boundingBoxColorHookScene === flock.scene) return;
  defaultBoundingBoxColors = {
    front: renderer.frontColor.clone(),
    back: renderer.backColor.clone(),
  };
  renderer.onBeforeBoxRenderingObservable.add((boundingBox) => {
    const orbitMesh = window.orbitMesh;
    const isOrbitBox =
      !!flock.scene?.activeCamera?.metadata?.orbitView &&
      orbitMesh &&
      !orbitMesh.isDisposed?.() &&
      boundingBox === orbitMesh.getBoundingInfo().boundingBox;
    const colors = isOrbitBox
      ? { front: ORBIT_BOUNDING_BOX_COLOR, back: ORBIT_BOUNDING_BOX_COLOR }
      : defaultBoundingBoxColors;
    renderer.frontColor = colors.front;
    renderer.backColor = colors.back;
  });
  boundingBoxColorHookScene = flock.scene;
}

// True while mesh is the one orbit view is currently centred on.
function isOrbitedMesh(mesh) {
  return !!(mesh && flock.scene?.activeCamera?.metadata?.orbitView && mesh === window.orbitMesh);
}

const FAST_CURSOR = 1; // Step for moving KB cursor quickly
const DEFAULT_CURSOR = 0.1; // Step for moving KB cursor slowly (default)
const FREEFORM_FAST_STEP = 0.5;
const FAST_ROTATION = 0.5;
const DEFAULT_ROTATION = 0.05;
const FAST_SCALE = 0.5;
const DEFAULT_SCALE = 0.05;

window.selectedColor = '#ffffff'; // Default color
let colorPicker = null;

// Which scale gizmo handle is being dragged ('x' | 'y' | 'z' | 'uniform')
let scaleDragAxis = null;
let textOrigScale = { x: 1, y: 1, z: 1 };

// Round shapes have a single horizontal dimension: X and Z always match.
const RADIAL_BLOCK_TYPES = new Set(['create_capsule', 'create_cylinder', 'create_ring']);

// Track state
let cameraMode = 'play';
let activePick = null; // [Select mesh?]
let activeDuplicatePickHandler = null; // [Clone mesh?]
let activeDuplicatePickTimer = null; // Deferred-listener timer for the above
let activeDuplicateCentreHandle = null;
let stopAxisKeyboard = null; // Axis keyboard active?
let duplicateModeActive = false;
let duplicateRafId = null;
let canvasClipboard = null;
let orbitSavedCamera = null; // Free camera stashed while orbit-view is active
let orbitViewObserver = null; // Unused; orbit no longer tracks selection
let orbitDisposeObserver = null; // Dispose handle for the orbited mesh
let orbitDisposeMesh = null; // Mesh the orbit camera targets (window.orbitMesh)
let orbitPreviousGizmoType = null; // Gizmo active before entering orbit, restored on exit
let orbitRetargetObserver = null; // Pointer observer that lets a canvas click switch orbit target
let orbitFrontArrow = null;
let eyeKeyboardCallback = null; // Pick callback of the eye gizmo's canvas keyboard mode
let previewFrame = null; // Camera frame being looked through via the eye gizmo
let previewSavedCamera = null; // Camera to return to when the preview ends
let resumedEditorCamera = null; // Orbit/fly camera Play turned back on, until the project takes over

// Tools that keep the orbit camera active.
const ORBIT_COMPATIBLE_GIZMOS = new Set(['position', 'rotation', 'scale', 'duplicate', 'select', 'delete']);

function isOrbitViewActive() {
  return !!flock.scene?.activeCamera?.metadata?.orbitView;
}

// Ends the tool but keeps an active orbit camera.
function exitTransformState() {
  const preserve = isOrbitViewActive();
  exitGizmoState(preserve ? { preserveOrbit: true } : undefined);
  if (preserve && gizmoManager) gizmoManager.usePointerToAttachGizmos = false;
  if (preserve) scheduleEyeKeyboardMode();
}

// Keep track of things to clean up
const cleanupFns = [];

// Track DO sections and their associated blocks for cleanup
const gizmoCreatedBlocks = new Map(); // blockId -> { parentId, createdDoSection, timestamp }

// Keep the visual "active" state and its ARIA equivalent in sync — used at
// every gizmo-button activation/deactivation site instead of touching
// classList and aria-pressed separately.
export function setGizmoButtonActive(btn, active) {
  if (!btn) return;
  btn.classList.toggle('active', active);
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
}

function createAdaptiveInput({
  onMove,
  onConfirm,
  onCancel,
  stepNormal,
  stepFast,
  mode,
  showUniform,
  uniformOnly = false,
  onlyAxis = null,
  stepLabels,
  onHudHide,
  onAxisChange,
  stepLabelsByAxis,
  getValues = null,
  initialKeyboardAxis = null,
  initialHudAxis = null,
}) {
  let hud = null;
  let keyboard = null;

  let lastReportedAxis = initialKeyboardAxis ?? null; // seeds the HUD rebuilt on resize
  let lastHighlight;

  // Only dim for a lock the user can see the cause of: a keyboard axis always,
  // the HUD's axis only while its buttons are on screen.
  function visibleAxis() {
    const kbAxis = keyboard?.getAxis?.() ?? null;
    if (kbAxis) return kbAxis;
    if (!hud || hud.isCollapsed?.()) return null;
    return hud.getAxis?.() ?? null;
  }

  function reportAxis(axis) {
    if (axis === lastHighlight) return;
    lastHighlight = axis;
    onAxisChange?.(axis);
  }

  function onKbAxisChange(axis) {
    if (axis) {
      hud?.setAxis(axis);
      lastReportedAxis = axis;
    }
    reportAxis(visibleAxis());
  }

  function onHudAxisChange(axis) {
    if (keyboard?.getAxis?.()) {
      clearStatus('axis');
    }
    keyboard?.setAxis?.(null);
    lastReportedAxis = axis;
    reportAxis(visibleAxis());
  }

  function buildHud(initialAxis) {
    return createGizmoMobileHud({
      onMove,
      stepNormal,
      stepFast,
      mode,
      showUniform,
      uniformOnly,
      onlyAxis,
      stepLabels,
      onAxisChange: onHudAxisChange,
      onCollapsedChange: () => reportAxis(visibleAxis()),
      stepLabelsByAxis,
      getValues,
      initialAxis,
    });
  }

  hud = buildHud(initialHudAxis ?? initialKeyboardAxis);
  keyboard = createAxisKeyboardHandler({
    onMove,
    onConfirm,
    onCancel,
    stepNormal,
    stepFast,
    onAxisChange: onKbAxisChange,
    initialAxis: initialKeyboardAxis,
    allowUniform: showUniform,
    uniformOnly,
    onlyAxis,
  });
  // The HUD lands on an axis (X by default) and normalises saved ones, so take
  // its choice over the raw value.
  const startAxis = initialKeyboardAxis ?? hud?.getAxis?.() ?? initialHudAxis ?? null;
  lastReportedAxis = startAxis;
  if (startAxis) hud?.setAxis?.(startAxis);
  reportAxis(visibleAxis());
  flock.canvas?.focus();

  // The HUD's layout is computed once at creation time from canvas.width/height,
  // so it must be rebuilt whenever the canvas resizes.
  let resizeTimer = null;
  const handleCanvasResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (!hud) return;
      hud();
      hud = buildHud(lastReportedAxis);
    }, 200);
  };
  window.addEventListener('flock:canvas-resize', handleCanvasResize);

  function stop() {
    clearTimeout(resizeTimer);
    window.removeEventListener('flock:canvas-resize', handleCanvasResize);
    onHudHide?.();
    hud?.();
    keyboard?.();
  }
  // A drag is its own visible lock, so it dims even with the HUD hidden.
  stop.setAxis = (axis) => {
    if (axis) {
      hud?.setAxis(axis);
      lastReportedAxis = axis;
      reportAxis(axis);
    } else {
      reportAxis(visibleAxis());
    }
  };
  stop.getAxis = () => keyboard?.getAxis?.() ?? null;
  stop.toggleHud = () => hud?.toggleCollapsed?.();
  return stop;
}

// Register input handlers for gizmo actions
function registerBindings() {
  const noMod = (fn) => (e) => {
    if (!e.ctrlKey && !e.altKey && !e.metaKey) fn(e);
  };
  // Focus on mesh with J key (not F: F is orbit view's zoom-out key, and
  // focusOnMesh() exits orbit view, so F would zoom out for one frame then
  // immediately kick you out of orbit).
  KeyboardDispatcher.on(
    'GIZMO',
    'KeyJ',
    noMod(() => focusOnMesh())
  );
  KeyboardDispatcher.on(
    'EDITOR',
    'KeyJ',
    noMod(() => {
      const block = Blockly.common?.getSelected?.();
      if (!block || block.isInFlyout) return;
      const mesh = getMeshFromBlock(block);
      if (!mesh || mesh.name === 'ground') return;
      import('../main/view.js').then(({ showCanvasView }) => {
        showCanvasView();
        window.currentBlock = block;
        focusOnMesh(block);
      });
    })
  );
  KeyboardDispatcher.on(
    'GIZMO',
    'KeyV',
    noMod(() => toggleGizmo('eye'))
  );
  KeyboardDispatcher.on(
    'EDITOR',
    'KeyV',
    noMod(() => {
      const block = Blockly.common?.getSelected?.();
      if (!block) return;
      const mesh = getMeshFromBlock(block);
      if (!mesh || mesh.name === 'ground') return;
      attachMeshForActiveTool(mesh);
      toggleGizmo('eye');
    })
  );
  // Show/hide the on-screen transform controls with O
  KeyboardDispatcher.on(
    'GIZMO',
    'KeyO',
    noMod((e) => {
      if (!stopAxisKeyboard?.toggleHud) return;
      e.preventDefault();
      const collapsed = stopAxisKeyboard.toggleHud();
      showStatus(translate(collapsed ? 'hud_hidden' : 'hud_shown'), {
        duration: 3,
        owner: 'hud',
      });
    })
  );
  // Delete selected mesh with Del key
  const deleteCanvasTarget = (e) => {
    if (isCanvasClipboardTypingTarget(e)) return;
    if (e.repeat) return;
    if (deleteSelectedPoint()) {
      e.preventDefault?.();
      e.stopPropagation?.();
      return;
    }
    const target = resolveCanvasTargetBlock();
    if (!target || target.isInFlyout) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    deleteBlockWithUndo(target.id);
  };
  for (const ctx of ['GIZMO', 'CAMERA']) {
    KeyboardDispatcher.on(ctx, 'Delete', deleteCanvasTarget);
    KeyboardDispatcher.on(ctx, 'Backspace', deleteCanvasTarget);
  }
  // View the selected object with V when the canvas owns the keyboard. GIZMO
  // keeps its toggle-eye binding above; CAMERA had no V binding at all.
  KeyboardDispatcher.on(
    'CAMERA',
    'KeyV',
    noMod((e) => {
      if (isCanvasClipboardTypingTarget(e)) return;
      const target = resolveCanvasTargetBlock();
      if (!target) return;
      const mesh = getMeshFromBlock(target);
      if (!mesh || mesh.name === 'ground') return;
      attachMeshForActiveTool(mesh);
      toggleGizmo('eye');
    })
  );
  // Duplicate in place with Shift+D (bare D would clash with WASD movement,
  // which stays live even with a mesh selected). Chains the copy after the
  // original and selects the new mesh.
  const duplicateCanvasTarget = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!e.shiftKey) return;
    if (e.repeat) return;
    if (isCanvasClipboardTypingTarget(e)) return;
    const target = resolveCanvasTargetBlock();
    if (!target || target.disposed || target.isInFlyout || target.isShadow?.()) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    duplicateCanvasTargetInPlace(target);
  };
  for (const ctx of ['GIZMO', 'CAMERA']) {
    KeyboardDispatcher.on(ctx, 'Shift+KeyD', duplicateCanvasTarget);
  }
  // Toggle disabled with Shift+E (bare E is fly-camera up, like WASD, so it
  // can't be reused — same reason duplicate is Shift+D). Refuses locked
  // blocks, like the block toolbar.
  const disableCanvasTarget = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!e.shiftKey) return;
    if (isCanvasClipboardTypingTarget(e)) return;
    if (e.repeat) return;
    const target = resolveCanvasTargetBlock();
    if (!target || target.disposed || target.isInFlyout || target.isShadow?.()) return;
    if (isBlockLocked(target)) return;
    if (typeof target.hasDisabledReason !== 'function') return;
    e.preventDefault?.();
    e.stopPropagation?.();
    Blockly.Events.setGroup(true);
    try {
      target.setDisabledReason(!target.hasDisabledReason('MANUALLY_DISABLED'), 'MANUALLY_DISABLED');
    } finally {
      Blockly.Events.setGroup(false);
    }
    window.flockBlockToolbar?.refresh?.(target);
  };
  for (const ctx of ['GIZMO', 'CAMERA']) {
    KeyboardDispatcher.on(ctx, 'Shift+KeyE', disableCanvasTarget);
  }
  // Canvas clipboard: Ctrl/Cmd+C/X/V on the selected mesh.
  const withCanvasClipboard = (fn) => (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.repeat) return;
    if (isCanvasClipboardTypingTarget(e)) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    fn();
  };
  for (const ctx of ['GIZMO', 'CAMERA']) {
    KeyboardDispatcher.on(ctx, 'Mod+KeyC', withCanvasClipboard(copyCanvasSelection));
    KeyboardDispatcher.on(ctx, 'Mod+KeyX', withCanvasClipboard(cutCanvasSelection));
    KeyboardDispatcher.on(ctx, 'Mod+KeyV', withCanvasClipboard(pasteCanvasClipboard));
  }
  // Undo/redo on canvas. Previously handled on the canvas element itself
  // (main/input.js), which missed keys when a gizmo held the keyboard but
  // the canvas wasn't the key target — so it lives here now alongside the
  // other canvas clipboard bindings. (Holding the combo repeats, which
  // standard undo/redo supports.)
  const undoOnCanvas = (e) => {
    if (isCanvasClipboardTypingTarget(e)) return;
    const workspace = Blockly.getMainWorkspace?.() || window.mainWorkspace;
    if (!workspace) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    workspace.undo(false);
    announceToScreenReader(translate('undo_performed'), { requireCanvasFocus: false });
  };
  const redoOnCanvas = (e) => {
    if (isCanvasClipboardTypingTarget(e)) return;
    const workspace = Blockly.getMainWorkspace?.() || window.mainWorkspace;
    if (!workspace) return;
    e.preventDefault?.();
    e.stopPropagation?.();
    workspace.undo(true);
    announceToScreenReader(translate('redo_performed'), { requireCanvasFocus: false });
  };
  for (const ctx of ['GIZMO', 'CAMERA']) {
    KeyboardDispatcher.on(ctx, 'Mod+KeyZ', undoOnCanvas);
    KeyboardDispatcher.on(ctx, 'Mod+Shift+KeyZ', redoOnCanvas);
    KeyboardDispatcher.on(ctx, 'Mod+KeyY', redoOnCanvas);
  }
  // Exit gizmo with Tab key
  KeyboardDispatcher.on('GIZMO', 'Tab', () => {
    exitGizmoState();
  });
  // Exit gizmo with Esc and unselect mesh
  KeyboardDispatcher.on(
    'GIZMO',
    'Escape',
    noMod(() => {
      try {
        if (cameraMode === 'fly') toggleFlyMode();
        exitGizmoState();
        gizmoManager?.attachToMesh(null);
      } catch {
        disableGizmos?.();
      }
      window.dispatchEvent(new CustomEvent('global:escape'));
    })
  );
}

whenDomReady(function () {
  const colorButton = document.getElementById('colorPickerButton');

  // Register input handlers for gizmo actions
  registerBindings();

  // Initialize custom color picker
  if (!colorPicker) {
    colorPicker = new CustomColorPicker({
      color: window.selectedColor,
      onColorChange: (newColor) => {
        window.selectedColor = newColor;
      },
      onClose: () => {
        // Re-activate button: painting mode is still a gizmo action.
        // The hint is cleared in close() itself, as soon as the picker closes.
        setGizmoButtonActive(document.getElementById('colorPickerButton'), true);
        pickMeshFromCanvas();
      },
      excludeFromClose: (target) => {
        // Don't close via the "outside click" handler when clicking the trigger
        // button itself — that button's own click listener (registered below,
        // at the target phase) is the sole decision-maker for open vs close.
        // Without this, the outside-click handler (capture phase on document,
        // which runs first) would close the picker out from under the button's
        // handler, which would then see an inactive button and reopen it —
        // rerolling a random starting color instead of toggling off.
        const colorPickerButton = document.getElementById('colorPickerButton');
        if (colorPickerButton && (colorPickerButton === target || colorPickerButton.contains(target)))
          return true;
        // Don't close when clicking the 3D canvas — canvas clicks paint meshes directly
        const canvas = document.getElementById('renderCanvas');
        if (canvas && (canvas === target || canvas.contains(target))) return true;
        if (target?.closest?.('[data-flock-twin]')) return true;
        const canvasToggleBtn = document.getElementById('canvasToggleBtn');
        const codeToggleBtn = document.getElementById('codeToggleBtn');
        if (
          (canvasToggleBtn && (canvasToggleBtn === target || canvasToggleBtn.contains(target))) ||
          (codeToggleBtn && (codeToggleBtn === target || codeToggleBtn.contains(target)))
        )
          return true;
        // Don't close for a how-to link that glows one of the picker's own
        // controls (colorpalette/colorrandom/colorwheel/etc. — see
        // wireHowToLinks()/wireHowToButtons() in ui/howToPanel.js, which tag
        // these with data-target so they can be picked out here). Their whole
        // point is to highlight a picker control while it stays open to look
        // at, so an "outside" click on them must not close it. Every other
        // click in the help panel (or anywhere else) closes it as normal.
        const howtoLink = target?.closest?.('.help-link');
        if (howtoLink?.dataset.target?.startsWith('color')) return true;
        // Don't close when clicking a colour field in the Blockly workspace —
        // the pointerdown listener in blocks.js sets this flag for colour-field hits only
        if (colorPicker._colourFieldPointerDown) {
          colorPicker._colourFieldPointerDown = false;
          return true;
        }
        return false;
      },
      target: document.body,
    });
    // Make accessible globally for translation updates
    window.flockColorPicker = colorPicker;

    // Direct painting: clicking/tapping the canvas while picker is open applies colour
    const renderCanvas = document.getElementById('renderCanvas');
    if (renderCanvas) {
      document.addEventListener('pointermove', updateColourTargetAt, true);
      document.addEventListener(
        'pointerdown',
        (event) => {
          if (!colourToolActive() || !isColourPaintTarget(event.target, renderCanvas)) return;
          const rect = renderCanvas.getBoundingClientRect();
          if (!uiColourTargetAt(event.clientX - rect.left, event.clientY - rect.top)) return;
          event.preventDefault();
          event.stopPropagation();
        },
        true
      );
      document.addEventListener('click', (event) => {
        if (!isColourPaintTarget(event.target, renderCanvas)) return;
        if (!colorPicker?.isOpen) return;
        if (colorPicker._confirmOverride) return; // opened for a Blockly field — ignore canvas click
        // Use picker's live colour (not yet confirmed via "Use")
        window.selectedColor = colorPicker.currentColor || window.selectedColor;
        const canvasRect = renderCanvas.getBoundingClientRect();
        const [canvasX, canvasY] = getCanvasXAndCanvasYValues(event, canvasRect);
        applyColorAtPosition(canvasX, canvasY);
      });
    }
  }

  // Attach click event to open custom color picker
  if (colorButton) {
    colorButton.addEventListener('click', (event) => {
      event.preventDefault();
      if (!colorPicker) return;
      // Clicking while already active (popup open, or paint mode after a
      // confirmed pick) should close/deactivate rather than reopen the
      // picker, which would otherwise reroll a random starting color.
      if (colorButton.classList.contains('active')) {
        if (colorPicker.isOpen) colorPicker.close();
        // Keep an active orbit camera on close too — matches the open path
        // above (colourpicker.js's open()), which preserves it the same way.
        exitGizmoState({ preserveOrbit: !!window.orbitViewActive });
        return;
      }
      KeyboardDispatcher.clearModes();
      GizmoMenuManager.toggle(false);
      // No explicit color: defaults to the picker's own last-shown color
      // (this.currentColor), so closing and reopening without confirming
      // keeps whatever was on screen instead of rerolling a random one.
      // window.selectedColor only updates on an explicit paint/confirm, so
      // passing it here would reintroduce that staleness.
      colorPicker.open();
      showStatus(translate('color_picker_paint_prompt'), { owner: 'color-picker', hint: true });
    });
  }
});

function pickMeshFromCanvas() {
  const canvas = flock.scene?.getEngine?.().getRenderingCanvas?.();
  if (!canvas || !flock.scene) return;

  const onPickMesh = function (event) {
    const canvasRect = canvas.getBoundingClientRect();

    // Exit if outside canvas
    if (eventIsOutOfCanvasBounds(event, canvasRect)) {
      window.removeEventListener('click', onPickMesh);
      exitGizmoState();
      return;
    }

    const [canvasX, canvasY] = getCanvasXAndCanvasYValues(event, canvasRect);
    applyColorAtPosition(canvasX, canvasY);
  };

  // Register cleanup so Escape during painting mode also tears down correctly
  onExit(() => {
    clearTimeout(listenerTimer);
    window.removeEventListener('click', onPickMesh);
    stopCanvasKeyboardMode();
    document.body.style.cursor = 'default';
    if (flock.scene) flock.scene.defaultCursor = '';
  });

  startCanvasKeyboardMode(
    (x, y) => applyColorAtPosition(x, y),
    false,
    (x, y) => {
      showColourTarget(uiColourTargetAt(x, y));
      return true;
    }
  );
  document.body.style.cursor = 'crosshair';
  flock.scene.defaultCursor = 'crosshair';

  const listenerTimer = setTimeout(() => {
    window.addEventListener('click', onPickMesh);
  }, 200);
}

// Which letter of a 3D text mesh the ray hits, from the picked triangle.
function pickedTextLetter(mesh, pickRay, scene) {
  const letters = mesh.metadata?.textLetterIndex;
  if (!letters) return undefined;
  const hit = scene.pickWithRay(pickRay, (m) => m === mesh);
  if (!hit?.hit || hit.faceId < 0) return undefined;
  return letters[mesh.getIndices()[hit.faceId * 3]];
}

function paintUIControl(target) {
  const workspace = Blockly.getMainWorkspace();
  const block = workspace?.getBlockById(target.control.metadata.blockKey);
  if (!block || isBlockLocked(block) || !applyColourToUIControl(target, window.selectedColor)) {
    showNotAllowedCursor();
    return;
  }
  highlightBlockById(workspace, block);
}

function isColourPaintTarget(target, canvas) {
  return target === canvas || !!target?.closest?.('[data-flock-twin]');
}

function colourToolActive() {
  return !!document.getElementById('colorPickerButton')?.classList.contains('active');
}

function updateColourTargetAt(event) {
  const canvas = document.getElementById('renderCanvas');
  if (!canvas || !colourToolActive() || !isColourPaintTarget(event.target, canvas)) {
    hideColourTarget();
    return;
  }
  const rect = canvas.getBoundingClientRect();
  showColourTarget(uiColourTargetAt(event.clientX - rect.left, event.clientY - rect.top));
}

function applyColorAtPosition(canvasX, canvasY) {
  const scene = flock.scene;

  const uiTarget = uiColourTargetAt(canvasX, canvasY);
  if (uiTarget) {
    paintUIControl(uiTarget);
    return;
  }

  if (scene.selectionOctree) scene.createOrUpdateSelectionOctree();

  const pickRay = scene.createPickingRay(
    canvasX,
    canvasY,
    flock.BABYLON.Matrix.Identity(),
    scene.activeCamera
  );

  const pickedMesh = pickLeafFromRay(pickRay, scene);

  let target = pickedMesh;
  // If the topmost mesh is locked, fall through to the nearest non-locked mesh
  // at the same point (the visible/operable one); refuse only if all are locked.
  if (target && isMeshLocked(target)) {
    target = nearestUnlockedMesh(canvasX, canvasY);
    if (!target) {
      showNotAllowedCursor();
      return;
    }
  }

  if (target) {
    updateBlockColorAndHighlight(flock._linkedPart?.(target, 'colour') ?? target, window.selectedColor, {
      letter: pickedTextLetter(target, pickRay, scene),
    });
  } else {
    flock.setSky(window.selectedColor);
    updateBlockColorAndHighlight(meshMap?.['sky'], window.selectedColor);
  }
}

// For composite meshes where visibility needs setting to
// SELECTED_HIDDEN_VISIBILITY in order to show parent mesh's bounding box
function resetBoundingBoxVisibilityIfManuallyChanged(mesh) {
  if (mesh && mesh.visibility === SELECTED_HIDDEN_VISIBILITY) mesh.visibility = 0;
}

function hideBoundingBox(mesh) {
  mesh.showBoundingBox = false;
}

function resetChildMeshesOfAttachedMesh() {
  gizmoManager?.attachedMesh.getChildMeshes().forEach((child) => hideBoundingBox(child));
}

// Clears the attached mesh's box, except the orbited mesh's own box, which
// stays lit for as long as orbit view is centred on it — regardless of which
// tool is active or attached elsewhere. Safe to leave visible alongside a
// plain-coloured selection box: the per-box colour hook above means the two
// never share a colour just because they're both on screen at once.
function resetAttachedMesh() {
  if (!gizmoManager?.attachedMesh) return;
  if (!isOrbitedMesh(gizmoManager.attachedMesh)) {
    hideBoundingBox(gizmoManager.attachedMesh);
  }
  resetChildMeshesOfAttachedMesh();
}

function resetAttachedMeshIfMeshAttached() {
  if (gizmoManager?.attachedMesh) {
    resetAttachedMesh();
  }
}

// True when the mesh (or its root) belongs to a locked block.
function isMeshLocked(mesh) {
  if (!mesh) return false;
  const root = mesh.parent ? getRootMesh(mesh.parent) : mesh;
  return isBlockLocked(root && meshMap[root.metadata?.blockKey]);
}

// Collection items follow their template, so only the template takes a gizmo.
function isCollectionCopy(mesh) {
  const root = mesh?.parent ? getRootMesh(mesh.parent) : mesh;
  return Boolean(root?.metadata?.copiesId);
}

// Nearest pickable, non-locked mesh under the given screen point. Used so a
// gizmo attaches to the visible/operable mesh (e.g. an unlocked duplicate)
// rather than a locked one coincident with it. Returns null if all hits are
// locked (so the caller can refuse).
function nearestUnlockedMesh(x, y) {
  const hits = flock.scene.multiPick(x, y, (m) => m.isPickable && m.name !== 'ground');
  if (!hits?.length) return null;
  hits.sort((a, b) => a.distance - b.distance);
  for (const h of hits) {
    if (h.pickedMesh && !isMeshLocked(h.pickedMesh)) return h.pickedMesh;
  }
  return null;
}

const isGroupShell = (mesh) => mesh?.metadata?.shapeType === 'Group';

function lookPastGroupShell(mesh, x, y) {
  if (!isGroupShell(mesh)) return mesh;
  const hits = flock.scene.multiPick(
    x,
    y,
    (m) => m.isPickable && m.isVisible && m.isEnabled() && !isGroupShell(m)
  );
  const first = hits?.sort((a, b) => a.distance - b.distance)[0]?.pickedMesh;
  if (!first || first.name === 'ground' || first.isDescendantOf(mesh)) return mesh;
  return first;
}

function preferNewestCoincident(mesh, x, y) {
  if (!mesh || mesh.name === 'ground') return mesh;
  const hits = flock.scene.multiPick(
    x,
    y,
    (m) => m.isPickable && m.name !== 'ground' && (!isGroupShell(m) || m === mesh)
  );
  if (!hits?.length) return mesh;
  const nearest = Math.min(...hits.map((h) => h.distance));
  const roots = new Set();
  for (const h of hits) {
    if (!h.pickedMesh || h.distance > nearest + 1e-3) continue;
    roots.add(h.pickedMesh.parent ? getRootMesh(h.pickedMesh.parent) : h.pickedMesh);
  }
  if (roots.size < 2) return mesh;
  const attached = gizmoManager?.attachedMesh;
  if (attached && roots.has(attached)) return attached;
  let newest = null;
  for (const r of roots) if (!newest || r.uniqueId > newest.uniqueId) newest = r;
  return newest ?? mesh;
}

// Force the "no entry" cursor. Babylon re-applies its scene cursors on pointer
// move, so set those as well as the DOM cursor.
function showNotAllowedCursor() {
  const canvas = flock.canvas || flock.scene?.getEngine()?.getRenderingCanvas?.();
  if (flock.scene) {
    flock.scene.defaultCursor = 'not-allowed';
    flock.scene.hoverCursor = 'not-allowed';
  }
  document.body.style.cursor = 'not-allowed';
  if (canvas) canvas.style.cursor = 'not-allowed';
}

// Tools that mutate a mesh and must be refused on locked objects (transform,
// colour, delete). Select / view / duplicate stay allowed.
function blockedToolActive() {
  return [
    'positionButton',
    'rotationButton',
    'scaleButton',
    'colorPickerButton',
    'deleteButton',
    'positionPinButton',
  ].some((id) => document.getElementById(id)?.classList.contains('active'));
}

// If the currently attached mesh is locked, detach it (so a transform gizmo
// can't operate on it) and flag the no-entry cursor. The caller then falls
// through to its pick path so another mesh can still be chosen.
function detachIfAttachedMeshLocked({ rotating = false } = {}) {
  const mesh = gizmoManager?.attachedMesh;
  if (rotating && mesh && !isMeshLocked(mesh)) {
    const turner = flock._turnerFor?.(mesh);
    if (turner) gizmoManager.attachToMesh(turner);
    return false;
  }
  if (flock._isCollectionTurner?.(mesh)) {
    gizmoManager.attachToMesh(flock._turnerTemplate?.(mesh) ?? null);
    return false;
  }
  if (mesh && (isMeshLocked(mesh) || isCollectionCopy(mesh))) {
    showNotAllowedCursor();
    gizmoManager.attachToMesh(null);
    return true;
  }
  return false;
}

function attachMeshForActiveTool(pickedMesh) {
  if (!gizmoManager) return null;

  if (!pickedMesh || pickedMesh.name === 'ground') {
    gizmoManager.attachToMesh(null);
    return null;
  }

  if (pickedMesh.parent) {
    pickedMesh = getRootMesh(pickedMesh.parent);
  }

  const blockId = meshMap[pickedMesh?.metadata?.blockKey];
  if (blockId) {
    highlightBlockById(Blockly.getMainWorkspace(), blockId);
  }

  gizmoManager.attachToMesh(pickedMesh);

  return pickedMesh;
}

function eventIsOutOfCanvasBounds(event, canvasRect) {
  return (
    event.clientX < canvasRect.left ||
    event.clientX > canvasRect.right ||
    event.clientY < canvasRect.top ||
    event.clientY > canvasRect.bottom
  );
}

function watchClickAwayFromCanvas() {
  const canvas =
    flock.scene?.getEngine?.().getRenderingCanvas?.() ??
    document.getElementById('renderCanvas');
  if (!canvas) return;
  const onClickAway = (event) => {
    if (colorPicker?.isOpen) return;
    const orbiting = isOrbitViewActive();
    const activeSelector = orbiting
      ? '.gizmo-button.active:not(#cameraButton):not(#eyeButton)'
      : '.gizmo-button.active:not(#cameraButton)';
    if (!document.querySelector(activeSelector)) return;
    if (event.target?.closest?.('.ui-control-gizmo')) return;
    if (!eventIsOutOfCanvasBounds(event, canvas.getBoundingClientRect())) return;
    if (orbiting) {
      exitTransformState();
      gizmoManager?.attachToMesh(null);
      return;
    }
    exitGizmoState();
    gizmoManager?.attachToMesh(null);
  };
  const timer = setTimeout(() => window.addEventListener('click', onClickAway), 50);
  onExit(() => {
    clearTimeout(timer);
    window.removeEventListener('click', onClickAway);
  });
}

function deleteBlockWithUndo(blockId) {
  const workspace = Blockly.getMainWorkspace();
  const block = workspace.getBlockById(blockId);

  // Refuse to delete a mesh whose block is locked.
  if (block && isBlockLocked(block)) {
    showNotAllowedCursor();
    return;
  }

  if (!block) return;

  Blockly.Events.setGroup(true);
  try {
    const parentBlock = block.getParent();

    // Store reference to parent block before deletion
    let shouldCheckStartBlock = false;
    let startBlock = null;
    if (parentBlock && parentBlock.type === 'start') {
      startBlock = parentBlock;
      shouldCheckStartBlock = true;
    }

    // Delete the selected block
    block.dispose(true);

    // After deletion, check if the start block is now empty
    if (shouldCheckStartBlock && startBlock) {
      let remainingChildren = 0;

      // Count remaining input-connected blocks
      startBlock.inputList.forEach((input) => {
        if (input.connection && input.connection.targetBlock()) {
          remainingChildren++;
        }
      });

      // Check if the start block still has a next block
      if (startBlock.nextConnection && startBlock.nextConnection.targetBlock()) {
        remainingChildren++;
      }

      // If no children remain, delete the start block
      if (remainingChildren === 0) {
        startBlock.dispose(true);
      }
    }
  } finally {
    Blockly.Events.setGroup(false);
  }

  gizmoManager.attachToMesh(null);
  turnOffAllGizmos();
}

function getCanvasSelectedRoot() {
  let mesh = gizmoManager?.attachedMesh;
  if (!mesh || mesh.name === 'ground') return null;
  if (mesh.isDisposed?.()) return null;
  if (mesh.parent) mesh = getRootMesh(mesh.parent) ?? mesh;
  return mesh;
}

function isCanvasClipboardTypingTarget(e) {
  const t = e.target;
  if (!t) return false;
  const tag = t.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (t.isContentEditable) return true;
  if (Blockly.WidgetDiv?.isVisible?.() || Blockly.DropDownDiv?.isVisible?.()) return true;
  if (Blockly.getMainWorkspace?.()?.getInjectionDiv?.()?.contains(t)) return true;
  if (typeof t.closest === 'function' && t.closest('.blocklySvg, .blocklyToolbox')) {
    return true;
  }
  return false;
}

// Block the canvas shortcuts act on: gizmo-attached mesh first, then the
// Blockly selection, then window.currentBlock (e.g. set by View in canvas).
function resolveCanvasTargetBlock() {
  const workspace = Blockly.getMainWorkspace?.();
  if (!workspace) return null;
  const root = getCanvasSelectedRoot();
  if (root) {
    const blockKey = findParentWithBlockId(root)?.metadata?.blockKey;
    const block = blockKey != null && meshBlockIdMap[blockKey]
      ? workspace.getBlockById(meshBlockIdMap[blockKey])
      : null;
    if (block && !block.disposed) return block;
  }
  const selected = Blockly.common?.getSelected?.();
  if (selected instanceof Blockly.Block && !selected.disposed && !selected.isInFlyout) {
    return selected;
  }
  const current = window.currentBlock;
  if (current && !current.disposed && current.workspace === workspace) return current;
  return null;
}

function getBlockForCanvasRoot(root) {
  if (!root) return null;
  const workspace = Blockly.getMainWorkspace?.();
  if (!workspace) return null;
  const blockKey = findParentWithBlockId(root)?.metadata?.blockKey;
  const block = blockKey != null && meshBlockIdMap[blockKey]
    ? workspace.getBlockById(meshBlockIdMap[blockKey])
    : null;
  return block && !block.disposed ? block : null;
}

// Chain a freshly pasted/duplicated block after the selection. Covers stacks
// (next), statement inputs (empty, or prepend pushing existing children down)
// and empty value inputs — mirroring the workspace paste helper.
function connectPastedAfterSelection(workspace, targetBlock, pastedBlock) {
  if (!workspace || !targetBlock || targetBlock.disposed || !pastedBlock || pastedBlock.disposed) {
    return false;
  }
  if (chainBlockAfter(workspace, targetBlock, pastedBlock)) return true;
  const checker = workspace.getConnectionChecker
    ? workspace.getConnectionChecker()
    : new Blockly.ConnectionChecker();
  const can = (a, b) => checker.canConnect(a, b, false);
  if (pastedBlock.previousConnection) {
    for (const input of targetBlock.inputList ?? []) {
      if (
        input.type === Blockly.NEXT_STATEMENT &&
        input.connection &&
        !input.connection.targetBlock() &&
        can(input.connection, pastedBlock.previousConnection)
      ) {
        input.connection.connect(pastedBlock.previousConnection);
        return true;
      }
    }
    const isTopLevel = !targetBlock.previousConnection && !targetBlock.nextConnection;
    if (isTopLevel) {
      for (const input of targetBlock.inputList ?? []) {
        if (input.type !== Blockly.NEXT_STATEMENT || !input.connection) continue;
        const firstChild = input.connection.targetBlock();
        if (!firstChild || !can(input.connection, pastedBlock.previousConnection)) continue;
        let lastPasted = pastedBlock;
        while (lastPasted.nextConnection?.targetBlock?.()) {
          lastPasted = lastPasted.nextConnection.targetBlock();
        }
        if (
          !lastPasted.nextConnection ||
          !firstChild.previousConnection ||
          !can(lastPasted.nextConnection, firstChild.previousConnection)
        ) {
          continue;
        }
        input.connection.disconnect();
        input.connection.connect(pastedBlock.previousConnection);
        lastPasted.nextConnection.connect(firstChild.previousConnection);
        return true;
      }
    }
  }
  if (pastedBlock.outputConnection) {
    for (const input of targetBlock.inputList ?? []) {
      if (
        input.type === Blockly.INPUT_VALUE &&
        input.connection &&
        !input.connection.targetBlock() &&
        can(input.connection, pastedBlock.outputConnection)
      ) {
        input.connection.connect(pastedBlock.outputConnection);
        return true;
      }
    }
  }
  return false;
}

// A pasted stack block with no selection and no anchor gets its own start
// block, matching how object blocks are added from the canvas.
function ensureStartWrapper(workspace, block) {
  if (!workspace || !block || block.disposed) return null;
  if (!block.previousConnection || block.previousConnection.isConnected()) return null;
  if (block.getParent?.()) return null;
  let startBlock;
  try {
    startBlock = Blockly.serialization.blocks.append({ type: 'start' }, workspace);
  } catch {
    return null;
  }
  const conn = startBlock?.getInput?.('DO')?.connection;
  if (conn && block.previousConnection && !conn.targetBlock?.()) {
    try {
      conn.connect(block.previousConnection);
    } catch {
      // Leave the block loose rather than failing the paste.
    }
  }
  return startBlock;
}

// Shift+D: snapshot the target, strip its next stack, and chain the copy
// after the original.
function duplicateCanvasTargetInPlace(target) {
  const workspace = Blockly.getMainWorkspace?.();
  if (!workspace || !target || target.disposed) return false;
  let snapshot;
  try {
    snapshot = Blockly.serialization.blocks.save(target, { includeShadows: true });
  } catch {
    return false;
  }
  if (!snapshot) return false;
  if (snapshot.next) delete snapshot.next;
  const root = getCanvasSelectedRoot();
  let pastePos;
  try {
    const meshForPos = root && getBlockForCanvasRoot(root) === target
      ? root
      : getMeshFromBlock(target);
    pastePos = meshForPos ? blockPositionOf(meshForPos) : null;
  } catch {
    pastePos = null;
  }
  Blockly.Events.setGroup(true);
  let newBlock;
  try {
    newBlock = insertBlockSnapshot(snapshot, workspace, pastePos, target);
    if (newBlock && !newBlock.getParent?.()) {
      connectPastedAfterSelection(workspace, target, newBlock);
    }
  } catch {
    newBlock = null;
  } finally {
    Blockly.Events.setGroup(false);
  }
  if (!newBlock) return false;
  highlightBlockById(workspace, newBlock);
  selectMeshForBlock(newBlock);
  return true;
}

export function copyCanvasSelection() {
  const mesh = getCanvasSelectedRoot();
  if (!mesh) return false;
  const blockKey = findParentWithBlockId(mesh)?.metadata?.blockKey;
  const workspace = Blockly.getMainWorkspace?.();
  const block = meshBlockIdMap[blockKey] ? workspace?.getBlockById(meshBlockIdMap[blockKey]) : null;
  if (!block || block.disposed) return false;
  let snapshot;
  try {
    snapshot = Blockly.serialization.blocks.save(block, { includeShadows: true });
  } catch {
    return false;
  }
  if (snapshot?.next) delete snapshot.next;
  const pos = blockPositionOf(mesh);
  canvasClipboard = {
    snapshot,
    blockId: block.id,
    anchor: captureStackAnchor(block),
    x: pos.x,
    y: pos.y,
    z: pos.z,
  };
  return true;
}

function pinBlockForMesh(mesh) {
  if (!mesh || mesh.name === 'ground' || mesh.isDisposed?.()) return null;
  const blockKey = findOwnerWithBlockId(mesh)?.metadata?.blockKey;
  const blockId = blockKey != null ? meshBlockIdMap[blockKey] : null;
  const block = blockId ? Blockly.getMainWorkspace?.()?.getBlockById(blockId) : null;
  return block?.getField?.('PICK_POSITION') ? block : null;
}

export function pickSelectedMeshPosition() {
  const button = document.getElementById('positionPinButton');
  if (button?.classList.contains('active')) {
    exitGizmoState();
    return;
  }

  const selected = pinBlockForMesh(gizmoManager?.attachedMesh);
  if (selected) {
    startPositionPick(selected);
    return;
  }

  exitGizmoState();
  watchClickAwayFromCanvas();
  setGizmoButtonActive(button, true);
  const prompt = translate('select_mesh_position_prompt');
  const onPicked = (pickedMesh) => {
    const block = pinBlockForMesh(pickedMesh);
    if (!block) {
      setTimeout(() => {
        if (button?.classList.contains('active')) pickMeshFromScene(onPicked, false, prompt);
      }, 0);
      return;
    }
    setGizmoButtonActive(button, false);
    startPositionPick(block);
  };
  pickMeshFromScene(onPicked, false, prompt);
}

export function cutCanvasSelection() {
  const mesh = getCanvasSelectedRoot();
  if (!mesh) return false;
  const blockKey = findParentWithBlockId(mesh)?.metadata?.blockKey;
  const blockId = meshBlockIdMap[blockKey];
  if (!blockId || !copyCanvasSelection()) return false;
  deleteBlockWithUndo(blockId);
  return true;
}

export function pasteCanvasClipboard() {
  const workspace = Blockly.getMainWorkspace?.();
  if (!workspace) return false;
  const root = getCanvasSelectedRoot();
  const canvasBlock = getBlockForCanvasRoot(root);
  const blocklySelected = Blockly.common?.getSelected?.();
  const blocklyBlock =
    blocklySelected instanceof Blockly.Block && !blocklySelected.disposed && !blocklySelected.isInFlyout
      ? blocklySelected
      : null;
  const selectionBlock = canvasBlock ?? blocklyBlock ?? null;

  // Canvas copy/cut buffer first; otherwise fall back to the Blockly
  // clipboard (e.g. copied in the code view, pasted on the canvas).
  if (canvasClipboard?.snapshot) {
    const pastePos = root
      ? blockPositionOf(root)
      : { x: canvasClipboard.x, y: canvasClipboard.y, z: canvasClipboard.z };
    const source = canvasClipboard.blockId ? workspace.getBlockById(canvasClipboard.blockId) : null;
    const sourceAlive = source && !source.disposed ? source : null;
    // Prefer the live selection over the copy source, so copy A → select B →
    // paste lands after B. Without a selection, keep cut/paste restoring its
    // anchor, or copy/paste chaining after its source.
    const afterBlock = selectionBlock ?? sourceAlive ?? null;
    Blockly.Events.setGroup(true);
    let newBlock;
    try {
      newBlock = insertBlockSnapshot(
        canvasClipboard.snapshot,
        workspace,
        pastePos,
        // insertBlockSnapshot only chains stacks; pass nothing when a
        // statement/value connect or anchor reattach will handle it, so a
        // start-block selection isn't skipped over.
        afterBlock?.nextConnection ? afterBlock : null
      );
      if (newBlock) {
        let connected = !!newBlock.getParent?.();
        if (!connected && !sourceAlive && canvasClipboard.anchor) {
          connected = !!reattachBlockToAnchor(workspace, newBlock, canvasClipboard.anchor);
        }
        if (!connected && afterBlock && afterBlock !== newBlock) {
          connected = connectPastedAfterSelection(workspace, afterBlock, newBlock) || connected;
        }
        if (!connected && !selectionBlock && !canvasClipboard.anchor) {
          ensureStartWrapper(workspace, newBlock);
        }
      }
    } catch {
      return false;
    } finally {
      Blockly.Events.setGroup(false);
    }
    if (!newBlock) return false;
    highlightBlockById(workspace, newBlock);
    selectMeshForBlock(newBlock);
    return true;
  }

  const data = Blockly.clipboard?.getLastCopiedData?.();
  if (!data) return false;
  if (data.blockState) stripLockState(data.blockState);
  Blockly.Events.setGroup(true);
  let pasted;
  try {
    pasted = Blockly.clipboard.paste(data, workspace);
    const pb = Array.isArray(pasted) ? pasted[0] : pasted;
    if (!pb) return false;
    pasted = pb;
    let connected = !!pasted.getParent?.();
    if (!connected && selectionBlock && selectionBlock !== pasted) {
      connected = connectPastedAfterSelection(workspace, selectionBlock, pasted) || connected;
    }
    if (!connected && !selectionBlock) {
      ensureStartWrapper(workspace, pasted);
    }
  } catch {
    return false;
  } finally {
    Blockly.Events.setGroup(false);
  }
  if (!pasted) return false;
  highlightBlockById(workspace, pasted);
  selectMeshForBlock(pasted);
  return true;
}

export function getCanvasClipboard() {
  if (!canvasClipboard) return null;
  return {
    blockId: canvasClipboard.blockId,
    anchor: canvasClipboard.anchor ? { ...canvasClipboard.anchor } : null,
    x: canvasClipboard.x,
    y: canvasClipboard.y,
    z: canvasClipboard.z,
    snapshot: JSON.parse(JSON.stringify(canvasClipboard.snapshot)),
  };
}

export function clearCanvasClipboard() {
  canvasClipboard = null;
}

// Attach the gizmo/bounding box to the mesh for a just-created block, once its
// mesh exists. Blockly fires the create event synchronously but the
// corresponding mesh is built asynchronously (see applyLiveRotationWhenReady
// in ui/addmenu.js for the same pattern), so poll a few frames for it.
export function selectMeshForBlock(newBlock) {
  if (!gizmoManager) return;
  let attempts = 0;
  const tryAttach = () => {
    if (!newBlock || newBlock.disposed) return;
    const key = getBlockKeyFromBlock(newBlock);
    let mesh = (key ? getMeshFromBlockKey(key) : null) || getMeshFromBlock(newBlock);
    if (mesh) {
      if (mesh.parent) mesh = getRootMesh(mesh.parent) ?? mesh;
      gizmoManager.attachToMesh(mesh);
      enableBoundingBox(mesh);
      return;
    }
    attempts += 1;
    if (attempts < 20) requestAnimationFrame(tryAttach);
  };
  requestAnimationFrame(tryAttach);
}

// Reframe the free/fly camera directly on the mesh. Only valid when no
// follow camera is active — focusOnMesh() below routes to
// movePlayerToFaceMesh() instead whenever one is.
function frameFreeCameraOnMesh(mesh) {
  applyMeshSelection(mesh);

  mesh.computeWorldMatrix(true);
  const { min, max } = mesh.getHierarchyBoundingVectors(true);
  const newTarget = flock.BABYLON.Vector3.Center(min, max);

  const camera = flock.scene.activeCamera;
  const currentDistance = camera.radius || 10;
  const currentYPosition = camera.position.y;

  camera.position = new flock.BABYLON.Vector3(
    newTarget.x,
    currentYPosition,
    newTarget.z - currentDistance
  );
  camera.setTarget(newTarget);
}

// Move the followed player to face the mesh, keeping the camera attached to
// the player throughout — unlike orbit view, which detaches the camera onto
// its own free-floating ArcRotateCamera.
function movePlayerToFaceMesh(mesh, camera) {
  applyMeshSelection(mesh);

  const BABYLON = flock.BABYLON;
  const player = camera.metadata.following;

  mesh.computeWorldMatrix(true);
  const { min, max } = mesh.getHierarchyBoundingVectors(true);
  const target = BABYLON.Vector3.Center(min, max);

  const size = max.subtract(min);
  const extent = Math.max(size.x, size.y, size.z);

  const playerY = player.position.y;
  const playerDistance = Math.max(extent * 2, 4);

  // Try a few candidate directions around the mesh.
  const candidateAngles = [
    -Math.PI / 2,
    0,
    Math.PI / 2,
    Math.PI,
    -Math.PI / 4,
    Math.PI / 4,
    (3 * Math.PI) / 4,
    (-3 * Math.PI) / 4,
  ];

  let chosenPlayerPos = null;
  let chosenYaw = null;

  const scene = flock.scene;
  const ignoreSet = new Set([mesh, player]);
  mesh.getChildMeshes?.(false).forEach((m) => ignoreSet.add(m));
  player.getChildMeshes?.(false).forEach((m) => ignoreSet.add(m));

  function isBlockingMesh(hitMesh) {
    if (!hitMesh) return false;
    if (ignoreSet.has(hitMesh)) return false;
    if (hitMesh.name === 'ground') return false;
    if (!hitMesh.isEnabled?.()) return false;
    if (!hitMesh.isVisible) return false;
    return hitMesh.isPickable !== false;
  }

  function getYawToTarget(fromPos, toPos) {
    const dir = toPos.subtract(fromPos);
    return Math.atan2(dir.x, dir.z);
  }

  function hasClearView(playerPos, yaw) {
    // Camera behind player, looking towards player/mesh.
    const testRadius = Math.max(extent / 2, 5);
    const testBeta = Math.PI / 3;

    // For ArcRotateCamera around player:
    // x offset = radius * cos(alpha) * sin(beta)
    // z offset = radius * sin(alpha) * sin(beta)
    // To put camera behind player relative to yaw:
    const alpha = -yaw - Math.PI / 2;

    const camPos = new BABYLON.Vector3(
      playerPos.x + testRadius * Math.cos(alpha) * Math.sin(testBeta),
      playerPos.y + testRadius * Math.cos(testBeta),
      playerPos.z + testRadius * Math.sin(alpha) * Math.sin(testBeta)
    );

    const direction = target.subtract(camPos);
    const length = direction.length();
    if (length < 0.001) return true;

    const ray = new BABYLON.Ray(camPos, direction.normalize(), length);
    const hit = scene.pickWithRay(ray, (candidate) => isBlockingMesh(candidate));
    return !hit?.hit;
  }

  for (const angle of candidateAngles) {
    const playerPos = new BABYLON.Vector3(
      target.x - Math.cos(angle) * playerDistance,
      playerY,
      target.z - Math.sin(angle) * playerDistance
    );

    const yaw = getYawToTarget(playerPos, target);

    if (hasClearView(playerPos, yaw)) {
      chosenPlayerPos = playerPos;
      chosenYaw = yaw;
      break;
    }

    if (!chosenPlayerPos) {
      chosenPlayerPos = playerPos;
      chosenYaw = yaw;
    }
  }

  if (!chosenPlayerPos) return;

  const PLAYER_FORWARD_OFFSET = Math.PI;
  const playerRotation = BABYLON.Quaternion.FromEulerAngles(
    0,
    chosenYaw + PLAYER_FORWARD_OFFSET,
    0
  );

  player.position.copyFrom(chosenPlayerPos);
  player.rotationQuaternion = playerRotation;

  if (isBodyAlive(player.physics)) {
    player.physics.setTargetTransform(chosenPlayerPos, playerRotation);
  }

  // Keep camera following player, but place it behind the player.
  if ('lockedTarget' in camera) {
    camera.lockedTarget = player;
  }

  camera.beta = Math.PI / 2;
  camera.radius = Math.max(extent / 2, 5);

  // Behind player relative to the direction the player is facing toward the mesh.
  camera.alpha = -chosenYaw - Math.PI / 2;
}

// Focus on a mesh: when a follow camera is active, moves the followed player
// to face it (camera stays attached); otherwise reframes the free camera on
// it directly. Resolves the mesh from `block` when given (context menu),
// else from the current gizmo selection (keyboard shortcut).
export function focusOnMesh(block) {
  let mesh;
  if (block) {
    mesh = getMeshFromBlock(block);
    if (mesh?.name === 'ground') mesh = null;
  } else {
    mesh = gizmoManager.attachedMesh;
    if (mesh?.name === 'ground') mesh = null;
    if (!mesh && window.currentBlock) {
      mesh = getMeshFromBlock(window.currentBlock);
      if (mesh?.name === 'ground') mesh = null;
    }
  }
  if (!mesh) return;

  // Orbit view owns the camera while active; drop out of it first so the
  // following/free-camera check below runs against the camera orbit was
  // covering for, instead of mutating the orbit camera directly (which would
  // desync window.orbitMesh and its disposal observer from what's on screen).
  let camera = flock.scene.activeCamera;
  if (camera?.metadata?.orbitView) {
    disconnectOrbitView();
    camera = flock.scene.activeCamera;
    if (camera?.metadata?.orbitView) return; // no valid camera to restore
  }

  if (camera?.metadata?.following) {
    movePlayerToFaceMesh(mesh, camera);
    return;
  }

  frameFreeCameraOnMesh(mesh);
}

function applyMeshSelection(pickedMesh, pickedPoint) {
  if (pickedMesh && pickedMesh.name !== 'ground') {
    if (pickedMesh.parent) {
      pickedMesh = getRootMesh(pickedMesh.parent);
      pickedMesh.visibility = SELECTED_HIDDEN_VISIBILITY;
    }
    const block = meshMap[pickedMesh?.metadata?.blockKey];
    highlightBlockById(Blockly.getMainWorkspace(), block);
    gizmoManager.attachToMesh(pickedMesh);
    enableBoundingBox(pickedMesh);
    return;
  }

  if (pickedMesh && pickedMesh.name === 'ground') {
    showStatus(positionStatus(pickedPoint), { duration: 10, owner: 'position-readout' });
  }
  if (gizmoManager.attachedMesh) {
    resetChildMeshesOfAttachedMesh();
    gizmoManager.attachToMesh(null);
  }
}

export function viewMeshWithCamera(block) {
  let mesh;
  if (block) {
    mesh = getMeshFromBlock(block);
    if (mesh?.name === 'ground') mesh = null;
  } else {
    mesh = gizmoManager.attachedMesh;
    if (mesh?.name === 'ground') mesh = null;
    if (!mesh && window.currentBlock) {
      mesh = getMeshFromBlock(window.currentBlock);
      if (mesh?.name === 'ground') mesh = null;
    }
  }

  const camera = flock.scene.activeCamera;
  if (camera?.metadata?.orbitView) {
    // Toggle off on the orbited mesh; switch target on a different one.
    if (!block || mesh === window.orbitMesh) {
      disconnectOrbitView();
      return;
    }
    disconnectOrbitView(); // switch target — disconnect first, then fall through
    // If disconnect failed (orbit camera still active), don't attach a new one on top
    if (flock.scene.activeCamera?.metadata?.orbitView) {
      return;
    }
  }
  if (mesh) attachOrbitView(mesh);
}

// Attach an ArcRotateCamera that orbits the given mesh, or the world origin
// when there's no mesh (free-camera mode only).
function attachOrbitView(mesh) {
  const BABYLON = flock.BABYLON;
  const scene = flock.scene;
  // Orbit owns the camera, so drop out of fly mode before capturing the
  // camera to orbit from — otherwise it would orbit from the fly camera.
  if (cameraMode === 'fly') toggleFlyMode();
  const freeCamera = scene.activeCamera;
  if (!freeCamera) return;

  let selectedMesh = null;
  let target = BABYLON.Vector3.Zero();
  let radius = 8;
  if (mesh) {
    selectedMesh = mesh.parent ? getRootMesh(mesh.parent) : mesh;

    mesh.computeWorldMatrix(true);
    const { min, max } = mesh.getHierarchyBoundingVectors(true);
    target = BABYLON.Vector3.Center(min, max);
    const size = max.subtract(min);
    const extent = Math.max(size.x, size.y, size.z);
    radius = Math.max(extent * 3, 8);
  }

  const orbitCamera = new BABYLON.ArcRotateCamera(
    'orbitViewCamera',
    -Math.PI / 2, // alpha: front framing
    Math.PI / 2.5, // beta: slightly above
    radius,
    target,
    scene
  );
  flock._configureOrbitCamera(orbitCamera);
  if (!mesh && !frameSceneObjects(orbitCamera)) frameWholeGround(orbitCamera);
  // Rotation comes from CameraControls via the InputManager, so drop Babylon's
  // keyboard input to keep physical arrows on a single path.
  orbitCamera.inputs.removeByType('ArcRotateCameraKeyboardMoveInput');
  // Tag so orbit is recognised. Pointer attach stays off in orbit-only mode.
  orbitCamera.metadata = {
    orbitView: true,
    prevPointerAttach: gizmoManager.usePointerToAttachGizmos,
  };
  gizmoManager.usePointerToAttachGizmos = false;

  orbitSavedCamera = freeCamera;
  freeCamera.detachControl();
  scene.activeCamera = orbitCamera;
  // Orbit-view keys (WASD) are read straight off the physical keyboard
  // by CameraControls, same as fly mode — the project shouldn't see them too.
  flock.inputManager?.setInputOwner('editor');
  const canvas = scene.getEngine().getRenderingCanvas();
  if (canvas) {
    orbitCamera.attachControl(canvas, false);
    canvas.focus();
  }

  window.orbitViewActive = true;
  bindOrbitMesh(selectedMesh, mesh ? (window.currentBlock ?? null) : null);
  setGizmoButtonActive(document.getElementById('eyeButton'), true);
  watchEyeGizmoRetarget();
}

function bindOrbitMesh(selectedMesh, block) {
  // Only disposing the orbited mesh exits orbit on its own.
  if (orbitDisposeObserver && orbitDisposeMesh) {
    orbitDisposeMesh.onDisposeObservable.remove(orbitDisposeObserver);
    orbitDisposeObserver = null;
    orbitDisposeMesh = null;
  }
  orbitDisposeMesh = selectedMesh;
  if (selectedMesh?.onDisposeObservable) {
    orbitDisposeObserver = selectedMesh.onDisposeObservable.add(() => {
      disconnectOrbitView();
    });
  }
  window.orbitBlock = block;
  window.orbitMesh = selectedMesh;
  showOrbitFrontArrow(selectedMesh);
  // Orbiting never selects: tools started while orbiting begin with nothing picked.
  if (selectedMesh) {
    if (gizmoManager.attachedMesh === selectedMesh) gizmoManager.attachToMesh(null);
    enableBoundingBox(selectedMesh);
  }
}

function showOrbitFrontArrow(mesh) {
  hideOrbitFrontArrow();
  if (!mesh || isMarker(mesh)) return;
  const BABYLON = flock.BABYLON;
  const scene = flock.scene;
  const arrow = new BABYLON.Mesh('orbitFrontArrow', scene);
  markerArrowVertexData().applyToMesh(arrow);
  arrow.hasVertexAlpha = true;
  const material = new BABYLON.StandardMaterial('orbitFrontArrowMaterial', scene);
  material.disableLighting = true;
  material.emissiveColor = BABYLON.Color3.White();
  material.fogEnabled = false;
  arrow.material = material;
  hideFromInspector(arrow);
  arrow.isPickable = false;
  arrow.checkCollisions = false;
  arrow.isVisible = false;

  const forward = new BABYLON.Vector3(0, 0, -1);
  const observer = scene.onBeforeRenderObservable.add(() => {
    if (mesh.isDisposed() || !isOrbitViewActive()) {
      arrow.isVisible = false;
      return;
    }
    const world = mesh.computeWorldMatrix(true);
    const front = BABYLON.Vector3.TransformNormal(forward, world);
    front.y = 0;
    if (front.lengthSquared() < 1e-8) {
      arrow.isVisible = false;
      return;
    }
    front.normalize();
    const box = mesh.getBoundingInfo().boundingBox;
    const { extendSize } = box;
    const halfAxes = [
      new BABYLON.Vector3(extendSize.x, 0, 0),
      new BABYLON.Vector3(0, extendSize.y, 0),
      new BABYLON.Vector3(0, 0, extendSize.z),
    ].map((v) => BABYLON.Vector3.TransformNormal(v, world));
    const reach = halfAxes.reduce((sum, v) => sum + Math.abs(BABYLON.Vector3.Dot(v, front)), 0);
    const centre = box.centerWorld;
    arrow.position.set(
      centre.x + front.x * reach,
      box.minimumWorld.y,
      centre.z + front.z * reach
    );
    arrow.rotation.y = Math.atan2(-front.x, -front.z);
    arrow.isVisible = true;
  });
  orbitFrontArrow = { arrow, observer, scene };
}

function hideOrbitFrontArrow() {
  if (!orbitFrontArrow) return;
  const { arrow, observer, scene } = orbitFrontArrow;
  orbitFrontArrow = null;
  scene.onBeforeRenderObservable.remove(observer);
  arrow.material?.dispose();
  arrow.dispose();
}

// Play rebuilds the scene; turn the orbit or fly view back on with the same framing.
// The project's own camera still wins: one already active skips the resume, a later one ends it.
export function resumeEditorCamera(pose) {
  if (!pose || !gizmoManager || !flock.scene) return;
  if (flock.scene.activeCamera !== flock.defaultCamera) return;
  if (!pose.orbit) {
    if (cameraMode !== 'fly') toggleFlyMode({ hint: false });
    resumedEditorCamera = flock.scene.activeCamera;
    return;
  }
  watchClickAwayFromCanvas();
  attachOrbitView(null);
  const orbitCamera = flock.scene.activeCamera;
  if (!orbitCamera?.metadata?.orbitView) return;
  resumedEditorCamera = orbitCamera;
  orbitCamera.setTarget(pose.orbit.target.clone());
  orbitCamera.alpha = pose.orbit.alpha;
  orbitCamera.beta = pose.orbit.beta;
  orbitCamera.radius = pose.orbit.radius;
  orbitCamera.targetScreenOffset.copyFrom(pose.orbit.targetScreenOffset);

  const { blockKey } = pose.orbit;
  if (!blockKey) return;
  const bind = (mesh) => {
    if (!mesh || mesh.isDisposed?.() || flock.scene?.activeCamera !== orbitCamera) return;
    const root = mesh.parent ? getRootMesh(mesh.parent) : mesh;
    bindOrbitMesh(root, meshMap[blockKey] ?? null);
  };
  const mesh = getMeshFromBlockKey(blockKey);
  if (mesh) bind(mesh);
  else flock.whenModelReady(blockKey, bind);
}

function frameSceneObjects(orbitCamera) {
  const BABYLON = flock.BABYLON;
  orbitCamera.beta = Math.PI / 3;
  const view = orbitCamera.getViewMatrix(true);
  const startRadius = orbitCamera.radius;
  const depthSign = flock.scene.useRightHandedSystem ? -1 : 1;
  const corners = [];
  for (const mesh of flock.scene.meshes) {
    if (!mesh.metadata?.blockKey || mesh.parent?.metadata?.blockKey) continue;
    if (mesh === flock.ground || mesh.name === 'ground' || mesh.name === 'sky') continue;
    if (mesh === flock._constraintBox) continue;
    if (isCameraFrame(mesh) || isMarker(mesh) || !mesh.isEnabled()) continue;
    mesh.computeWorldMatrix(true);
    const { min, max } = mesh.getHierarchyBoundingVectors(true);
    if (!Number.isFinite(min.x) || !Number.isFinite(max.x)) continue;
    for (const x of [min.x, max.x]) {
      for (const y of [min.y, max.y]) {
        for (const z of [min.z, max.z]) {
          const v = BABYLON.Vector3.TransformCoordinates(new BABYLON.Vector3(x, y, z), view);
          corners.push({ x: v.x, y: v.y, depth: depthSign * v.z - startRadius });
        }
      }
    }
  }
  if (!corners.length) return false;

  const margin = 1.1;
  const slopeY = Math.tan(orbitCamera.fov / 2) / margin;
  const slopeX = slopeY * (flock.scene.getEngine().getAspectRatio(orbitCamera) || 1);
  // Range of view-space offsets that keeps every corner inside the frame at
  // this radius, or null when none does.
  const offsetRange = (radius, axis, slope) => {
    let lo = -Infinity;
    let hi = Infinity;
    for (const corner of corners) {
      const reach = (corner.depth + radius) * slope;
      lo = Math.max(lo, -reach - corner[axis]);
      hi = Math.min(hi, reach - corner[axis]);
    }
    return lo <= hi ? (lo + hi) / 2 : null;
  };
  const fits = (radius) => offsetRange(radius, 'x', slopeX) !== null && offsetRange(radius, 'y', slopeY) !== null;

  let near = Math.max(0, ...corners.map((corner) => -corner.depth)) + orbitCamera.minZ;
  let far = Math.max(near * 2, 1);
  while (!fits(far)) far *= 2;
  for (let i = 0; i < 40; i++) {
    const mid = (near + far) / 2;
    if (fits(mid)) far = mid;
    else near = mid;
  }
  orbitCamera.radius = far;
  orbitCamera.targetScreenOffset.set(offsetRange(far, 'x', slopeX), offsetRange(far, 'y', slopeY));
  return true;
}

function frameWholeGround(orbitCamera) {
  const ground = flock.ground;
  const groundRadius =
    ground && !ground.isDisposed?.() ? ground.getBoundingInfo().boundingSphere.radiusWorld : 71;
  const engine = flock.scene.getEngine();
  const aspect = engine.getAspectRatio(orbitCamera) || 1;
  const halfFov = orbitCamera.fov / 2;
  const halfFovX = Math.atan(Math.tan(halfFov) * aspect);
  orbitCamera.beta = Math.PI / 3;
  orbitCamera.radius = (0.5 * groundRadius) / Math.sin(Math.min(halfFov, halfFovX));
}

// Restore the stashed free camera, disposing the orbit camera. Does not
// attach control to the restored camera (caller decides).
function restoreFreeCameraFromOrbit() {
  const scene = flock.scene;
  const orbitCamera = scene.activeCamera;
  if (!orbitCamera?.metadata?.orbitView) return;

  const freeCamera = orbitSavedCamera;
  // Without a valid camera to fall back to, disposing the orbit camera would
  // leave scene.activeCamera pointing at a disposed camera. Stay put instead.
  if (!freeCamera || freeCamera.isDisposed()) return false;

  if (orbitViewObserver) {
    try {
      gizmoManager.onAttachedToMeshObservable.remove(orbitViewObserver);
    } catch {
      // Already gone.
    }
    orbitViewObserver = null;
  }
  if (orbitDisposeObserver && orbitDisposeMesh) {
    try {
      orbitDisposeMesh.onDisposeObservable.remove(orbitDisposeObserver);
    } catch {
      // Already disposed.
    }
    orbitDisposeObserver = null;
    orbitDisposeMesh = null;
  }

  // Restore pointer-to-attach to whatever it was before orbit-view.
  gizmoManager.usePointerToAttachGizmos = orbitCamera.metadata.prevPointerAttach ?? true;

  orbitSavedCamera = null;
  orbitCamera.detachControl();
  scene.activeCamera = freeCamera;
  orbitCamera.dispose();
  return true;
}

// The orbit or fly view on screen, so Play can carry it into the rebuilt scene.
export function editorCameraPose() {
  const camera = flock.scene?.activeCamera;
  const orbiting = !!camera?.metadata?.orbitView;
  if (!camera || (!orbiting && cameraMode !== 'fly')) return null;
  // From the view matrix, not position/target: the framing's targetScreenOffset shifts the eye.
  const position = camera.getWorldMatrix().getTranslation();
  const forward = flock.BABYLON.Vector3.Forward(flock.scene.useRightHandedSystem);
  const pose = { position, target: position.add(camera.getDirection(forward)) };
  if (!orbiting) return pose;
  pose.orbit = {
    blockKey: window.orbitMesh?.metadata?.blockKey ?? null,
    target: camera.target.clone(),
    alpha: camera.alpha,
    beta: camera.beta,
    radius: camera.radius,
    targetScreenOffset: camera.targetScreenOffset.clone(),
  };
  return pose;
}

// Standard orbit-view exit: return to the free camera.
function disconnectOrbitView() {
  const prevMesh = window.orbitMesh;
  resumedEditorCamera = null;
  // Scene gone (disposal path): wipe all orbit globals so stale state never
  // persists across a scene reset, even though no camera restore is possible.
  if (!flock.scene?.activeCamera?.metadata?.orbitView) {
    flock.inputManager?.setInputOwner('project');
    window.orbitViewActive = false;
    window.orbitBlock = null;
    window.orbitMesh = null;
    hideOrbitFrontArrow();
    clearOrbitRetargetObserver();
    if (orbitDisposeObserver && orbitDisposeMesh) {
      try {
        orbitDisposeMesh.onDisposeObservable.remove(orbitDisposeObserver);
      } catch {
        // Already disposed.
      }
      orbitDisposeObserver = null;
      orbitDisposeMesh = null;
    }
    setGizmoButtonActive(document.getElementById('eyeButton'), false);
    return;
  }
  // Orbit camera is active — attempt a real restore. If orbitSavedCamera is
  // missing or disposed restoreFreeCameraFromOrbit returns false; in that case
  // leave all state intact so the caller can see the system is still "stuck"
  // in orbit rather than silently desynchronising flags from camera state.
  if (!restoreFreeCameraFromOrbit()) return;
  flock.inputManager?.setInputOwner('project');
  window.orbitViewActive = false;
  window.orbitBlock = null;
  window.orbitMesh = null;
  hideOrbitFrontArrow();
  clearOrbitRetargetObserver();
  setGizmoButtonActive(document.getElementById('eyeButton'), false);
  // The orbit target's box was only lit for orbiting; keep it if a tool has it.
  if (prevMesh && prevMesh !== gizmoManager.attachedMesh && !prevMesh.isDisposed?.()) {
    hideBoundingBox(prevMesh);
  }
  const canvas = flock.scene.getEngine().getRenderingCanvas();
  if (canvas) {
    flock.scene.activeCamera?.attachControl(canvas, false);
    // canvas.focus() is intentionally omitted here — callers that need to
    // hand focus back to the canvas (e.g. eye toggle-off) do so explicitly,
    // so that focusin doesn't fire while no gizmo button is active and
    // accidentally close the gizmo overlay.
  }
}

function isCameraFrame(mesh) {
  return mesh?.metadata?.shape === 'camera';
}

// A marker stands for its centre point, so scaling it must not move that point.
function isMarker(mesh) {
  return mesh?.metadata?.shape === 'marker';
}

function isTargetCameraFrame(mesh) {
  return isCameraFrame(mesh) && mesh.metadata.cameraType !== 'fly';
}

// A follow/orbit camera whose target doesn't exist has nothing to measure a
// move from, so it can't be moved.
function isUntargetedCameraFrame(mesh) {
  return isTargetCameraFrame(mesh) && !mesh.metadata.cameraTarget;
}

function applyPositionHandles(mesh) {
  const pg = gizmoManager?.gizmos?.positionGizmo;
  if (!pg) return;
  const enabled = !isUntargetedCameraFrame(mesh);
  const handles = [pg.xGizmo, pg.yGizmo, pg.zGizmo];
  for (const g of handles) {
    if (!g) continue;
    g.isEnabled = enabled;
    if (enabled) g.attachedMesh = gizmoManager.attachedMesh;
  }
}

function isCameraPreviewActive() {
  return !!previewFrame;
}

function enterCameraPreview(frame) {
  const camera = frame?.metadata?.camera;
  if (!camera || camera.isDisposed()) return false;
  if (isOrbitViewActive()) disconnectOrbitView();
  if (cameraMode === 'fly') toggleFlyMode();
  if (previewFrame) exitCameraPreview();

  const scene = flock.scene;
  const current = scene.activeCamera;
  previewFrame = frame;
  previewSavedCamera = current;
  if (current !== camera) {
    current?.detachControl();
    scene.activeCamera = camera;
  }
  flock.inputManager?.setInputOwner('editor');
  const canvas = scene.getEngine().getRenderingCanvas();
  if (canvas) {
    camera.attachControl(canvas, false);
    canvas.focus();
  }
  showStatus(translate('camera_preview_info'), { owner: 'camera-preview', hint: true });
  return true;
}

function exitCameraPreview(returnTo = null) {
  if (!previewFrame) return false;
  const scene = flock.scene;
  const previewCamera = previewFrame.metadata?.camera;
  const saved = previewSavedCamera;
  previewFrame = null;
  previewSavedCamera = null;
  flock.inputManager?.setInputOwner('project');
  clearStatus('camera-preview');
  if (!scene || scene.isDisposed) return true;

  const back = [returnTo, saved, flock.mainCamera, flock.defaultCamera].find(
    (camera) => camera && !camera.isDisposed()
  );
  if (back && scene.activeCamera !== back) {
    (scene.activeCamera ?? previewCamera)?.detachControl();
    scene.activeCamera = back;
    const canvas = scene.getEngine().getRenderingCanvas();
    if (canvas) back.attachControl(canvas, false);
  }
  return true;
}

// The camera frame the camera gizmo and block buttons act on: the selected
// mesh, or the mesh of the selected camera block.
function selectedCameraFrame() {
  const attached = gizmoManager?.attachedMesh;
  if (isCameraFrame(attached)) return attached;
  const block = window.currentBlock;
  if (block && !block.disposed) {
    const mesh = getMeshFromBlock(block);
    if (isCameraFrame(mesh)) return mesh;
  }
  return null;
}

// Look through the camera, or when it is already showing, go back to the
// player's camera (or the built-in fly camera if there isn't one).
function toggleCameraView(frame) {
  const camera = frame?.metadata?.camera;
  if (!camera || camera.isDisposed()) return;
  if (flock.scene.activeCamera !== camera) {
    enterCameraPreview(frame);
    return;
  }
  const back = [flock.mainCamera, flock.defaultCamera].find(
    (candidate) => candidate && candidate !== camera && !candidate.isDisposed()
  );
  if (exitCameraPreview(back)) return;
  if (back) flock._activateCamera(back);
}

export function viewCameraForBlock(block) {
  const frame = getMeshFromBlock(block);
  if (isCameraFrame(frame) && flock.scene.activeCamera !== frame.metadata.camera) {
    enterCameraPreview(frame);
  }
}

// Copy the view on screen into the camera block, including while looking
// through this camera. A fly camera takes its position and rotation; a
// follow/orbit camera asks for the object to look at, then takes its distance
// and angles from the view to that object.
export function captureViewToCameraBlock(block) {
  const frame = getMeshFromBlock(block);
  if (!isCameraFrame(frame) || block.disposed) return;
  const view = flock.scene.activeCamera;
  if (!view || view.isDisposed()) return;
  view.computeWorldMatrix(true);
  const eye = view.globalPosition.clone();

  if (block.type === 'create_fly_camera') {
    const rotation = view.absoluteRotation.clone();
    inEventGroup(() => {
      frame.setAbsolutePosition(eye);
      frame.rotationQuaternion = rotation;
      frame.computeWorldMatrix(true);
      writePositionToBlock(block, flock.getBlockPositionFromMesh(frame));
      updateRotationBlock(frame);
    });
    return;
  }

  if (block.getFieldValue('TARGET') === '__origin__') {
    inEventGroup(() => writeCameraOffsetToBlock(block, frame, eye));
    return;
  }

  pickMeshFromScene(
    (pickedMesh) => {
      let target = pickedMesh;
      if (target?.parent) target = getRootMesh(target.parent);
      const targetBlock = meshMap[target?.metadata?.blockKey];
      const targetVar = getOwnVar(targetBlock);
      const offset = flock.cameraOffsetFromTarget(target, eye, {
        fromFront: block.type === 'create_follow_camera',
      });
      if (!targetVar || !offset || isCameraFrame(target) || block.disposed) return;
      inEventGroup(() => {
        block.setFieldValue(targetVar, 'TARGET');
        setNumberInputs(block, {
          DISTANCE: offset.distance,
          UP: offset.up,
          AROUND: offset.around,
        });
      });
    },
    false,
    translate('select_camera_target_prompt')
  );
}

function inEventGroup(fn) {
  Blockly.Events.setGroup(Blockly.utils.idGenerator.genUid());
  try {
    return fn();
  } finally {
    Blockly.Events.setGroup(false);
  }
}

function writeCameraOffsetToBlock(block, frame, eye) {
  const offset = flock.cameraOffsetFromTarget(frame.name, eye);
  if (offset) {
    setNumberInputs(block, { DISTANCE: offset.distance, UP: offset.up, AROUND: offset.around });
  }
}


const editorCameraOverride = {
  active: () => cameraMode === 'fly' || isOrbitViewActive() || isCameraPreviewActive(),
  setReturnCamera(camera) {
    if (isCameraPreviewActive()) previewSavedCamera = camera;
    else if (isOrbitViewActive()) orbitSavedCamera = camera;
    else if (cameraMode === 'fly') flock.savedCamera = camera;
  },
  yieldToProject() {
    const camera = resumedEditorCamera;
    resumedEditorCamera = null;
    if (!camera || flock.scene?.activeCamera !== camera) return;
    if (camera.metadata?.orbitView) disconnectOrbitView();
    else if (cameraMode === 'fly') toggleFlyMode();
  },
  isPreviewing: (frame) => !!frame && previewFrame === frame,
  // A rebuild keeps the preview open, showing the return camera until the
  // new camera is ready.
  cameraDisposed(camera, { rebuilding = false } = {}) {
    if (previewFrame?.metadata?.camera === camera) {
      if (rebuilding) showCameraInEditor(previewReturnCamera());
      else exitCameraPreview();
    }
    if (previewSavedCamera === camera) previewSavedCamera = null;
    if (orbitSavedCamera === camera) orbitSavedCamera = flock.mainCamera ?? flock.defaultCamera;
  },
  previewRebuilt(frame, camera) {
    if (previewFrame === frame) showCameraInEditor(camera);
  },
};

function previewReturnCamera() {
  return [previewSavedCamera, flock.mainCamera, flock.defaultCamera].find(
    (camera) => camera && !camera.isDisposed()
  );
}

function showCameraInEditor(camera) {
  const scene = flock.scene;
  if (!scene || !camera || camera.isDisposed() || scene.activeCamera === camera) return;
  scene.activeCamera?.detachControl();
  scene.activeCamera = camera;
  const canvas = scene.getEngine().getRenderingCanvas();
  if (canvas) camera.attachControl(canvas, false);
}

// Clean up gizmo state if aborted
export function exitGizmoState(options = {}) {
  const { preserveOrbit = false } = options ?? {};
  if (!preserveOrbit) {
    disconnectOrbitView();
  }
  duplicateModeActive = false;
  clearStatus('duplicate-place');
  if (duplicateRafId !== null) {
    cancelAnimationFrame(duplicateRafId);
    duplicateRafId = null;
  }

  cleanupScenePick(); // Stop picking

  // Properly clean up if duplicating
  if (activeDuplicatePickTimer !== null) {
    clearTimeout(activeDuplicatePickTimer);
    activeDuplicatePickTimer = null;
  }
  if (activeDuplicatePickHandler) {
    window.removeEventListener('click', activeDuplicatePickHandler);
    activeDuplicatePickHandler = null;
  }
  activeDuplicateCentreHandle?.dispose();
  activeDuplicateCentreHandle = null;

  // Stop the axis keyboard
  stopAxisKeyboard?.();
  stopAxisKeyboard = null;
  clearStatus('axis');
  clearStatus('camera');
  if (!preserveOrbit) clearStatus('eye-gizmo');
  clearStatus('color-picker');
  // The readout belongs to the tool that took it; the next tool doesn't move it.
  clearStatus('position-readout');
  clearStatus('gizmo-controls-hint');

  // Run all queued cleanup functions
  runCleanups();
  hideColourTarget();

  // Orbit stays lit alongside a compatible tool.
  document
    .querySelectorAll('.gizmo-button')
    .forEach((btn) => {
      if (preserveOrbit && btn.id === 'eyeButton') return;
      setGizmoButtonActive(btn, false);
    });
  if (preserveOrbit) setGizmoButtonActive(document.getElementById('eyeButton'), true);
  // The fly camera is a mode, not a tool: it stays on alongside whichever tool
  // is picked next, so its button keeps reporting that.
  setGizmoButtonActive(document.getElementById('cameraButton'), cameraMode === 'fly');
  disableGizmos();
  document.body.style.cursor = 'default';
}

// Start the keyboard handler for moving a mesh
// Keys and buttons for a selected point (moved along an axis) or face
// (stepped out or in, so it has no axis).
function startFreeformKeyboard(editor, kind) {
  cleanupScenePick();
  stopAxisKeyboard?.();
  stopAxisKeyboard = null;
  const positionGizmo = gizmoManager.gizmos?.positionGizmo;
  const point = kind === 'point';
  stopAxisKeyboard = createAdaptiveInput({
    onMove: point
      ? (dx, dy, dz) => editor.nudgePoint(dx, dy, dz)
      : (dx, dy, dz) => editor.extrudeSelected(Math.sign(dx + dy + dz) * FREEFORM_STEP),
    onConfirm: () => {
      exitTransformState();
      document.getElementById('positionButton')?.focus();
    },
    onCancel: () => editor.select(null),
    stepNormal: FREEFORM_STEP,
    stepFast: point ? FREEFORM_FAST_STEP : FREEFORM_STEP,
    mode: 'arrows',
    stepLabels: ['-', '+'],
    ...(point
      ? {
          onAxisChange: (axis) => highlightGizmoAxis(positionGizmo, axis),
          onHudHide: () => highlightGizmoAxis(positionGizmo, null),
        }
      : { showUniform: true, uniformOnly: true }),
  });
}

function startMoveKeyboardHandler(mesh, savedHudAxis = null, onHudAxisSaved = null) {
  const initialKeyboardAxis = stopAxisKeyboard?.getAxis?.() ?? null;
  document.body.style.cursor = 'default';
  cleanupScenePick();
  stopAxisKeyboard?.();
  stopAxisKeyboard = null;

  const onMove = (dx, dy, dz) => {
    const startPosition = mesh.getAbsolutePosition().clone();
    const groundFollow = followGround(mesh);
    mesh.position.x += dx;
    mesh.position.y += dy;
    mesh.position.z += dz;
    mesh.computeWorldMatrix(true);
    groundFollow?.();
    const block = meshMap[mesh?.metadata?.blockKey];

    if (isTargetCameraFrame(mesh)) {
      const camera = mesh.metadata.camera;
      flock._releaseFollowCameraLimits(camera);
      camera?.setPosition(mesh.getAbsolutePosition().clone());
      flock._settleFollowCameraLimits(camera);
      if (block && !block.disposed) {
        inEventGroup(() => writeCameraOffsetToBlock(block, mesh, mesh.getAbsolutePosition()));
      }
      return;
    }

    // One event group per nudge so the moved mesh's block and any parented
    // children's blocks revert together as a single undo.
    const groupId = Blockly.utils.idGenerator.genUid();
    Blockly.Events.setGroup(groupId);
    try {
      commitMoveToBlocks(mesh, startPosition);
    } finally {
      Blockly.Events.setGroup(false);
    }
  };
  const onConfirm = () => {
    exitTransformState();
    document.getElementById('positionButton')?.focus();
  };
  const onCancel = () => {
    exitTransformState();
    // Deselect so you get [select mesh] for next tool
    gizmoManager.attachToMesh(null);
    document.getElementById('positionButton')?.focus();
  };

  stopAxisKeyboard = createAdaptiveInput({
    onMove,
    onConfirm,
    onCancel,
    stepNormal: DEFAULT_CURSOR,
    stepFast: FAST_CURSOR,
    mode: 'arrows',
    stepLabels: ['-', '+'],
    onAxisChange: (axis) => {
      onHudAxisSaved?.(axis);
      highlightGizmoAxis(gizmoManager.gizmos?.positionGizmo, axis);
    },
    onHudHide: () => highlightGizmoAxis(gizmoManager.gizmos?.positionGizmo, null),
    initialKeyboardAxis,
    initialHudAxis: savedHudAxis,
  });
}

// Rotate a mesh using the keyboard
// Follow and orbit cameras always face their target, so they can't be rotated.
function applyRotationHandles(mesh) {
  const rg = gizmoManager?.gizmos?.rotationGizmo;
  if (!rg) return;
  const enabled = !isTargetCameraFrame(mesh);
  const yOnly = keepsTransformInParts(mesh);
  for (const [axis, g] of [
    ['x', rg.xGizmo],
    ['y', rg.yGizmo],
    ['z', rg.zGizmo],
  ]) {
    if (!g) continue;
    g.isEnabled = enabled && (!yOnly || axis === 'y');
    if (g.isEnabled) g.attachedMesh = layoutGizmoTarget('rotation');
  }
}

function layoutGizmoTarget(property) {
  const mesh = gizmoManager?.attachedMesh;
  return flock._inLayout?.(mesh) ? linkedEditTarget(mesh, property) : mesh;
}

function startRotateKeyboardHandler(mesh, savedHudAxis = null, onHudAxisSaved = null) {
  const initialKeyboardAxis = stopAxisKeyboard?.getAxis?.() ?? null;
  document.body.style.cursor = 'default';
  cleanupScenePick();
  stopAxisKeyboard?.();
  stopAxisKeyboard = null;
  applyRotationHandles(mesh);
  if (isTargetCameraFrame(mesh)) {
    const block = meshMap[mesh.metadata?.blockKey];
    if (block) highlightBlockById(Blockly.getMainWorkspace(), block);
    showStatus(translate('camera_faces_target_hint'), {
      duration: 10,
      owner: 'gizmo-controls-hint',
      hint: true,
    });
    return;
  }

  // Keyboard rotation works on the source; the ring gizmo still drives it.
  const mirrorSource = mirrorSourceOf(mesh);
  const blockMesh = mirrorSource ?? mesh;
  const rotateBlock = keepsTransformInParts(blockMesh) ? null : findOrCreateRotateBlock(blockMesh);
  if (rotateBlock) {
    highlightBlockById(Blockly.getMainWorkspace(), rotateBlock);
  } else {
    const blockKey = blockMesh?.metadata?.blockKey;
    const creationBlock = blockKey ? meshMap[blockKey] : null;
    if (creationBlock) highlightBlockById(Blockly.getMainWorkspace(), creationBlock);
  }
  if (mirrorSource) return;
  markCombineFrames(mesh);

  // Track rotation as Euler degrees (the block's representation), not
  // quaternion increments: a single-axis drag then changes only that axis,
  // and each axis stays a WORLD-axis rotation like the drag arcs, matching
  // exactly what rotate_to applies.
  const readRotation = () => getMeshRotationInDegrees(mesh);
  const working = (() => {
    const e = readRotation();
    return { x: e.x, y: e.y, z: e.z };
  })();
  // The mouse gizmo rotates the mesh without touching `working`; re-seed
  // from the mesh on divergence so the next slider touch doesn't jump.
  const syncWorkingToMesh = () => {
    if (!mesh.rotationQuaternion) return;
    const q = flock.BABYLON.Quaternion.RotationYawPitchRoll(
      flock.BABYLON.Tools.ToRadians(working.y),
      flock.BABYLON.Tools.ToRadians(working.x),
      flock.BABYLON.Tools.ToRadians(working.z)
    );
    if (Math.abs(flock.BABYLON.Quaternion.Dot(q, mesh.rotationQuaternion)) < 0.99999) {
      const e = readRotation();
      working.x = e.x;
      working.y = e.y;
      working.z = e.z;
    }
  };
  const onMove = (dx, dy, dz) => {
    syncWorkingToMesh();
    const deltas = keepsTransformInParts(mesh) ? { x: 0, y: dy, z: 0 } : { x: dx, y: dy, z: dz };
    const changedAxes = [];
    for (const axisKey of ['x', 'y', 'z']) {
      if (deltas[axisKey]) {
        working[axisKey] += flock.BABYLON.Tools.ToDegrees(deltas[axisKey]);
        changedAxes.push(axisKey);
      }
    }
    mesh.rotationQuaternion = flock.BABYLON.Quaternion.RotationYawPitchRoll(
      flock.BABYLON.Tools.ToRadians(working.y),
      flock.BABYLON.Tools.ToRadians(working.x),
      flock.BABYLON.Tools.ToRadians(working.z)
    );
    flock._applyCollectionTurn?.(mesh);
    // Groups keep orientation in their members, never on the group node.
    if (mesh?.metadata?.shapeType === 'Group') updateChildBlockRotations(mesh, { snap: false });
    if (isCombine(mesh)) syncCombineParts(mesh);
    if (isBodyAlive(mesh.physics)) {
      mesh.physics.disablePreStep = false;
      mesh.physics.setTargetTransform(mesh.absolutePosition, mesh.rotationQuaternion);
    }
    if (flock._isCollectionTurner?.(mesh)) {
      finishCollectionTurn(mesh);
      return;
    }
    setInitialRotationValues(rotateBlock, working, { axes: changedAxes });
    writeAnchorAfterRotation(mesh, rotateBlock);
  };
  const onConfirm = () => {
    exitTransformState();
    document.getElementById('rotationButton')?.focus();
  };
  const onCancel = () => {
    exitTransformState();
    gizmoManager.attachToMesh(null);
    document.getElementById('rotationButton')?.focus();
  };

  const getValues = () => {
    syncWorkingToMesh();
    return { ...working };
  };
  const stopInput = createAdaptiveInput({
    onMove,
    onConfirm,
    onCancel,
    stepNormal: DEFAULT_ROTATION,
    stepFast: FAST_ROTATION,
    mode: 'slider',
    onlyAxis: keepsTransformInParts(mesh) ? 'y' : null,
    getValues,
    onHudHide: () => highlightGizmoAxis(gizmoManager.gizmos?.rotationGizmo, null),
    onAxisChange: (axis) => {
      onHudAxisSaved?.(axis);
      highlightGizmoAxis(gizmoManager.gizmos?.rotationGizmo, axis);
    },
    initialKeyboardAxis,
    initialHudAxis: savedHudAxis,
  });
  if (mesh?.metadata?.shapeType !== 'Group' || isPrefab(mesh)) {
    stopAxisKeyboard = stopInput;
    return;
  }
  // Snap and settle at session end, not per step: the slider reads the
  // group's running rotation, and per-step rounding would accumulate.
  stopAxisKeyboard = Object.assign(
    () => {
      stopInput();
      updateChildBlockRotations(mesh);
      settleGroupRotation(mesh);
    },
    {
      setAxis: stopInput.setAxis,
      getAxis: stopInput.getAxis,
      toggleHud: stopInput.toggleHud,
    }
  );
}

// Scale a mesh using the keyboard. Defaults to uniform (=) so the first
// arrow press scales all axes; the user can then pick X/Y/Z if needed.
function startScaleKeyboardHandler(mesh, savedHudAxis = null, onHudAxisSaved = null) {
  const isGroup = keepsTransformInParts(mesh);
  const carriedAxis = stopAxisKeyboard?.getAxis?.() ?? null;
  const defaultAxis = isGroup ? 'all' : (savedHudAxis ?? carriedAxis ?? 'all');
  applyScaleAxisHandles(mesh);
  document.body.style.cursor = 'default';
  cleanupScenePick();
  stopAxisKeyboard?.();
  stopAxisKeyboard = null;

  if (isGroupClone(mesh) || isPrefab(mesh) || mesh?.metadata?.mirror) {
    showNotAllowedCursor();
    return;
  }
  markCombineFrames(mesh);

  const creationBlock = meshMap[mesh?.metadata?.blockKey];
  if (creationBlock) {
    if (creationBlock.type === 'create_group') {
      highlightBlockById(Blockly.getMainWorkspace(), creationBlock);
    } else {
      highlightBlockById(
        Blockly.getMainWorkspace(),
        findExistingResizeBlock(mesh) ?? creationBlock
      );
    }
  }
  if (mesh?.metadata?.shapeType === 'Group') {
    healGroupOrigin(mesh);
  }

  const isRadial = RADIAL_BLOCK_TYPES.has(creationBlock?.type);

  const onMove = (dx, dy, dz) => {
    // Round shapes scale their diameter: either horizontal button changes both.
    if (isRadial) {
      const diameterStep = dx || dz;
      dx = diameterStep;
      dz = diameterStep;
    }

    // Scale about the members' true center, never a drifted origin.
    if (mesh?.metadata?.shapeType === 'Group') healGroupOrigin(mesh);

    mesh.computeWorldMatrix(true);
    mesh.refreshBoundingInfo();
    const bottomY = mesh.getBoundingInfo().boundingBox.minimumWorld.y;

    const isUniform = dx !== 0 && dx === dy && dy === dz;
    if (isUniform) {
      const x = Math.max(0.01, mesh.scaling.x);
      const y = Math.max(0.01, mesh.scaling.y);
      const z = Math.max(0.01, mesh.scaling.z);
      const largest = Math.max(x, y, z);
      const smallest = Math.min(x, y, z);
      const factor = Math.max(0.01 / smallest, 1 + dx / largest);
      mesh.scaling.x = x * factor;
      mesh.scaling.y = y * factor;
      mesh.scaling.z = z * factor;
    } else {
      mesh.scaling.x = Math.max(0.01, mesh.scaling.x + dx);
      mesh.scaling.y = Math.max(0.01, mesh.scaling.y + dy);
      mesh.scaling.z = Math.max(0.01, mesh.scaling.z + dz);
    }

    mesh.computeWorldMatrix(true);
    mesh.refreshBoundingInfo();
    if (!isMarker(mesh)) {
      mesh.position.y += bottomY - mesh.getBoundingInfo().boundingBox.minimumWorld.y;
    }

    flock.updatePhysics(mesh);
    mesh.scaling.x = Math.max(0.01, mesh.scaling.x);
    mesh.scaling.y = Math.max(0.01, mesh.scaling.y);
    mesh.scaling.z = Math.max(0.01, mesh.scaling.z);
    updateScaleBlock(mesh);
  };
  const onConfirm = () => {
    exitTransformState();
    document.getElementById('scaleButton')?.focus();
  };
  const onCancel = () => {
    exitTransformState();
    gizmoManager.attachToMesh(null);
    document.getElementById('scaleButton')?.focus();
  };

  stopAxisKeyboard = createAdaptiveInput({
    onMove,
    onConfirm,
    onCancel,
    stepNormal: DEFAULT_SCALE,
    stepFast: FAST_SCALE,
    mode: 'arrows',
    showUniform: true,
    uniformOnly: isGroup,
    stepLabels: ['-', '+'],
    onAxisChange: (axis) => {
      onHudAxisSaved?.(axis);
      highlightGizmoAxis(gizmoManager.gizmos?.scaleGizmo, axis);
    },
    onHudHide: () => highlightGizmoAxis(gizmoManager.gizmos?.scaleGizmo, null),
    initialKeyboardAxis: defaultAxis,
    initialHudAxis: defaultAxis,
  });
}

// A cloned group's members have no blocks to bake a scale into, and groups
// never keep a scale of their own, so its size can't be saved.
function isPrefab(mesh) {
  return Boolean(mesh?.metadata?.isPrefab);
}

let prefabDrive = null;

function drivePrefabBodies(mesh) {
  releasePrefabBodies();
  if (isPrefab(mesh)) prefabDrive = driveBody(mesh);
}

function releasePrefabBodies() {
  prefabDrive?.release();
  prefabDrive = null;
}

function isGroupClone(mesh) {
  return (
    mesh?.metadata?.shapeType === 'Group' && meshMap[mesh.metadata.blockKey]?.type === 'clone_mesh'
  );
}

function isCombine(mesh) {
  return meshMap[mesh?.metadata?.blockKey]?.type === 'combine';
}

function keepsTransformInParts(mesh) {
  return mesh?.metadata?.shapeType === 'Group' || isCombine(mesh);
}

// A mirror's transform drives its source: the mirror is rebuilt from the
// source once the source's blocks are written.
function mirrorSourceOf(mesh) {
  const key = mesh?.metadata?.mirror?.sourceBlockKey;
  const source = key ? getMeshFromBlockKey(key) : null;
  return source && !source.isDisposed() ? source : null;
}

// A linked clone's edits go to the mesh it still follows for that property.
function linkedEditTarget(mesh, property) {
  const owner = mesh && flock._linkedOwner?.(mesh, property);
  return owner && !owner.isDisposed() ? owner : mesh;
}

// Keeps mirrors level with a drag in progress: a dragged mirror moves its
// source, and mirrors of whatever is dragged (but outside it) move too.
function syncMirrorsDuringDrag(mesh) {
  if (!mesh) return;
  const source = mirrorSourceOf(mesh);
  if (source && !source.isDescendantOf(mesh) && !mesh.isDescendantOf(source)) {
    flock.placeReflected(source, mesh, mesh.metadata.mirror);
  }
  const moved = new Set(
    [mesh, ...mesh.getChildMeshes()].map((m) => m.metadata?.blockKey).filter(Boolean)
  );
  for (const mirror of flock.scene.meshes) {
    const key = mirror.metadata?.mirror?.sourceBlockKey;
    if (!key || !moved.has(key) || mirror === mesh || mirror.isDescendantOf(mesh)) continue;
    const mirrorSource = mirrorSourceOf(mirror);
    if (mirrorSource) flock.placeReflected(mirror, mirrorSource, mirror.metadata.mirror);
  }
}

function reflectPoint(point, { normal, point: planePoint }) {
  const distance = flock.BABYLON.Vector3.Dot(point.subtract(planePoint), normal);
  return point.subtract(normal.scale(2 * distance));
}

function applyScaleAxisHandles(mesh) {
  const sg = gizmoManager?.gizmos?.scaleGizmo;
  if (!sg) return;
  const isGroup = keepsTransformInParts(mesh);
  const isPlane = meshMap[mesh?.metadata?.blockKey]?.type === 'create_plane';
  const isCamera = isCameraFrame(mesh);
  const isMirror = !!mesh?.metadata?.mirror;
  const enabled = {
    x: !isGroup && !isCamera && !isMirror,
    y: !isGroup && !isCamera && !isMirror,
    z: !isGroup && !isPlane && !isCamera && !isMirror,
    uniform: !isGroupClone(mesh) && !isPrefab(mesh) && !isCamera && !isMirror,
  };
  for (const [axis, g] of [
    ['x', sg.xGizmo],
    ['y', sg.yGizmo],
    ['z', sg.zGizmo],
    ['uniform', sg.uniformScaleGizmo],
  ]) {
    if (!g) continue;
    g.isEnabled = enabled[axis];
    if (enabled[axis]) g.attachedMesh = layoutGizmoTarget('size');
  }
}

// Set a single numeric axis input on a block (e.g. "X", "Y", or "Z")
function setBlockAxisValue(block, inputName, value) {
  const input = block.getInput(inputName);
  const connected = input?.connection?.targetBlock();
  if (connected) {
    connected.setFieldValue(String(Math.round(value * 10) / 10), 'NUM');
  }
}

function trackGizmoCreated(ownerBlock, result) {
  if (result?.created && result.block !== ownerBlock) {
    gizmoCreatedBlocks.set(result.block.id, {
      parentId: ownerBlock.id,
      createdDoSection: result.addedDoSection,
      timestamp: Date.now(),
    });
  }
  return result?.block ?? null;
}

// While the gizmo turns a collection, its block's live updates wait: the
// block holds stale values until the turn is written.
function holdCollectionBlock(turner) {
  suppressBlockLiveUpdates(turner.metadata?.blockKey);
}

// Writes a turned collection's rotation and its template's new place as one
// undo step, then lets the collection block update live again once the
// events of these writes have gone by.
function finishCollectionTurn(turner) {
  const blockKey = turner.metadata?.blockKey;
  const block = meshMap[blockKey];
  if (!block || block.disposed) {
    unsuppressBlockLiveUpdates(blockKey);
    return;
  }
  suppressBlockLiveUpdates(blockKey);
  const degrees = getMeshRotationInDegrees(turner);
  const rotateBlock = findOrCreateRotateBlock(turner);
  Blockly.Events.setGroup(Blockly.utils.idGenerator.genUid());
  try {
    if (rotateBlock) setInitialRotationValues(rotateBlock, degrees);
    const rotation = getInitialRotationValues(block);
    flock._turnCollectionTo(blockKey, rotation);
  } finally {
    Blockly.Events.setGroup(false);
  }
  setTimeout(() => unsuppressBlockLiveUpdates(blockKey));
}

function findOrCreateRotateBlock(mesh) {
  const block = meshMap[mesh?.metadata?.blockKey];
  if (!block) return null;
  return inEventGroup(() => {
    const rotateBlock = trackGizmoCreated(block, ensureInitialRotation(block));
    if (block.type === 'clone_mesh') placeMoveAfterInitialTransforms(block);
    return rotateBlock;
  });
}

// Group members keep 4dp: group moves, scales and rotations derive their
// values, so coarser rounding visibly breaks flush alignments, while finer
// digits are float32 noise from Babylon's world matrices.
const MEMBER_DECIMALS = 4;
// Tenths of a degree open visible gaps at the ends of long tilted members.
const MEMBER_ROTATION_DECIMALS = 2;

function memberRotationInDegrees(mesh) {
  const euler = mesh.rotationQuaternion ? mesh.rotationQuaternion.toEulerAngles() : mesh.rotation;
  const { ToDegrees } = flock.BABYLON.Tools;
  return { x: ToDegrees(euler.x), y: ToDegrees(euler.y), z: ToDegrees(euler.z) };
}

function writePositionToBlock(block, pos, { decimals = 1 } = {}) {
  if (block.type === 'clone_mesh') {
    writeClonePosition(block, pos, { decimals });
    return;
  }
  syncGroundLevelY(block, pos, { decimals });
  setBlockXYZ(block, pos.x, pos.y, pos.z, { decimals });
}

// A rigid move keeps the height the part has now; otherwise only a vertical
// move takes a part off ground level.
function shiftBlockXYZ(block, current, delta, { rigid = false } = {}) {
  const y = current.y + delta.y;
  const lifts = delta.y || (rigid && (delta.x || delta.z));
  if (lifts && hasGroundLevelY(block)) setNumberY(block, y);
  setBlockXYZ(block, current.x + delta.x, y, current.z + delta.z, { decimals: MEMBER_DECIMALS });
}

function blockPositionOf(mesh) {
  return readBlockPosition(mesh, meshMap[mesh?.metadata?.blockKey]);
}

// Rotating can move the anchor, so a block placed by its anchor gets the new one.
function writeAnchorAfterRotation(mesh, rotateBlock) {
  if (flock._isCollectionTurner?.(mesh)) return;
  const block = meshMap[mesh?.metadata?.blockKey];
  if (rotateBlock !== block || !usesAnchorPosition(block)) return;
  const anchor = flock._getAnchor(mesh);
  if (block.type === 'clone_mesh') writeClonePosition(block, anchor);
  else writeMovedPosition(block, anchor);
}

// Update the blockly block after a rotation.
// axisFilter: optional { x, y, z } booleans — only those axes are written.
// A turned collection's template writes the pose its own block gives it.
function whileUnturned(mesh, fn) {
  const blockKey = mesh?.metadata?.blockKey;
  if (!blockKey || !flock._whileUnturned || flock._isCollectionTurner?.(mesh)) return fn();
  return flock._whileUnturned(blockKey, fn);
}

export function updateRotationBlock(mesh, axisFilter = null) {
  whileUnturned(mesh, () => writeRotationBlock(mesh, axisFilter));
}

function writeRotationBlock(mesh, axisFilter) {
  if (flock._isCollectionTurner?.(mesh)) {
    finishCollectionTurn(mesh);
    return;
  }
  const mirrorSource = mirrorSourceOf(mesh);
  if (mirrorSource) {
    flock.placeReflected(mirrorSource, mesh, mesh.metadata.mirror);
    updateRotationBlock(mirrorSource);
    return;
  }

  const rotateBlock = findOrCreateRotateBlock(mesh);
  if (!rotateBlock) return;

  const groupId = Blockly.utils.idGenerator.genUid();
  Blockly.Events.setGroup(groupId);

  const axes = axisFilter ? ['x', 'y', 'z'].filter((axis) => axisFilter[axis]) : undefined;
  setInitialRotationValues(rotateBlock, getMeshRotationInDegrees(mesh), { axes });
  writeAnchorAfterRotation(mesh, rotateBlock);
  Blockly.Events.setGroup(null);
  flock.refreshFollowCameras(mesh);
}

// Composite models (e.g. imported glTF) have no geometry on the root mesh;
// their bounding box only renders when visibility > 0, so we use SELECTED_HIDDEN_VISIBILITY.
function enableBoundingBox(mesh) {
  if (!mesh) return;
  if (!mesh.visibility || mesh.visibility === 0) {
    mesh.visibility = SELECTED_HIDDEN_VISIBILITY;
  }
  mesh.showBoundingBox = true;
  ensureOrbitBoundingBoxColorHook();
}

// Takes a block position, rounded as setBlockXYZ does, so the readout and the
// block always agree.
function positionStatus(position, axisNames = ['x', 'y', 'z']) {
  const [before = '', after = ''] = translate('position_readout').split('{position}');
  const axes = axisNames.flatMap((axis, i) => [
    { text: i ? ' ' : '' },
    {
      barColor: AXIS_HEX[axis],
      parts: [
        { text: axis, bold: true },
        { text: ': ' },
        { text: String(roundToOneDecimal(position?.[axis] ?? 0)) },
      ],
    },
  ]);
  return [{ text: before }, ...axes, { text: after }];
}

// Pick a mesh (used by multiple gizmos)
function pickMeshFromScene(onPicked, persistent = false, prompt = null) {
  cleanupScenePick(); // Stop picking
  resetAttachedMesh();
  if (prompt) showStatus(prompt, { owner: 'scene-pick', hint: true });
  let hasPicked = false;

  const handlePicked = (pickedMesh, pickedPoint, x, y) => {
    if (!persistent) {
      if (hasPicked) return;
      hasPicked = true;
      cleanupScenePick();
    }
    const px = x ?? flock.scene.pointerX;
    const py = y ?? flock.scene.pointerY;
    let mesh = preferNewestCoincident(lookPastGroupShell(pickedMesh, px, py), px, py);
    // For tools that can't act on a locked mesh (transform/colour/delete), if
    // the topmost hit is locked, fall through to the nearest non-locked mesh at
    // the same point — i.e. the visible/operable one (e.g. an unlocked
    // duplicate coincident with a locked original).
    if (mesh && blockedToolActive() && isMeshLocked(mesh)) {
      const alt = nearestUnlockedMesh(x ?? flock.scene.pointerX, y ?? flock.scene.pointerY);
      if (alt) mesh = alt;
    }
    onPicked(mesh, pickedPoint, x, y);
  };

  const pointerObservable = flock.scene.onPointerObservable;
  const pointerObserver = pointerObservable.add((event) => {
    if (event.type === flock.BABYLON.PointerEventTypes.POINTERPICK) {
      handlePicked(event.pickInfo.pickedMesh, event.pickInfo.pickedPoint);
    }
  });

  activePick = { pointerObservable, pointerObserver };

  setTimeout(() => {
    startCanvasKeyboardMode(
      (x, y) => {
        const pick = flock.scene.pick(x, y);
        handlePicked(pick?.pickedMesh, pick?.pickedPoint, x, y);
      },
      false,
      (x, y) =>
        !!freeformHandleAt(x, y) ||
        !!flock.scene.pick(x, y, (m) => m.isPickable && m.name !== 'ground')?.hit
    );
    document.body.style.cursor = 'crosshair';
    flock.scene.defaultCursor = 'crosshair';
  }, 0);
}

function findExistingResizeBlock(mesh) {
  return findInitialSize(meshMap[mesh?.metadata?.blockKey], mesh);
}

function findOrCreateResizeBlock(mesh) {
  const block = meshMap[mesh?.metadata?.blockKey];
  if (!supportsInitialSize(block, mesh)) return null;
  const measureSize = () => {
    mesh.computeWorldMatrix(true);
    mesh.refreshBoundingInfo();
    return measureInitialSize(mesh);
  };
  return inEventGroup(() => {
    const resizeBlock = trackGizmoCreated(block, ensureInitialSize(block, mesh, measureSize));
    if (block.type === 'clone_mesh') placeMoveAfterInitialTransforms(block);
    return resizeBlock;
  });
}

// Blocks hold rounded values; after a bake rounds member values, snap the live
// meshes back onto them so the scene is exactly what Play rebuilds. Sizes
// stay exact (like every plain-mesh scale): rebuilding geometry here would
// risk the physics corruption the suppression machinery guards against.
function snapMemberPositionToBlock(member) {
  const key = member?.metadata?.blockKey;
  if (!key || member.isDisposed?.()) return;
  const memberBlock = meshMap[key];
  if (!memberBlock || memberBlock.disposed) return;
  const live = readBlockPosition(member, memberBlock);
  const p = getXYZFromBlock(memberBlock);
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  placeAtBlockPosition(member, memberBlock, {
    x: num(p.x, live.x),
    y: num(p.y, live.y),
    z: num(p.z, live.z),
  });
  flock.updatePhysics?.(member);
}

// Thickness is written last so it stays the wall driver.
function setWallSizeInputs(block, { diameter, thickness, height }, { decimals = 1 } = {}) {
  setNumberInputs(block, { DIAMETER: diameter, HEIGHT: height }, { decimals });
  const roundedDiameter = getNumberInput(block, 'DIAMETER');
  const roundedThickness = Math.max(0, Math.round(thickness * 100) / 100);
  if (Number.isFinite(roundedDiameter) && Number.isFinite(roundedThickness)) {
    setNumberInputs(
      block,
      { INNER_DIAMETER: Math.max(0, roundedDiameter - 2 * roundedThickness) },
      { decimals: 2 }
    );
  }
  setNumberInputs(block, { THICKNESS: roundedThickness }, { decimals: 2 });
}

// Multiply a member's size inputs by a uniform factor, mirroring the
// updateScaleBlock cases. Models keep their size in a resize block; its id
// needs suppressing too (the entity's own block is covered by the caller).
function scaleMemberSizeInputs(block, factor, { mesh = null, suppress = null } = {}) {
  if (!block || block.disposed) return;
  const mul = (target, name) => {
    const cur = getNumberInput(target, name);
    if (Number.isFinite(cur)) {
      setNumberInputs(target, { [name]: cur * factor }, { decimals: MEMBER_DECIMALS });
    }
  };
  switch (block.type) {
    case 'create_plane':
    case 'create_board':
      mul(block, 'WIDTH');
      mul(block, 'HEIGHT');
      break;
    case 'create_box':
    case 'create_wedge':
      mul(block, 'WIDTH');
      mul(block, 'HEIGHT');
      mul(block, 'DEPTH');
      break;
    case 'create_capsule':
      mul(block, 'HEIGHT');
      mul(block, 'DIAMETER');
      break;
    case 'create_pie_chart':
      mul(block, 'RADIUS');
      mul(block, 'THICKNESS');
      break;
    case 'create_pictogram':
      mul(block, 'SIZE');
      break;
    case 'create_donut':
    case 'create_ring': {
      const dims = mesh?.metadata?.ringDimensions ?? mesh?.metadata?.donutDimensions;
      if (!mesh) {
        ['DIAMETER', 'INNER_DIAMETER', 'THICKNESS', 'HEIGHT'].forEach((name) => mul(block, name));
      } else if (dims) {
        setWallSizeInputs(
          block,
          {
            diameter: dims.diameter * factor,
            thickness: dims.thickness * factor,
            height: dims.height * factor,
          },
          { decimals: MEMBER_DECIMALS }
        );
      }
      break;
    }
    case 'create_cylinder':
      mul(block, 'HEIGHT');
      mul(block, 'DIAMETER_TOP');
      mul(block, 'DIAMETER_BOTTOM');
      break;
    // Live rebuilds of a freeform don't reset its scaling the way box resizes
    // do, so bake the scale into the mesh now as well as the block.
    case 'create_freeform': {
      if (!mesh) {
        const list = block.getInputTargetBlock('VERTICES');
        for (const input of list?.inputList ?? []) {
          const vector = input.name?.startsWith('ADD') && list.getInputTargetBlock(input.name);
          if (vector?.type === 'vector') ['X', 'Y', 'Z'].forEach((axis) => mul(vector, axis));
        }
        break;
      }
      const shape = scaledFreeformShape(mesh, { x: factor, y: factor, z: factor }, MEMBER_DECIMALS);
      if (!shape) break;
      block.writeShape(shape.points, shape.faces);
      mesh.scaling.setAll(1);
      flock.setFreeformShape(mesh, shape.points, shape.faces);
      break;
    }
    case 'create_line': {
      if (!mesh) {
        const list = block.getInputTargetBlock('POINTS');
        for (const input of list?.inputList ?? []) {
          const vector = input.name?.startsWith('ADD') && list.getInputTargetBlock(input.name);
          if (vector?.type === 'vector') ['X', 'Y', 'Z'].forEach((axis) => mul(vector, axis));
        }
        break;
      }
      const points = scaledLinePoints(mesh, { x: factor, y: factor, z: factor });
      block.writePoints(points);
      mesh.scaling.setAll(1);
      flock.setLineShape(mesh, { ...mesh.metadata.line, points });
      break;
    }
    case 'create_sphere':
      mul(block, 'DIAMETER_X');
      mul(block, 'DIAMETER_Y');
      mul(block, 'DIAMETER_Z');
      break;
    case 'create_3d_text': {
      mul(block, 'SIZE');
      mul(block, 'DEPTH');
      const depthList = block.getInputTargetBlock('DEPTH');
      if (depthList?.type === 'lists_create_with') {
        depthList.inputList
          .filter((input) => input.name?.startsWith('ADD'))
          .forEach((input) => mul(depthList, input.name));
      }
      break;
    }
    case 'load_model':
    case 'load_multi_object':
    case 'load_object':
    case 'load_character':
    case 'create_marker': {
      if (!mesh) {
        const sizeBlock = findInitialSize(block);
        if (!sizeBlock) {
          mul(block, 'SCALE');
          break;
        }
        const size = getInitialSizeValues(sizeBlock);
        setInitialSizeValues(
          sizeBlock,
          { x: size.x * factor, y: size.y * factor, z: size.z * factor },
          { decimals: MEMBER_DECIMALS }
        );
        break;
      }
      // A fresh resize block is seeded from the mesh's current (already
      // scaled) size, so only a pre-existing one needs multiplying.
      const existed = !!findExistingResizeBlock(mesh);
      const resizeBlock = findOrCreateResizeBlock(mesh);
      if (!resizeBlock) break;
      suppress?.(resizeBlock.id);
      if (existed) {
        const size = getInitialSizeValues(resizeBlock);
        setInitialSizeValues(
          resizeBlock,
          { x: size.x * factor, y: size.y * factor, z: size.z * factor },
          { decimals: MEMBER_DECIMALS }
        );
      }
      break;
    }
  }
}

// Re-anchor a group to its members' center before scaling; a no-op when
// already aligned. Preserves every world transform.
export function healGroupOrigin(groupMesh) {
  if (!groupMesh || groupMesh.isDisposed?.()) return;
  const bounds = flock._groupLocalBounds(groupMesh);
  if (!bounds) return;
  if (bounds.min.add(bounds.max).scale(0.5).lengthSquared() > 1e-6) {
    flock.recomputeGroupGeometry(groupMesh);
  }
}

export function settleGroupRotation(groupMesh) {
  if (!groupMesh || groupMesh.isDisposed?.() || groupMesh.metadata?.shapeType !== 'Group') return;
  const groups = [
    groupMesh,
    ...(groupMesh.getChildMeshes?.(false) || []).filter(
      (m) => m?.metadata?.shapeType === 'Group' && !m.isDisposed?.()
    ),
  ];
  const isIdentity = (q) =>
    !q || (Math.abs(q.x) < 1e-6 && Math.abs(q.y) < 1e-6 && Math.abs(q.z) < 1e-6);
  if (groups.every((g) => isIdentity(g.rotationQuaternion) && g.rotation.lengthSquared() < 1e-12)) {
    return;
  }

  const entities = [];
  const collectEntities = (node) => {
    for (const m of node.getChildMeshes?.(true) || []) {
      if (!m || m.isDisposed?.()) continue;
      if (m.metadata?.shapeType === 'Group') collectEntities(m);
      else entities.push(m);
    }
  };
  collectEntities(groupMesh);

  const parents = new Map(entities.map((m) => [m, m.parent]));
  entities.forEach((m) => m.setParent(null));
  try {
    for (const g of groups) {
      g.rotation.set(0, 0, 0);
      g.rotationQuaternion = flock.BABYLON.Quaternion.Identity();
      g.computeWorldMatrix(true);
    }
  } finally {
    entities.forEach((m) => {
      if (!m.isDisposed?.()) m.setParent(parents.get(m) ?? null);
    });
  }

  const depthOf = (m) => {
    let d = 0;
    for (let p = m.parent; p; p = p.parent) d++;
    return d;
  };
  groups
    .slice(1)
    .sort((a, b) => depthOf(b) - depthOf(a))
    .forEach((g) => flock.recomputeGroupGeometry(g));
  flock.recomputeGroupGeometry(groupMesh);
  flock.updatePhysics?.(groupMesh);
}

// Blockly dispatches the bake's field-change events several frames late, so
// suppression lifts only after QUIET_FRAMES with no new interceptions
// (polling getSuppressedHitCount), capped at MAX_WAIT_FRAMES. Scoped to the
// bake's own block ids, so unrelated blocks are never at risk.
const QUIET_FRAMES = 3;
const MAX_WAIT_FRAMES = 90; // ~1.5s at 60fps - safety cap
function deferClearSuppressedBlocks(blockIds) {
  if (!blockIds || blockIds.size === 0) return;
  let lastHitCount = getSuppressedHitCount();
  let quietStreak = 0;
  let totalFrames = 0;
  const tick = () => {
    totalFrames++;
    const hitCount = getSuppressedHitCount();
    if (hitCount !== lastHitCount) {
      lastHitCount = hitCount;
      quietStreak = 0;
    } else {
      quietStreak++;
    }
    if (quietStreak >= QUIET_FRAMES || totalFrames >= MAX_WAIT_FRAMES) {
      for (const id of blockIds) unsuppressBlockLiveUpdates(id);
    } else {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
}

// Fold a group's uniform scale into its members; the group returns to scale 1.
// Returns false when there is nothing to bake.
export function bakeGroupScale(groupMesh) {
  const groupKey = groupMesh?.metadata?.blockKey;
  if (!groupKey) return false;
  const s = groupMesh.scaling;
  if ([s.x, s.y, s.z].every((v) => Math.abs(v - 1) < 1e-4)) return false;

  const descendants = groupMesh.getChildMeshes?.(false) || [];
  // Top-most members only, so a scaled ancestor is never applied twice;
  // everything below them rides along untouched.
  const entities = [];
  const collectEntities = (node) => {
    for (const m of node.getChildMeshes?.(true) || []) {
      if (!m || m.isDisposed?.()) continue;
      if (m.metadata?.shapeType === 'Group') {
        collectEntities(m);
        continue;
      }
      entities.push(m);
    }
  };
  collectEntities(groupMesh);
  if (!entities.length) {
    groupMesh.scaling.set(1, 1, 1);
    return true;
  }

  const groupScaleAbove = (m) => {
    let factor = 1;
    for (let p = m.parent; p; p = p.parent) {
      if (p.metadata?.shapeType === 'Group') factor *= p.scaling.x;
    }
    return factor;
  };
  const factors = new Map();
  const seenKeys = new Set();
  for (const m of entities) {
    const key = m.metadata?.blockKey;
    if (!key || seenKeys.has(key)) return false;
    seenKeys.add(key);
    factors.set(key, groupScaleAbove(m));
  }
  // Read before the group scales reset below.
  const subFactors = new Map(descendants.map((m) => [m, groupScaleAbove(m)]));

  const groupId = Blockly.utils.idGenerator.genUid();
  Blockly.Events.setGroup(groupId);
  // Own each touched block's writes: mid-bake they must not trigger the live
  // pipeline. Events still record, so the bake stays a single undo.
  const touchedBlockIds = new Set();
  const suppress = (blockId) => {
    if (!blockId || touchedBlockIds.has(blockId)) return;
    touchedBlockIds.add(blockId);
    suppressBlockLiveUpdates(blockId);
  };
  const parents = new Map();
  // Restored on success and again (guarded) in finally: anything throwing
  // mid-bake must not leave members detached with the group scale reset.
  let reparented = false;
  const restoreParents = () => {
    if (reparented) return;
    reparented = true;
    for (const m of entities) {
      if (!m.isDisposed?.()) m.setParent(parents.get(m) ?? null);
    }
  };
  try {
    for (const m of entities) {
      parents.set(m, m.parent);
      suppress(m.metadata?.blockKey);
      m.setParent(null);
    }
    for (const m of entities) {
      const key = m.metadata?.blockKey;
      const childBlock = meshMap[key];
      if (isCombine(m)) {
        syncCombineParts(m, { updatePhysics: false });
        continue;
      }
      scaleMemberSizeInputs(childBlock, factors.get(key), { mesh: m, suppress });
      if (childBlock && !childBlock.disposed) {
        const pos = readBlockPosition(m, childBlock);
        writePositionToBlock(childBlock, pos, { decimals: MEMBER_DECIMALS });
      }
    }
    groupMesh.scaling.set(1, 1, 1);
    for (const m of descendants) {
      if (m?.metadata?.shapeType === 'Group' && !m.isDisposed?.()) m.scaling.set(1, 1, 1);
    }
    restoreParents();
    // Physics bodies rebuild once per direct parent group below, not here:
    // rebuilding twice in one tick corrupts the Havok body.
    // Below top-level entities, a mesh with its own block was parented there
    // by a parent block: its size scales like a member's. Parts of a model
    // share its key and only ride along. Positions are read unparented, like
    // updateChildBlockPositions.
    const snappedSubs = [];
    for (const m of descendants) {
      if (!m || m.isDisposed?.() || m.metadata?.shapeType === 'Group') continue;
      const key = m.metadata?.blockKey;
      if (!key || seenKeys.has(key)) continue;
      const childBlock = meshMap[key];
      if (!childBlock || childBlock.disposed) continue;
      seenKeys.add(key);
      suppress(key);
      // Blocks only: the live mesh already shows the scale through its parent.
      scaleMemberSizeInputs(childBlock, subFactors.get(m), { suppress });
      const parent = m.parent;
      m.setParent(null);
      let pos;
      try {
        pos = readBlockPosition(m, childBlock);
      } finally {
        m.setParent(parent);
      }
      writePositionToBlock(childBlock, pos, { decimals: MEMBER_DECIMALS });
      snappedSubs.push(m);
    }
    // Snap live members onto the rounded blocks (positions only; sizes stay
    // exact) before the pivots recompute, so the scene matches Play.
    for (const m of entities) snapMemberPositionToBlock(m);
    for (const m of snappedSubs) snapMemberPositionToBlock(m);
    const depthOf = (m) => {
      let d = 0;
      let p = m.parent;
      while (p) {
        d++;
        p = p.parent;
      }
      return d;
    };
    const inners = descendants
      .filter((m) => m?.metadata?.shapeType === 'Group' && !m.isDisposed?.())
      .sort((a, b) => depthOf(b) - depthOf(a));
    for (const g of inners) flock.recomputeGroupGeometry(g);
    flock.recomputeGroupGeometry(groupMesh);
    const resizeBlock = findExistingResizeBlock(groupMesh);
    if (resizeBlock) {
      suppress(resizeBlock.id);
      setInitialSizeValues(resizeBlock, measureInitialSize(groupMesh));
    }
    flock.updatePhysics?.(groupMesh);
  } finally {
    restoreParents();
    // Blockly dispatches the bake's field-change events a few frames late;
    // lifting suppression now would replay them against the baked mesh.
    // Clearing stays scoped to the touched blocks.
    deferClearSuppressedBlocks(touchedBlockIds);
    Blockly.Events.setGroup(false);
  }
  return true;
}

// Bakes a scale into a freeform's points; null if the rounded result would
// break the shape. Two decimals, as one tenth would swallow a 5% scale step.
function scaledFreeformShape(mesh, scale, decimals = MEMBER_DECIMALS) {
  const step = 10 ** decimals;
  // Halves round away from zero, so a symmetric shape stays symmetric.
  const round = (v) => (Math.sign(v) * Math.round(Math.abs(v) * step)) / step + 0;
  const points = mesh.metadata.freeformPoints.map(([x, y, z]) => [
    round(x * scale.x),
    round(y * scale.y),
    round(z * scale.z),
  ]);
  const faces = mesh.metadata.freeformFaces;
  return shapeError(points, faces) ? null : { points, faces };
}

// A freeform has no size inputs: the scale goes into its points, and a scale
// that would break the shape is dropped.
function commitFreeformScale(mesh, block, originalBottomY, ensureFreshBounds) {
  const bottomY = originalBottomY ?? ensureFreshBounds(mesh).minimumWorld.y;
  const shape = scaledFreeformShape(mesh, mesh.scaling);
  mesh.scaling.setAll(1);
  if (shape) flock.setFreeformShape(mesh, shape.points, shape.faces);
  mesh.position.y += bottomY - ensureFreshBounds(mesh).minimumWorld.y;
  flock.updatePhysics(mesh);

  Blockly.Events.setGroup(true);
  try {
    if (shape) block.writeShape(shape.points, shape.faces);
    writePositionToBlock(block, blockPositionOf(mesh));
  } finally {
    Blockly.Events.setGroup(false);
  }
}

function scaledLinePoints(mesh, scale, decimals = MEMBER_DECIMALS) {
  const step = 10 ** decimals;
  const round = (v) => (Math.sign(v) * Math.round(Math.abs(v) * step)) / step + 0;
  return mesh.metadata.line.points.map(([x, y, z]) => [
    round(x * scale.x),
    round(y * scale.y),
    round(z * scale.z),
  ]);
}

function commitLineScale(mesh, block, originalBottomY, ensureFreshBounds) {
  const bottomY = originalBottomY ?? ensureFreshBounds(mesh).minimumWorld.y;
  const points = scaledLinePoints(mesh, mesh.scaling);
  mesh.scaling.setAll(1);
  flock.setLineShape(mesh, { ...mesh.metadata.line, points });
  mesh.position.y += bottomY - ensureFreshBounds(mesh).minimumWorld.y;

  Blockly.Events.setGroup(true);
  try {
    block.writePoints(points);
    writePositionToBlock(block, blockPositionOf(mesh));
  } finally {
    Blockly.Events.setGroup(false);
  }
}

export function updateScaleBlock(mesh, originalBottomY = null) {
  whileUnturned(mesh, () => writeScaleBlock(mesh, originalBottomY));
}

function writeScaleBlock(mesh, originalBottomY) {
  const block = meshMap[mesh?.metadata?.blockKey];
  if (!block || isPrefab(mesh)) return;

  flock.updatePhysics(mesh);
  mesh.scaling.x = Math.max(0.01, mesh.scaling.x);
  mesh.scaling.y = Math.max(0.01, mesh.scaling.y);
  mesh.scaling.z = Math.max(0.01, mesh.scaling.z);

  try {
    const ensureFreshBounds = (m) => {
      m.computeWorldMatrix(true);
      m.refreshBoundingInfo();
      return m.getBoundingInfo().boundingBox;
    };

    const bbox = ensureFreshBounds(mesh);
    const newBottomY = bbox.minimumWorld.y;
    if (originalBottomY !== null && !isMarker(mesh)) {
      mesh.position.y += originalBottomY - newBottomY;
    }

    const sizeLocal = bbox.extendSize.scale(2);
    const w = sizeLocal.x * Math.abs(mesh.scaling.x);
    const h = sizeLocal.y * Math.abs(mesh.scaling.y);
    const d = sizeLocal.z * Math.abs(mesh.scaling.z);

    if (block.type === 'create_freeform') {
      commitFreeformScale(mesh, block, originalBottomY, ensureFreshBounds);
      return;
    }
    if (block.type === 'create_line') {
      commitLineScale(mesh, block, originalBottomY, ensureFreshBounds);
      return;
    }

    switch (block.type) {
      case 'create_plane':
      case 'create_board':
        setNumberInputs(block, { WIDTH: w, HEIGHT: h });
        break;

      case 'create_box':
      case 'create_wedge':
        setNumberInputs(block, { WIDTH: w, HEIGHT: h, DEPTH: d });
        break;

      case 'create_capsule':
        setNumberInputs(block, { HEIGHT: h, DIAMETER: w });
        break;

      case 'create_pie_chart':
        setNumberInputs(block, { RADIUS: Math.max(w, h) / 2, THICKNESS: d });
        break;

      case 'create_pictogram': {
        const grown = Math.max(Math.abs(mesh.scaling.x), Math.abs(mesh.scaling.y));
        setNumberInputs(block, { SIZE: (getNumberInput(block, 'SIZE') || 1) * grown });
        break;
      }

      case 'create_donut':
        setWallSizeInputs(block, { diameter: w, thickness: h });
        break;

      case 'create_ring': {
        const dims = mesh.metadata?.ringDimensions;
        const wallRatio = dims ? dims.thickness / dims.diameter : 0.125;
        setWallSizeInputs(block, { diameter: w, thickness: w * wallRatio, height: h });
        break;
      }

      case 'create_cylinder': {
        const newScaledDiameter = w;

        const currentTop = getNumberInput(block, 'DIAMETER_TOP');
        const currentBottom = getNumberInput(block, 'DIAMETER_BOTTOM');

        let newTop;
        let newBottom;

        if (
          Number.isFinite(currentTop) &&
          Number.isFinite(currentBottom) &&
          currentTop >= 0 &&
          currentBottom >= 0 &&
          Math.max(currentTop, currentBottom) > 0
        ) {
          const factor = newScaledDiameter / Math.max(currentTop, currentBottom);
          newTop = currentTop * factor;
          newBottom = currentBottom * factor;
        } else {
          newTop = newScaledDiameter;
          newBottom = newScaledDiameter;
        }

        setNumberInputs(block, {
          HEIGHT: h,
          DIAMETER_TOP: newTop,
          DIAMETER_BOTTOM: newBottom,
        });
        break;
      }

      case 'create_sphere':
        setNumberInputs(block, {
          DIAMETER_X: w,
          DIAMETER_Y: h,
          DIAMETER_Z: d,
        });
        break;

      case 'create_3d_text': {
        const currentSize = getNumberInput(block, 'SIZE');
        const currentDepth = getNumberInput(block, 'DEPTH');
        // Horizontal text's letter height runs along Z and its depth along Y.
        const horizontal = block.getFieldValue('HORIZONTAL') === 'TRUE';
        const depthScale = horizontal ? mesh.scaling.y : mesh.scaling.z;
        setNumberInputs(block, {
          SIZE: currentSize * (horizontal ? mesh.scaling.z : mesh.scaling.y),
          DEPTH: currentDepth * depthScale,
        });
        const depthList = block.getInputTargetBlock('DEPTH');
        if (depthList?.type === 'lists_create_with') {
          for (const input of depthList.inputList) {
            const depth = input.name?.startsWith('ADD') && getNumberInput(depthList, input.name);
            if (Number.isFinite(depth)) {
              setNumberInputs(depthList, { [input.name]: depth * depthScale });
            }
          }
        }
        break;
      }

      // Groups never keep a scale of their own: fold it into the members.
      case 'create_group':
        bakeGroupScale(mesh);
        break;

      case 'combine':
        syncCombineParts(mesh);
        break;

      case 'load_model':
      case 'load_multi_object':
      case 'load_object':
      case 'load_character':
      case 'create_marker':
      case 'clone_mesh': {
        const resizeBlock = findOrCreateResizeBlock(mesh);
        if (!resizeBlock) break;

        mesh.computeWorldMatrix(true);
        mesh.refreshBoundingInfo();
        setInitialSizeValues(resizeBlock, measureInitialSize(mesh));
        break;
      }
    }

    // The drag re-anchors the world bottom, which on a rotated mesh is not
    // the unrotated base Play positions by - persist where it ended up.
    if (!['create_group', 'clone_mesh', 'combine'].includes(block.type)) {
      const pos = blockPositionOf(mesh);
      const current = {
        x: getNumberInput(block, 'X'),
        y: readBlockY(block),
        z: getNumberInput(block, 'Z'),
      };
      const stale = ['x', 'y', 'z'].some((axis) => !(Math.abs(current[axis] - pos[axis]) <= 0.05));
      if (stale) writePositionToBlock(block, pos);
    }
  } catch (e) {
    console.error('Error updating block values:', e);
  }
}

// A ground-level object rides the ground while dragged; vertical drag lifts it.
function followGround(mesh) {
  const block = meshMap[mesh?.metadata?.blockKey];
  if (!hasGroundLevelY(block) || mesh.parent || isPrefab(mesh)) return null;
  const base = blockPositionOf(mesh);
  const start = mesh.getAbsolutePosition().clone();
  const startGround = groundYAt(base.x, base.z);
  let lastY = start.y;
  let lift = 0;
  return () => {
    mesh.computeWorldMatrix(true);
    const at = mesh.getAbsolutePosition().clone();
    lift += at.y - lastY;
    const ground = groundYAt(base.x + at.x - start.x, base.z + at.z - start.z);
    at.y = start.y + ground - startGround + lift;
    mesh.setAbsolutePosition(at);
    mesh.computeWorldMatrix(true);
    lastY = at.y;
  };
}

function blockPositionNumbers(block) {
  const x = getNumberInput(block, 'X');
  const y = readBlockY(block);
  const z = getNumberInput(block, 'Z');
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function holdCameraTargetDuringDrag(mesh) {
  const camera = flock.scene?.activeCamera;
  const tracks = (node) => node === mesh || !!node?.isDescendantOf?.(mesh);
  if (!camera) return null;

  const host = camera.targetHost;
  if (host && tracks(host)) {
    camera.setTarget(camera.target.clone(), false, true);
    return () => {
      if (camera.isDisposed() || host.isDisposed?.()) return;
      camera.setTarget(host);
    };
  }

  const locked = camera.lockedTarget;
  if (locked && tracks(locked)) {
    const pinned = locked.getAbsolutePosition().clone();
    camera.lockedTarget = null;
    camera.setTarget(pinned, false, true);
    return () => {
      if (camera.isDisposed() || locked.isDisposed?.()) return;
      camera.lockedTarget = locked;
    };
  }
  return null;
}

function syncMemberBodies(mesh) {
  const scene = mesh?.getScene?.();
  if (!scene) return;
  for (const child of mesh.getChildMeshes?.(false) || []) {
    const body = child.physics;
    if (!isBodyAlive(body) || !body.disablePreStep) continue;
    child.computeWorldMatrix(true);
    body.disablePreStep = false;
    scene.onAfterPhysicsObservable.addOnce(() => {
      if (isBodyAlive(body)) body.disablePreStep = true;
    });
  }
}

function commitMoveToBlocks(mesh, startPosition) {
  const moved = startPosition && mesh.getAbsolutePosition().subtract(startPosition);
  whileUnturned(mesh, () =>
    writeMoveToBlocks(mesh, moved && mesh.getAbsolutePosition().subtract(moved))
  );
}

function writeMoveToBlocks(mesh, startPosition) {
  const mirrorSource = mirrorSourceOf(mesh);
  if (mirrorSource) {
    flock.placeReflected(mirrorSource, mesh, mesh.metadata.mirror);
    const sourceStart = startPosition && reflectPoint(startPosition, mesh.metadata.mirror);
    commitMoveToBlocks(mirrorSource, sourceStart);
    return;
  }

  const block = meshMap[mesh?.metadata?.blockKey];
  let delta = null;

  if (isPrefab(mesh)) {
    if (block && !block.disposed) writePositionToBlock(block, blockPositionOf(mesh));
    return;
  }

  if (mesh?.metadata?.shapeType === 'Group' || block?.type === 'combine') {
    if (!startPosition) {
      updateChildBlockPositions(mesh);
      return;
    }
    const raw = mesh.getAbsolutePosition().subtract(startPosition);
    delta = {
      x: roundToOneDecimal(raw.x),
      y: roundToOneDecimal(raw.y),
      z: roundToOneDecimal(raw.z),
    };
    mesh.setAbsolutePosition(
      startPosition.add(new flock.BABYLON.Vector3(delta.x, delta.y, delta.z))
    );
    mesh.computeWorldMatrix(true);
    if (block?.type === 'combine' && !block.disposed) shiftCombineParts(block, delta);
  } else if (block && !block.disposed) {
    const before = block.type === 'clone_mesh' ? null : blockPositionNumbers(block);
    const position = blockPositionOf(mesh);
    writePositionToBlock(block, position);
    if (hasGroundLevelY(block)) {
      placeAtBlockPosition(mesh, block, { ...position, y: groundYAt(position.x, position.z) });
    }
    const after = before ? blockPositionNumbers(block) : null;
    if (after) delta = { x: after.x - before.x, y: after.y - before.y, z: after.z - before.z };
  }

  updateChildBlockPositions(mesh, delta);
}

// When a mesh is moved, its parented children move with it in world space.
// Write each child's new position into its own block so re-running the
// project reproduces what's on screen. Read unparented so the transform is
// world-space, then restore the parent. Writing the block fires
// updateMeshFromBlock, which applies the change back on a deferred microtask;
// the rounding makes that a small snap onto the rounded values, keeping
// the scene identical to what Play rebuilds. The caller wraps this (with the
// parent's own block update) in a single Blockly event group: one undo.
export function moveGroupBy(groupMesh, delta) {
  inEventGroup(() => translateGroupedMesh(groupMesh, delta));
}

// Moves a group or combine and shifts its members' blocks to match, inside
// the caller's event group.
export function translateGroupedMesh(mesh, delta) {
  mesh.setAbsolutePosition(mesh.getAbsolutePosition().add(delta));
  mesh.computeWorldMatrix(true);
  const block = meshMap[mesh.metadata?.blockKey];
  if (block?.type === 'combine') {
    if (!block.disposed) shiftCombineParts(block, delta);
    flock.updatePhysics?.(mesh);
    return;
  }
  updateChildBlockPositions(mesh, delta);
}

function updateChildBlockPositions(mesh, delta = null) {
  const rootKey = mesh?.metadata?.blockKey;
  const children = mesh?.getChildMeshes?.(false) || [];
  const seenKeys = new Set();
  const suppressed = new Set();

  children.forEach((child) => {
    const key = child?.metadata?.blockKey;
    if (!key || key === rootKey || seenKeys.has(key)) return;

    const childBlock = meshMap[key];
    if (!childBlock || childBlock.disposed) return;

    seenKeys.add(key);

    if (childBlock.type === 'combine') {
      if (delta) shiftCombineParts(childBlock, delta);
      return;
    }

    const current = childBlock.type === 'clone_mesh' ? null : blockPositionNumbers(childBlock);
    if (delta && current) {
      suppressBlockLiveUpdates(childBlock.id);
      suppressed.add(childBlock.id);
      shiftBlockXYZ(childBlock, current, delta);
      if (hasGroundLevelY(childBlock)) {
        const x = current.x + delta.x;
        const z = current.z + delta.z;
        placeAtBlockPosition(child, childBlock, { x, y: groundYAt(x, z), z });
      }
      return;
    }

    const childParent = child.parent;
    child.setParent(null);
    let pos;
    try {
      pos = readBlockPosition(child, childBlock);
    } finally {
      child.setParent(childParent);
    }

    writePositionToBlock(childBlock, pos, { decimals: MEMBER_DECIMALS });
  });

  if (suppressed.size) {
    syncMemberBodies(mesh);
    deferClearSuppressedBlocks(suppressed);
  }
}

function forEachCombinePart(containerBlock, visit) {
  for (const input of containerBlock.inputList) {
    if (input.type !== Blockly.inputs.inputTypes.STATEMENT) continue;
    for (let cur = input.connection?.targetBlock(); cur; cur = cur.getNextBlock()) {
      if (cur.type === 'combine' || cur.type === 'create_group') {
        forEachCombinePart(cur, visit);
        continue;
      }
      const current = cur.type === 'clone_mesh' ? null : blockPositionNumbers(cur);
      if (current) visit(cur, current);
    }
  }
}

function shiftCombineParts(containerBlock, delta) {
  forEachCombinePart(containerBlock, (part, current) =>
    shiftBlockXYZ(part, current, delta, { rigid: true })
  );
}

function isShapePart(block) {
  return (
    hasInitialTransformRows(block) ||
    typeof block.toggleDoBlock === 'function' ||
    !!block.getInput('DO')
  );
}

function combineFrameOf(mesh) {
  mesh.computeWorldMatrix(true);
  return {
    centre: mesh.getAbsolutePosition().clone(),
    yaw: mesh.absoluteRotationQuaternion.toEulerAngles().y,
    scale: mesh.absoluteScaling.x,
  };
}

function markCombineFrames(mesh) {
  for (const m of [mesh, ...(mesh?.getChildMeshes?.(false) ?? [])]) {
    if (isCombine(m) && !m.isDisposed()) m.metadata.partsFrame = combineFrameOf(m);
  }
}

function syncCombineParts(mesh, { updatePhysics = true } = {}) {
  const block = meshMap[mesh?.metadata?.blockKey];
  const from = mesh?.metadata?.partsFrame;
  if (!from || !block || block.disposed) return;
  const to = combineFrameOf(mesh);
  const angle = to.yaw - from.yaw;
  const factor = to.scale / from.scale;
  const turned = Math.abs(Math.sin(angle / 2)) > 1e-6;
  const scaled = Math.abs(factor - 1) > 1e-4;
  const moved = flock.BABYLON.Vector3.DistanceSquared(to.centre, from.centre) > 1e-10;
  if (!turned && !scaled && !moved) return;

  const turn = flock.BABYLON.Matrix.RotationY(angle);
  const degrees = flock.BABYLON.Tools.ToDegrees(angle);
  const writeParts = () =>
    forEachCombinePart(block, (part, current) => {
      if (!isShapePart(part)) return;
      const offset = flock.BABYLON.Vector3.TransformCoordinates(
        new flock.BABYLON.Vector3(
          current.x - from.centre.x,
          current.y - from.centre.y,
          current.z - from.centre.z
        ),
        turn
      ).scaleInPlace(factor);
      setBlockXYZ(part, to.centre.x + offset.x, to.centre.y + offset.y, to.centre.z + offset.z, {
        decimals: MEMBER_DECIMALS,
      });
      if (scaled) scaleMemberSizeInputs(part, factor);
      if (!turned) return;
      const rotateBlock = trackGizmoCreated(part, ensureInitialRotation(part));
      if (!rotateBlock) return;
      const y = getInitialRotationValues(rotateBlock).y;
      const yaw = (((((Number.isFinite(y) ? y : 0) + degrees + 180) % 360) + 360) % 360) - 180;
      setInitialRotationValues(rotateBlock, { y: yaw }, { axes: ['y'] });
    });
  if (Blockly.Events.getGroup()) writeParts();
  else inEventGroup(writeParts);

  if (scaled) {
    const s = mesh.scaling;
    flock.ensureUniqueGeometry(mesh);
    mesh.bakeTransformIntoVertices(flock.BABYLON.Matrix.Scaling(s.x, s.y, s.z));
    s.setAll(1);
    mesh.computeWorldMatrix(true);
    mesh.refreshBoundingInfo();
    if (updatePhysics) flock.updatePhysics(mesh);
  }
  mesh.metadata.partsFrame = combineFrameOf(mesh);
}

function startDuplicatePlacement() {
  let blockKey, blockId, canvas, onPickMesh;
  if (!gizmoManager.attachedMesh) {
    showStatus(translate('select_mesh_duplicate_prompt'), { duration: 10, hint: true });
    return;
  }
  blockKey = findParentWithBlockId(gizmoManager.attachedMesh)?.metadata?.blockKey;

  // Make sure that if there is already a selected mesh
  // its bounding box is visible so the user knows what they are duplicating
  let meshToClone = gizmoManager.attachedMesh;
  enableBoundingBox(meshToClone);

  blockId = meshBlockIdMap[blockKey];
  duplicateModeActive = true;

  showStatus(translate('place_duplicate_prompt'), { owner: 'duplicate-place', hint: true });
  setCrosshairCursor();

  canvas = flock.scene.getEngine().getRenderingCanvas(); // Get the flock.BABYLON.js canvas

  const updateDuplicateChainSource = (newBlock, workspace) => {
    if (!newBlock) return;

    highlightBlockById(workspace, newBlock);
    blockId = newBlock.id;
    setCrosshairCursor();

    let attempt = 0;
    const maxAttempts = 20;

    const resolveSourceMesh = () => {
      duplicateRafId = null;
      if (!duplicateModeActive) return;

      const newBlockKey = getBlockKeyFromBlock(newBlock);
      let nextSource =
        (newBlockKey ? getMeshFromBlockKey(newBlockKey) : null) || getMeshFromBlock(newBlock);

      if (!nextSource && attempt < maxAttempts) {
        attempt += 1;
        duplicateRafId = requestAnimationFrame(resolveSourceMesh);
        return;
      }

      if (!nextSource) return;
      if (nextSource.parent) nextSource = getRootMesh(nextSource.parent);

      if (duplicateModeActive) {
        if (meshToClone && meshToClone !== nextSource) {
          meshToClone.showBoundingBox = false;
          resetBoundingBoxVisibilityIfManuallyChanged(meshToClone);
        }
        meshToClone = nextSource;
        gizmoManager.attachToMesh(meshToClone);
        enableBoundingBox(meshToClone);
      }
    };

    if (duplicateRafId !== null) {
      cancelAnimationFrame(duplicateRafId);
      duplicateRafId = null;
    }
    duplicateRafId = requestAnimationFrame(resolveSourceMesh);
  };

  // A null position keeps the original block's position values.
  const placeCopy = (position) => {
    const workspace = Blockly.getMainWorkspace();
    const originalBlock = workspace.getBlockById(blockId);
    // If they deleted the original block while picking, exit gracefully
    if (!originalBlock) {
      meshToClone.showBoundingBox = false;
      exitTransformState();
      return;
    }
    const previousGroup = Blockly.Events.getGroup();
    Blockly.Events.setGroup(true);
    let newBlock;
    try {
      newBlock = duplicateBlockAndInsert(originalBlock, workspace, position);
      if (newBlock?.type === 'clone_mesh' && position) writeClonePositionAxes(newBlock, position);
    } finally {
      Blockly.Events.setGroup(previousGroup);
    }
    updateDuplicateChainSource(newBlock, workspace);
    // Prefab callers have no block-to-mesh live path, so a duplicated caller
    // would stay invisible until Play. Clone the picked group for an immediate
    // preview instead. Same type string as PREFAB_CALL_TYPE in
    // blocks/prefabs.js (kept literal to avoid a module cycle).
    // Fire-and-forget: placement keeps polling after the gizmo moves on.
    if (newBlock?.type === 'procedures_callprefab') {
      void clonePrefabInstanceForDuplicate(originalBlock, newBlock);
    }
    return newBlock;
  };

  const placeCopyInPlace = () => {
    if (!placeCopy(null)) return;
    showStatus(translate('duplicate_placed_status'), { owner: 'duplicate-place', duration: 3, hint: true });
  };

  activeDuplicateCentreHandle?.dispose();
  const centreHandle = startCentreHandle(
    () => meshToClone,
    () => getCanvasCirclePosition() ?? { x: flock.scene.pointerX, y: flock.scene.pointerY }
  );
  activeDuplicateCentreHandle = centreHandle;

  onPickMesh = function (event) {
    const canvasRect = canvas.getBoundingClientRect();

    if (eventIsOutOfCanvasBounds(event, canvasRect)) {
      window.removeEventListener('click', onPickMesh);
      meshToClone.showBoundingBox = false;
      exitTransformState();
      return;
    }

    const [canvasX, canvasY] = getCanvasXAndCanvasYValues(event, canvasRect);

    if (centreHandle.isAt(canvasX, canvasY)) {
      placeCopyInPlace();
      return;
    }

    const pickRay = flock.scene.createPickingRay(
      canvasX,
      canvasY,
      flock.BABYLON.Matrix.Identity(),
      flock.scene.activeCamera
    );

    const pickResult = flock.scene.pickWithRay(pickRay, isPlacementSurface);

    if (pickResult.hit) placeCopy(pickResult.pickedPoint);
  };

  // Store a reference to this listener so we can get rid of it
  // if they abort half way through a duplication
  activeDuplicatePickHandler = onPickMesh;

  // Use setTimeout to defer listener setup
  activeDuplicatePickTimer = setTimeout(() => {
    activeDuplicatePickTimer = null;
    window.addEventListener('click', onPickMesh);
  }, 50);

  // Keyboard mode: use canvas circle to place the duplicate
  setTimeout(() => {
    startCanvasKeyboardMode(
      (x, y) => {
        if (centreHandle.isAt(x, y)) {
          placeCopyInPlace();
          return;
        }
        const pickResult = flock.scene.pick(x, y, isPlacementSurface);
        if (pickResult?.hit) placeCopy(pickResult.pickedPoint);
      },
      false,
      (x, y) => centreHandle.isAt(x, y) || !!flock.scene.pick(x, y, isPlacementSurface)?.hit
    );
    flock.scene.defaultCursor = 'crosshair';
  }, 0);
}

// Clean up after picking
function cleanupScenePick() {
  if (activePick) {
    activePick.pointerObservable.remove(activePick.pointerObserver);
    activePick = null;
  }
  stopCanvasKeyboardMode();
  setDefaultCursor();
  clearStatus('scene-pick');
}

// Add to list of cleanup we need to run
function onExit(fn) {
  cleanupFns.push(fn);
}

// Run all the cleanup functions
function runCleanups() {
  cleanupFns.forEach((fn) => fn());
  cleanupFns.length = 0;
}

export function disableGizmos() {
  if (!gizmoManager) return;
  // Disable all gizmos
  gizmoManager.positionGizmoEnabled = false;
  gizmoManager.rotationGizmoEnabled = false;
  gizmoManager.scaleGizmoEnabled = false;
  gizmoManager.boundingBoxGizmoEnabled = false;
  stopCanvasKeyboardMode();
}

function clearSelection() {
  if (!isOrbitedMesh(gizmoManager?.attachedMesh)) {
    resetBoundingBoxVisibilityIfManuallyChanged(gizmoManager?.attachedMesh);
  }
  resetAttachedMeshIfMeshAttached();
  gizmoManager?.attachToMesh(null);
}

// Toggle which Gizmo is being used
export function toggleGizmo(gizmoType) {
  if (gizmoType === 'delete' && deleteSelectedPoint()) return;
  // The camera button's job while orbiting is just to exit orbit. Must run
  // before the "already active" / cleanup logic below: cameraButton is never
  // marked active during orbit (cameraMode stays 'play' throughout), so
  // without this the general exitGizmoState() cleanup would disconnect orbit
  // on its own, and by the time handleCameraGizmo() ran its own orbit check
  // would already see a plain camera and fall through to a play/fly toggle.
  if (gizmoType === 'camera' && isOrbitViewActive()) {
    disconnectOrbitView();
    return;
  }
  if (gizmoType === 'camera') {
    const frame = selectedCameraFrame();
    if (frame) {
      toggleCameraView(frame);
      return;
    }
    if (exitCameraPreview()) return;
  }

  // Is this gizmo already active? If so, toggle it off
  const button = document.getElementById(`${gizmoType}Button`);
  if (button?.classList.contains('active')) {
    if (gizmoType === 'camera') handleCameraGizmo();
    if (gizmoType === 'eye') {
      disconnectOrbitView();
      const prevType = orbitPreviousGizmoType;
      orbitPreviousGizmoType = null;
      const prevButton = prevType ? document.getElementById(`${prevType}Button`) : null;
      if (prevType && prevButton && !prevButton.classList.contains('active')) {
        // Skip when that tool is already live — toggling would turn it off.
        toggleGizmo(prevType);
      } else {
        setGizmoButtonActive(document.getElementById('eyeButton'), false);
        flock.scene?.getEngine()?.getRenderingCanvas()?.focus();
      }
      return;
    }
    // Turning a compatible tool off while orbiting stays in orbit.
    if (ORBIT_COMPATIBLE_GIZMOS.has(gizmoType) && isOrbitViewActive()) {
      exitTransformState();
      clearSelection();
      return;
    }
    exitGizmoState();
    // Clicking a tool off deselects whatever it had picked, rather than
    // leaving the gizmo/bounding box attached with no active tool.
    if (gizmoType !== 'camera') clearSelection();
    return;
  }

  const preserveOrbit = ORBIT_COMPATIBLE_GIZMOS.has(gizmoType) && isOrbitViewActive();
  const selectToolActive = !!document.getElementById('selectButton')?.classList.contains('active');

  // No buttons should be highlighted
  if (gizmoType === 'eye') {
    const activeBtn = document.querySelector('.gizmo-button.active');
    const prevId = activeBtn?.id ?? null;
    const prevType = prevId?.endsWith('Button') ? prevId.slice(0, -'Button'.length) : null;
    orbitPreviousGizmoType =
      prevType && ['position', 'rotation', 'scale', 'select', 'duplicate', 'delete', 'camera', 'focus'].includes(prevType)
        ? prevType
        : null;
  }
  document.querySelectorAll('.gizmo-button').forEach((btn) => {
    if (preserveOrbit && btn.id === 'eyeButton') return;
    setGizmoButtonActive(btn, false);
  });

  // If they abandoned a duplicate half way, remove listener
  if (gizmoType === 'duplicate' && activeDuplicatePickHandler) {
    exitTransformState();
    clearSelection();
    return;
  }

  exitGizmoState(preserveOrbit ? { preserveOrbit: true } : undefined); // Clean up any existing gizmo state
  // Not gated on preserveOrbit: resetAttachedMesh already keeps the orbited
  // mesh's own box lit on its own (see isOrbitedMesh), so switching tools
  // here should still clear a plain selection box even mid-orbit.
  if (gizmoType !== 'camera' && gizmoType !== 'eye') resetAttachedMeshIfMeshAttached();

  document.body.style.cursor = 'default';

  // Enable the selected gizmo
  switch (gizmoType) {
    case 'camera':
      handleCameraGizmo();
      break;
    case 'delete':
      handleDeleteGizmo(selectToolActive);
      break;
    case 'duplicate':
      handleDuplicateGizmo(selectToolActive);
      break;
    case 'select':
      handleSelectGizmo();
      break;
    case 'position':
      handlePositionGizmo();
      break;
    case 'rotation':
      handleRotationGizmo();
      break;
    case 'scale':
      handleScaleGizmo();
      break;
    case 'eye':
      handleEyeGizmo();
      break;
    /*
    case "boundingBox":
      gizmoManager.boundingBoxGizmoEnabled = true;
      break;
    case "bounds":
      _handleBoundsGizmo();
      break;
    */
    case 'focus':
      focusOnMesh();
      break;
    default:
      break;
  }
  // NOTE: canvas clicks used to retarget the gizmo here via
  // gizmoManager.usePointerToAttachGizmos = true, but that fires on raw
  // POINTERDOWN with no click-vs-drag distinction — the same pointerdown that
  // starts a drag to rotate the orbit camera would pick whatever's under the
  // cursor (often the ground) and immediately exit the gizmo. Left off, like
  // everywhere else orbit is preserved; retargeting the gizmo while orbiting
  // would need a POINTERPICK-based observer (see watchEyeGizmoRetarget) if
  // wanted back.
}

// Scale: Allow the user to scale the mesh by dragging it
function handleScaleGizmo() {
  watchClickAwayFromCanvas();
  // A locked mesh may already be attached from Select; don't let scale use it.
  detachIfAttachedMeshLocked();
  configureScaleGizmo(gizmoManager);
  onExit(() => applyScaleAxisHandles(null));
  observeDragAxis(gizmoManager.gizmos.scaleGizmo);
  {
    const usg = gizmoManager.gizmos.scaleGizmo.uniformScaleGizmo;
    if (usg?.dragBehavior) {
      const startObs = usg.dragBehavior.onDragStartObservable.add(() =>
        stopAxisKeyboard?.setAxis('all')
      );
      const endObs = usg.dragBehavior.onDragEndObservable.add(() =>
        stopAxisKeyboard?.setAxis(null)
      );
      onExit(() => {
        usg.dragBehavior.onDragStartObservable.remove(startObs);
        usg.dragBehavior.onDragEndObservable.remove(endObs);
      });
    }
  }
  {
    const sg = gizmoManager.gizmos.scaleGizmo;
    if (!sg._scaleAxisObserversRegistered) {
      sg.xGizmo.dragBehavior.onDragStartObservable.add(() => (scaleDragAxis = 'x'));
      sg.yGizmo.dragBehavior.onDragStartObservable.add(() => (scaleDragAxis = 'y'));
      sg.zGizmo.dragBehavior.onDragStartObservable.add(() => (scaleDragAxis = 'z'));
      sg.uniformScaleGizmo.dragBehavior.onDragStartObservable.add(
        () => (scaleDragAxis = 'uniform')
      );
      sg._scaleAxisObserversRegistered = true;
    }
  }

  // Highlight scale button
  const scaleButton = document.getElementById('scaleButton');
  setGizmoButtonActive(scaleButton, true);

  let savedHudAxis = null;
  const mesh = gizmoManager.attachedMesh;
  if (mesh) {
    startScaleKeyboardHandler(linkedEditTarget(mesh, 'size'), savedHudAxis, (axis) => {
      if (axis) savedHudAxis = axis;
    });
    showStatus(translate('gizmo_controls_hint'), {
      duration: 10,
      owner: 'gizmo-controls-hint',
      hint: true,
    });
  } else {
    pickMeshFromScene(
      (pickedMesh) => {
        if (!pickedMesh || pickedMesh.name === 'ground') {
          exitTransformState();
          return;
        }
        attachMeshForActiveTool(pickedMesh);
      },
      false,
      translate('select_mesh_prompt')
    );
  }

  let lastScaledMesh = gizmoManager.attachedMesh;
  const scaleObs = gizmoManager.onAttachedToMeshObservable.add((mesh) => {
    if (!mesh) {
      updateScaleBlock(linkedEditTarget(lastScaledMesh, 'size')); // update blockly block
      exitTransformState();
      gizmoManager.attachToMesh(null); // unselect
      return;
    }

    lastScaledMesh = mesh;
    startScaleKeyboardHandler(linkedEditTarget(mesh, 'size'), savedHudAxis, (axis) => {
      if (axis) savedHudAxis = axis;
    });
    showStatus(translate('gizmo_controls_hint'), {
      duration: 10,
      owner: 'gizmo-controls-hint',
      hint: true,
    });
  });

  onExit(() => gizmoManager.onAttachedToMeshObservable.remove(scaleObs));

  // Track bottom for correct visual anchoring
  let originalBottomY = 0;
  let linkedEdit = null;

  let retileFrame = null;
  let retiledScale = null;
  const cancelRetileFrame = () => {
    if (retileFrame !== null) cancelAnimationFrame(retileFrame);
    retileFrame = null;
  };
  const retileForScale = (mesh) => {
    if (!mesh || mesh.isDisposed()) return;
    const scale = `${mesh.scaling.x},${mesh.scaling.y},${mesh.scaling.z}`;
    if (scale === retiledScale) return;
    retiledScale = scale;
    flock.retileTextures(mesh);
  };

  const scaleDrag = gizmoManager.gizmos.scaleGizmo.onDragObservable.add(() => {
    const mesh = layoutGizmoTarget('size');

    // Never scale about a stale origin (see the keyboard onMove).
    if (mesh?.metadata?.shapeType === 'Group') healGroupOrigin(mesh);

    mesh.scaling.x = Math.max(0.01, mesh.scaling.x);
    mesh.scaling.y = Math.max(0.01, mesh.scaling.y);
    mesh.scaling.z = Math.max(0.01, mesh.scaling.z);

    const newBottomY = flock.getEffectiveWorldBounds(mesh).min.y;
    const deltaY = originalBottomY - newBottomY;
    if (!isMarker(mesh)) mesh.position.y += deltaY;

    const block = Blockly.getMainWorkspace().getBlockById(
      (linkedEdit?.owner ?? mesh)?.metadata?.blockKey
    );
    if (gizmoManager.scaleGizmoEnabled) {
      switch (block?.type) {
        case 'create_capsule':
        case 'create_cylinder':
        case 'create_ring': {
          // Babylon has no independent depth here, so whichever horizontal
          // handle was dragged drives both X and Z.
          const diameter = scaleDragAxis === 'z' ? mesh.scaling.z : mesh.scaling.x;
          mesh.scaling.x = diameter;
          mesh.scaling.z = diameter;
          break;
        }
        case 'create_3d_text': {
          // The depth handle changes depth only; any other handle changes the
          // letter size, keeping the two size axes equal and depth locked.
          const horizontal = block.getFieldValue('HORIZONTAL') === 'TRUE';
          const depthAxis = horizontal ? 'y' : 'z';
          const heightAxis = horizontal ? 'z' : 'y';
          if (scaleDragAxis === depthAxis) {
            mesh.scaling.x = 1;
            mesh.scaling[heightAxis] = 1;
          } else if (scaleDragAxis) {
            const sizeScale =
              scaleDragAxis === heightAxis ? mesh.scaling[heightAxis] : mesh.scaling.x;
            mesh.scaling.x = sizeScale;
            mesh.scaling[heightAxis] = sizeScale;
            mesh.scaling[depthAxis] = textOrigScale[depthAxis];
          }
          break;
        }
      }
    }
    linkedEdit?.update();

    // Re-tile textures live so materials don't stretch while dragging.
    if (retileFrame === null) {
      retileFrame = requestAnimationFrame(() => {
        retileFrame = null;
        retileForScale(mesh);
      });
    }
  });

  onExit(() => gizmoManager.gizmos.scaleGizmo.onDragObservable.remove(scaleDrag));
  onExit(cancelRetileFrame);
  onExit(() => {
    linkedEdit?.end();
    linkedEdit = null;
  });

  const scaleDragStart = gizmoManager.gizmos.scaleGizmo.onDragStartObservable.add(() => {
    const mesh = layoutGizmoTarget('size');
    linkedEdit = flock._beginLinkedEdit?.(mesh, 'size') ?? null;
    const blockMesh = linkedEdit?.owner ?? mesh;
    flock.ensureUniqueGeometry(mesh);
    markCombineFrames(blockMesh);
    cancelRetileFrame();
    retiledScale = `${mesh.scaling.x},${mesh.scaling.y},${mesh.scaling.z}`;
    originalBottomY = flock.getEffectiveWorldBounds(mesh).min.y;
    textOrigScale = mesh.scaling.clone();
    scaleDragAxis = null;

    const motionType = isBodyAlive(mesh.physics) ? mesh.physics.getMotionType() : undefined;
    mesh.savedMotionType = motionType;

    if (motionType != null && motionType !== flock.BABYLON.PhysicsMotionType.ANIMATED) {
      mesh.physics.setMotionType(flock.BABYLON.PhysicsMotionType.ANIMATED);
      mesh.physics.disablePreStep = false;
    }

    const creationBlock = meshMap[blockMesh?.metadata?.blockKey];
    if (creationBlock) {
      if (creationBlock.type === 'create_group') {
        highlightBlockById(Blockly.getMainWorkspace(), creationBlock);
      } else {
        highlightBlockById(
          Blockly.getMainWorkspace(),
          findOrCreateResizeBlock(blockMesh) ?? creationBlock
        );
      }
    }
    if (mesh?.metadata?.shapeType === 'Group') {
      healGroupOrigin(mesh);
    }
  });

  onExit(() => gizmoManager.gizmos.scaleGizmo.onDragStartObservable.remove(scaleDragStart));

  const scaleDragEnd = gizmoManager.gizmos.scaleGizmo.onDragEndObservable.add(() => {
    const dragged = layoutGizmoTarget('size');
    scaleDragAxis = null;
    cancelRetileFrame();
    retileForScale(dragged);

    if (dragged.savedMotionType != null && isBodyAlive(dragged.physics)) {
      dragged.physics.setMotionType(dragged.savedMotionType);
    }
    const bottomY = linkedEdit ? linkedEdit.ownerBottom : originalBottomY;
    const mesh = linkedEdit?.end() ?? dragged;
    linkedEdit = null;
    updateScaleBlock(mesh, bottomY);
  });

  onExit(() => gizmoManager.gizmos.scaleGizmo.onDragEndObservable.remove(scaleDragEnd));
}

// Dim non-selected axis gizmo handles; pass axis=null to restore all to full opacity.
function highlightGizmoAxis(gizmo, axis) {
  const map = { x: gizmo?.xGizmo, y: gizmo?.yGizmo, z: gizmo?.zGizmo };
  Object.entries(map).forEach(([key, g]) => {
    if (g?._coloredMaterial) {
      g._coloredMaterial.alpha = !axis || axis === key || axis === 'all' ? 1 : 0.2;
    }
  });
}

// Highlight the HUD and gizmo handles while a drag handle is active.
function observeDragAxis(gizmo) {
  for (const axisKey of ['x', 'y', 'z']) {
    const g = gizmo?.[`${axisKey}Gizmo`];
    if (!g?.dragBehavior) continue;
    const startObs = g.dragBehavior.onDragStartObservable.add(() =>
      stopAxisKeyboard?.setAxis(axisKey)
    );
    const endObs = g.dragBehavior.onDragEndObservable.add(() => stopAxisKeyboard?.setAxis(null));
    onExit(() => {
      g.dragBehavior.onDragStartObservable.remove(startObs);
      g.dragBehavior.onDragEndObservable.remove(endObs);
    });
  }
}

// Rotation: Allow the user to rotate the mesh by dragging it
// With the rotate tool, a click anywhere inside a collection's bounds turns
// the collection, unless something nearer was hit.
function collectionUnderPointer(pickedPoint = null, x = flock.scene.pointerX, y = flock.scene.pointerY) {
  const camera = flock.scene.activeCamera;
  if (!camera) return null;
  const ray = flock.scene.createPickingRay(x, y, null, camera);
  const reach = pickedPoint
    ? flock.BABYLON.Vector3.Distance(ray.origin, pickedPoint)
    : Infinity;
  return flock._collectionAtRay?.(ray, reach) ?? null;
}

function handleRotationGizmo() {
  watchClickAwayFromCanvas();
  // A locked mesh may already be attached from Select; don't let rotation use it.
  configureRotationGizmo(gizmoManager);
  detachIfAttachedMeshLocked({ rotating: true });
  observeDragAxis(gizmoManager.gizmos.rotationGizmo);

  // Show that rotation is active
  const rotationButton = document.getElementById('rotationButton');
  setGizmoButtonActive(rotationButton, true);

  // Default to Y on a fresh activation (most rotations are about the vertical
  // axis); once the user picks a different axis, re-attaching to another mesh
  // within this same activation keeps that choice instead of resetting.
  let savedHudAxis = 'y';
  const mesh = gizmoManager.attachedMesh;
  if (mesh) {
    startRotateKeyboardHandler(linkedEditTarget(mesh, 'rotation'), savedHudAxis, (axis) => {
      if (axis) savedHudAxis = axis;
    });
    if (!isTargetCameraFrame(mesh)) {
      showStatus(translate('gizmo_controls_hint'), {
        duration: 10,
        owner: 'gizmo-controls-hint',
        hint: true,
      });
    }
  } else {
    pickMeshFromScene(
      (pickedMesh, pickedPoint, x, y) => {
        const turner = collectionUnderPointer(pickedPoint, x, y);
        if (turner && !flock._turnerFor?.(pickedMesh)) pickedMesh = turner;
        if (!pickedMesh || pickedMesh.name === 'ground') {
          exitTransformState();
          return;
        }
        attachMeshForActiveTool(pickedMesh);
      },
      false,
      translate('select_mesh_prompt')
    );
  }

  let lastRotatedMesh = gizmoManager.attachedMesh;

  const rotateObs = gizmoManager.onAttachedToMeshObservable.add((mesh) => {
    if (!mesh) {
      const rotated = linkedEditTarget(lastRotatedMesh, 'rotation');
      if (!keepsTransformInParts(rotated) && !isTargetCameraFrame(rotated)) {
        updateRotationBlock(rotated); // properly update block if they click out
      }
      updateChildBlockRotations(rotated);
      exitTransformState();
      gizmoManager.attachToMesh(null);
      return;
    }

    lastRotatedMesh = mesh;

    if (!isTargetCameraFrame(mesh)) {
      showStatus(translate('gizmo_controls_hint'), {
        duration: 10,
        owner: 'gizmo-controls-hint',
        hint: true,
      });
    }
    startRotateKeyboardHandler(linkedEditTarget(mesh, 'rotation'), savedHudAxis, (axis) => {
      if (axis) savedHudAxis = axis;
    });
  });

  onExit(() => gizmoManager.onAttachedToMeshObservable.remove(rotateObs));
  onExit(() => applyRotationHandles(null));

  let linkedEdit = null;
  onExit(() => {
    linkedEdit?.end();
    linkedEdit = null;
    releasePrefabBodies();
  });

  const rotDragStart = gizmoManager.gizmos.rotationGizmo.onDragStartObservable.add(() => {
    const mesh = layoutGizmoTarget('rotation');
    if (!mesh) return;
    drivePrefabBodies(mesh);
    linkedEdit = flock._beginLinkedEdit?.(mesh, 'rotation') ?? null;
    const blockMesh = linkedEdit?.owner ?? mirrorSourceOf(mesh) ?? mesh;
    markCombineFrames(blockMesh);
    if (flock._isCollectionTurner?.(blockMesh)) holdCollectionBlock(blockMesh);

    if (keepsTransformInParts(blockMesh) || isTargetCameraFrame(blockMesh)) {
      const ownerBlock = meshMap[blockMesh.metadata?.blockKey];
      if (ownerBlock) highlightBlockById(Blockly.getMainWorkspace(), ownerBlock);
    } else {
      const rotateBlock = findOrCreateRotateBlock(blockMesh);
      if (rotateBlock) {
        highlightBlockById(Blockly.getMainWorkspace(), rotateBlock);
      }
    }

    if (!isBodyAlive(mesh.physics)) return;

    const motionType = mesh.physics.getMotionType();
    mesh.savedMotionType = motionType;

    if (motionType !== flock.BABYLON.PhysicsMotionType.ANIMATED) {
      mesh.physics.setMotionType(flock.BABYLON.PhysicsMotionType.ANIMATED);
      mesh.physics.disablePreStep = false;
    }
  });

  onExit(() => gizmoManager.gizmos.rotationGizmo.onDragStartObservable.remove(rotDragStart));

  const rotDrag = gizmoManager.gizmos.rotationGizmo.onDragObservable.add(() => {
    flock._applyCollectionTurn?.(layoutGizmoTarget('rotation'));
    linkedEdit?.update();
    syncMirrorsDuringDrag(linkedEdit?.owner ?? layoutGizmoTarget('rotation'));
  });

  onExit(() => gizmoManager.gizmos.rotationGizmo.onDragObservable.remove(rotDrag));

  const rotDragEnd = gizmoManager.gizmos.rotationGizmo.onDragEndObservable.add(function () {
    releasePrefabBodies();
    let mesh = layoutGizmoTarget('rotation');
    while (mesh?.parent && !mesh.parent.physics) {
      mesh = mesh.parent;
    }

    // Is there any physics to restore?
    if (isBodyAlive(mesh?.physics) && mesh.savedMotionType != null) {
      mesh.physics.setMotionType(mesh.savedMotionType);
    }

    const owner = linkedEdit?.end();
    linkedEdit = null;
    if (owner) mesh = owner;
    syncMirrorsDuringDrag(mesh);
    mesh = mirrorSourceOf(mesh) ?? mesh;

    // Write all three Euler values: one gizmo ring rotates about a world
    // axis, which a single YawPitchRoll value generally cannot represent, so
    // writing one axis would disagree with the mesh and jump on re-run.
    // A group's orientation lives in its members (see below), so no
    // rotate_to is written for the group itself - that would apply twice.
    const rotated = owner ?? layoutGizmoTarget('rotation');
    if (isCombine(rotated)) {
      syncCombineParts(rotated);
      return;
    }
    if (mesh?.metadata?.shapeType !== 'Group' && !isTargetCameraFrame(mesh)) {
      updateRotationBlock(mesh);
    }
    updateChildBlockRotations(mesh);
  });

  onExit(() => gizmoManager.gizmos.rotationGizmo.onDragEndObservable.remove(rotDragEnd));
}

// Without snap, members keep following the exact group rotation and only
// their blocks update, so a multi-step session doesn't accumulate rounding.
// Their live updates stay suppressed until the session's final snap: per-step
// clearing races Blockly's late events, which then snap anyway. The final
// snap lifts it at once, as late events then only reapply the snapped pose
// and an immediate undo must not be dropped.
const rotationSessionBlockIds = new Set();

export function updateChildBlockRotations(mesh, { snap = true } = {}) {
  if (isPrefab(mesh)) {
    const block = meshMap[mesh.metadata.blockKey];
    if (block && !block.disposed) {
      inEventGroup(() => setBlockAxisValue(block, 'ROTATE_Y', getMeshRotationInDegrees(mesh).y));
    }
    return;
  }
  // Only groups persist orientation in their members. Other children's
  // rotations are relative to their parent, so they just follow it.
  if (mesh?.metadata?.shapeType !== 'Group') return;
  const rootKey = mesh.metadata.blockKey;
  const children = mesh.getChildMeshes(false);
  const seenKeys = new Set();
  const suppressDuringSession = (block) => {
    if (snap || !block || block.disposed) return;
    suppressBlockLiveUpdates(block.id);
    rotationSessionBlockIds.add(block.id);
  };

  children.forEach((child) => {
    const key = child?.metadata?.blockKey;
    if (!key || key === rootKey || seenKeys.has(key)) return;
    seenKeys.add(key);

    if (isCombine(child)) {
      syncCombineParts(child);
      return;
    }

    suppressDuringSession(meshMap[key]);
    const rotateBlock = findOrCreateRotateBlock(child);
    suppressDuringSession(rotateBlock);
    const childParent = child.parent;
    child.setParent(null);
    let rotation;
    let pos;
    try {
      rotation = memberRotationInDegrees(child);
      // A rotated group moves its members: persist world positions too, read
      // in the same unparented window, or re-run restores them unrotated.
      pos = readBlockPosition(child, meshMap[key]);
    } finally {
      child.setParent(childParent);
    }

    setInitialRotationValues(rotateBlock, rotation, { decimals: MEMBER_ROTATION_DECIMALS });
    let memberBlock = null;
    if (pos) {
      memberBlock = meshMap[key];
      if (memberBlock && !memberBlock.disposed) {
        writePositionToBlock(memberBlock, pos, { decimals: MEMBER_DECIMALS });
      }
    }
    // Snap live onto the rounded blocks: set the world orientation while
    // unparented, then re-anchor the position to the rounded base.
    if (snap && (rotateBlock || memberBlock)) {
      const parent = child.parent;
      child.setParent(null);
      try {
        if (rotateBlock && !rotateBlock.disposed) {
          const r = getInitialRotationValues(rotateBlock);
          if ([r.x, r.y, r.z].every(Number.isFinite)) {
            child.rotationQuaternion = flock.eulerDegreesToQuat(r.x, r.y, r.z);
          }
        }
        if (memberBlock && !memberBlock.disposed) {
          const p = getXYZFromBlock(memberBlock);
          const live = readBlockPosition(child, memberBlock);
          const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
          placeAtBlockPosition(child, memberBlock, {
            x: num(p.x, live.x),
            y: num(p.y, live.y),
            z: num(p.z, live.z),
          });
        }
        flock.updatePhysics?.(child);
      } finally {
        child.setParent(parent);
      }
    }
  });

  if (!snap) return;
  for (const id of rotationSessionBlockIds) unsuppressBlockLiveUpdates(id);
  rotationSessionBlockIds.clear();

  // Rotating re-shapes the content bounds - re-centre the origin so the next
  // transform starts from a consistent pivot.
  flock.recomputeGroupGeometry(mesh);
}

// Position: Allow the user to move the mesh by dragging it
function handlePositionGizmo() {
  watchClickAwayFromCanvas();
  // A locked mesh may already be attached from Select; don't let move use it.
  detachIfAttachedMeshLocked();
  configurePositionGizmo(gizmoManager);
  observeDragAxis(gizmoManager.gizmos.positionGizmo);

  // Highlight the move button
  const positionButton = document.getElementById('positionButton');
  setGizmoButtonActive(positionButton, true);

  let keyboardAttachedMesh = null;
  let savedHudAxis = null;
  const startShapeKeyboard = (mesh) =>
    startMoveKeyboardHandler(linkedEditTarget(mesh, 'position'), savedHudAxis, (axis) => {
      if (axis) savedHudAxis = axis;
    });

  // On a shape in edit mode, a selected point or face takes over the gizmo
  // and keys from the whole shape.
  let freeformEditor = null;
  const applyFreeformSelection = (mesh, selection) => {
    const positionGizmo = gizmoManager.gizmos.positionGizmo;
    if (selection?.kind === 'point') {
      positionGizmo.attachedNode = freeformEditor.pointNode;
      startFreeformKeyboard(freeformEditor, 'point');
    } else if (selection?.kind === 'face') {
      positionGizmo.attachedNode = null;
      startFreeformKeyboard(freeformEditor, 'face');
    } else {
      positionGizmo.attachedMesh = mesh;
      applyPositionHandles(mesh);
      startShapeKeyboard(mesh);
    }
  };
  const releaseFreeformEditor = () => {
    if (!freeformEditor) return;
    freeformEditor.onSelectionChange = null;
    freeformEditor.select(null);
    freeformEditor = null;
  };
  const watchFreeformSelection = (mesh) => {
    releaseFreeformEditor();
    freeformEditor = freeformEditorFor(mesh);
    if (freeformEditor) {
      freeformEditor.onSelectionChange = (selection) => applyFreeformSelection(mesh, selection);
    }
  };
  onExit(releaseFreeformEditor);
  // Re-ticking edit gives the same mesh a new editor, and attaching an
  // already-attached mesh never reaches the watch above, so rebind here.
  const selectFreeformHandle = (handle) => {
    if (gizmoManager.attachedMesh !== handle.editor.mesh) {
      gizmoManager.attachToMesh(handle.editor.mesh);
    }
    if (freeformEditor !== handle.editor) watchFreeformSelection(handle.editor.mesh);
    handle.editor.select(handle.selection);
  };

  // Clicking a handle selects it; clicking the shape itself goes back to
  // moving the whole shape. Handle presses never reach onPointerObservable:
  // the utility layer claims them first.
  const freeformHandleObserver = flock.scene.onPrePointerObservable.add((pointerInfo) => {
    if (pointerInfo.type !== flock.BABYLON.PointerEventTypes.POINTERDOWN) return;
    if (pointerInfo.event?.button !== 0) return;
    const handle = freeformHandleAt(flock.scene.pointerX, flock.scene.pointerY);
    if (handle) selectFreeformHandle(handle);
  });
  const freeformShapeObserver = flock.scene.onPointerObservable.add((pointerInfo) => {
    if (pointerInfo.type !== flock.BABYLON.PointerEventTypes.POINTERPICK) return;
    if (pointerInfo.event?.button !== 0) return;
    if (freeformEditor && pointerInfo.pickInfo?.pickedMesh === freeformEditor.mesh) {
      freeformEditor.select(null);
    }
  });
  onExit(() => {
    flock.scene?.onPrePointerObservable.remove(freeformHandleObserver);
    flock.scene?.onPointerObservable.remove(freeformShapeObserver);
  });

  const activatePositionKeyboardForMesh = (mesh) => {
    if (!mesh) {
      exitTransformState();
      return;
    }

    if (keyboardAttachedMesh === mesh) return;
    keyboardAttachedMesh = mesh;

    applyPositionHandles(mesh);
    watchFreeformSelection(mesh);
    if (isUntargetedCameraFrame(mesh)) {
      stopAxisKeyboard?.();
      stopAxisKeyboard = null;
      showStatus(translate('camera_needs_target_hint'), {
        duration: 10,
        owner: 'gizmo-controls-hint',
        hint: true,
      });
    } else {
      showStatus(translate('gizmo_controls_hint'), {
        duration: 10,
        owner: 'gizmo-controls-hint',
        hint: true,
      });
      startShapeKeyboard(mesh);
    }

    const blockKey = linkedEditTarget(mesh, 'position')?.metadata?.blockKey;
    const blockId = blockKey ? meshMap[blockKey] : null;
    if (!blockId) return;

    highlightBlockById(Blockly.getMainWorkspace(), blockId);
  };

  const posObs = gizmoManager.onAttachedToMeshObservable.add((mesh) => {
    if (!mesh && selectedUIControl()) return;
    deselectUIControl();
    activatePositionKeyboardForMesh(mesh);
  });

  onExit(() => gizmoManager.onAttachedToMeshObservable.remove(posObs));
  onExit(() => applyPositionHandles(null));

  const selectUIControlForMove = (control) => {
    cleanupScenePick();
    stopAxisKeyboard?.();
    stopAxisKeyboard = null;
    keyboardAttachedMesh = null;
    releaseFreeformEditor();
    selectUIControl(control, {
      axisColors: AXIS_HEX,
      onMove: (position) =>
        showStatus(positionStatus(position, ['x', 'y']), {
          duration: 10,
          owner: 'position-readout',
        }),
      onConfirm: () => {
        exitTransformState();
        document.getElementById('positionButton')?.focus();
      },
      onCancel: () => {
        exitTransformState();
        document.getElementById('positionButton')?.focus();
      },
      onLost: () => exitTransformState(),
    });
    if (gizmoManager.attachedMesh) gizmoManager.attachToMesh(null);
    const blockId = control.metadata.blockKey;
    highlightBlockById(Blockly.getMainWorkspace(), Blockly.getMainWorkspace()?.getBlockById(blockId));
    showStatus(translate('ui_control_gizmo_hint'), {
      duration: 10,
      owner: 'gizmo-controls-hint',
      hint: true,
    });
  };
  onExit(deselectUIControl);

  const canvas = flock.scene.getEngine().getRenderingCanvas();
  const onUIControlPointerDown = (event) => {
    if (event.button !== 0) return;
    if (event.target !== canvas && !event.target?.closest?.('[data-flock-twin]')) return;
    const rect = canvas.getBoundingClientRect();
    const control = uiControlAt(event.clientX - rect.left, event.clientY - rect.top);
    if (!control) return;
    event.stopPropagation();
    event.preventDefault();
    selectUIControlForMove(control);
    dragSelectedUIControl(event);
  };
  let savedCursors = null;
  const restoreCursors = () => {
    if (!savedCursors) return;
    flock.scene.defaultCursor = savedCursors.defaultCursor;
    flock.scene.hoverCursor = savedCursors.hoverCursor;
    savedCursors = null;
  };
  const onUIControlPointerMove = (event) => {
    if (event.target !== canvas) return;
    const rect = canvas.getBoundingClientRect();
    const over = !!uiControlAt(event.clientX - rect.left, event.clientY - rect.top);
    if (over && !savedCursors) {
      savedCursors = {
        defaultCursor: flock.scene.defaultCursor,
        hoverCursor: flock.scene.hoverCursor,
      };
      flock.scene.defaultCursor = 'move';
      flock.scene.hoverCursor = 'move';
    } else if (!over) {
      restoreCursors();
    }
  };
  document.addEventListener('pointerdown', onUIControlPointerDown, true);
  canvas.parentElement?.addEventListener('pointermove', onUIControlPointerMove, true);
  onExit(() => {
    document.removeEventListener('pointerdown', onUIControlPointerDown, true);
    canvas.parentElement?.removeEventListener('pointermove', onUIControlPointerMove, true);
    restoreCursors();
  });

  const mesh = gizmoManager.attachedMesh;
  if (mesh) {
    activatePositionKeyboardForMesh(mesh);
  } else {
    pickMeshFromScene(
      (pickedMesh, _pickedPoint, x, y) => {
        const handle = x == null ? null : freeformHandleAt(x, y);
        if (handle) {
          selectFreeformHandle(handle);
          return;
        }
        const uiControl = x == null ? null : uiControlAt(x, y);
        if (uiControl) {
          selectUIControlForMove(uiControl);
          return;
        }
        if (!pickedMesh || pickedMesh.name === 'ground') {
          exitTransformState();
          return;
        }
        if (pickedMesh.parent) {
          pickedMesh = getRootMesh(pickedMesh.parent);
        }
        gizmoManager.attachToMesh(pickedMesh);
      },
      false,
      translate('select_mesh_prompt')
    );
  }

  let dragStartPosition = null;
  let restoreCameraTarget = null;
  let linkedEdit = null;
  let groundFollow = null;
  onExit(() => {
    linkedEdit?.end();
    linkedEdit = null;
  });
  const posDragStart = gizmoManager.gizmos.positionGizmo.onDragStartObservable.add(() => {
    if (freeformEditor?.selection?.kind === 'point') {
      freeformEditor.beginPointDrag();
      return;
    }
    const mesh = gizmoManager.attachedMesh;
    if (!mesh) return;
    drivePrefabBodies(mesh);
    dragStartPosition = mesh.getAbsolutePosition().clone();
    linkedEdit = flock._beginLinkedEdit?.(mesh, 'position') ?? null;
    groundFollow = linkedEdit ? null : followGround(mesh);
    restoreCameraTarget = holdCameraTargetDuringDrag(mesh);
    if (isTargetCameraFrame(mesh)) flock._releaseFollowCameraLimits(mesh.metadata.camera);

    const motionType = isBodyAlive(mesh.physics) ? mesh.physics.getMotionType() : undefined;
    mesh.savedMotionType = motionType;

    if (motionType != null && motionType !== flock.BABYLON.PhysicsMotionType.ANIMATED) {
      mesh.physics.setMotionType(flock.BABYLON.PhysicsMotionType.ANIMATED);
      mesh.physics.disablePreStep = false;
    }
  });

  onExit(() => gizmoManager.gizmos.positionGizmo.onDragStartObservable.remove(posDragStart));

  const posDrag = gizmoManager.gizmos.positionGizmo.onDragObservable.add(() => {
    if (freeformEditor?.selection?.kind === 'point') {
      freeformEditor.dragPointTo(freeformEditor.pointNode.getAbsolutePosition());
      return;
    }
    groundFollow?.();
    linkedEdit?.update();
    syncMirrorsDuringDrag(linkedEdit?.owner ?? gizmoManager.attachedMesh);
  });

  onExit(() => gizmoManager.gizmos.positionGizmo.onDragObservable.remove(posDrag));
  onExit(() => {
    restoreCameraTarget?.();
    restoreCameraTarget = null;
    releasePrefabBodies();
  });

  const posDragEnd = gizmoManager.gizmos.positionGizmo.onDragEndObservable.add(function () {
    if (freeformEditor?.selection?.kind === 'point') {
      freeformEditor.endPointDrag();
      return;
    }
    const dragged = gizmoManager.attachedMesh;
    groundFollow = null;
    restoreCameraTarget?.();
    restoreCameraTarget = null;
    releasePrefabBodies();

    if (dragged.savedMotionType != null && isBodyAlive(dragged.physics)) {
      dragged.physics.setMotionType(dragged.savedMotionType);
    }
    const mesh = linkedEdit?.end() ?? dragged;
    if (linkedEdit) dragStartPosition = linkedEdit.ownerFrom;
    linkedEdit = null;
    mesh.computeWorldMatrix(true);
    if (isTargetCameraFrame(mesh) && mesh.metadata.camera) {
      mesh.metadata.camera.setPosition(mesh.getAbsolutePosition().clone());
      flock._settleFollowCameraLimits(mesh.metadata.camera);
    }

    const block = meshMap[mesh?.metadata?.blockKey];

    // One event group so the whole move — the moved mesh's block plus any
    // parented children's blocks — is a single undo.
    const groupId = Blockly.utils.idGenerator.genUid();
    Blockly.Events.setGroup(groupId);
    try {
      if (block && !block.disposed && isTargetCameraFrame(mesh)) {
        writeCameraOffsetToBlock(block, mesh, mesh.getAbsolutePosition());
        updateChildBlockPositions(mesh);
      } else {
        commitMoveToBlocks(mesh, dragStartPosition);
      }
    } finally {
      dragStartPosition = null;
      Blockly.Events.setGroup(false);
    }
  });

  onExit(() => gizmoManager.gizmos.positionGizmo.onDragEndObservable.remove(posDragEnd));
}

// Bounds: Allow the user to move the mesh
// Legacy?
function _handleBoundsGizmo() {
  gizmoManager.boundingBoxGizmoEnabled = true;
  gizmoManager.boundingBoxDragBehavior.onDragStartObservable.add(function () {
    const mesh = gizmoManager.attachedMesh;

    if (!isBodyAlive(mesh?.physics)) return;

    const motionType = mesh.physics.getMotionType();
    mesh.savedMotionType = motionType;

    if (motionType != null && motionType !== flock.BABYLON.PhysicsMotionType.STATIC) {
      mesh.physics.setMotionType(flock.BABYLON.PhysicsMotionType.STATIC);
      mesh.physics.disablePreStep = false;
    }

    const block = meshMap[mesh?.metadata?.blockKey];
    highlightBlockById(Blockly.getMainWorkspace(), block);
  });

  gizmoManager.boundingBoxDragBehavior.onDragEndObservable.add(function () {
    const mesh = gizmoManager.attachedMesh;

    if (mesh.savedMotionType != null && isBodyAlive(mesh.physics)) {
      mesh.physics.setMotionType(mesh.savedMotionType);
    }

    mesh.computeWorldMatrix(true);

    const block = meshMap[mesh?.metadata?.blockKey];

    if (block && !block.disposed) {
      const blockPosition = blockPositionOf(mesh);
      writePositionToBlock(block, blockPosition);
    }
  });
}

// Select: Allow the user to select a mesh by clicking on it
function handleSelectGizmo() {
  watchClickAwayFromCanvas();
  setGizmoButtonActive(document.getElementById('selectButton'), true);

  function applySelection(pickedMesh, pickedPoint) {
    applyMeshSelection(pickedMesh, pickedPoint);
    // A pick can land on a child; the attached mesh is the root owning the block.
    const attached = gizmoManager.attachedMesh;
    if (attached) {
      showStatus(positionStatus(blockPositionOf(attached)), {
        duration: 10,
        owner: 'position-readout',
      });
    }
    setTimeout(() => {
      if (!getCanvasCircle()) document.body.style.cursor = 'crosshair';
    }, 0);
  }

  // Use helper function to pick the mesh
  pickMeshFromScene(applySelection, true, translate('select_mesh_prompt'));
}

// Duplicate: Create a copy of the selected mesh and its corresponding block,
// and allow the user to place it by clicking on the canvas
function handleDuplicateGizmo(selectToolActive = false) {
  // Set button active state
  const duplicateButton = document.getElementById('duplicateButton');
  setGizmoButtonActive(duplicateButton, true);

  // Only a mesh picked with the select tool is duplicated straight away
  if (!selectToolActive && gizmoManager.attachedMesh) clearSelection();
  if (!gizmoManager.attachedMesh) {
    pickMeshFromScene(
      (pickedMesh) => {
        if (!pickedMesh || pickedMesh.name === 'ground') {
          exitTransformState();
          return;
        }
        attachMeshForActiveTool(pickedMesh);
        startDuplicatePlacement();
      },
      false,
      translate('select_mesh_duplicate_prompt')
    );
    return;
  }

  // Place the duplicate
  startDuplicatePlacement();
}

// Delete: Remove the selected mesh and its corresponding block
function handleDeleteGizmo(selectToolActive = false) {
  watchClickAwayFromCanvas();
  // Highlight the button
  setGizmoButtonActive(document.getElementById('deleteButton'), true);

  function applyDelete(pickedMesh) {
    if (!pickedMesh || pickedMesh.name === 'ground') {
      setTimeout(() => {
        if (document.getElementById('deleteButton')?.classList.contains('active')) {
          pickMeshFromScene(applyDelete, false, translate('select_mesh_delete_prompt'));
        }
      }, 0);
      return;
    }
    const blockKey = findOwnerWithBlockId(pickedMesh)?.metadata?.blockKey;
    const blockId = meshBlockIdMap[blockKey];
    deleteBlockWithUndo(blockId);
    setTimeout(() => {
      if (document.getElementById('deleteButton')?.classList.contains('active')) {
        pickMeshFromScene(applyDelete, false, translate('select_mesh_delete_prompt'));
      }
    }, 0);
  }

  // Only a mesh picked with the select tool is deleted instantly
  const attached = gizmoManager.attachedMesh;
  if (selectToolActive && attached && !isOrbitedMesh(attached)) {
    applyDelete(attached);
    return;
  }
  if (attached) clearSelection();

  // Explain how to delete
  pickMeshFromScene(applyDelete, false, translate('select_mesh_delete_prompt'));
}

const isTouchDevice = () =>
  'ontouchstart' in window ||
  navigator.maxTouchPoints > 0 ||
  window.matchMedia('(pointer: coarse)').matches;

// Camera: Toggle between play and fly camera modes
function handleCameraGizmo() {
  // If orbit-view is active, the camera button's job is just to exit orbit
  // and return to whichever camera was active before it — the player's
  // follow camera if that's what was showing, not a fly/play toggle on top
  // (cameraMode is always 'play' during orbit, so that toggle would always
  // land on the fly camera regardless of what was really active before).
  if (flock.scene.activeCamera?.metadata?.orbitView) {
    disconnectOrbitView();
    return;
  }
  if (exitCameraPreview()) return;
  toggleFlyMode();
}

function toggleFlyMode({ hint = true } = {}) {
  const cameraButton = document.getElementById('cameraButton');
  resumedEditorCamera = null;

  if (cameraMode === 'play') {
    cameraMode = 'fly';
    flock.inputManager?.setInputOwner('editor');
    if (hint) {
      showStatus(
        translate(isTouchDevice() ? 'fly_camera_instructions_touch' : 'fly_camera_instructions'),
        { duration: 15, owner: 'camera', hint: true }
      );
    }
    setGizmoButtonActive(cameraButton, true);
  } else {
    cameraMode = 'play';
    flock.inputManager?.setInputOwner('project');
    setGizmoButtonActive(cameraButton, false);
  }

  const currentCamera = flock.scene.activeCamera;
  currentCamera.detachControl();

  flock.scene.activeCamera = flock.savedCamera;
  flock.savedCamera = currentCamera;
  // Focus the canvas so you can use the camera controls
  const canvas = flock.scene.getEngine().getRenderingCanvas();
  flock.scene.activeCamera.attachControl(canvas, false);
  canvas.focus();
}

function turnOffAllGizmos() {
  if (!gizmoManager) return;
  resetBoundingBoxVisibilityIfManuallyChanged(gizmoManager.attachedMesh);
  resetAttachedMeshIfMeshAttached();
  gizmoManager.attachToMesh(null);
  disableGizmos();
}

// Add undo handler to clean up DO sections when undoing block creation
function addUndoHandler() {
  const workspace = Blockly.getMainWorkspace();

  if (workspace._gizmoUndoHandlerRegistered) return;
  workspace._gizmoUndoHandlerRegistered = true;

  workspace.addChangeListener(function (event) {
    if (event.type === Blockly.Events.BLOCK_DELETE && event.oldJson) {
      const deletedBlockId = event.blockId;

      // Check if this was a gizmo-created block
      if (gizmoCreatedBlocks.has(deletedBlockId)) {
        const blockInfo = gizmoCreatedBlocks.get(deletedBlockId);
        const { parentId, createdDoSection, timestamp } = blockInfo;

        // Remove from tracking
        gizmoCreatedBlocks.delete(deletedBlockId);

        // If this block created the DO section, check if we should remove it
        if (createdDoSection) {
          const parentBlock = workspace.getBlockById(parentId);
          if (parentBlock) {
            const doInput = parentBlock.getInput('DO');

            // Check if DO section is now empty or only contains blocks created after this one
            let shouldRemoveDoSection = true;
            if (doInput && doInput.connection.targetBlock()) {
              let currentBlock = doInput.connection.targetBlock();

              // Check all blocks in the DO section
              while (currentBlock) {
                const blockInfo = gizmoCreatedBlocks.get(currentBlock.id);

                // If there's a block that wasn't created by gizmos, or was created before this block, keep DO section
                if (!blockInfo || blockInfo.timestamp < timestamp) {
                  shouldRemoveDoSection = false;
                  break;
                }

                currentBlock = currentBlock.getNextBlock();
              }
            }

            // Remove DO section if it should be removed
            if (shouldRemoveDoSection && isDoOpen(parentBlock)) {
              // Mirror toggleDoBlock so the mutator button reverts to "+".
              if (typeof parentBlock.toggleDoBlock === 'function') {
                parentBlock.toggleDoBlock();
              } else {
                parentBlock.removeInput('DO');
              }
            }
          }
        }
      }
    }
  });
}

// While eye is the only active gizmo, clicking a different mesh in the
// canvas switches the orbit target to it instead of doing nothing. Once
// another gizmo (position/rotation/scale/...) is also active, this stays out
// of the way — that combination no longer retargets on a raw canvas click
// (see toggleGizmo's preserveOrbit handling), since a drag to rotate the
// orbit camera would trip the same pointerdown and exit the gizmo.
function watchEyeGizmoRetarget() {
  const scene = flock.scene;
  if (!scene) return;
  if (orbitRetargetObserver) scene.onPointerObservable.remove(orbitRetargetObserver);
  orbitRetargetObserver = scene.onPointerObservable.add((event) => {
    if (event.type !== flock.BABYLON.PointerEventTypes.POINTERPICK) return;
    if (!isEyeGizmoAlone()) return;
    if (!scene.activeCamera?.metadata?.orbitView) return;
    if (isPositionPickActive()) return;

    const target = orbitRetargetMesh(event.pickInfo?.pickedMesh);
    if (target) retargetOrbitView(target); // re-registers this observer for the new target
  });
  scheduleEyeKeyboardMode();
}

function isEyeGizmoAlone() {
  return !document.querySelector('.gizmo-button.active:not(#eyeButton)');
}

function orbitRetargetMesh(pickedMesh) {
  if (!pickedMesh || pickedMesh.name === 'ground') return null;
  if (pickedMesh.parent) pickedMesh = getRootMesh(pickedMesh.parent);
  if (!pickedMesh || pickedMesh === window.orbitMesh) return null;
  return pickedMesh;
}

function retargetOrbitView(mesh) {
  disconnectOrbitView();
  attachOrbitView(mesh);
  showStatus(translate('orbit_mesh_info'), { owner: 'eye-gizmo', hint: true });
}

// Arrows place the canvas cursor while eye is the only tool; Enter retargets
// the orbit like a click. Deferred so the key that chose the tool isn't seen.
function scheduleEyeKeyboardMode() {
  setTimeout(() => {
    if (isCanvasKeyboardModeActive() || !isOrbitViewActive() || !isEyeGizmoAlone()) return;
    startEyeKeyboardMode();
  }, 0);
}

// Retargeting ends this mode (dropping the cursor so the canvas, which WASD
// needs, gets focus back) and attachOrbitView schedules a fresh one.
function startEyeKeyboardMode() {
  const targetAt = (x, y) => orbitRetargetMesh(flock.scene.pick(x, y)?.pickedMesh);
  eyeKeyboardCallback = (x, y) => {
    const target = targetAt(x, y);
    if (target) retargetOrbitView(target);
  };
  startCanvasKeyboardMode(eyeKeyboardCallback, false, (x, y) => !!targetAt(x, y));
}

// Detach the eye-gizmo retarget-on-click observer. Called from every path
// that ends orbit view, so it never outlives the orbit camera it depends on.
function clearOrbitRetargetObserver() {
  if (eyeKeyboardCallback && isCanvasKeyboardModeActive(eyeKeyboardCallback)) stopCanvasKeyboardMode();
  eyeKeyboardCallback = null;
  if (!orbitRetargetObserver) return;
  flock.scene?.onPointerObservable?.remove(orbitRetargetObserver);
  orbitRetargetObserver = null;
}

// Eye: Orbit camera around the selected mesh, or the origin with no selection
function handleEyeGizmo() {
  watchClickAwayFromCanvas();
  setGizmoButtonActive(document.getElementById('eyeButton'), true);

  const mesh = gizmoManager.attachedMesh;
  if (mesh && mesh.name !== 'ground') {
    attachOrbitView(mesh);
    showStatus(translate('orbit_mesh_info'), { owner: 'eye-gizmo', hint: true });
    return;
  }

  attachOrbitView(null);
  showStatus(translate('orbit_origin_info'), { owner: 'eye-gizmo', hint: true });
}

export function enableGizmos() {
  flock._editorCameraOverride = editorCameraOverride;
  // Initialize undo handler for DO section cleanup
  addUndoHandler();

  const positionButton = document.getElementById('positionButton');
  const rotationButton = document.getElementById('rotationButton');
  const scaleButton = document.getElementById('scaleButton');
  const selectButton = document.getElementById('selectButton');
  const duplicateButton = document.getElementById('duplicateButton');
  const deleteButton = document.getElementById('deleteButton');
  const cameraButton = document.getElementById('cameraButton');
  const eyeButton = document.getElementById('eyeButton');
  const positionPinButton = document.getElementById('positionPinButton');
  const showShapesButton = document.getElementById('showShapesButton');
  const colorPickerButton = document.getElementById('colorPickerButton');
  const aboutButton = document.getElementById('logo');

  const scrollShapesLeftButton = document.getElementById('scrollShapesLeftButton');
  const scrollShapesRightButton = document.getElementById('scrollShapesRightButton');
  const scrollModelsLeftButton = document.getElementById('scrollModelsLeftButton');
  const scrollModelsRightButton = document.getElementById('scrollModelsRightButton');
  const scrollObjectsLeftButton = document.getElementById('scrollObjectsLeftButton');
  const scrollObjectsRightButton = document.getElementById('scrollObjectsRightButton');
  const scrollCharactersLeftButton = document.getElementById('scrollCharactersLeftButton');
  const scrollCharactersRightButton = document.getElementById('scrollCharactersRightButton');

  // Enable the buttons

  const buttons = [
    positionButton,
    rotationButton,
    scaleButton,
    selectButton,
    duplicateButton,
    deleteButton,
    cameraButton,
    eyeButton,
    positionPinButton,
    showShapesButton,
    colorPickerButton,
    aboutButton,
    scrollShapesLeftButton,
    scrollShapesRightButton,
    scrollModelsLeftButton,
    scrollModelsRightButton,
    scrollObjectsLeftButton,
    scrollObjectsRightButton,
    scrollCharactersLeftButton,
    scrollCharactersRightButton,
  ];

  const requiredButtons = [
    positionButton,
    rotationButton,
    scaleButton,
    selectButton,
    duplicateButton,
    deleteButton,
    cameraButton,
    eyeButton,
    showShapesButton,
    scrollShapesLeftButton,
    scrollShapesRightButton,
    scrollModelsLeftButton,
    scrollModelsRightButton,
    scrollObjectsLeftButton,
    scrollObjectsRightButton,
    scrollCharactersLeftButton,
    scrollCharactersRightButton,
  ];
  if (requiredButtons.some((button) => !button)) return;
  buttons.forEach((button) => button?.removeAttribute('disabled'));

  // Attach event listeners
  positionButton.addEventListener('click', () => toggleGizmo('position'));
  rotationButton.addEventListener('click', () => toggleGizmo('rotation'));
  scaleButton.addEventListener('click', () => toggleGizmo('scale'));
  selectButton.addEventListener('click', () => toggleGizmo('select'));
  cameraButton.addEventListener('click', () => toggleGizmo('camera'));
  eyeButton.addEventListener('click', () => toggleGizmo('eye'));
  positionPinButton?.addEventListener('click', () => pickSelectedMeshPosition());
  duplicateButton.addEventListener('click', () => toggleGizmo('duplicate'));
  deleteButton.addEventListener('click', () => toggleGizmo('delete'));
  showShapesButton.addEventListener('click', () => {
    exitTransformState();
    window.showShapes();
  });
  scrollShapesLeftButton.addEventListener('click', () => window.scrollShapes(-1));
  scrollShapesRightButton.addEventListener('click', () => window.scrollShapes(1));
  scrollModelsLeftButton.addEventListener('click', () => window.scrollModels(-1));
  scrollModelsRightButton.addEventListener('click', () => window.scrollModels(1));
  scrollObjectsLeftButton.addEventListener('click', () => window.scrollObjects(-1));
  scrollObjectsRightButton.addEventListener('click', () => window.scrollObjects(1));
  scrollCharactersLeftButton.addEventListener('click', () => window.scrollCharacters(-1));
  scrollCharactersRightButton.addEventListener('click', () => window.scrollCharacters(1));
}

export function setGizmoManager(value) {
  gizmoManager = value;
  if (!value) return;

  // Every click-to-select flow in this file already goes through
  // pickMeshFromScene (a drag-aware POINTERPICK), not this built-in,
  // POINTERDOWN-driven auto-attach. Left at Babylon's default (true), it fires
  // on the very first pointerdown of an ordinary camera-look drag; since the
  // ground is pickable and fills most of the view, that pick lands on it and
  // attachToMesh's wrapper below (mesh.name === 'ground') calls
  // turnOffAllGizmos() — silently ending whatever gizmo was active before the
  // drag could rotate the camera at all. Orbit view already disables this for
  // the same reason; do it everywhere so a camera drag never steals selection.
  gizmoManager.usePointerToAttachGizmos = false;

  // A drop grouping the attached mesh moves the gizmo to the group root,
  // like a canvas pick. Anything else is left alone. Registered here, not at
  // module scope: the import cycle can leave blockmesh's binding in TDZ
  // during module evaluation. One-directional (gizmos -> blockmesh).
  setGroupSelectionFollower((memberMesh, groupMesh) => {
    if (!gizmoManager || gizmoManager.attachedMesh !== memberMesh) return;
    if (!groupMesh || groupMesh.isDisposed?.()) return;
    const block = meshMap[groupMesh.metadata?.blockKey];
    if (block) highlightBlockById(Blockly.getMainWorkspace(), block);
    gizmoManager.attachToMesh(groupMesh);
  });

  setCloneInUseCheck((mesh) => !!gizmoManager && gizmoManager.attachedMesh === mesh);


  setGroupActiveToggleListener((affectedMeshes) => {
    const attached = gizmoManager?.attachedMesh;
    if (!attached || !affectedMeshes.includes(attached)) return;
    exitGizmoState();
    gizmoManager.attachToMesh(null);
  });

  const originalAttach = gizmoManager.attachToMesh.bind(gizmoManager);
  let attachedMeshDisposeObserver = null;
  let meshWithDisposeObserver = null;

  const clearAttachedMeshDisposeObserver = () => {
    if (attachedMeshDisposeObserver && meshWithDisposeObserver) {
      meshWithDisposeObserver.onDisposeObservable.remove(attachedMeshDisposeObserver);
    }

    attachedMeshDisposeObserver = null;
    meshWithDisposeObserver = null;
  };
  gizmoManager.attachToMesh = (mesh) => {
    if (mesh && mesh.name === 'ground') {
      turnOffAllGizmos();
      mesh = null;
    }

    if (mesh?.parent) {
      mesh = getRootMesh(mesh.parent);
    }

    // The rotate tool turns a whole collection about its centre; other tools
    // work on the template.
    if (gizmoManager.rotationGizmoEnabled) mesh = flock._turnerFor?.(mesh) ?? mesh;
    else if (flock._isCollectionTurner?.(mesh)) mesh = flock._turnerTemplate?.(mesh) ?? null;

    // Refuse to attach a transform gizmo to a locked mesh (select / duplicate /
    // view still attach so those tools keep working). Show a "no entry" cursor
    // and leave any current selection untouched.
    const transformActive =
      gizmoManager.positionGizmoEnabled ||
      gizmoManager.rotationGizmoEnabled ||
      gizmoManager.scaleGizmoEnabled;
    if (transformActive && (isMeshLocked(mesh) || isCollectionCopy(mesh))) {
      showNotAllowedCursor();
      return;
    }

    if (mesh && mesh === gizmoManager.attachedMesh) return;

    clearAttachedMeshDisposeObserver();

    if (gizmoManager.attachedMesh) {
      resetAttachedMesh();
    }

    if (mesh && mesh.physics) {
      mesh.physics.disablePreStep = false;
    }

    originalAttach(mesh);

    if (mesh) {
      meshWithDisposeObserver = mesh;
      attachedMeshDisposeObserver = mesh.onDisposeObservable.add(() => {
        clearAttachedMeshDisposeObserver();
        turnOffAllGizmos();
      });
    }
  };

  // Show a "no entry" cursor when hovering a locked mesh while picking/gizmo
  // editing. Babylon re-applies scene.defaultCursor/hoverCursor on every pointer
  // move, so we drive those (not just canvas.style.cursor) and restore them when
  // leaving the locked mesh. Gated to pick/gizmo modes so we only pay for the
  // per-move scene.pick while editing.
  if (flock.scene && !flock.scene.__lockHoverObserver) {
    let saved = null; // { defaultCursor, hoverCursor, body, canvas }
    flock.scene.__lockHoverObserver = flock.scene.onPointerObservable.add((pi) => {
      if (pi.type !== flock.BABYLON.PointerEventTypes.POINTERMOVE) return;
      // Only a blocked tool (transform / colour / delete) should show the
      // no-entry cursor over a locked mesh; select / view / duplicate are fine.
      const active = blockedToolActive();
      const canvas = flock.canvas || flock.scene?.getEngine()?.getRenderingCanvas?.();

      let locked = false;
      if (active) {
        const pick = flock.scene.pick(
          flock.scene.pointerX,
          flock.scene.pointerY,
          (m) => m.isPickable && m.name !== 'ground'
        );
        const root = pick?.hit ? getRootMesh(pick.pickedMesh) : null;
        const blk = root && meshMap[root.metadata?.blockKey];
        const transformActive =
          gizmoManager?.positionGizmoEnabled ||
          gizmoManager?.rotationGizmoEnabled ||
          gizmoManager?.scaleGizmoEnabled;
        const turning = gizmoManager?.rotationGizmoEnabled;
        locked =
          !!(blk && isBlockLocked(blk)) ||
          !!(transformActive && !turning && isCollectionCopy(root));
      }

      if (locked && !saved) {
        saved = {
          defaultCursor: flock.scene.defaultCursor,
          hoverCursor: flock.scene.hoverCursor,
          body: document.body.style.cursor,
          canvas: canvas?.style.cursor,
        };
        flock.scene.defaultCursor = 'not-allowed';
        flock.scene.hoverCursor = 'not-allowed';
        document.body.style.cursor = 'not-allowed';
        if (canvas) canvas.style.cursor = 'not-allowed';
      } else if (!locked && saved) {
        flock.scene.defaultCursor = saved.defaultCursor;
        flock.scene.hoverCursor = saved.hoverCursor;
        document.body.style.cursor = saved.body;
        if (canvas) canvas.style.cursor = saved.canvas ?? '';
        saved = null;
      }
    });
  }

  // Clicking a different mesh while a transform gizmo (position/rotation/
  // scale) is active retargets it there — the replacement for the
  // usePointerToAttachGizmos behaviour disabled above. POINTERPICK (unlike
  // POINTERDOWN) is click/drag-aware, so a drag to rotate the camera never
  // fires it; same mechanism as watchEyeGizmoRetarget, which handles the
  // equivalent case for the orbit target.
  if (flock.scene && !flock.scene.__transformRetargetObserver) {
    flock.scene.__transformRetargetObserver = flock.scene.onPointerObservable.add((event) => {
      if (event.type !== flock.BABYLON.PointerEventTypes.POINTERPICK) return;
      // Babylon's click detection doesn't filter by button — a right-click
      // (or middle-click) that doesn't drag fires POINTERPICK too. Only a
      // primary-button click should retarget the gizmo.
      if (event.event?.button !== 0) return;
      if (!gizmoManager) return;
      const transformActive =
        gizmoManager.positionGizmoEnabled ||
        gizmoManager.rotationGizmoEnabled ||
        gizmoManager.scaleGizmoEnabled;
      if (!transformActive) return;

      let pickedMesh = lookPastGroupShell(
        event.pickInfo?.pickedMesh,
        flock.scene.pointerX,
        flock.scene.pointerY
      );
      if (gizmoManager.rotationGizmoEnabled && !flock._turnerFor?.(pickedMesh)) {
        pickedMesh = collectionUnderPointer(event.pickInfo?.pickedPoint) ?? pickedMesh;
      }
      if (!pickedMesh || pickedMesh.name === 'ground') return;
      if (pickedMesh.parent) pickedMesh = getRootMesh(pickedMesh.parent);
      pickedMesh = preferNewestCoincident(pickedMesh, flock.scene.pointerX, flock.scene.pointerY);
      if (!pickedMesh || pickedMesh === gizmoManager.attachedMesh) return;

      // Wrapped attachToMesh (above) already handles locked meshes, parent
      // resolution and the dispose observer, but it also hides the bounding
      // box of whatever was attached before (resetAttachedMesh) — normally
      // right, but while orbiting that "before" mesh is usually the orbited
      // one, so its box would vanish even though the orbit camera is still
      // centred on it. Only the orbited mesh's box is restored: the new gizmo
      // target gets no box of its own, matching how this retarget behaved
      // before (Babylon's native pointer-attach never granted one either).
      gizmoManager.attachToMesh(pickedMesh);
      if (flock.scene?.activeCamera?.metadata?.orbitView && window.orbitMesh && !window.orbitMesh.isDisposed?.()) {
        enableBoundingBox(window.orbitMesh);
      }
    });
  }
}

export function closeColourPicker() {
  if (colorPicker?.isOpen) colorPicker.close();
}

export function disposeGizmoManager() {
  exitGizmoState(); // Clear up gizmo state and event listeners
  exitCameraPreview();
  if (cameraMode === 'fly') {
    cameraMode = 'play';
    flock.inputManager?.setInputOwner('project');
    setGizmoButtonActive(document.getElementById('cameraButton'), false);
  }
  if (gizmoManager) {
    gizmoManager.dispose();
    gizmoManager = null; // Clear the global reference for garbage collection
  }
}

const AXIS_LABEL_PX = 24;

function addAxisLabels(axisGizmos) {
  const { BABYLON } = flock;
  for (const [axis, axisGizmo] of Object.entries(axisGizmos)) {
    const parent = axisGizmo?._gizmoMesh;
    if (!parent || parent.metadata?.axisLabel) continue;
    const scene = parent.getScene();
    const texture = new BABYLON.DynamicTexture(`axisLabelTexture_${axis}`, 128, scene, true);
    texture.hasAlpha = true;
    const ctx = texture.getContext();
    ctx.font = 'bold 96px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 16;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeText(axis, 64, 60);
    ctx.fillStyle = AXIS_HEX[axis];
    ctx.fillText(axis, 64, 60);
    texture.update();

    const material = new BABYLON.StandardMaterial(`axisLabelMaterial_${axis}`, scene);
    material.diffuseTexture = texture;
    material.useAlphaFromDiffuseTexture = true;
    material.emissiveColor = BABYLON.Color3.White();
    material.disableLighting = true;
    material.backFaceCulling = false;

    const anchor = new BABYLON.TransformNode(`axisLabelAnchor_${axis}`, scene);
    anchor.parent = parent;
    anchor.position.z = 0.46;

    const label = BABYLON.MeshBuilder.CreatePlane(`axisLabel_${axis}`, { size: 1 }, scene);
    label.material = material;
    label.parent = anchor;
    label.billboardMode = BABYLON.Mesh.BILLBOARDMODE_ALL;
    label.isPickable = false;
    parent.metadata = { ...parent.metadata, axisLabel: label };

    const resizeObserver = scene.onBeforeRenderObservable.add(() => {
      if (!label.isEnabled()) return;
      const camera = axisGizmo.gizmoLayer.getRenderCamera();
      const canvasHeight = scene.getEngine().getRenderingCanvas()?.clientHeight;
      const anchorScale = anchor.absoluteScaling.x;
      if (!camera?.fov || !canvasHeight || !anchorScale) return;
      const distance = BABYLON.Vector3.Distance(camera.globalPosition, anchor.getAbsolutePosition());
      const worldSize = (AXIS_LABEL_PX * 2 * distance * Math.tan(camera.fov / 2)) / canvasHeight;
      label.scaling.setAll(worldSize / anchorScale);
    });
    label.onDisposeObservable.add(() => scene.onBeforeRenderObservable.remove(resizeObserver));
  }
}

const SCALE_HANDLE_MIN_LENGTH = 0.05;

function stretchScaleHandleToBounds(axis, axisGizmo, uniformGizmo) {
  const parent = axisGizmo?._gizmoMesh;
  if (!parent || parent.metadata?.stretchToBounds) return;
  const children = parent.getChildMeshes(true);
  const rest = children.map((mesh) => ({
    mesh,
    position: mesh.position.clone(),
    scaling: mesh.scaling.clone(),
  }));
  const [head, tail] = children.filter((mesh) => mesh.visibility !== 0);
  const anchor = parent.metadata?.axisLabel?.parent;
  const anchorRestZ = anchor?.position.z;
  const headRestZ = head.position.z;
  const tailRestLength = tail.position.z * 2;
  const tailRestScale = tail.scaling.y;
  let start = null;

  const restore = () => {
    rest.forEach(({ mesh, position, scaling }) => {
      mesh.position.copyFrom(position);
      mesh.scaling.copyFrom(scaling);
    });
    if (anchor) anchor.position.z = anchorRestZ;
  };

  const onStart = () => {
    const mesh = gizmoManager?.attachedMesh;
    if (!mesh) return (start = null);
    const bounds = flock.getEffectiveWorldBounds(mesh);
    start = {
      mesh,
      scale: Math.abs(mesh.scaling[axis]),
      halfSize: (bounds.max[axis] - bounds.min[axis]) / 2,
    };
  };

  const onDrag = () => {
    restore();
    const gizmoScale = parent.absoluteScaling.z;
    if (!start?.scale || !gizmoScale) return;
    const growth = start.halfSize * (Math.abs(start.mesh.scaling[axis]) / start.scale - 1);
    const extra = Math.max(growth / gizmoScale, SCALE_HANDLE_MIN_LENGTH - tailRestLength);
    head.position.z = headRestZ + extra;
    tail.position.z = (tailRestLength + extra) / 2;
    tail.scaling.y = (tailRestScale * (tailRestLength + extra)) / tailRestLength;
    if (anchor) anchor.position.z = anchorRestZ + extra;
  };

  for (const behavior of [axisGizmo.dragBehavior, uniformGizmo?.dragBehavior]) {
    behavior?.onDragStartObservable.add(onStart);
    behavior?.onDragObservable.add(onDrag);
    behavior?.onDragEndObservable.add(restore);
  }
  parent.metadata = { ...parent.metadata, stretchToBounds: true };
}

export function configurePositionGizmo(
  gizmoManager,
  {
    enable = true,
    snapDistance = 0.1,
    dragDeltaRatio = 0.2,
    smoothDrag = true,
    xColor = blueColor,
    yColor = greenColor,
    zColor = orangeColor,
    updateToMatchAttachedMesh = true,
  } = {}
) {
  if (!gizmoManager) return;

  gizmoManager.positionGizmoEnabled = enable;

  const pg = gizmoManager.gizmos?.positionGizmo;
  if (!pg) return;

  pg.snapDistance = snapDistance;

  [pg.xGizmo, pg.yGizmo, pg.zGizmo].forEach((axisGizmo) => {
    const dragBehavior = axisGizmo?.dragBehavior;
    if (!dragBehavior) return;
    dragBehavior.dragDeltaRatio = dragDeltaRatio;
    dragBehavior.smoothDrag = smoothDrag;
  });

  if (pg.xGizmo?._coloredMaterial) pg.xGizmo._coloredMaterial.diffuseColor = xColor;
  if (pg.yGizmo?._coloredMaterial) pg.yGizmo._coloredMaterial.diffuseColor = yColor;
  if (pg.zGizmo?._coloredMaterial) pg.zGizmo._coloredMaterial.diffuseColor = zColor;
  addAxisLabels({ x: pg.xGizmo, y: pg.yGizmo, z: pg.zGizmo });

  pg.updateGizmoPositionToMatchAttachedMesh = updateToMatchAttachedMesh;
  pg.updateGizmoRotationToMatchAttachedMesh = false;
}

export function configureRotationGizmo(
  gizmoManager,
  {
    enable = true,
    xColor = blueColor,
    yColor = greenColor,
    zColor = orangeColor,
    updateToMatchAttachedMesh = false,
  } = {}
) {
  if (!gizmoManager) return;

  gizmoManager.rotationGizmoEnabled = enable;

  const rg = gizmoManager.gizmos?.rotationGizmo;
  if (!rg) return;

  if (rg.xGizmo?._coloredMaterial) rg.xGizmo._coloredMaterial.diffuseColor = xColor;
  if (rg.yGizmo?._coloredMaterial) rg.yGizmo._coloredMaterial.diffuseColor = yColor;
  if (rg.zGizmo?._coloredMaterial) rg.zGizmo._coloredMaterial.diffuseColor = zColor;

  rg.updateGizmoRotationToMatchAttachedMesh = updateToMatchAttachedMesh;
}

export function configureScaleGizmo(
  gizmoManager,
  {
    enable = true,
    preserveScaling = true,
    xColor = blueColor,
    yColor = greenColor,
    zColor = orangeColor,
    sensitivity = 4,
    uniformScaleRatio = 2.5,
  } = {}
) {
  if (!gizmoManager) return;

  gizmoManager.scaleGizmoEnabled = enable;

  const sg = gizmoManager.gizmos?.scaleGizmo;
  if (!sg) return;

  sg.PreserveScaling = preserveScaling;

  if (sg.xGizmo?._coloredMaterial) sg.xGizmo._coloredMaterial.diffuseColor = xColor;
  if (sg.yGizmo?._coloredMaterial) sg.yGizmo._coloredMaterial.diffuseColor = yColor;
  if (sg.zGizmo?._coloredMaterial) sg.zGizmo._coloredMaterial.diffuseColor = zColor;
  addAxisLabels({ x: sg.xGizmo, y: sg.yGizmo, z: sg.zGizmo });
  stretchScaleHandleToBounds('x', sg.xGizmo, sg.uniformScaleGizmo);
  stretchScaleHandleToBounds('y', sg.yGizmo, sg.uniformScaleGizmo);
  stretchScaleHandleToBounds('z', sg.zGizmo, sg.uniformScaleGizmo);

  sg.sensitivity = sensitivity;

  if (sg.uniformScaleGizmo) sg.uniformScaleGizmo.scaleRatio = uniformScaleRatio;
}

// Export functions for global access
window.toggleGizmo = toggleGizmo;
window.turnOffAllGizmos = turnOffAllGizmos;
if (DEBUG) {
  window._debugPick = () => flock.scene.onPointerObservable._observers.length;
}
