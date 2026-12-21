import * as Blockly from 'blockly';
import {
  meshMap,
  meshBlockIdMap,
  blockKeyByBlock,
  blockKeyByBlockId,
} from '../generators/generators.js';
import { getOwnDoOwner, getOwnVar } from '../generators/generators-utilities.js';
import { flock } from '../flock.js';
import { isProjectLoading } from '../main/projectLoading.js';
import { normaliseColourInput } from '../blocks/colourvalidation.js';
import { isInsideProcedureDefinition } from '../blocks/variableScope.js';

export { getOwnVar };
import { objectColours, TEXTURE_TILE_SIZE } from '../config.js';
import { terrainGrid } from '../api/terrain.js';
import { tableStartData, tableStartRows } from '../blocks/tables.js';
import { lineBlockOptions } from '../blocks/lineOptions.js';
import { tableLine } from '../api/linegeometry.js';
import { BOARD_DEPTH } from '../api/boards.js';
import { shapeError } from '../api/freeformgeometry.js';
import { COPIES_TYPES } from '../api/copies.js';
import { markPendingBodyStale, releaseShape } from '../api/physics.js';
import {
  createMeshOnCanvas,
  readTargetCameraOptions,
  hasCloneSource,
} from './addmeshes.js';
import {
  highlightBlockById,
  findParentWithBlockId,
  findOrCreateDoBlock,
  isPrefabPart,
} from './blocklyutil.js';
import { createBlockWithShadows } from './addmenu.js';
import { groundYForBlock, hasGroundLevelY } from './groundLevel.js';
import {
  isInitialTransformBlock,
  getInitialTransformOwner,
  hasInitialTransformRows,
  usesAnchorPosition,
  readBlockPosition,
  placeAtBlockPosition,
  writeMovedPosition,
  findOwnMove,
  getClonePositionValues,
  writeClonePositionAxes,
  findLegacyInitialRotation,
  findLegacyInitialSize,
  getInitialRotationValues,
  getInitialSizeValues,
  findInitialSize,
  setInitialSizeValues,
  measureInitialSize,
} from './initialTransform.js';
import { tableRefOf } from './tableLiveSync.js';

const colorFields = {
  HAIR_COLOR: true,
  SKIN_COLOR: true,
  EYES_COLOR: true,
  TSHIRT_COLOR: true,
  SHORTS_COLOR: true,
  SLEEVES_COLOR: true,
};

// blockKeyToMeshes: O(1) reverse index from blockKey → Set<mesh>, maintained via
// scene observables. Rebuilt lazily whenever new meshes are added to the scene.
const blockKeyToMeshes = new Map();
let _meshIndexScene = null;
let _meshIndexDirty = true;
let _meshRemovedHandle = null;
let _meshAddedHandle = null;

// Live edits to mesh-creating blocks during a run, block id → { colour, events }.
// Meshes spawned after an edit reconcile to the block's current values. Colour is
// a flag not a stored event: its source is a swappable child whose id goes stale
// on drag-out, so we re-resolve current colour instead. Cleared each run.
const liveEditsByBlock = new Map();

const CAMERA_BLOCK_TYPES = new Set([
  'create_fly_camera',
  'create_follow_camera',
  'create_orbit_camera',
]);

// 1:1 block-key → mesh types, so an edit replays onto one fresh mesh unambiguously.
// Model/character loads are multi-mesh/async — a follow-up.
const LATE_BOUND_CREATE_TYPES = new Set([
  'create_box',
  'create_sphere',
  'create_cylinder',
  'create_capsule',
  'create_wedge',
  'create_freeform',
  'create_line',
  'create_donut',
  'create_ring',
  'create_plane',
  'create_marker',
  'create_3d_text',
]);

const PIE_FIELDS = new Set(['TABLE', 'LABELS', 'SIZES', 'COLOURS']);
const PIE_CHANGES = new Set([...PIE_FIELDS, 'RADIUS', 'THICKNESS']);
const PICTOGRAM_FIELDS = new Set(['TABLE', 'LABELS', 'SIZES', 'SHAPE', 'LAYOUT', 'NUMBERS', 'EMOJI', 'COLOURS', 'MATERIAL']);
const PICTOGRAM_CHANGES = new Set([...PICTOGRAM_FIELDS, 'EACH', 'SIZE']);
const BAR_FIELDS = new Set(['TABLE', 'LABELS', 'SIZES', 'COLOURS', 'MATERIAL', 'LAYOUT', 'SCALE_MODE', 'NUMBERS']);
const BAR_CHANGES = new Set([...BAR_FIELDS, 'SCALE', 'SIZE']);
const BOARD_CHANGES = new Set(['TABLE', 'WIDTH', 'HEIGHT', 'ROWS', 'SIZE']);

const LINE_CHANGES = new Set([
  'COLOR',
  'WIDTH',
  'POINTS',
  'COLOR_SPREAD',
  'STYLE',
  'ENDS',
  'CURVED',
  'CLOSED',
]);

export function resetLiveEditsForRun() {
  liveEditsByBlock.clear();
}

// CREATE included so colour-source removal is caught: drag-out detaches the moved
// block (its MOVE won't route back), but the respawning shadow fires a CREATE.
const RECORDED_EDIT_TYPES = new Set([
  Blockly.Events.BLOCK_CHANGE,
  Blockly.Events.BLOCK_MOVE,
  Blockly.Events.BLOCK_CREATE,
]);

// True when the change touches the colour input (value, drag in/out, or material
// subtree). Flags colour reconcile without pinning to the child id.
function isColourEdit(block, changeEvent) {
  if (!block?.getInputTargetBlock) return false;
  const names = block.type === 'load_multi_object' ? ['COLORS'] : ['COLOR'];

  if (names.includes(changeEvent.newInputName) || names.includes(changeEvent.oldInputName)) {
    return true;
  }
  if (['COLOR', 'COLOUR', 'COLORS', 'BASE_COLOR'].includes(changeEvent.name)) return true;

  for (const name of names) {
    const input = block.getInputTargetBlock(name);
    if (!input) continue;
    if (changeEvent.blockId === input.id) return true;
    if (
      isBlockIdDescendantOf(input, changeEvent.blockId) ||
      isBlockIdDescendantOf(input, changeEvent.newParentId) ||
      isBlockIdDescendantOf(input, changeEvent.oldParentId)
    ) {
      return true;
    }
  }
  return false;
}

export function recordLiveEdit(block, changeEvent) {
  if (!block || !RECORDED_EDIT_TYPES.has(changeEvent?.type)) return;
  if (!LATE_BOUND_CREATE_TYPES.has(block.type)) return;

  let rec = liveEditsByBlock.get(block.id);
  if (!rec) {
    rec = { colour: false, events: new Map() };
    liveEditsByBlock.set(block.id, rec);
  }

  // Flag colour rather than store a child-id event that goes stale on swap.
  if (isColourEdit(block, changeEvent)) {
    rec.colour = true;
    return;
  }

  const sig = `${changeEvent.blockId ?? ''}:${changeEvent.element ?? ''}:${changeEvent.name ?? ''}`;
  // Detached copy: Blockly reuses/mutates the live event object after dispatch.
  rec.events.set(sig, {
    type: changeEvent.type,
    element: changeEvent.element,
    name: changeEvent.name,
    blockId: changeEvent.blockId,
    newParentId: changeEvent.newParentId,
    oldParentId: changeEvent.oldParentId,
  });
}

// While a bulk editor operation owns a block's writes (bakeGroupScale), the
// live field-change cascade must stay out of that block: it would rebuild
// its mesh from half-written state. Scoped to block IDs, not a global flag:
// Blockly dispatches those change events several frames late, and a global
// flag held open that long could swallow an unrelated block's real events.
// Stored on globalThis so hot-reload module copies share the one cell.
const SUPPRESSED_BLOCK_IDS_KEY = '__flockSuppressedBlockIds';
// Bumped on every interception so the bake can poll for its event backlog
// draining (depth varies with how many members/fields it touched).
const SUPPRESS_HITS_KEY = '__flockSuppressLiveMeshUpdateHits';

function getSuppressedBlockIds() {
  try {
    if (!(globalThis[SUPPRESSED_BLOCK_IDS_KEY] instanceof Set)) {
      globalThis[SUPPRESSED_BLOCK_IDS_KEY] = new Set();
    }
    return globalThis[SUPPRESSED_BLOCK_IDS_KEY];
  } catch {
    return new Set();
  }
}

export function suppressBlockLiveUpdates(blockId) {
  if (!blockId) return;
  getSuppressedBlockIds().add(blockId);
}

export function unsuppressBlockLiveUpdates(blockId) {
  if (!blockId) return;
  getSuppressedBlockIds().delete(blockId);
}

function isBlockLiveUpdateSuppressed(blockId) {
  return !!blockId && getSuppressedBlockIds().has(blockId);
}

function noteSuppressedHit() {
  try {
    globalThis[SUPPRESS_HITS_KEY] = (globalThis[SUPPRESS_HITS_KEY] ?? 0) + 1;
  } catch {
    /* fall through */
  }
}

export function getSuppressedHitCount() {
  try {
    return globalThis[SUPPRESS_HITS_KEY] ?? 0;
  } catch {
    return 0;
  }
}

// Applies the block's current colour to one mesh; random re-rolls per call.
function applyBlockColourToMesh(block, mesh) {
  const changed = block.type === 'load_multi_object' ? 'COLORS' : 'COLOR';
  const { color, materialInfo } = resolveColorAndMaterialForBlock(block);
  handleMaterialOrColorChange(mesh, block, changed, color, materialInfo);
}

export function reconcileSpawnedMesh(mesh) {
  const blockKey = mesh?.metadata?.blockKey;
  if (!blockKey) return;

  const rec = liveEditsByBlock.get(blockKey);
  if (!rec) return;

  const block = meshMap[blockKey] || Blockly.getMainWorkspace()?.getBlockById(blockKey);
  if (!block || block.disposed) return;

  if (rec.colour) {
    applyBlockColourToMesh(block, mesh);
  }
  for (const event of rec.events.values()) {
    updateMeshFromBlock(mesh, block, event);
  }
}

function ensureMeshIndex() {
  const scene = flock.scene;
  if (!scene) return;

  if (scene !== _meshIndexScene) {
    if (_meshIndexScene) {
      _meshIndexScene.onMeshRemovedObservable?.remove(_meshRemovedHandle);
      _meshIndexScene.onNewMeshAddedObservable?.remove(_meshAddedHandle);
    }
    _meshIndexScene = scene;
    _meshIndexDirty = true;

    _meshRemovedHandle = scene.onMeshRemovedObservable?.add((mesh) => {
      const key = mesh.metadata?.blockKey;
      if (key) blockKeyToMeshes.get(key)?.delete(mesh);
    });
    _meshAddedHandle = scene.onNewMeshAddedObservable?.add((mesh) => {
      _meshIndexDirty = true;
      // A mesh is added to the scene by its constructor, but the shape/model APIs
      // set metadata.blockKey *after* that. If anything rebuilds the index in
      // that window (e.g. another observer, or the second event of a duplicate),
      // the still-keyless mesh is skipped and the dirty flag is cleared — leaving
      // the mesh permanently unindexed. Re-assert dirty once the current
      // synchronous work (including the key assignment) has finished, so the next
      // lookup rebuilds with the key present. Same deferral lets us read the
      // blockKey to reconcile a post-edit spawn.
      queueMicrotask(() => {
        _meshIndexDirty = true;
        reconcileSpawnedMesh(mesh);
      });
    });
  }

  if (_meshIndexDirty) {
    blockKeyToMeshes.clear();
    for (const mesh of scene.meshes) {
      const key = mesh.metadata?.blockKey;
      if (!key) continue;
      let s = blockKeyToMeshes.get(key);
      if (!s) {
        s = new Set();
        blockKeyToMeshes.set(key, s);
      }
      s.add(mesh);
    }
    _meshIndexDirty = false;
  }
}

let activeSceneControllerBlockId = null;

export function getActiveSceneControllerBlockId() {
  return activeSceneControllerBlockId;
}

function setActiveSceneControllerBlockId(block) {
  activeSceneControllerBlockId = block?.id ?? null;
}

function isMainWorkspaceEvent(changeEvent, block) {
  const mainWs = Blockly.getMainWorkspace();
  const ws = block?.workspace;

  if (!ws) {
    if (flock.meshDebug)
      console.log('[isMainWorkspaceEvent] false: block has no workspace', {
        blockId: block?.id,
        eventType: changeEvent?.type,
        eventWorkspaceId: changeEvent?.workspaceId,
      });
    return false;
  }

  if (ws.isFlyout) {
    if (flock.meshDebug)
      console.log('[isMainWorkspaceEvent] false: block is in flyout workspace', {
        blockId: block?.id,
        eventType: changeEvent?.type,
        eventWorkspaceId: changeEvent?.workspaceId,
        blockWorkspaceId: ws.id,
        mainWorkspaceId: mainWs?.id,
      });
    return false;
  }

  if (ws !== mainWs) {
    if (flock.meshDebug)
      console.log('[isMainWorkspaceEvent] false: block is in a non-main, non-flyout workspace', {
        blockId: block?.id,
        eventType: changeEvent?.type,
        eventWorkspaceId: changeEvent?.workspaceId,
        blockWorkspaceId: ws.id,
        mainWorkspaceId: mainWs?.id,
      });
    return false;
  }

  if (changeEvent?.workspaceId && changeEvent.workspaceId !== ws.id) {
    if (flock.meshDebug)
      console.log('[isMainWorkspaceEvent] false: event workspaceId mismatch', {
        blockId: block?.id,
        eventType: changeEvent?.type,
        eventWorkspaceId: changeEvent.workspaceId,
        blockWorkspaceId: ws.id,
        mainWorkspaceId: mainWs?.id,
      });
    return false;
  }

  return true;
}

export function getRootMesh(mesh) {
  if (flock.meshDebug) console.log(mesh.parent);
  if (!mesh) return null;
  if (!mesh.parent) return mesh;
  return getRootMesh(mesh.parent);
}

export function deleteMeshFromBlock(blockId) {
  const blockKey = getBlockKeyFromBlockID(blockId) || blockId;

  if (!blockKey) {
    const block = Blockly.getMainWorkspace().getBlockById(blockId);
    if (block && block.type === 'create_map') {
      const mesh = flock?.scene?.getMeshByName('ground');
      if (mesh) {
        flock.disposeMesh(mesh);
        return;
      }
    }
  }

  flock._releaseCollection?.(blockKey);
  const meshes = getMeshesFromBlockKey(blockKey);
  meshes.forEach((mesh) => {
    if (!mesh || mesh.name === '__root__') return;
    flock.disposeMesh(mesh);
  });

  // Remove mappings
  delete meshMap[blockKey];
  delete meshBlockIdMap[blockKey];
}

export function getBlockKeyFromBlock(block) {
  if (!block) return null;
  return blockKeyByBlock.get(block) ?? null;
}

export function getBlockKeyFromBlockID(blockId) {
  if (!blockId) return null;
  return blockKeyByBlockId.get(blockId) ?? null;
}

export function getMeshFromBlockKey(blockKey) {
  if (!blockKey) return undefined;
  ensureMeshIndex();
  const set = blockKeyToMeshes.get(blockKey);
  return set?.values().next().value;
}

export function getMeshesFromBlockKey(blockKey) {
  if (!blockKey) return [];
  ensureMeshIndex();
  const set = blockKeyToMeshes.get(blockKey);
  return set ? [...set] : [];
}

const CLONE_LIKE_TYPES = new Set(['clone_mesh', 'mirror_mesh']);
const REBUILT_FROM_SOURCE_TYPES = new Set([...CLONE_LIKE_TYPES, ...COPIES_TYPES]);

// move_to_xyz / change_color only update live under a clone or mirror,
// whose own block has no position or colour inputs.
export function getCloneDoOwner(block) {
  if (block?.type !== 'move_to_xyz' && block?.type !== 'change_color') return null;
  const owner = getOwnDoOwner(block);
  return CLONE_LIKE_TYPES.has(owner?.type) ? owner : null;
}

function applyCloneDoBlock(block, owner, meshes = getMeshesFromBlock(owner)) {
  if (block.type === 'move_to_xyz') {
    meshes.forEach((mesh) => flock.positionAt(mesh.name, ownMoveTarget(block, mesh)));
    return;
  }

  const color = readColourList(block.getInputTargetBlock('COLOR'));
  if (color == null || [].concat(color).includes(null)) return;
  meshes.forEach((mesh) => flock.changeColorMesh(mesh, color));
}

export function getMeshFromBlock(block) {
  if (!block) return null;

  if (block.type === 'create_map') {
    return flock?.scene?.getMeshByName('ground');
  }

  if (isInitialTransformBlock(block)) {
    block = getInitialTransformOwner(block);
    if (!block) return null;
  }

  const blockKey = getBlockKeyFromBlock(block) || block.id;
  if (!blockKey) return null;

  return getMeshFromBlockKey(blockKey);
}

export function getMeshesFromBlock(block) {
  if (!block) return [];

  if (block.type === 'create_map') {
    const mesh = flock?.scene?.getMeshByName('ground');
    return mesh ? [mesh] : [];
  }

  if (isInitialTransformBlock(block)) {
    block = getInitialTransformOwner(block);
    if (!block) return [];
  }

  const blockKey = getBlockKeyFromBlock(block) || block.id;
  if (!blockKey) return [];

  return getMeshesFromBlockKey(blockKey);
}

// Live preview for a gizmo-duplicated prefab caller (procedures_callprefab):
// Babylon-clone the picked group so the copy is visible immediately, keyed to
// the new block. Play rebuilds every instance canonically via build().
// Resolves with the clone once it is positioned, or null when there is
// nothing to clone or the duplicate is gone before the clone lands.
export function clonePrefabInstanceForDuplicate(originalBlock, newBlock) {
  if (!originalBlock || !newBlock || !flock?.scene) return null;
  const group = getMeshesFromBlock(originalBlock).find(
    (mesh) => mesh?.metadata?.isPrefab && !mesh.isDisposed?.()
  );
  if (!group) return null;
  const varText = newBlock.getField?.('ID_VAR')?.getText?.()?.trim() || 'prefab';
  const cloneId = `${varText}__${newBlock.id}`;
  flock.cloneMesh({ sourceMeshName: group.name, cloneId, blockKey: newBlock.id });
  meshMap[newBlock.id] = newBlock;
  meshBlockIdMap[newBlock.id] = newBlock.id;
  return settlePrefabDuplicateAtBlock(newBlock);
}

// The clone lands at the source's world transform; move it onto the new
// block's X/Y/Z/ROTATE_Y — the same values Play builds from, so the preview
// matches the run. Polls because cloneMesh resolves asynchronously.
async function settlePrefabDuplicateAtBlock(newBlock, attempts = 30) {
  const readNum = (name, fallback = 0) => {
    const n = Number(newBlock.getInputTargetBlock?.(name)?.getFieldValue?.('NUM'));
    return Number.isFinite(n) ? n : fallback;
  };
  for (let i = 0; i < attempts; i++) {
    if (newBlock.disposed) return null;
    const clone = getMeshesFromBlockKey(newBlock.id).find(
      (mesh) => mesh?.metadata?.isPrefab && !mesh.isDisposed?.()
    );
    if (clone) {
      const rotY = readNum('ROTATE_Y', NaN);
      if (Number.isFinite(rotY)) await flock.rotateTo?.(clone.name, { y: rotY });
      await flock.positionAt?.(clone.name, {
        x: readNum('X'),
        y: readNum('Y'),
        z: readNum('Z'),
      });
      return clone;
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  return null;
}

// Safe field getter. Returns null when field is missing or name is invalid.
function getBlockValue(block, fieldName) {
  if (!block) return null;
  if (typeof fieldName !== 'string' || !fieldName) return null;
  const fld = block.getField(fieldName);
  return fld ? fld.getValue() : null;
}

// Safe colour reader: supports single colour, lists, and random_colour via API.
const UNKNOWN_COLOUR = { value: null, kind: 'unknown' };

export function readColourValue(block) {
  if (!block) return { value: null, kind: 'none' };

  const randomColour = () =>
    typeof flock?.randomColour === 'function' ? flock.randomColour() : '#71BC78';

  if (block.type === 'lists_create_with') {
    const reads = block.inputList.map((input) => readColourValue(input.connection?.targetBlock()));
    if (reads.some((read) => read.kind === 'unknown')) return UNKNOWN_COLOUR;
    return { value: reads.map((read) => read.value).filter((value) => value != null), kind: 'list' };
  }

  if (block.type === 'random_colour') {
    const c = randomColour();
    return { value: c, kind: 'single' };
  }

  if (block.type === 'colour_from_string') {
    const c = normaliseColourInput(safeGetFieldValue(block, 'COLOR')) ?? '#000000';
    return { value: c, kind: 'single' };
  }

  if (block.type === 'gradient_material') {
    const colour = readColourFromInputOrShadow(block, 'COLOR');
    if (colour.kind === 'unknown') return UNKNOWN_COLOUR;
    return {
      value: {
        color: colour.value ?? '#ffffff',
        materialName: 'none.png',
        alpha: readNumberInput(block, 'ALPHA', 1),
      },
      kind: 'material',
    };
  }

  if (block.type === 'gradient_colour' || block.type === 'gradient_texture_material') {
    const colors = readColourValue(block.getInputTargetBlock('COLORS'));
    if (colors.kind === 'unknown') return UNKNOWN_COLOUR;
    const list = Array.isArray(colors.value) ? colors.value : colors.value ? [colors.value] : [];
    if (!list.length) return { value: null, kind: 'none' };

    const isTextureGradient = block.type === 'gradient_texture_material';
    const direction =
      isTextureGradient && safeGetFieldValue(block, 'MODE') !== 'across'
        ? 'height'
        : Number(safeGetFieldValue(block, 'DIRECTION')) || 0;

    return {
      value: {
        color: list,
        materialName: isTextureGradient
          ? safeGetFieldValue(block, 'TEXTURE_SET') || 'none.png'
          : 'none.png',
        direction,
        ...(isTextureGradient
          ? {
              bands: safeGetFieldValue(block, 'STYLE') === 'bands',
              alpha: readNumberInput(block, 'ALPHA', 1),
              scale: readNumberInput(block, 'SCALE', 1),
              noise: readNumberInput(block, 'NOISE', 0),
            }
          : {}),
      },
      kind: 'gradient',
    };
  }

  if (block.type === 'text_material') {
    const textBlock = block.getInputTargetBlock('TEXT');
    const textIsLiteral = !textBlock || ['text', 'text_multiline'].includes(textBlock.type);
    if (!textIsLiteral) return UNKNOWN_COLOUR;
    const color = readColourFromInputOrShadow(block, 'COLOR');
    const background = readColourFromInputOrShadow(block, 'BACKGROUND_COLOR');
    if (color.kind === 'unknown' || background.kind === 'unknown') return UNKNOWN_COLOUR;
    return {
      value: {
        text: safeGetFieldValue(textBlock, 'TEXT') ?? '',
        color: color.value ?? '#000000',
        background: background.value ?? '#ffffff',
        alpha: readNumberInput(block, 'ALPHA', 1),
        scale: readNumberInput(block, 'SCALE', 1),
        angle: readNumberInput(block, 'ANGLE', 0),
        size: readNumberInput(block, 'SIZE', 0),
      },
      kind: 'material',
    };
  }

  if (block.type === 'material') {
    if (readColourFromInputOrShadow(block, 'BASE_COLOR').kind === 'unknown') return UNKNOWN_COLOUR;
    return { value: materialDescriptor(block), kind: 'material' };
  }

  if (!block.getField?.('COLOR') && !block.getField?.('COLOUR')) return UNKNOWN_COLOUR;
  const single = safeGetFieldValue(block, 'COLOR') ?? safeGetFieldValue(block, 'COLOUR') ?? null;

  return { value: single, kind: single ? 'single' : 'none' };
}

function materialDescriptor(block) {
  const { textureSet, baseColor, alpha, scale, angle } = extractMaterialInfo(block);
  return {
    color: baseColor ?? '#ffffff',
    materialName: textureSet && textureSet !== 'NONE' ? textureSet : 'none.png',
    alpha,
    scale,
    angle,
  };
}

export function readColourList(block) {
  if (block?.type !== 'lists_create_with') return readColourValue(block).value;
  return block.inputList
    .filter((input) => input.name?.startsWith('ADD'))
    .map((input) => readColourValue(input.connection?.targetBlock()).value);
}

export function readLiveColour(block, inputName, empty, current) {
  const { value } = readColourFromInputOrShadow(block, inputName);
  if (typeof value === 'string') return value;
  return block.getInputTargetBlock(inputName) ? current : empty;
}

// The number an input shows, or the number under a variable plugged into it.
export function readPreviewNumber(block, inputName, fallback) {
  const connection = block?.getInput(inputName)?.connection;
  const target = connection?.targetBlock();
  const value = target?.getField?.('NUM')
    ? target.getFieldValue('NUM')
    : connection?.getShadowState?.()?.fields?.NUM;
  const n = typeof value === 'string' ? parseFloat(value) : value;
  return Number.isFinite(n) ? n : fallback;
}

export function readLiveNumber(block, inputName, empty, current) {
  return block.getInputTargetBlock(inputName) ? readNumberInput(block, inputName, current) : empty;
}

// Numeric from an input's NUM field, with fallback.
export function readNumberInput(parent, inputName, fallback = 1) {
  const b = parent?.getInputTargetBlock?.(inputName);
  const v = b?.getField?.('NUM')?.getValue?.();
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : fallback;
}

// A number, or each number in a list block for inputs that take either.
export function readNumberOrList(parent, inputName, fallback = 1) {
  const list = parent?.getInputTargetBlock?.(inputName);
  if (list?.type !== 'lists_create_with') return readNumberInput(parent, inputName, fallback);
  return list.inputList
    .filter((input) => input.name?.startsWith('ADD'))
    .map((input) => readNumberInput(list, input.name, fallback));
}

export function readLineFromBlock(block, current = null) {
  const pointsBlock = block.getInputTargetBlock('POINTS');
  let points = block.getPoints();
  let tableColours = null;
  if (pointsBlock?.type === 'table_get') {
    const table = tableStartData(pointsBlock);
    const fromTable = table && tableLine(table);
    points = fromTable?.points.length ? fromTable.points : null;
    tableColours = fromTable?.colours ?? null;
  }
  const colourBlock = block.getInputTargetBlock('COLOR');
  const colour =
    colourBlock?.type === 'lists_create_with'
      ? readColourList(colourBlock).filter(Boolean)
      : readColourFromInputOrShadow(block, 'COLOR').value;
  const widthBlock = block.getInputTargetBlock('WIDTH');
  const literalWidth =
    widthBlock?.type === 'math_number' ||
    (widthBlock?.type === 'lists_create_with' &&
      widthBlock.getChildren(false).every((child) => child.type === 'math_number'));
  return flock.lineSettings({
    points: points ?? current?.points,
    color: tableColours ?? (colour?.length ? colour : (current?.colours ?? '#ef7a7a')),
    width: literalWidth ? readNumberOrList(block, 'WIDTH', 0.1) : (current?.widths ?? 0.1),
    ...Object.fromEntries(lineBlockOptions(block)),
  });
}

function readBoardFromBlock(block) {
  const board = {
    table: tableRefOf(block),
    width: literalNumber(block, 'WIDTH'),
    height: literalNumber(block, 'HEIGHT'),
    rows: literalNumber(block, 'ROWS'),
    size: literalNumber(block, 'SIZE'),
  };
  for (const key of ['width', 'height', 'rows', 'size']) {
    if (!Number.isFinite(board[key])) delete board[key];
  }
  return board;
}

export function readPictogramFromBlock(block) {
  return {
    table: tableRefOf(block),
    labels: block.getFieldValue('LABELS'),
    sizes: block.getFieldValue('SIZES'),
    each: readNumberInput(block, 'EACH', 1),
    shape: block.getFieldValue('SHAPE'),
    layout: block.getFieldValue('LAYOUT'),
    numbers: block.getFieldValue('NUMBERS') !== 'FALSE',
    emoji: block.getFieldValue('EMOJI'),
    colours: block.getFieldValue('COLOURS'),
    material: block.getFieldValue('MATERIAL'),
    size: readNumberInput(block, 'SIZE', 1),
  };
}

export function readBarChartFromBlock(block) {
  return {
    table: tableRefOf(block),
    labels: block.getFieldValue('LABELS'),
    sizes: block.getFieldValue('SIZES'),
    colours: block.getFieldValue('COLOURS'),
    material: block.getFieldValue('MATERIAL'),
    layout: block.getFieldValue('LAYOUT'),
    scale: block.getFieldValue('SCALE_MODE') === 'UNIT' ? readNumberInput(block, 'SCALE', 1) : null,
    numbers: block.getFieldValue('NUMBERS') !== 'FALSE',
    size: readNumberInput(block, 'SIZE', 1),
  };
}

export function readPieFromBlock(block) {
  return {
    table: tableRefOf(block),
    labels: block.getFieldValue('LABELS'),
    sizes: block.getFieldValue('SIZES'),
    colours: block.getFieldValue('COLOURS'),
    radius: readNumberInput(block, 'RADIUS', 2),
    thickness: readNumberInput(block, 'THICKNESS', 0.6),
  };
}

// Reads a colour from an input's target block, falling back to the shadow's value when present.
export function readColourFromInputOrShadow(parent, inputName) {
  const target = parent?.getInputTargetBlock?.(inputName);
  if (target) return readColourValue(target);

  const shadowDom = parent?.getInput?.(inputName)?.connection?.getShadowDom?.();

  if (!shadowDom?.querySelector) return { value: null, kind: 'none' };

  const shadowField =
    shadowDom.querySelector('field[name="COLOUR"]') ||
    shadowDom.querySelector('field[name="COLOR"]');

  const shadowValue = shadowField?.textContent || shadowField?.innerText || null;
  return shadowValue ? { value: shadowValue, kind: 'shadow' } : { value: null, kind: 'none' };
}

// A running particle effect follows edits to its block. An input holding
// anything other than a literal keeps the effect's current value.
export function updateParticleEffectFromBlock(block) {
  if (isProjectLoading() || !block || block.disposed) return;
  const systems = (flock.scene?.particleSystems ?? []).filter(
    (system) => system.metadata?.blockKey === block.id
  );
  for (const system of systems) {
    flock.updateParticleEffect(system, readParticleOptions(block, system));
  }
}

function readParticleOptions(block, system) {
  const toDeg = 180 / Math.PI;
  const colour = (inputName, current) => {
    const { value } = readColourFromInputOrShadow(block, inputName);
    if (typeof value === 'string') return value;
    return new flock.BABYLON.Color3(current.r, current.g, current.b).toHexString();
  };
  const number = (inputName, current) => readNumberInput(block, inputName, current);
  const emitter = system.particleEmitterType;
  const currentDirection = emitter?.useMeshNormalsForDirection
    ? { x: 0, y: 0, z: 0 }
    : (emitter?.direction1 ?? { x: 0, y: 0, z: 0 });

  return {
    emitRate: number('RATE', system.emitRate),
    colors: {
      start: colour('START_COLOR', system.color1),
      end: colour('END_COLOR', system.color2),
    },
    alphas: {
      start: number('START_ALPHA', system.color1.a),
      end: number('END_ALPHA', system.color2.a),
    },
    sizes: { start: number('MIN_SIZE', system.minSize), end: number('MAX_SIZE', system.maxSize) },
    lifetime: {
      min: number('MIN_LIFETIME', system.minLifeTime),
      max: number('MAX_LIFETIME', system.maxLifeTime),
    },
    shape: block.getFieldValue('SHAPE'),
    gravity: block.getFieldValue('GRAVITY') === 'TRUE',
    direction: {
      x: number('X', currentDirection.x),
      y: number('Y', currentDirection.y),
      z: number('Z', currentDirection.z),
    },
    rotation: {
      angularSpeed: {
        min: number('MIN_ANGULAR_SPEED', system.minAngularSpeed * toDeg),
        max: number('MAX_ANGULAR_SPEED', system.maxAngularSpeed * toDeg),
      },
      initialRotation: {
        min: number('MIN_INITIAL_ROTATION', system.minInitialRotation * toDeg),
        max: number('MAX_INITIAL_ROTATION', system.maxInitialRotation * toDeg),
      },
    },
  };
}

// Extract texture set, base colour (single or list), and alpha.
export function extractMaterialInfo(materialBlock) {
  if (!materialBlock) return { textureSet: 'NONE', baseColor: null, alpha: 1, scale: 1, angle: 0 };

  const textureSet =
    getBlockValue(materialBlock, 'TEXTURE_SET') ??
    getBlockValue(materialBlock, 'TEXTURE') ??
    'NONE';

  const read = readColourFromInputOrShadow(materialBlock, 'BASE_COLOR');
  const baseColor = read.value ?? null;

  const alpha = readNumberInput(materialBlock, 'ALPHA', 1);
  const scale = readNumberInput(materialBlock, 'SCALE', 1);
  const angle = readNumberInput(materialBlock, 'ANGLE', 0);

  return { textureSet, baseColor, alpha, scale, angle };
}

function applyBackgroundColorFromBlock(block) {
  if (!block.isEnabled()) {
    if (getActiveSceneControllerBlockId() === block.id) {
      setClearSkyToBlack();
    }
    return;
  }

  // Don't steal sky controller ownership from another block that still exists.
  const currentOwnerId = getActiveSceneControllerBlockId();
  if (currentOwnerId && currentOwnerId !== block.id) {
    const ownerBlock = Blockly.getMainWorkspace()?.getBlockById(currentOwnerId);
    if (ownerBlock && !ownerBlock.disposed) {
      return;
    }
  }

  setActiveSceneControllerBlockId(block);
  const read = readColourFromInputOrShadow(block, 'COLOR');
  flock.setSky(read.value, { clear: true });
}

export function clearSkyMesh({ preserveClearColor = true } = {}) {
  // Dispose the existing sky dome without forcing the clear colour to change;
  // callers decide what the next background should be.
  if (flock.sky) {
    flock.disposeMesh(flock.sky);
    flock.sky = null;
  }

  if (!preserveClearColor) {
    const clearColor = flock.initialClearColor
      ? (flock.initialClearColor.clone?.() ?? flock.initialClearColor)
      : new flock.BABYLON.Color3(0, 0, 0);

    flock.scene.clearColor = clearColor;
  }

  delete meshMap['sky'];
}

export function setClearSkyToBlack() {
  if (flock.meshDebug) console.log('*** Setting clear sky to black');
  const fallbackColor =
    flock.initialClearColor?.toHexString?.() ?? flock.initialClearColor ?? '#000000';

  setActiveSceneControllerBlockId(null);
  flock.setSky(fallbackColor, { clear: true });
}

// Add this function before updateMeshFromBlock
export function updateOrCreateMeshFromBlock(block, changeEvent) {
  const sceneControllerTypes = [
    'set_sky_color',
    'set_background_color',
    'create_ground',
    'create_map',
  ];

  if (flock.meshDebug)
    console.log('Update or create mesh from block', block.type, changeEvent.type);

  if (!isMainWorkspaceEvent(changeEvent, block)) {
    return;
  }

  const cloneOwner = getCloneDoOwner(block);
  if (cloneOwner) {
    const loading = isProjectLoading() && !changeEvent?.recordUndo;
    const applies =
      changeEvent?.type === Blockly.Events.BLOCK_CHANGE ||
      changeEvent?.type === Blockly.Events.BLOCK_MOVE;
    if (applies && !loading) {
      applyCloneDoBlock(block, cloneOwner);
    }
    return;
  }

  if (isInsideActiveCombine(block)) return;

  const meshes = getMeshesFromBlock(block);
  const isConnectedToEnabledChain = isBlockConnectedToEnabledChain(block);
  if (flock.meshDebug) console.log(meshes);
  const wasDisabled = changeEvent?.oldValue === true || changeEvent?.oldValue === 'true';
  const nowEnabled = changeEvent?.newValue === false || changeEvent?.newValue === 'false';
  const isEnabledEvent =
    changeEvent?.type === Blockly.Events.BLOCK_CHANGE &&
    changeEvent.element === 'disabled' &&
    wasDisabled &&
    nowEnabled;
  const isImmediateEnabledCreate =
    changeEvent?.type === Blockly.Events.BLOCK_CREATE &&
    isConnectedToEnabledChain &&
    meshes.length === 0;
  const isConnectedMove =
    changeEvent?.type === Blockly.Events.BLOCK_MOVE &&
    isConnectedToEnabledChain &&
    meshes.length === 0;

  if (!isConnectedToEnabledChain) {
    if (!isInsideProcedureDefinition(block) && meshes.length) deleteMeshFromBlock(block.id);
    return;
  }
  if ((isProjectLoading() && !changeEvent?.recordUndo) || block.disposed) return;

  // Record so meshes spawned later in a loop/event pick the edit up too.
  recordLiveEdit(block, changeEvent);

  const alreadyCreatingMesh = meshMap[block.id] !== undefined;
  if (!alreadyCreatingMesh && (isEnabledEvent || isImmediateEnabledCreate || isConnectedMove)) {
    if (!COPIES_TYPES.has(block.type) && hasComputedValue(block)) return;
    if (sceneControllerTypes.includes(block.type)) {
      updateMeshFromBlock(meshes, block, changeEvent);
    } else {
      createMeshOnCanvas(block);
    }
    return;
  }
  if (flock.meshDebug) {
    console.log(
      'Should update?',
      changeEvent?.type === Blockly.Events.BLOCK_CHANGE ||
        changeEvent?.type === Blockly.Events.BLOCK_CREATE ||
        changeEvent?.type === Blockly.Events.BLOCK_MOVE
    );
  }
  if (REBUILT_FROM_SOURCE_TYPES.has(block.type)) {
    if (COPIES_TYPES.has(block.type) && relayoutCopies(block, changeEvent)) return;
    scheduleCloneRebuild(block);
    return;
  }
  if (
    (changeEvent?.type === Blockly.Events.BLOCK_CHANGE ||
      changeEvent?.type === Blockly.Events.BLOCK_CREATE ||
      changeEvent?.type === Blockly.Events.BLOCK_MOVE) &&
    (meshes.length || sceneControllerTypes.includes(block.type))
  ) {
    updateMeshFromBlock(meshes, block, changeEvent);
  }
}

const COPIES_LAYOUT_INPUTS = ['SPACING', 'PER_ROW'];
const COPIES_LINK_FIELDS = {
  WIDTH: 'width',
  HEIGHT: 'height',
  DEPTH: 'depth',
  Y: 'y',
  SIZE: 'size',
  COLOR: 'colour',
  MATERIAL: 'material',
  ALPHA: 'alpha',
  LABEL: 'label',
  NOTE: 'note',
};

// Layout, link and count edits change the existing copies, so whatever their DO section did stays.
function relayoutCopies(block, changeEvent) {
  if (changeEvent?.type !== Blockly.Events.BLOCK_CHANGE || changeEvent.element !== 'field') {
    return false;
  }
  const changed = block.workspace.getBlockById(changeEvent.blockId);
  const scaleBlock = block.getInputTargetBlock('SCALE');
  const relink =
    changed === block
      ? changeEvent.name in COPIES_LINK_FIELDS || changeEvent.name === 'SCALE_MODE'
      : Boolean(changed) && changed === scaleBlock && changeEvent.name === 'NUM';
  if (relink) {
    if (cloneRebuildTimers.has(block.id)) return false;
    const fixed = block.getFieldValue('SCALE_MODE') === 'UNIT';
    const links = {};
    for (const [field, key] of Object.entries(COPIES_LINK_FIELDS)) {
      links[key] = block.getFieldValue(field);
    }
    return flock._relinkCollection(
      block.id,
      links,
      fixed ? readPreviewNumber(block, 'SCALE', 1) : null
    );
  }
  const countBlock = block.getInputTargetBlock('COUNT');
  if (changed && changed === countBlock && changeEvent.name === 'NUM') {
    if (cloneRebuildTimers.has(block.id)) return false;
    return flock._recountCollection(block.id, readPreviewNumber(block, 'COUNT', 1));
  }
  const layoutEdit =
    changed === block
      ? changeEvent.name === 'LAYOUT'
      : changeEvent.name === 'NUM' &&
        COPIES_LAYOUT_INPUTS.some((name) => block.getInputTargetBlock(name) === changed);
  if (!layoutEdit || cloneRebuildTimers.has(block.id)) return false;
  return flock._relayoutCollection(block.id, {
    layout: block.getFieldValue('LAYOUT'),
    spacing: readPreviewNumber(block, 'SPACING', 1.2),
    perRow: readPreviewNumber(block, 'PER_ROW', 3),
  });
}

function isInsideActiveCombine(block) {
  for (let parent = block.getSurroundParent?.(); parent; parent = parent.getSurroundParent()) {
    if (parent.type === 'combine' && parent.getFieldValue('ACTIVE') === 'TRUE') return true;
  }
  return false;
}

function isBlockConnectedToEnabledChain(block) {
  if (!block?.isEnabled?.()) return false;
  if (block.previousConnection && !block.previousConnection.isConnected?.()) {
    return false;
  }

  let root = block;
  let parent = block.getParent?.();
  while (parent) {
    root = parent;
    parent = parent.getParent?.();
  }

  if (isInsideProcedureDefinition(block)) {
    return false;
  }

  return root?.isEnabled?.() ?? false;
}

const LITERAL_VALUE_TYPES = new Set([
  'math_number',
  'map_name',
  'table_get',
  'ground_level',
  'same_number',
  'text',
  'text_multiline',
  'vector',
  'colour',
  'skin_colour',
  'greyscale_colour',
  'colour_from_string',
  'random_colour',
  'material',
  'gradient_colour',
  'gradient_texture_material',
  'gradient_material',
  'text_material',
  'lists_create_with',
]);

export function hasComputedValue(block) {
  return block.inputList.some((input) => {
    if (input.type !== Blockly.INPUT_VALUE) return false;
    const target = input.connection?.targetBlock();
    if (!target) return false;
    if (!target.isShadow() && !LITERAL_VALUE_TYPES.has(target.type)) return true;
    return hasComputedValue(target);
  });
}

function isEditInsideComputedValue(changeEvent) {
  let b = changeEvent?.blockId && Blockly.getMainWorkspace()?.getBlockById(changeEvent.blockId);
  let computed = false;
  while (b?.outputConnection) {
    if (!LITERAL_VALUE_TYPES.has(b.type)) computed = true;
    b = b.getParent();
  }
  return computed && !!b;
}

function isBlockIdDescendantOf(rootBlock, id) {
  if (!rootBlock || !id) return false;
  if (rootBlock.id === id) return true;

  const descendants = rootBlock.getDescendants(false);
  return descendants.some((d) => d.id === id);
}

// Like isBlockIdDescendantOf, but the blocks stacked after rootBlock are not
// part of it.
function isBlockIdWithin(rootBlock, id) {
  if (!rootBlock || !id) return false;
  if (rootBlock.id === id) return true;
  for (let child = rootBlock.workspace.getBlockById(id); child; ) {
    const parent = child.getParent();
    if (parent === rootBlock) return rootBlock.getNextBlock() !== child;
    child = parent;
  }
  return false;
}

function safeGetFieldValue(block, fieldName) {
  if (!block || !fieldName) return null;
  const fld = block.getField(fieldName);
  return fld ? fld.getValue() : null;
}

function updateSkyFromBlock(block) {
  if (!block.isEnabled()) {
    if (getActiveSceneControllerBlockId() === block.id) {
      setClearSkyToBlack();
    }
    return;
  }

  // Don't steal sky controller ownership from another block that still exists.
  const currentOwnerId = getActiveSceneControllerBlockId();
  if (currentOwnerId && currentOwnerId !== block.id) {
    const ownerBlock = Blockly.getMainWorkspace()?.getBlockById(currentOwnerId);
    if (ownerBlock && !ownerBlock.disposed) {
      return;
    }
  }

  setActiveSceneControllerBlockId(block);

  const { value } = readColourFromInputOrShadow(block, 'COLOR');
  if (value != null) flock.setSky(value);
  else if (!block.getInputTargetBlock('COLOR')) flock.setSky('#6495ED');
}

function updateLoadBlockScaleFromEvent(mesh, block, changeEvent) {
  mesh.metadata = mesh.metadata || {};

  // Extract old/new values from the Blockly change event, even if it came from the child math_number
  const getScaleFromEvent = (blk, ev) => {
    const num = (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    // 1) If this change came from the child plugged into SCALE, use its old/new
    const inp = blk.getInput && blk.getInput('SCALE');
    const child =
      inp && inp.connection && inp.connection.targetBlock && inp.connection.targetBlock();

    if (child && ev && ev.type === Blockly.Events.CHANGE && ev.blockId === child.id) {
      // ev.element likely "field", ev.name likely "NUM"
      return {
        oldScale: num(ev.oldValue),
        newScale: num(ev.newValue),
      };
    }

    // 2) If the change came from an inline field on the parent, use that
    if (ev && ev.type === Blockly.Events.CHANGE && ev.blockId === blk.id && ev.name === 'SCALE') {
      return {
        oldScale: num(ev.oldValue),
        newScale: num(ev.newValue),
      };
    }

    // 3) Fallback: read current value block (post-change)
    const readCurrent = () => {
      if (child && typeof child.getFieldValue === 'function') {
        const v = num(child.getFieldValue('NUM'));
        if (v != null) return v;
      }
      // inline field fallback
      const v2 = num(blk.getField && blk.getField('SCALE') && blk.getFieldValue('SCALE'));
      return v2 != null ? v2 : 1;
    };

    const cur = readCurrent();
    return { oldScale: null, newScale: cur };
  };

  const { oldScale, newScale } = getScaleFromEvent(block, changeEvent);
  const toNum = (v, d) => (Number.isFinite(v) ? Number(v) : d);
  const prev = toNum(oldScale, null);
  const next = toNum(newScale, 1);

  if (!mesh.metadata.__unitScale) {
    const divider = prev || next || 1;
    mesh.metadata.__unitScale = {
      x: mesh.scaling.x / divider,
      y: mesh.scaling.y / divider,
      z: mesh.scaling.z / divider,
    };
  }

  // Apply absolute scale: scaling = unit × newScale
  const u = mesh.metadata.__unitScale;
  mesh.scaling.set(u.x * next, u.y * next, u.z * next);
  mesh.metadata.__lastAppliedScale = next;

  // Keep base on ground
  mesh.computeWorldMatrix(true);
  mesh.refreshBoundingInfo();
  const ext = mesh.getBoundingInfo().boundingBox.extendSizeWorld;

  const getNumInput = (blk, name, def = 0) => {
    const inp = blk.getInput && blk.getInput(name);
    const tgt = inp && inp.connection && inp.connection.targetBlock && inp.connection.targetBlock();
    const v = tgt ? Number(tgt.getFieldValue('NUM')) : def;
    return Number.isFinite(v) ? v : def;
  };
  const baseY = hasGroundLevelY(block) ? groundYForBlock(block) : getNumInput(block, 'Y', 0);
  mesh.position.y = baseY + ext.y;

  mesh.computeWorldMatrix(true);
  mesh.refreshBoundingInfo();

  // flock.updatePhysics(mesh);
  //flock.adjustMaterialTilingForHierarchy(mesh);

  if (flock.meshDebug) {
    console.log('[SCALE change]', {
      oldScale,
      newScale,
      unit: mesh.metadata.__unitScale,
      applied: mesh.scaling.clone(),
    });
  }
}

export function getColorRoot(mesh) {
  let current = mesh;
  while (current) {
    if (current.metadata?._attachedTargetName) {
      flock.setPhysics(current.name, 'NONE');
      return current;
    }
    if (
      !current.parent ||
      current.parent.metadata?.shapeType === 'Group' ||
      flock._isSeparateObject(current)
    ) {
      return current;
    }
    current = current.parent;
  }
  return mesh;
}

export function updatePrefabMaterial(prefabBlock, index) {
  const entry = prefabBlock.getInputTargetBlock(prefabBlock.argInputNames_()[index]);
  if (!entry) return;
  const materialInfo = entry.type === 'material' ? extractMaterialInfo(entry) : null;
  const color = materialInfo ? materialInfo.baseColor : readColourValue(entry).value;
  if (!color) return;
  for (const group of getMeshesFromBlock(prefabBlock)) {
    if (!group.metadata?.isPrefab) continue;
    for (const part of group.getChildMeshes(false)) {
      if (part.metadata?.prefabMaterialIndex === index) {
        handleMaterialOrColorChange(part, entry, 'COLOR', color, materialInfo);
      }
    }
  }
}

export function handleMaterialOrColorChange(mesh, block, changed, color, materialInfo) {
  if (
    !(
      ['COLOR', 'COLORS', 'BASE_COLOR', 'ALPHA', 'MATERIAL_OPTION'].includes(changed) ||
      changed.startsWith?.('ADD')
    )
  ) {
    if (flock.meshDebug) console.log('Returning');
    return mesh;
  }

  if (block?.type === 'load_model' && !block.colorsEdited) return mesh;

  const root = getColorRoot(mesh);

  const alpha = materialInfo?.alpha ?? 1;

  let rawColor = materialInfo?.colors || materialInfo?.baseColor || color;
  const textureSet = materialInfo?.textureSet;

  if (!rawColor) {
    if (!textureSet || textureSet === 'NONE') return root;
    const firstMat = [root, ...flock._ownDescendants(root)].find((m) => m.material)?.material;
    rawColor = firstMat?.diffuseColor?.toHexString() || '#ffffff';
  }

  let input;
  if (textureSet && textureSet !== 'NONE') {
    input = {
      color: rawColor,
      alpha,
      materialName: textureSet,
      scale: materialInfo?.scale ?? 1,
      angle: materialInfo?.angle ?? 0,
    };
  } else {
    input = rawColor;
  }

  flock.applyMaterialToHierarchy(root, input, {
    applyColor: true,
    alpha,
    blockKey: root.metadata?.blockKey,
    ownOnly: true,
  });

  return root;
}

function updateGroundFromBlock(_mesh, _block, _changeEvent) {
  if (flock.meshDebug) console.log('Use map block instead of ground');
}

export function mapSourceFromBlock(block) {
  const source = block.getInputTargetBlock('MAP');
  if (!source) return 'NONE';
  if (source.type === 'map_name') return source.getFieldValue('MAP_NAME') || 'NONE';
  if (source.type === 'table_get') return { grid: terrainGrid(tableStartRows(source)) };
  return null;
}

function updateMapFromBlock(mesh, block, changeEvent) {
  // Don't steal ground ownership from another block while the current owner still exists.
  // This prevents a second map block from taking over and causing its deletion to remove the ground.
  const currentOwnerId = meshBlockIdMap['ground'];
  if (currentOwnerId && currentOwnerId !== block.id) {
    const ownerBlock = Blockly.getMainWorkspace()?.getBlockById(currentOwnerId);
    if (ownerBlock && !ownerBlock.disposed) {
      return;
    }
  }

  meshMap['ground'] = block;
  meshBlockIdMap['ground'] = block.id;

  const mapName = mapSourceFromBlock(block);
  if (mapName === null) return;
  const materialBlock = block.getInputTargetBlock('MATERIAL');

  if (!materialBlock) return;

  // A raw colour/list block may be connected directly to MATERIAL (not via a
  // material block), so dispatch on block type and pass the raw value straight
  // to createMap to match the generated-JS code path.
  const isMaterialBlock = materialBlock.type === 'material';
  let read, mapArg;
  if (isMaterialBlock) {
    const { textureSet, alpha, scale, angle } = extractMaterialInfo(materialBlock);
    read = readColourFromInputOrShadow(materialBlock, 'BASE_COLOR');
    const materialName = !textureSet || textureSet === 'NONE' ? 'none.png' : textureSet;
    mapArg = { color: read.value, materialName, alpha, scale, angle };
  } else {
    read = readColourValue(materialBlock);
    mapArg = read.value;
  }

  const colorIsEmpty = read.value == null || (Array.isArray(read.value) && read.value.length === 0);
  if (colorIsEmpty) {
    // Retry once — mutator operations briefly leave the colour list empty.
    // If still empty after the retry, bail silently to avoid an infinite loop.
    const wasRetrying = block.__mapRetry;
    block.__mapRetry = false;
    if (!wasRetrying) {
      block.__mapRetry = true;
      requestAnimationFrame(() => updateMapFromBlock(mesh, block, changeEvent));
    }
    return;
  }
  block.__mapRetry = false;

  flock.createMap(mapName, mapArg);
}

// True when a colour input contains a random colour anywhere — meaning it must
// be rolled per mesh.
function inputSubtreeHasRandomColour(target) {
  return !!target?.getDescendants(false).some((b) => b.type === 'random_colour');
}

export function colourSourceIsRandom(block) {
  if (!block?.getInputTargetBlock) return false;
  const inputName = ['load_multi_object', 'load_model'].includes(block.type) ? 'COLORS' : 'COLOR';
  return inputSubtreeHasRandomColour(block.getInputTargetBlock(inputName));
}

function resolveColorAndMaterialForBlock(block) {
  if (block.type === 'load_multi_object' || block.type === 'load_model') {
    return { color: readColourList(block.getInputTargetBlock('COLORS')), materialInfo: null };
  }
  if (block.type === 'create_map') return { color: undefined, materialInfo: null };

  const colorInput = block.getInputTargetBlock('COLOR');
  if (colorInput?.type === 'material') {
    const materialInfo = extractMaterialInfo(colorInput);
    return { color: materialInfo.baseColor, materialInfo };
  }
  return { color: readColourFromInputOrShadow(block, 'COLOR').value, materialInfo: null };
}

// assumes getXYZFromBlock is imported / available in this module

function literalNumber(block, inputName) {
  const target = block.getInputTargetBlock(inputName);
  return target?.type === 'math_number' ? Number(target.getFieldValue('NUM')) : NaN;
}

function handlePrimitiveGeometryChange(mesh, block, changed) {
  if (!mesh || !block) return;

  // Re-pin to this mesh's own anchor, not the block's authored position, so
  // loop-spawned copies aren't all yanked together. Capture before resizing.
  const anchor = readBlockPosition(mesh, block);

  const repositionPrimitiveFromBlock = () => {
    if (mesh.isDisposed?.()) return;
    const parentMesh = detachFromParent(mesh);
    try {
      placeAtBlockPosition(mesh, block, anchor);
    } finally {
      reattachToParent(mesh, parentMesh);
    }
    flock.updatePhysics?.(mesh);
  };

  const applyPrimitiveUVTiling = (shapeType, dims) => {
    const TILE_SIZE = TEXTURE_TILE_SIZE;
    switch (shapeType) {
      case 'Box':
      case 'Wedge':
        flock.setSizeBasedBoxUVs(mesh, dims.width, dims.height, dims.depth, TILE_SIZE);
        break;
      case 'Sphere':
        flock.setSphereUVs(mesh, dims.diameter, TILE_SIZE);
        break;
      case 'Cylinder':
        flock.setSizeBasedCylinderUVs(
          mesh,
          dims.height,
          dims.diameterTop,
          dims.diameterBottom,
          TILE_SIZE
        );
        break;
      case 'Capsule':
        flock.setCapsuleUVs(mesh, dims.radius, dims.height, TILE_SIZE);
        break;
      case 'Plane':
        flock.setSizeBasedPlaneUVs(mesh, dims.width, dims.height, TILE_SIZE);
        break;
    }
  };

  switch (block.type) {
    case 'create_box': {
      if (['WIDTH', 'HEIGHT', 'DEPTH'].includes(changed)) {
        const width = literalNumber(block, 'WIDTH');
        const height = literalNumber(block, 'HEIGHT');
        const depth = literalNumber(block, 'DEPTH');
        if (![width, height, depth].every(Number.isFinite)) break;

        setAbsoluteSize(mesh, width, height, depth);
        applyPrimitiveUVTiling('Box', { width, height, depth });
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_sphere': {
      if (['DIAMETER_X', 'DIAMETER_Y', 'DIAMETER_Z'].includes(changed)) {
        const dx = literalNumber(block, 'DIAMETER_X');
        const dy = literalNumber(block, 'DIAMETER_Y');
        const dz = literalNumber(block, 'DIAMETER_Z');
        if (![dx, dy, dz].every(Number.isFinite)) break;

        setAbsoluteSize(mesh, dx, dy, dz);
        applyPrimitiveUVTiling('Sphere', {
          diameter: Math.max(dx, dy, dz),
        });
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_cylinder': {
      if (['HEIGHT', 'DIAMETER_TOP', 'DIAMETER_BOTTOM', 'TESSELLATIONS'].includes(changed)) {
        const h = literalNumber(block, 'HEIGHT');
        const dt = literalNumber(block, 'DIAMETER_TOP');
        const db = literalNumber(block, 'DIAMETER_BOTTOM');
        const s = literalNumber(block, 'TESSELLATIONS');
        if (![h, dt, db, s].every(Number.isFinite)) break;

        updateCylinderGeometry(mesh, dt, db, h, s);
        applyPrimitiveUVTiling('Cylinder', {
          height: h,
          diameterTop: dt,
          diameterBottom: db,
        });

        // only reposition when actual dimensions change, not tessellation
        if (['HEIGHT', 'DIAMETER_TOP', 'DIAMETER_BOTTOM'].includes(changed)) {
          repositionPrimitiveFromBlock();
        }
      }
      break;
    }

    case 'create_capsule': {
      if (['HEIGHT', 'DIAMETER'].includes(changed)) {
        const d = literalNumber(block, 'DIAMETER');
        const h = literalNumber(block, 'HEIGHT');
        if (![d, h].every(Number.isFinite)) break;

        updateCapsuleGeometry(mesh, d, h);
        applyPrimitiveUVTiling('Capsule', { radius: d / 2, height: h });
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_wedge': {
      if (['WIDTH', 'HEIGHT', 'DEPTH', 'PEAK', 'AXIS'].includes(changed)) {
        const w = literalNumber(block, 'WIDTH');
        const h = literalNumber(block, 'HEIGHT');
        const d = literalNumber(block, 'DEPTH');
        const peak = literalNumber(block, 'PEAK');
        if (![w, h, d, peak].every(Number.isFinite)) break;
        const axis = block.getFieldValue('AXIS');

        updateWedgeGeometry(mesh, w, h, d, peak, axis);
        applyPrimitiveUVTiling('Wedge', { width: w, height: h, depth: d });
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_line': {
      if (LINE_CHANGES.has(changed)) {
        flock.setLineShape(mesh, readLineFromBlock(block, mesh.metadata.line));
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_pictogram': {
      if (PICTOGRAM_CHANGES.has(changed)) {
        flock.setPictogramShape(mesh, readPictogramFromBlock(block));
        if (changed === 'SIZE') mesh.scaling.set(1, 1, 1);
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_bar_chart': {
      if (BAR_CHANGES.has(changed)) {
        flock.setBarChartShape(mesh, readBarChartFromBlock(block));
        if (changed === 'SIZE') mesh.scaling.set(1, 1, 1);
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_pie_chart': {
      if (PIE_CHANGES.has(changed)) {
        flock.setPieChartShape(mesh, readPieFromBlock(block));
        if (changed === 'RADIUS' || changed === 'THICKNESS') mesh.scaling.set(1, 1, 1);
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_freeform': {
      if (changed === 'VERTICES') {
        const points = block.getPoints();
        const faces = block.getFaces();
        if (points && !shapeError(points, faces)) {
          flock.setFreeformShape(mesh, points, faces);
          repositionPrimitiveFromBlock();
        }
      } else if (changed === 'ROUNDING' || changed === 'RADIUS') {
        mesh.metadata.freeformRounding = block.getRounding(mesh.metadata.freeformRounding?.radius);
        flock.setFreeformShape(mesh, mesh.metadata.freeformPoints, mesh.metadata.freeformFaces);
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_donut':
    case 'create_ring': {
      if (['HEIGHT', 'DIAMETER', 'INNER_DIAMETER', 'THICKNESS', 'SIDES'].includes(changed)) {
        const readNumber = (name) => literalNumber(block, name);
        const sizeInputs = ['DIAMETER', 'INNER_DIAMETER', 'THICKNESS', 'HEIGHT', 'SIDES'];
        if (sizeInputs.some((name) => block.getInput(name) && !Number.isFinite(readNumber(name)))) {
          break;
        }
        const innerDrives = block.wallDriver_ === 'INNER_DIAMETER';
        const requested = {
          diameter: readNumber('DIAMETER'),
          innerDiameter: readNumber('INNER_DIAMETER'),
          thickness: innerDrives ? undefined : readNumber('THICKNESS'),
          height: readNumber('HEIGHT'),
          tessellation: readNumber('SIDES'),
        };
        const resized =
          block.type === 'create_donut'
            ? updateDonutGeometry(mesh, requested)
            : updateRingGeometry(mesh, requested);
        if (resized && changed !== 'SIDES') {
          repositionPrimitiveFromBlock();
        }
      }
      break;
    }

    case 'create_plane': {
      if (['HEIGHT', 'WIDTH'].includes(changed)) {
        const w = literalNumber(block, 'WIDTH');
        const h = literalNumber(block, 'HEIGHT');
        if (![w, h].every(Number.isFinite)) break;

        setAbsoluteSize(mesh, w, h, 0);
        applyPrimitiveUVTiling('Plane', { width: w, height: h });
        repositionPrimitiveFromBlock();
      }
      break;
    }

    case 'create_board': {
      if (!BOARD_CHANGES.has(changed)) break;
      const board = readBoardFromBlock(block);
      if (['WIDTH', 'HEIGHT'].includes(changed)) {
        if (![board.width, board.height].every(Number.isFinite)) break;
        setAbsoluteSize(mesh, board.width, board.height, BOARD_DEPTH);
      }
      flock.setBoardShape(mesh, board);
      if (['WIDTH', 'HEIGHT'].includes(changed)) repositionPrimitiveFromBlock();
      break;
    }

    case 'create_3d_text': {
      const horizontal = block.getFieldValue('HORIZONTAL') === 'TRUE';
      const newSize = literalNumber(block, 'SIZE');
      const depthList = block.getInputTargetBlock('DEPTH');
      const newDepth =
        depthList?.type === 'lists_create_with'
          ? depthList.inputList
              .filter((input) => input.name?.startsWith('ADD'))
              .map((input) => literalNumber(depthList, input.name))
          : literalNumber(block, 'DEPTH');
      const spacing = literalNumber(block, 'SPACING');
      if (![newSize, spacing, ...[newDepth].flat()].every(Number.isFinite)) break;
      // Per-letter depths can't be reached by scaling, so rebuild instead.
      const rebuildFor = Array.isArray(newDepth)
        ? ['TEXT', 'HORIZONTAL', 'SPACING', 'SIZE', 'DEPTH']
        : ['TEXT', 'HORIZONTAL', 'SPACING'];

      if (rebuildFor.includes(changed)) {
        const text = block.getInputTargetBlock('TEXT');
        const value = text?.getFieldValue('TEXT') ?? text?.getFieldValue('NUM');
        if (value === null || value === undefined || String(value) === '') break;
        flock
          ._rebuild3DTextGeometry(mesh, {
            text: String(value),
            font: 'fonts/FreeSansBold.ttf',
            size: newSize,
            depth: newDepth,
            spacing,
            horizontal,
          })
          .then(repositionPrimitiveFromBlock)
          .catch((error) => console.error('Error rebuilding 3D text:', error));
      } else if (['SIZE', 'DEPTH'].includes(changed)) {
        mesh.computeWorldMatrix(true);
        mesh.refreshBoundingInfo();
        // Glyph height is a font-dependent fraction of SIZE, so scale from the
        // size the geometry was built at rather than matching SIZE directly.
        const builtSize = mesh.metadata?.textSize;
        const factor = builtSize > 0 ? newSize / builtSize : 1;
        const ext = mesh.getBoundingInfo().boundingBox.extendSize;
        const newW = ext.x * 2 * factor;
        // Horizontal text's letter height runs along Z and its depth along Y.
        const newH = (horizontal ? ext.z : ext.y) * 2 * factor;

        if (horizontal) {
          setAbsoluteSize(mesh, newW, newDepth, newH);
        } else {
          setAbsoluteSize(mesh, newW, newH, newDepth);
        }
        mesh.metadata = { ...mesh.metadata, textSize: newSize };
        repositionPrimitiveFromBlock();
      }
      break;
    }
  }
}

function handleLoadBlockChange(meshes, block, changed, changeEvent) {
  // All load_* blocks: replace model when MODELS changes
  if (
    ['load_object', 'load_multi_object', 'load_model', 'load_character'].includes(block.type) &&
    changed === 'MODELS'
  ) {
    meshes.forEach((mesh) => replaceMeshModel(mesh, block, changeEvent));
    return true; // caller should return early
  }

  // Extra handling for load_character colour fields
  if (block.type === 'load_character' && changed in colorFields) {
    const read = (name) => readColourValue(block.getInputTargetBlock(name)).value;
    const colors = {
      hair: read('HAIR_COLOR'),
      skin: read('SKIN_COLOR'),
      eyes: read('EYES_COLOR'),
      tshirt: read('TSHIRT_COLOR'),
      shorts: read('SHORTS_COLOR'),
      sleeves: read('SLEEVES_COLOR'),
    };

    meshes.forEach((mesh) => {
      if (mesh) flock.applyColorsToCharacter(mesh, colors);
    });
  }

  return false;
}

// Utility: read X/Y/Z numeric inputs from a Blockly block
export function getXYZFromBlock(block) {
  if (!block) return { x: null, y: null, z: null };

  const getNum = (inputName) => {
    const input = block.getInput(inputName);
    const targetBlock = input?.connection?.targetBlock();
    return targetBlock?.getFieldValue('NUM');
  };

  return {
    x: getNum('X'),
    y: hasGroundLevelY(block) ? String(groundYForBlock(block)) : getNum('Y'),
    z: getNum('Z'),
  };
}

function isBoneAttached(mesh) {
  return !!mesh?.metadata?._attachedTargetName;
}

// attach overwrites position with the bone offset, so live edits that move an
// attached object must replay it.
function reattachToBone(mesh) {
  const md = mesh?.metadata;
  if (!md?._attachedTargetName) return;
  flock.attach(mesh.name, md._attachedTargetName, {
    boneName: md._attachedBoneName,
    x: md._attachedOffset?.x ?? 0,
    y: md._attachedOffset?.y ?? 0,
    z: md._attachedOffset?.z ?? 0,
  });
}

// Pending deferred position applies for parented child objects: mesh -> block.
const _pendingChildPositionApply = new Map();

// A child object's position block holds a WORLD position, but the child follows
// its parent, so applying it inline is order-dependent: during a grouped
// parent-move undo/redo the child's block reverts while the parent is still
// mid-revert, and applying then (followed by the parent settling) lands the
// child a move-distance away. Deferring the apply to a microtask sidesteps this
// — by the time it runs the whole event batch has processed and the parent has
// settled (the child has followed it), so applying the block position is a true
// no-op for a parent move/undo/redo, and a genuine move for a direct edit.
function scheduleChildPositionApply(mesh, block) {
  const alreadyPending = _pendingChildPositionApply.has(mesh);
  _pendingChildPositionApply.set(mesh, block);
  if (alreadyPending) return;

  queueMicrotask(() => {
    const pendingBlock = _pendingChildPositionApply.get(mesh);
    _pendingChildPositionApply.delete(mesh);
    applyChildBlockPosition(mesh, pendingBlock);
  });
}

function applyChildBlockPosition(mesh, block) {
  if (!mesh || mesh.isDisposed?.() || !mesh.parent) return;
  if (!block || block.disposed) return;

  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const position = getXYZFromBlock(block);
  const childParent = mesh.parent;

  flock.setBlockPositionOnMesh(mesh, {
    x: num(position.x, mesh.position.x),
    y: num(position.y, mesh.position.y),
    z: num(position.z, mesh.position.z),
    useY: true,
  });
  flock.updatePhysics?.(mesh);

  if (childParent?.metadata?.shapeType === 'Group') {
    const groupBlock = meshMap[childParent.metadata?.blockKey];
    if (groupBlock) recomputeGroupPivot(groupBlock);
  }
}

// Matches Play: a mesh made anywhere inside a group's DO joins the nearest
// group, unless an active combine or a definition claims it first.
function nearestGroupContainer(block) {
  for (let cur = block?.getSurroundParent?.(); cur; cur = cur.getSurroundParent?.()) {
    if (cur.type === 'create_group') return cur;
    if (cur.type === 'combine' && cur.getFieldValue('ACTIVE') === 'TRUE') return null;
    if (cur.type?.startsWith('procedures_def')) return null;
  }
  return null;
}

export function findEnclosingGroupBlock(block) {
  const container = nearestGroupContainer(block);
  return container?.getFieldValue('ACTIVE') === 'TRUE' ? container : null;
}

// A dragged stack carries the meshes of every block inside it.
export function syncGroupParentsInStack(block) {
  if (!block || block.disposed || isInsideProcedureDefinition(block)) return;
  for (const moved of block.getDescendants(false)) {
    if (isInitialTransformBlock(moved)) continue;
    getMeshesFromBlock(moved).forEach((mesh) => syncGroupParentOnMove(mesh, moved));
  }
}

// An explicit parent (another mesh or a bone) set by a parent block outranks
// group membership, as in Play where that block runs after the group's.
function hasOwnParent(mesh) {
  return !!mesh.parent && mesh.parent.metadata?.shapeType !== 'Group';
}

function resolveGroupMesh(groupBlock) {
  if (!groupBlock) return null;
  return (
    getMeshFromBlock(groupBlock) ||
    flock.scene?.meshes?.find((m) => m?.metadata?.blockKey === groupBlock.id)
  );
}

export function attachToEnclosingGroupIfAny(block, mesh) {
  if (!mesh) return;
  const groupBlock = findEnclosingGroupBlock(block);
  const groupMesh = resolveGroupMesh(groupBlock);
  if (!groupMesh || groupMesh === mesh) return;
  mesh.setParent(groupMesh);
  flock._syncAttachedPhysics?.(mesh);

  const eventGroupId = Blockly.utils.idGenerator.genUid();
  Blockly.Events.setGroup(eventGroupId);
  try {
    recomputeGroupPivot(groupBlock);
  } finally {
    Blockly.Events.setGroup(false);
  }
}

// Called with (memberMesh, groupMesh) when a drop groups a mesh. Owned by
// gizmos.js (selection); blockmesh must not import gizmos back.
let groupSelectionFollower = null;

export function setGroupSelectionFollower(fn) {
  groupSelectionFollower = typeof fn === 'function' ? fn : null;
}

let groupActiveToggleListener = null;

// True while a clone or mirror is under a gizmo: disposing it would end the
// tool, so its rebuild waits and only a mirror's placement follows. Owned by
// gizmos.js.
let cloneInUse = null;

export function setCloneInUseCheck(fn) {
  cloneInUse = typeof fn === 'function' ? fn : null;
}

// Long enough for the source's own live update (often async) to land first.
const CLONE_REBUILD_DELAY_MS = 150;
const CLONE_SOURCE_RETRIES = 10;
const cloneRebuildTimers = new Map();
// Clones and mirrors already rebuilt in the dependency chain that led to a
// pending rebuild, so ones built from each other can't rebuild forever.
const cloneRebuildChains = new Map();
const CLONE_SOURCE_EVENT_TYPES = new Set([
  Blockly.Events.BLOCK_CHANGE,
  Blockly.Events.BLOCK_CREATE,
  Blockly.Events.BLOCK_DELETE,
  Blockly.Events.BLOCK_MOVE,
]);

function ownerBlocksOfVariable(block, fieldName) {
  const variableId = block.getFieldValue(fieldName);
  if (!variableId) return [];
  return block.workspace
    .getAllBlocks(false)
    .filter((b) => b !== block && getOwnVar(b) === variableId);
}

// A clone or mirror tracks its source (and a mirror its about object) while
// editing: any edit inside one's block rebuilds it. Unplugging fires a move
// before a delete, so moves cover blocks deleted from inside them.
export function watchCloneSources(block, changeEvent) {
  if (!CLONE_SOURCE_EVENT_TYPES.has(changeEvent.type) || block.disposed) return;
  if (isProjectLoading() && !changeEvent.recordUndo) return;
  if (!isMainWorkspaceEvent(changeEvent, block)) return;

  if (changeEvent.type === Blockly.Events.BLOCK_DELETE) {
    if (getMeshFromBlock(block)) scheduleCloneRebuild(block);
    return;
  }
  // A layout move (fireLayoutMove) reflows a stack; nothing moved.
  if (
    changeEvent.type === Blockly.Events.BLOCK_MOVE &&
    changeEvent.newParentId === undefined &&
    changeEvent.newCoordinate === undefined
  ) {
    return;
  }

  const touched = [
    changeEvent.blockId,
    ...(changeEvent.ids ?? []),
    changeEvent.oldParentId,
    changeEvent.newParentId,
  ].filter(Boolean);
  const roots = [
    ...ownerBlocksOfVariable(block, 'SOURCE_MESH'),
    ...ownerBlocksOfVariable(block, 'ABOUT'),
  ];
  const changed = roots.filter((root) => touched.some((id) => isBlockIdWithin(root, id)));
  if (!changed.length) return;
  const changedBlock = block.workspace.getBlockById(changeEvent.blockId);
  // A new shadow is a template's row being shown: its own block updates it.
  const editsTemplate =
    changeEvent.type === Blockly.Events.BLOCK_CHANGE ||
    (changeEvent.type === Blockly.Events.BLOCK_CREATE && changedBlock?.isShadow());
  if (
    COPIES_TYPES.has(block.type) &&
    editsTemplate &&
    changed.every((root) => !isInsideSection(changedBlock, root))
  ) {
    setTimeout(() => flock._refreshCollection(block.id));
    return;
  }
  scheduleCloneRebuild(block);
}

function isInsideSection(changed, root) {
  let child = changed;
  for (let parent = changed?.getParent(); parent; child = parent, parent = parent.getParent()) {
    if (parent === root) return !child.outputConnection && root.getNextBlock() !== child;
  }
  return false;
}

function scheduleCloneRebuild(block, attempt = 0, chain = new Set()) {
  clearTimeout(cloneRebuildTimers.get(block.id));
  cloneRebuildChains.set(block.id, chain);
  cloneRebuildTimers.set(
    block.id,
    setTimeout(() => {
      cloneRebuildTimers.delete(block.id);
      rebuildCloneLike(block, attempt);
    }, CLONE_REBUILD_DELAY_MS)
  );
}

function rebuildCloneLike(block, attempt) {
  if (block.disposed) {
    cloneRebuildChains.delete(block.id);
    return;
  }
  const oldMesh = getMeshFromBlock(block);
  if (oldMesh && cloneInUse?.(oldMesh)) {
    const mirror = oldMesh.metadata?.mirror;
    const source = mirror && getMeshFromBlockKey(mirror.sourceBlockKey);
    if (source) flock.placeReflected(oldMesh, source, mirror);
    scheduleCloneRebuild(block, attempt, cloneRebuildChains.get(block.id));
    return;
  }
  deleteMeshFromBlock(block.id);
  if (!isBlockConnectedToEnabledChain(block)) {
    cloneRebuildChains.delete(block.id);
    return;
  }

  const sourceOwner = ownerBlocksOfVariable(block, 'SOURCE_MESH')[0];
  const sourceReady =
    block.type === 'mirror_mesh' ? getMeshFromBlock(sourceOwner) : hasCloneSource(block);
  if (!sourceReady) {
    // The source may itself be mid-rebuild (e.g. a model reloading).
    if (sourceOwner && attempt < CLONE_SOURCE_RETRIES) {
      scheduleCloneRebuild(block, attempt + 1, cloneRebuildChains.get(block.id));
    } else {
      cloneRebuildChains.delete(block.id);
    }
    return;
  }
  createMeshOnCanvas(block);
}

// Re-applies the clone or mirror's own DO edits that the live editor handles,
// as Play would after building it. Takes the mesh: the block index may not
// have it yet.
export function applyCloneDoBlocks(block, mesh) {
  for (let cur = block.getInputTargetBlock('DO'); cur; cur = cur.getNextBlock()) {
    if (cur.isEnabled() && getCloneDoOwner(cur) === block) applyCloneDoBlock(cur, block, [mesh]);
  }
}

// A rebuilt mesh makes no block events, so clones and mirrors built from it
// follow here.
export function rebuildDependentClones(block) {
  const chain = new Set(cloneRebuildChains.get(block.id)).add(block.id);
  cloneRebuildChains.delete(block.id);
  const variableId = getOwnVar(block);
  if (!variableId || block.disposed) return;
  for (const type of REBUILT_FROM_SOURCE_TYPES) {
    for (const other of block.workspace.getBlocksByType(type, false)) {
      if (chain.has(other.id)) continue;
      if (
        other.getFieldValue('SOURCE_MESH') === variableId ||
        other.getFieldValue('ABOUT') === variableId
      ) {
        scheduleCloneRebuild(other, 0, chain);
      }
    }
  }
}

export function setGroupActiveToggleListener(fn) {
  groupActiveToggleListener = typeof fn === 'function' ? fn : null;
}

export function syncGroupParentOnMove(mesh, block) {
  if (!mesh || mesh.isDisposed?.() || !block || block.disposed) return;
  // Not suppression-gated: a bake-owned mesh is already correctly parented
  // (the check below), making this a no-op; gating would risk dropping a
  // real concurrent drag-into-group instead.

  const groupBlock = findEnclosingGroupBlock(block);
  const newGroupMesh = resolveGroupMesh(groupBlock);
  const wasGrouped = mesh.parent?.metadata?.shapeType === 'Group';
  const oldGroupMesh = wasGrouped ? mesh.parent : null;

  if (newGroupMesh) {
    if (mesh.parent === newGroupMesh || mesh === newGroupMesh) return newGroupMesh;
    if (hasOwnParent(mesh)) return null;
    mesh.setParent(newGroupMesh);
    // A drop grouping the selected mesh moves selection to the group, like
    // a canvas pick; any other selection is left alone.
    groupSelectionFollower?.(mesh, newGroupMesh);
  } else {
    if (!wasGrouped) return null; // wasn't a group child; nothing to convert
    mesh.setParent(null);
  }

  flock._syncAttachedPhysics?.(mesh);
  flock.updatePhysics?.(mesh);

  const eventGroupId = Blockly.utils.idGenerator.genUid();
  Blockly.Events.setGroup(eventGroupId);
  try {
    recomputeGroupPivot(groupBlock);
    if (oldGroupMesh && oldGroupMesh !== newGroupMesh) {
      const oldGroupBlock = meshMap[oldGroupMesh.metadata?.blockKey];
      if (oldGroupBlock) recomputeGroupPivot(oldGroupBlock);
    }
  } finally {
    Blockly.Events.setGroup(false);
  }
  return newGroupMesh;
}

function recomputeGroupPivot(groupBlock) {
  if (!groupBlock || groupBlock.disposed || groupBlock.type !== 'create_group') return;
  const groupMesh = resolveGroupMesh(groupBlock);
  if (!groupMesh || groupMesh.isDisposed?.()) return;
  flock.recomputeGroupGeometry(groupMesh);
}

// Computed axes can't be read live, so each mesh keeps its own value there.
function ownMoveTarget(move, mesh) {
  const anchor = flock._getAnchor(mesh);
  const target = getXYZFromBlock(move);
  const read = (axis) => {
    const value = target[axis] == null ? NaN : Number(target[axis]);
    return Number.isFinite(value) ? value : anchor[axis];
  };
  return { x: read('x'), y: read('y'), z: read('z') };
}

// A clone has no position of its own: its move places it, or it keeps its spot.
function initialPosition(block, mesh) {
  if (block.type !== 'clone_mesh') return getXYZFromBlock(block);
  const move = findOwnMove(block);
  if (move?.isEnabled()) return ownMoveTarget(move, mesh);
  if (!block.positionShown_) return flock._getAnchor(mesh);
  const same = cloneSourceAnchor(block) ?? flock._getAnchor(mesh);
  const values = getClonePositionValues(block);
  return Object.fromEntries(
    ['x', 'y', 'z'].map((axis) => [axis, Number.isFinite(values[axis]) ? values[axis] : same[axis]])
  );
}

function cloneSourceAnchor(block) {
  const source = getMeshFromBlock(ownerBlocksOfVariable(block, 'SOURCE_MESH')[0]);
  return source && !source.isDisposed() ? flock._getAnchor(source) : null;
}

function restoreInitialScale(block, mesh) {
  if (block.type !== 'clone_mesh') {
    restoreLoadScale(mesh);
    return;
  }
  const source = getMeshFromBlock(ownerBlocksOfVariable(block, 'SOURCE_MESH')[0]);
  if (source) mesh.scaling.copyFrom(source.scaling);
}

function restoreLoadScale(mesh) {
  const unit = mesh.metadata?.__unitScale;
  const scale = mesh.metadata?.__lastAppliedScale ?? 1;
  if (unit) mesh.scaling.set(unit.x * scale, unit.y * scale, unit.z * scale);
  else mesh.scaling.set(1, 1, 1);
  mesh.computeWorldMatrix(true);
}

function readInitialSize(block) {
  if (!block.resizeShown_) return null;
  const { x, y, z } = getInitialSizeValues(block);
  if (![x, y, z].every((value) => Number.isFinite(value) && value > 0)) return null;
  return { width: x, height: y, depth: z };
}

function worldCentre(mesh) {
  mesh.computeWorldMatrix(true);
  return mesh.getBoundingInfo().boundingBox.centerWorld.clone();
}

// A rotation edit turns the mesh about its centre and then records where its
// position ended up; other edits place the mesh at the block's position.
export function applyInitialTransformRows(
  block,
  meshes = getMeshesFromBlock(block),
  { aboutCentre = false } = {}
) {
  if (!meshes.length) return;
  const rotation = block.rotateShown_
    ? getInitialRotationValues(block)
    : findLegacyInitialRotation(block)
      ? null
      : { x: 0, y: 0, z: 0 };
  const size = readInitialSize(block);
  const restoreScale =
    block.hasResizeRow_ && !block.resizeShown_ && !findLegacyInitialSize(block, meshes[0]);

  for (const mesh of meshes) {
    if (mesh.isDisposed?.() || isBoneAttached(mesh)) continue;
    const parentMesh = detachFromParent(mesh);
    try {
      if (restoreScale) restoreInitialScale(block, mesh);
      const centre = aboutCentre ? worldCentre(mesh) : null;
      const position = centre ? null : initialPosition(block, mesh);
      if (usesAnchorPosition(block)) {
        flock._applyInitialTransform(mesh, { position, rotation, size });
      } else {
        if (rotation) {
          mesh.rotationQuaternion = flock.eulerDegreesToQuat(rotation.x, rotation.y, rotation.z);
        }
        if (!centre) flock.setBlockPositionOnMesh(mesh, { ...position, useY: true });
      }
      if (centre) {
        mesh.position.addInPlace(centre.subtract(worldCentre(mesh)));
        mesh.computeWorldMatrix(true);
      }
    } finally {
      reattachToParent(mesh, parentMesh);
    }
    flock.updatePhysics(mesh);
    flock.refreshFollowCameras(mesh);
  }
  if (aboutCentre) {
    const position = readBlockPosition(meshes[0], block);
    if (block.type === 'clone_mesh') writeClonePosition(block, position);
    else writeMovedPosition(block, position);
  }
}

// Without a move a clone keeps its source's anchor, so a move is only added
// once the clone's anchor is somewhere else.
export function writeClonePosition(block, anchor, { decimals = 1 } = {}) {
  if (findOwnMove(block)) {
    writeClonePositionAxes(block, anchor, { decimals });
    return;
  }
  const values = block.positionShown_ ? getClonePositionValues(block) : {};
  const same = cloneSourceAnchor(block);
  const axes = ['x', 'y', 'z'].filter((axis) => {
    const current = Number.isFinite(values[axis]) ? values[axis] : same?.[axis];
    return !(Math.abs(current - anchor[axis]) <= 0.001);
  });
  if (axes.length) writeClonePositionAxes(block, anchor, { decimals, axes });
}

function inEventGroupOf(changeEvent, fn) {
  const previous = Blockly.Events.getGroup();
  if (changeEvent.group) Blockly.Events.setGroup(changeEvent.group);
  try {
    fn();
  } finally {
    Blockly.Events.setGroup(previous);
  }
}

function rowInputEdited(block, changeEvent) {
  if (changeEvent.element !== 'field') return null;
  const changed = block.workspace.getBlockById(changeEvent.blockId);
  if (!changed || changed.getParent() !== block) return null;
  const name = block.getInputWithBlock(changed)?.name;
  return /^(POSITION|ROTATE|SIZE)_[XYZ]$/.test(name ?? '') ? name : null;
}

const rowState = (text) =>
  ['position', 'rotate', 'resize'].map((row) => new RegExp(`${row}="true"`).test(text ?? ''));

function rowsToggled(block, changeEvent) {
  if (changeEvent.element !== 'mutation' || changeEvent.blockId !== block.id) return null;
  const before = rowState(changeEvent.oldValue);
  const after = rowState(changeEvent.newValue);
  return before.some((shown, i) => shown !== after[i]) ? { before, after } : null;
}

export function collectionRotation(block) {
  if (!block.rotateShown_) return null;
  const rotation = getInitialRotationValues(block);
  for (const axis of ['x', 'y', 'z']) {
    if (!Number.isFinite(rotation[axis])) {
      rotation[axis] = readPreviewNumber(block, `ROTATE_${axis.toUpperCase()}`, 0);
    }
  }
  return rotation;
}

// A collection's rotation turns it about its centre, which moves and turns its
// template too, so the template's block is written to match. Undo restores
// the template's block itself, so it only sets the layout's rotation.
export function handleCollectionRotationChange(block, changeEvent) {
  if (changeEvent.type !== Blockly.Events.BLOCK_CHANGE) return false;
  // Row and section buttons only change their icon; rebuilding for them
  // would undo a turn in progress.
  if (
    changeEvent.element === 'field' &&
    changeEvent.blockId === block.id &&
    block.getField(changeEvent.name) instanceof Blockly.FieldImage
  ) {
    return true;
  }
  if (isProjectLoading() && !changeEvent.recordUndo) return false;
  const edited = rowInputEdited(block, changeEvent);
  const toggled = rowsToggled(block, changeEvent);
  if (!edited?.startsWith('ROTATE_') && !(toggled && toggled.before[1] !== toggled.after[1])) {
    return false;
  }
  if (isBlockLiveUpdateSuppressed(block.id)) {
    noteSuppressedHit();
    return true;
  }
  flock._turnCollectionTo(block.id, collectionRotation(block));
  return true;
}

export function handleInitialTransformRowsChange(block, changeEvent) {
  if (!hasInitialTransformRows(block)) return false;
  if (changeEvent.type !== Blockly.Events.BLOCK_CHANGE) return false;
  if (isProjectLoading() && !changeEvent.recordUndo) return false;

  const edited = rowInputEdited(block, changeEvent);
  const isRowMutation = changeEvent.element === 'mutation' && changeEvent.blockId === block.id;
  if ((edited || isRowMutation) && isBlockLiveUpdateSuppressed(block.id)) {
    noteSuppressedHit();
    return true;
  }
  if (edited) {
    const aboutCentre = edited.startsWith('ROTATE_') && changeEvent.recordUndo !== false;
    inEventGroupOf(changeEvent, () => applyInitialTransformRows(block, undefined, { aboutCentre }));
    return true;
  }

  const toggled = rowsToggled(block, changeEvent);
  if (!toggled) return false;
  const aboutCentre = toggled.before[1] !== toggled.after[1] && changeEvent.recordUndo !== false;
  inEventGroupOf(changeEvent, () => applyInitialTransformRows(block, undefined, { aboutCentre }));
  return true;
}

function detachFromParent(mesh) {
  const parentMesh = mesh?.parent ?? null;
  if (!parentMesh || mesh.isDisposed?.()) return parentMesh;
  if (parentMesh.metadata?.shapeType === 'Group') mesh.setParent(null);
  else mesh.parent = null;
  return parentMesh;
}

function reattachToParent(mesh, parentMesh) {
  if (!parentMesh || parentMesh.isDisposed?.() || mesh.isDisposed?.()) return;
  const isGroup = parentMesh.metadata?.shapeType === 'Group';
  if (mesh.parent !== parentMesh) {
    if (isGroup) mesh.setParent(parentMesh);
    else mesh.parent = parentMesh;
  }
  if (!isGroup) return;
  const groupBlock = meshMap[parentMesh.metadata?.blockKey];
  if (groupBlock) recomputeGroupPivot(groupBlock);
}

function getGroupMemberBlocks(groupBlock) {
  const first = groupBlock?.getInputTargetBlock('DO');
  if (!first) return [];
  return first
    .getDescendants(false)
    .filter((b) => !isInitialTransformBlock(b) && nearestGroupContainer(b) === groupBlock);
}

function handleGroupActiveToggle(groupMesh, groupBlock) {
  if (!groupMesh || groupMesh.isDisposed?.()) return;

  const memberBlocks = getGroupMemberBlocks(groupBlock);
  groupActiveToggleListener?.([
    groupMesh,
    ...memberBlocks.flatMap((b) => getMeshesFromBlock(b)),
  ]);

  if (groupBlock.getFieldValue('ACTIVE') === 'TRUE') {
    memberBlocks.forEach((memberBlock) => {
      getMeshesFromBlock(memberBlock).forEach((mesh) => {
        if (mesh && mesh !== groupMesh && mesh.parent !== groupMesh && !hasOwnParent(mesh)) {
          mesh.setParent(groupMesh);
          flock._syncAttachedPhysics?.(mesh);
        }
      });
    });
    flock.recomputeGroupGeometry(groupMesh);
  } else {
    groupMesh.getChildMeshes(true).forEach((child) => {
      child.setParent(null);
      flock._syncAttachedPhysics?.(child);
    });
    flock.rebuildGroupGeometry(groupMesh, 0.01, 0.01, 0.01);
  }
  flock.updatePhysics?.(groupMesh);
}

function applyTransformBlockToMeshes(transformBlock, meshes) {
  if (transformBlock.type === 'rotate_to') {
    const rotation = getXYZFromBlock(transformBlock);
    if (!Object.values(rotation).every((v) => Number.isFinite(parseFloat(v)))) {
      return Promise.resolve();
    }
    return Promise.all(
      meshes.map((mesh) =>
        flock.rotateTo(mesh.name, { ...rotation, world: true }).then(() => {
          flock.refreshFollowCameras(mesh);
          // Rotating a member reshapes the group bounds - keep the group
          // outline in sync, like moving a child does.
          const groupMesh = mesh?.parent;
          if (mesh?.isDisposed?.() || groupMesh?.metadata?.shapeType !== 'Group') return;
          const groupBlock = meshMap[groupMesh.metadata?.blockKey];
          if (groupBlock) recomputeGroupPivot(groupBlock);
        })
      )
    );
  }

  if (transformBlock.type === 'resize') {
    const dims = getXYZFromBlock(transformBlock);
    const resizeOptions = {
      width: dims.x ?? null,
      height: dims.y ?? null,
      depth: dims.z ?? null,
      xOrigin: transformBlock.getFieldValue('X_ORIGIN') || 'CENTRE',
      yOrigin: transformBlock.getFieldValue('Y_ORIGIN') || 'BASE',
      zOrigin: transformBlock.getFieldValue('Z_ORIGIN') || 'CENTRE',
    };

    if (flock.meshDebug) console.log('Resize', resizeOptions, 'on mesh', meshes[0]?.name);

    return Promise.all(
      meshes.map((mesh) => {
        const resized = flock.resize(mesh.name, resizeOptions);
        if (flock.meshDebug) console.log('After resize', mesh);
        reattachToBone(mesh);
        // Resize runs parented (as Play's DO-resize does); resync the group
        // outline and body from the new bounds.
        const groupMesh = mesh?.parent?.metadata?.shapeType === 'Group' ? mesh.parent : null;
        if (groupMesh && !mesh.isDisposed?.()) {
          const groupBlock = meshMap[groupMesh.metadata?.blockKey];
          if (groupBlock) recomputeGroupPivot(groupBlock);
        }
        return resized;
      })
    );
  }

  return Promise.resolve();
}

// Retargeting a transform onto its add block's own variable applies it like
// editing its values would; retargeting it away waits for Play, as removing it does.
export function applyRetargetedTransform(transformBlock) {
  const meshes = getMeshesFromBlock(transformBlock);
  if (meshes.length) applyTransformBlockToMeshes(transformBlock, meshes);
}

// A freshly built canvas mesh only reflects its add block's own inputs, so a
// pasted/duplicated block would lose its initial transforms until Play.
// Replay them in order, as Play would.
export async function applyInitialTransformsFromBlock(block, mesh) {
  if (usesAnchorPosition(block)) applyInitialTransformRows(block, [mesh]);
  for (let child = block.getInputTargetBlock?.('DO'); child; child = child.getNextBlock()) {
    if (block.disposed || mesh.isDisposed?.()) return;
    if (getInitialTransformOwner(child) !== block) continue;
    await applyTransformBlockToMeshes(child, [mesh]);
  }
}

export function updateMeshFromBlock(meshesOrMesh, block, changeEvent) {
  // Bulk editor operations own their blocks' writes; the live pipeline must
  // not rebuild those meshes from half-written state.
  if (isBlockLiveUpdateSuppressed(block?.id)) {
    noteSuppressedHit();
    return;
  }

  if (isEditInsideComputedValue(changeEvent)) return;

  if (flock.meshDebug) {
    console.log('=== UPDATE MESH FROM BLOCK ===');
    console.log('Block type:', block.type);
    console.log('Block ID:', block.id);
    console.log('Change event type:', changeEvent.type);
    console.log('Change event details:', changeEvent);
  }

  const meshes = Array.isArray(meshesOrMesh) ? meshesOrMesh : meshesOrMesh ? [meshesOrMesh] : [];

  if (
    meshes.length === 0 &&
    !['set_sky_color', 'set_background_color', 'create_ground', 'create_map'].includes(block.type)
  ) {
    if (flock.meshDebug) console.log('No mesh and not a special block type, returning');
    return;
  }

  if (block.type === 'change_color') {
    if (flock.meshDebug) console.log('Skipping live update for change_color block');
    return;
  }

  const changedBlock = changeEvent.blockId
    ? Blockly.getMainWorkspace().getBlockById(changeEvent.blockId)
    : null;

  const parent = changedBlock?.getParent() || changedBlock;

  let cursor = changedBlock;
  while (cursor) {
    if (cursor.type === 'change_color') {
      if (flock.meshDebug) console.log('Skipping live update for change_color subtree');
      return;
    }
    cursor = cursor.getParent?.();
  }

  let changed;

  if (flock.meshDebug) {
    console.log('Changed block:', changedBlock?.type);
    console.log('Parent block:', parent?.type);
  }

  if (
    changeEvent.type === Blockly.Events.BLOCK_CHANGE &&
    changeEvent.element === 'field' &&
    changeEvent.blockId === block.id
  ) {
    if (
      ['load_object', 'load_multi_object', 'load_model', 'load_character'].includes(block.type) &&
      changeEvent.name === 'MODELS'
    ) {
      changed = 'MODELS';
    } else if (block.type === 'create_group' && changeEvent.name === 'ACTIVE') {
      changed = 'ACTIVE';
    } else if (block.type === 'create_marker' && ['EDIT', 'TYPE'].includes(changeEvent.name)) {
      changed = changeEvent.name;
    } else if (block.type === 'create_3d_text' && changeEvent.name === 'HORIZONTAL') {
      changed = 'HORIZONTAL';
    } else if (block.type === 'create_freeform' && changeEvent.name === 'ROUNDING') {
      changed = 'ROUNDING';
    } else if (block.type === 'create_line' && LINE_CHANGES.has(changeEvent.name)) {
      changed = changeEvent.name;
    } else if (block.type === 'create_pie_chart' && PIE_FIELDS.has(changeEvent.name)) {
      changed = changeEvent.name;
    } else if (block.type === 'create_pictogram' && PICTOGRAM_FIELDS.has(changeEvent.name)) {
      changed = changeEvent.name;
    } else if (block.type === 'create_bar_chart' && BAR_FIELDS.has(changeEvent.name)) {
      changed = changeEvent.name;
    } else if (block.type === 'create_board' && changeEvent.name === 'TABLE') {
      changed = 'TABLE';
    } else if (
      CAMERA_BLOCK_TYPES.has(block.type) &&
      ['TARGET', 'VISIBLE', 'MODE'].includes(changeEvent.name)
    ) {
      changed = changeEvent.name;
    }
  }

  // Check if the changed block is in one of our inputs
  if (!changed && parent?.inputList) {
    changed =
      parent.inputList.find((input) => {
        const id =
          input?.connection?.targetConnection?.sourceBlock_?.id ??
          input?.connection?.shadowState?.id;
        return id === changedBlock.id;
      })?.name || changed;

    if (parent.type === 'material' && ['SCALE', 'ANGLE'].includes(changed)) {
      changed = 'MATERIAL_OPTION';
    }
    if (parent.type === 'text_material' && changed) {
      changed = 'MATERIAL_OPTION';
    }

    const leftColourInput =
      changeEvent.oldParentId === block.id && changeEvent.oldInputName in colorFields;
    if (!changed && leftColourInput) changed = changeEvent.oldInputName;

    if (block.type === 'load_character') {
      const touched = [changeEvent.blockId, changeEvent.newParentId, changeEvent.oldParentId];
      const colourInput = Object.keys(colorFields).find((name) => {
        const target = block.getInputTargetBlock(name);
        return touched.some((id) => isBlockIdDescendantOf(target, id));
      });
      if (colourInput) changed = colourInput;
    }

    if (changed && flock.meshDebug) {
      console.log(`Change detected in input: ${changed}`);
    }
  }

  // An edit inside a list reports the list's ADDn slot; name the text
  // block's own input so depth lists rebuild and colour lists repaint.
  if (block.type === 'create_3d_text' && changed?.startsWith?.('ADD')) {
    let child = changedBlock;
    while (child && child.getParent() !== block) child = child.getParent();
    changed = (child && block.getInputWithBlock(child)?.name) || changed;
  }

  // Special handling for material blocks - check if change is in material subtree
  for (const inputName of ['COLOR', 'COLORS']) {
    if (changed) break;
    const colorInput = block.getInputTargetBlock(inputName);
    if (colorInput) {
      // Check if the changed block is the color input or in its subtree
      const isMaterialChange =
        changeEvent.blockId === colorInput.id ||
        isBlockIdDescendantOf(colorInput, changeEvent.blockId) ||
        isBlockIdDescendantOf(colorInput, changeEvent.newParentId) ||
        isBlockIdDescendantOf(colorInput, changeEvent.oldParentId);

      if (isMaterialChange) {
        changed = inputName;
        if (flock.meshDebug) console.log(`Material change detected in ${inputName} input subtree`);
      }
    }
  }

  // Inside the list, the parent lookup above names the vector's own X/Y/Z
  // input, which would read as the shape's position.
  if (block.type === 'create_freeform') {
    const list = block.getInputTargetBlock('VERTICES');
    const touched =
      (changeEvent.blockId === block.id && changeEvent.element === 'mutation') ||
      changeEvent.newInputName === 'VERTICES' ||
      changeEvent.oldInputName === 'VERTICES' ||
      isBlockIdDescendantOf(list, changeEvent.blockId) ||
      isBlockIdDescendantOf(list, changeEvent.newParentId) ||
      isBlockIdDescendantOf(list, changeEvent.oldParentId);
    if (touched) changed = 'VERTICES';
  }

  if (block.type === 'create_line') {
    for (const inputName of ['POINTS', 'WIDTH']) {
      const target = block.getInputTargetBlock(inputName);
      const touched =
        changeEvent.newInputName === inputName ||
        changeEvent.oldInputName === inputName ||
        isBlockIdDescendantOf(target, changeEvent.blockId) ||
        isBlockIdDescendantOf(target, changeEvent.newParentId) ||
        isBlockIdDescendantOf(target, changeEvent.oldParentId);
      if (touched) changed = inputName;
    }
  }

  if (!changed && block.type === 'create_map') {
    const m = block.getInputTargetBlock('MATERIAL');
    if (m) {
      const touched =
        isBlockIdDescendantOf(m, changeEvent.blockId) ||
        isBlockIdDescendantOf(m, changeEvent.newParentId) ||
        isBlockIdDescendantOf(m, changeEvent.oldParentId) ||
        (changeEvent.type === Blockly.Events.BLOCK_CHANGE && changeEvent.blockId === m.id);
      if (touched) changed = 'MATERIAL';
    }
  }

  if (!changed) {
    if (
      block.type === 'set_sky_color' ||
      block.type === 'set_background_color' ||
      block.type === 'create_ground' ||
      block.type === 'create_map'
    ) {
      changed = 'COLOR';
    } else {
      if (flock.meshDebug) console.log('No relevant change detected, returning');
      return;
    }
  }

  if (flock.meshDebug) console.log(`Processing change type: ${changed}`);

  if (
    (block.type === 'load_object' ||
      block.type === 'load_multi_object' ||
      block.type === 'load_model' ||
      block.type === 'load_character') &&
    changed === 'MODELS' &&
    meshes.length === 0
  ) {
    meshes.push(...getMeshesFromBlock(block));
  }

  //if (meshes.length && mesh.physics) mesh.physics.disablePreStep = true;

  if (block.type === 'set_sky_color') {
    updateSkyFromBlock(block);
    return;
  }

  if (block.type === 'set_background_color') {
    applyBackgroundColorFromBlock(block);
    return;
  }

  if (block.type === 'create_ground') {
    updateGroundFromBlock(null, block, changeEvent);
    return;
  }

  if (block.type === 'create_map') {
    updateMapFromBlock(null, block, changeEvent);
    return;
  }

  if (block.type === 'create_group' && changed === 'ACTIVE') {
    handleGroupActiveToggle(meshes[0], block);
    return;
  }

  if (block.type === 'create_marker' && changed === 'EDIT') {
    const edit = block.getFieldValue('EDIT') === 'TRUE';
    meshes.forEach((mesh) => flock.setMarkerEdit(mesh.name, edit));
    return;
  }

  if (block.type === 'create_marker' && changed === 'TYPE') {
    const type = block.getFieldValue('TYPE');
    meshes.forEach((mesh) => flock.setMarkerType(mesh.name, type));
    // The size row holds absolute sizes; re-measure so the new shape keeps its scale.
    const sizeTarget = meshes[0] && findInitialSize(block, meshes[0]);
    if (sizeTarget) setInitialSizeValues(sizeTarget, measureInitialSize(meshes[0]));
    return;
  }

  if (CAMERA_BLOCK_TYPES.has(block.type)) {
    if (changed === 'VISIBLE') {
      const visible = block.getFieldValue('VISIBLE') === 'TRUE';
      meshes.forEach((mesh) => flock.setCameraFrameVisible(mesh.name, visible));
    } else if (['TARGET', 'DISTANCE', 'UP', 'AROUND', 'MODE'].includes(changed)) {
      const options = readTargetCameraOptions(block);
      meshes.forEach((mesh) => flock.updateCameraRig(mesh.name, options));
    }
    if (!['X', 'Y', 'Z'].includes(changed)) return;
  }

  const colourIsRandom = colourSourceIsRandom(block);

  // Random sources roll per mesh in the loop; resolving here would waste a roll.
  let color;
  let materialInfo = null;
  if (!colourIsRandom) {
    ({ color, materialInfo } = resolveColorAndMaterialForBlock(block));
  }

  if (
    block.type.startsWith('load_') &&
    changed === 'SCALE' &&
    Number.isFinite(literalNumber(block, 'SCALE'))
  ) {
    meshes.forEach((mesh) => {
      const parentMesh = detachFromParent(mesh);
      try {
        updateLoadBlockScaleFromEvent(mesh, block, changeEvent);
      } finally {
        reattachToParent(mesh, parentMesh);
      }
      reattachToBone(mesh);
    });
  }

  // Handle load_* blocks (models and character colours)
  if (handleLoadBlockChange(meshes, block, changed, changeEvent)) {
    return;
  }

  meshes.forEach((mesh) => {
    const parentMesh = detachFromParent(mesh);
    try {
      handlePrimitiveGeometryChange(mesh, block, changed);
    } finally {
      reattachToParent(mesh, parentMesh);
    }

    // Random colour rolls per mesh; resolving once would paint all copies alike.
    let meshColour = color;
    let meshMaterial = materialInfo;
    if (colourIsRandom) {
      ({ color: meshColour, materialInfo: meshMaterial } = resolveColorAndMaterialForBlock(block));
    }

    handleMaterialOrColorChange(mesh, block, changed, meshColour, meshMaterial);
    if (block.type === 'create_board' && changed === 'COLOR' && typeof meshColour === 'string') {
      flock.setBoardShape(mesh, { color: meshColour });
    }
  });

  if (['X', 'Y', 'Z'].includes(changed)) {
    const isFieldChange =
      changeEvent.type === Blockly.Events.BLOCK_CHANGE && changeEvent.element === 'field';

    // Decide which block actually owns the X/Y/Z inputs:
    // - rotate_to / resize child (nested inside DO)
    // - otherwise the root block itself
    const contextBlock = isInitialTransformBlock(parent) ? parent : block;

    // rotate_to / resize: also allow gizmo / non-field events
    if (isInitialTransformBlock(contextBlock)) {
      applyTransformBlockToMeshes(contextBlock, meshes);
      return;
    }

    // --- Everything else (positionAt) stays strict: only real field edits ---
    if (!isFieldChange) {
      if (flock.meshDebug) {
        console.log(
          'Ignoring X/Y/Z change for non-field event on',
          block.type,
          'event type:',
          changeEvent.type
        );
      }
      return;
    }

    // This is a direct X/Y/Z on the root block (e.g. create_box, load_object)
    if (parent && parent.id !== block.id) {
      if (flock.meshDebug) {
        console.log(
          'X/Y/Z change is on a nested block; skipping positionAt for',
          'root:',
          block.type,
          'parent:',
          parent.type
        );
      }
      return;
    }

    const position = getXYZFromBlock(block);
    if (!['x', 'y', 'z'].every((axis) => Number.isFinite(parseFloat(position[axis])))) return;
    if (flock.meshDebug) console.log('Position', position, block.type);
    meshes.forEach((mesh) => {
      // attach discards the block's X/Y/Z, and setParent below ignores
      // _transformToBoneReferal.
      if (isBoneAttached(mesh)) return;
      // Child object (parented mesh): defer the apply so the parent has settled
      // first (see scheduleChildPositionApply) — then unparent/move/reparent.
      if (mesh.parent) {
        scheduleChildPositionApply(mesh, block);
        return;
      }
      const anchored = mesh.metadata?.isPrefab || usesAnchorPosition(block);
      const place = anchored ? flock.positionAt : flock._positionAtBase;
      place.call(flock, mesh.name, { ...position, useY: true });
    });
  }

  meshes.forEach((mesh) => flock.updatePhysics(mesh));

  if (flock.meshDebug) console.log('=== UPDATE COMPLETE ===');
}

function moveMeshToOrigin(mesh) {
  mesh.position = flock.BABYLON.Vector3.Zero();
  mesh.rotation = flock.BABYLON.Vector3.Zero();
  // rotationQuaternion takes priority over rotation when set, so it must be
  // cleared too or callers that rebuild geometry at the origin (e.g.
  // updateCylinderGeometry, updateCapsuleGeometry) will bake in the old
  // rotation as well.
  mesh.rotationQuaternion = null;
  return mesh;
}

function setAbsoluteSize(mesh, width, height, depth) {
  flock.ensureUniqueGeometry(mesh);

  // Anchor to the true original geometry (captured once), like flock.resize().
  mesh.metadata = mesh.metadata || {};
  if (!mesh.metadata.originalMin || !mesh.metadata.originalMax) {
    const bi = mesh.getBoundingInfo();
    mesh.metadata.originalMin = bi.boundingBox.minimum.clone();
    mesh.metadata.originalMax = bi.boundingBox.maximum.clone();
  }
  const origMin = mesh.metadata.originalMin;
  const origMax = mesh.metadata.originalMax;
  const originalSize = {
    x: origMax.x - origMin.x,
    y: origMax.y - origMin.y,
    z: origMax.z - origMin.z,
  };

  const newScaleX = originalSize.x ? width / originalSize.x : 1;
  const newScaleY = originalSize.y ? height / originalSize.y : 1;
  const newScaleZ = depth === 0 ? 1 : originalSize.z ? depth / originalSize.z : 1;

  mesh.scaling = new flock.BABYLON.Vector3(newScaleX, newScaleY, newScaleZ);
  mesh.computeWorldMatrix(true);

  let shapeType = null;
  if (mesh.metadata) shapeType = mesh.metadata.shapeType;
  markPendingBodyStale(mesh);
  if (mesh.physics && shapeType) {
    const shape = mesh.physics.shape;
    let newShape, diameterBottom, startPoint, endPoint;

    // Create the new physics shape based on the type
    switch (shapeType) {
      case 'Box':
        newShape = new flock.BABYLON.PhysicsShapeBox(
          flock.BABYLON.Vector3.Zero(),
          new flock.BABYLON.Quaternion(0, 0, 0, 1),
          new flock.BABYLON.Vector3(width, height, depth),
          mesh.getScene()
        );
        break;
      case 'Cylinder':
        diameterBottom = Math.min(width, depth);
        startPoint = new flock.BABYLON.Vector3(0, -height / 2, 0);
        endPoint = new flock.BABYLON.Vector3(0, height / 2, 0);
        newShape = new flock.BABYLON.PhysicsShapeCylinder(
          startPoint,
          endPoint,
          diameterBottom / 2,
          mesh.getScene()
        );
        break;
      case 'Sphere':
        newShape = new flock.BABYLON.PhysicsShapeSphere(
          flock.BABYLON.Vector3.Zero(),
          Math.max(width, depth, height) / 2,
          mesh.getScene()
        );
        break;
      case 'Capsule':
        newShape = flock.createCapsuleFromBoundingBox(mesh, mesh.getScene());
        break;
      case 'Wedge':
        newShape = new flock.BABYLON.PhysicsShapeConvexHull(mesh, mesh.getScene());
        break;
      case 'Donut':
      case 'Ring':
        try {
          const motionType = mesh.physics.getMotionType?.();
          if (
            typeof flock.isHollowWalledMesh === 'function' &&
            flock.isHollowWalledMesh(mesh) &&
            motionType === flock.BABYLON.PhysicsMotionType.DYNAMIC &&
            typeof flock.createHollowContainerShape === 'function'
          ) {
            newShape = flock.createHollowContainerShape(mesh, mesh.getScene());
            if (newShape) mesh.metadata.physicsShapeType = 'CONTAINER';
          } else {
            newShape = new flock.BABYLON.PhysicsShapeMesh(mesh, mesh.getScene());
            if (newShape) mesh.metadata.physicsShapeType = 'MESH';
          }
        } catch {
          newShape = new flock.BABYLON.PhysicsShapeMesh(mesh, mesh.getScene());
        }
        break;
      default:
        console.log('Unknown or unsupported physics shape type: ' + shapeType);
        break;
    }

    if (newShape) {
      releaseShape(shape);
      const physicsBody = mesh.physics;
      physicsBody.shape = newShape;
      mesh.physics.disablePreStep;
      mesh.computeWorldMatrix(true);
    }
  }
}

function updateCylinderGeometry(mesh, diameterTop, diameterBottom, height, sides) {
  // Store the current world matrix and decompose it
  const worldMatrix = mesh.computeWorldMatrix(true);
  const currentScale = new flock.BABYLON.Vector3();
  const currentRotationQuaternion = new flock.BABYLON.Quaternion();
  const currentPosition = new flock.BABYLON.Vector3();
  worldMatrix.decompose(currentScale, currentRotationQuaternion, currentPosition);

  // If the mesh has geometry, dispose of it before updating
  if (mesh.geometry) {
    mesh.geometry.dispose();
  }

  // Temporarily reset mesh transform
  mesh = moveMeshToOrigin(mesh);
  mesh.scaling = flock.BABYLON.Vector3.One();

  // Create a temporary mesh with the provided dimensions (already in world space)
  const tempMesh = flock.BABYLON.MeshBuilder.CreateCylinder(
    '',
    {
      height: height,
      diameterTop: diameterTop,
      diameterBottom: diameterBottom,
      tessellation: sides,
      updatable: true,
    },
    mesh.getScene()
  );

  // Extract vertex data from the temporary mesh
  const vertexData = flock.BABYLON.VertexData.ExtractFromMesh(tempMesh);

  // Create new geometry for the mesh
  const newGeometry = new flock.BABYLON.Geometry(
    mesh.name + '_geometry',
    mesh.getScene(),
    vertexData,
    true,
    mesh
  );

  // Apply the new geometry to the mesh
  newGeometry.applyToMesh(mesh);
  mesh.makeGeometryUnique();

  // Dispose of the temporary mesh after extracting vertex data
  tempMesh.dispose();

  // Restore position and rotation only, keep scale at 1,1,1
  mesh.position = currentPosition;
  mesh.rotationQuaternion = currentRotationQuaternion;
  mesh.scaling = flock.BABYLON.Vector3.One();

  // Ensure the world matrix is updated
  mesh.computeWorldMatrix(true);
  markPendingBodyStale(mesh);
}

// Rebuild a capsule at a new size. Unlike setAbsoluteSize (scale + bake), this
// regenerates the geometry so the hemispherical caps stay spherical instead of
// being squashed into ellipsoids by non-uniform scaling. Mirrors
// updateCylinderGeometry, with a matching physics-shape rebuild.
function updateCapsuleGeometry(mesh, diameter, height) {
  const radius = diameter / 2;

  // Store the current world matrix and decompose it
  const worldMatrix = mesh.computeWorldMatrix(true);
  const currentScale = new flock.BABYLON.Vector3();
  const currentRotationQuaternion = new flock.BABYLON.Quaternion();
  const currentPosition = new flock.BABYLON.Vector3();
  worldMatrix.decompose(currentScale, currentRotationQuaternion, currentPosition);

  // If the mesh has geometry, dispose of it before updating
  if (mesh.geometry) {
    mesh.geometry.dispose();
  }

  // Temporarily reset mesh transform
  mesh = moveMeshToOrigin(mesh);
  mesh.scaling = flock.BABYLON.Vector3.One();

  // Create a temporary capsule with the requested (world-space) dimensions
  const tempMesh = flock.BABYLON.MeshBuilder.CreateCapsule(
    '',
    {
      radius: radius,
      height: height,
      tessellation: 24,
      updatable: true,
    },
    mesh.getScene()
  );

  // Extract vertex data and rebuild the mesh's geometry
  const vertexData = flock.BABYLON.VertexData.ExtractFromMesh(tempMesh);
  const newGeometry = new flock.BABYLON.Geometry(
    mesh.name + '_geometry',
    mesh.getScene(),
    vertexData,
    true,
    mesh
  );
  newGeometry.applyToMesh(mesh);
  mesh.makeGeometryUnique();
  tempMesh.dispose();

  // Restore position and rotation only, keep scale at 1,1,1
  mesh.position = currentPosition;
  mesh.rotationQuaternion = currentRotationQuaternion;
  mesh.scaling = flock.BABYLON.Vector3.One();

  // Rebuild the physics shape to match the new capsule
  markPendingBodyStale(mesh);
  if (mesh.physics && mesh.metadata?.shapeType === 'Capsule') {
    const newShape = flock.createCapsuleFromBoundingBox(mesh, mesh.getScene());
    if (newShape) {
      releaseShape(mesh.physics.shape);
      mesh.physics.shape = newShape;
    }
  }

  // Ensure the world matrix is updated
  mesh.computeWorldMatrix(true);
}

// Peak and axis reshape the cross-section, so this rebuilds rather than rescales.
function updateWedgeGeometry(mesh, width, height, depth, peak, axis) {
  // This path skips createWedge, so normalise here too.
  const toDimension = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  width = toDimension(width, 1);
  height = toDimension(height, 1);
  depth = toDimension(depth, 1);
  peak = Math.min(1, Math.max(0, toDimension(peak, 0)));
  axis = String(axis).toUpperCase() === 'Z' ? 'Z' : 'X';

  const worldMatrix = mesh.computeWorldMatrix(true);
  const currentScale = new flock.BABYLON.Vector3();
  const currentRotationQuaternion = new flock.BABYLON.Quaternion();
  const currentPosition = new flock.BABYLON.Vector3();
  worldMatrix.decompose(currentScale, currentRotationQuaternion, currentPosition);

  if (mesh.geometry) {
    mesh.geometry.dispose();
  }

  mesh = moveMeshToOrigin(mesh);
  mesh.scaling = flock.BABYLON.Vector3.One();

  const tempMesh = flock.BABYLON.MeshBuilder.CreatePolyhedron(
    '',
    {
      custom: flock.wedgeGeometryData({ width, height, depth, peak, axis }),
    },
    mesh.getScene()
  );

  const vertexData = flock.BABYLON.VertexData.ExtractFromMesh(tempMesh);
  const newGeometry = new flock.BABYLON.Geometry(
    mesh.name + '_geometry',
    mesh.getScene(),
    vertexData,
    true,
    mesh
  );
  newGeometry.applyToMesh(mesh);
  mesh.makeGeometryUnique();
  tempMesh.dispose();

  mesh.position = currentPosition;
  mesh.rotationQuaternion = currentRotationQuaternion;
  mesh.scaling = flock.BABYLON.Vector3.One();

  mesh.metadata = mesh.metadata || {};
  mesh.metadata.wedgePeak = peak;
  mesh.metadata.wedgeAxis = axis;

  if (mesh.physics && mesh.metadata?.shapeType === 'Wedge') {
    const newShape = new flock.BABYLON.PhysicsShapeConvexHull(mesh, mesh.getScene());
    if (newShape) {
      releaseShape(mesh.physics.shape);
      mesh.physics.shape = newShape;
    }
  }

  mesh.computeWorldMatrix(true);
}

function updateDonutGeometry(mesh, requested) {
  return rebuildWalledGeometry(mesh, 'donutDimensions', flock.donutDimensions(requested), (dims) => {
    const tempMesh = flock.BABYLON.MeshBuilder.CreateTorus(
      '',
      { ...flock.donutTorusOptions(dims), updatable: true },
      mesh.getScene()
    );
    const vertexData = flock.BABYLON.VertexData.ExtractFromMesh(tempMesh);
    tempMesh.dispose();
    return vertexData;
  });
}

function updateRingGeometry(mesh, requested) {
  return rebuildWalledGeometry(mesh, 'ringDimensions', flock.ringDimensions(requested), (dims) =>
    flock.ringVertexData(dims)
  );
}

function rebuildWalledGeometry(mesh, metadataKey, dimensions, buildVertexData) {
  const previous = mesh.metadata?.[metadataKey];
  const unchanged =
    previous &&
    mesh.scaling.equalsToFloats(1, 1, 1) &&
    Object.keys(dimensions).every((key) => previous[key] === dimensions[key]);
  if (unchanged) return false;

  const worldMatrix = mesh.computeWorldMatrix(true);
  const currentScale = new flock.BABYLON.Vector3();
  const currentRotationQuaternion = new flock.BABYLON.Quaternion();
  const currentPosition = new flock.BABYLON.Vector3();
  worldMatrix.decompose(currentScale, currentRotationQuaternion, currentPosition);

  if (mesh.geometry) {
    mesh.geometry.dispose();
  }

  mesh = moveMeshToOrigin(mesh);
  mesh.scaling = flock.BABYLON.Vector3.One();

  const newGeometry = new flock.BABYLON.Geometry(
    mesh.name + '_geometry',
    mesh.getScene(),
    buildVertexData(dimensions),
    true,
    mesh
  );
  newGeometry.applyToMesh(mesh);
  mesh.makeGeometryUnique();

  mesh.position = currentPosition;
  mesh.rotationQuaternion = currentRotationQuaternion;
  mesh.scaling = flock.BABYLON.Vector3.One();

  mesh.metadata = mesh.metadata || {};
  mesh.metadata[metadataKey] = dimensions;

  if (mesh.physics) {
    // A dynamic ring/donut needs the hollow container; a static one keeps the
    // exact triangle mesh. Match setPhysicsForMesh so live edits don't flip
    // the behaviour the user saw (edit "fixing" the fall).
    let newShape;
    try {
      const motionType = mesh.physics.getMotionType?.();
      if (
        typeof flock.isHollowWalledMesh === 'function' &&
        flock.isHollowWalledMesh(mesh) &&
        motionType === flock.BABYLON.PhysicsMotionType.DYNAMIC &&
        typeof flock.createHollowContainerShape === 'function'
      ) {
        newShape = flock.createHollowContainerShape(mesh, mesh.getScene());
        if (newShape) mesh.metadata.physicsShapeType = 'CONTAINER';
      } else {
        newShape = new flock.BABYLON.PhysicsShapeMesh(mesh, mesh.getScene());
        if (newShape) mesh.metadata.physicsShapeType = 'MESH';
      }
    } catch {
      newShape = null;
    }
    if (newShape) {
      releaseShape(mesh.physics.shape);
      mesh.physics.shape = newShape;
    }
  }

  mesh.computeWorldMatrix(true);
  return true;
}

function replaceMeshModel(currentMesh, block) {
  if (!currentMesh || !block) return;

  const animationInfo = flock._getCurrentAnimationInfo(currentMesh);

  const modelName = block.getFieldValue('MODELS');
  if (!modelName) return;

  const wasEnabled =
    typeof currentMesh.isEnabled === 'function'
      ? currentMesh.isEnabled()
      : (currentMesh.isVisible ?? true);
  const setMeshEnabled = (enabled) => {
    if (typeof currentMesh.setEnabled === 'function') {
      currentMesh.setEnabled(enabled);
    } else {
      currentMesh.isVisible = enabled;
    }
  };

  if (wasEnabled) setMeshEnabled(false);

  // ---------- helpers ----------
  function walkNodes(root) {
    const out = [];
    const stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (!n) continue;
      out.push(n);
      if (n.getChildren) {
        const kids = n.getChildren();
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
    }
    return out;
  }

  function isRenderableMesh(n) {
    const cls = n?.getClassName?.();
    return cls === 'Mesh' || cls === 'InstancedMesh';
  }

  const warnSuppressed = (operation, error) => {
    console.warn(`[replaceMeshModel] Suppressed non-critical error in ${operation}:`, error);
  };

  function disposeTree(node) {
    if (!node || node.isDisposed?.()) return;
    const kids = node.getChildren ? node.getChildren() : [];
    for (const k of kids) disposeTree(k);
    try {
      node.setParent?.(null);
    } catch (error) {
      warnSuppressed('disposeTree:setParent', error);
    }
    try {
      node.dispose?.();
    } catch (error) {
      warnSuppressed('disposeTree:dispose', error);
    }
  }

  function disposePhysics(node) {
    try {
      node.physics?.dispose?.();
    } catch (error) {
      warnSuppressed('disposePhysics:physics.dispose', error);
    }
  }

  function stripPhysicsTree(root) {
    const stack = [root];
    while (stack.length) {
      const n = stack.pop();
      if (!n) continue;
      disposePhysics(n);
      if (n.getChildren) {
        const kids = n.getChildren();
        for (let i = 0; i < kids.length; i++) stack.push(kids[i]);
      }
    }
  }

  function _colToHex(c) {
    if (!c) return null;
    const r = Math.round(c.r * 255),
      g = Math.round(c.g * 255),
      b = Math.round(c.b * 255);
    return _rgbToHex(r, g, b);
  }

  function _rgbToHex(r, g, b) {
    // Ensure values are within valid range
    r = Math.max(0, Math.min(255, Math.round(r)));
    g = Math.max(0, Math.min(255, Math.round(g)));
    b = Math.max(0, Math.min(255, Math.round(b)));

    // Convert to hex and pad with zeros if needed
    const hex =
      '#' +
      [r, g, b]
        .map((x) => {
          const hex = x.toString(16);
          return hex.length === 1 ? '0' + hex : hex;
        })
        .join('');

    return hex;
  }

  function _matPrimaryColor(mat) {
    if (!mat) return null;
    return mat.diffuseColor !== undefined && mat.diffuseColor
      ? mat.diffuseColor
      : mat.albedoColor !== undefined && mat.albedoColor
        ? mat.albedoColor
        : null;
  }

  function extractColorsForChangeOrder(root) {
    const colors = [];
    const materialToIndex = new Map();

    function visit(part) {
      let mat = part.material;
      if (!mat && part.getClassName?.() === 'InstancedMesh') {
        mat = part.sourceMesh?.material || null;
      }
      if (mat && !materialToIndex.has(mat)) {
        const mCls = mat.getClassName?.();
        if (mCls === 'MultiMaterial') {
          const subs = mat.subMaterials || [];
          const subMeshes = part.subMeshes || [];
          let chosen = null;
          if (subs.length && subMeshes.length) {
            const idx = subMeshes[0].materialIndex;
            chosen = _matPrimaryColor(subs[idx]);
          }
          if (!chosen && subs.length) chosen = _matPrimaryColor(subs[0]);
          if (!chosen) chosen = _matPrimaryColor(mat);
          colors.push(_colToHex(chosen));
        } else {
          colors.push(_colToHex(_matPrimaryColor(mat)));
        }
        materialToIndex.set(mat, colors.length - 1);
      }
      const kids = part.getChildMeshes?.().sort((a, b) => a.name.localeCompare(b.name)) || [];
      for (const k of kids) visit(k);
    }

    visit(root);
    return colors.filter(Boolean);
  }

  function worldBaseYOfRenderables(roots) {
    let minY = Infinity;
    const collect = Array.isArray(roots) ? roots : [roots];
    for (const r of collect) {
      const nodes = walkNodes(r);
      for (const n of nodes) {
        if (!isRenderableMesh(n) || !(n.getTotalVertices?.() > 0)) continue;
        try {
          n.computeWorldMatrix(true);
          n.refreshBoundingInfo?.();
          const y = n.getBoundingInfo().boundingBox.minimumWorld.y;
          if (y < minY) minY = y;
        } catch (error) {
          warnSuppressed('worldBaseYOfRenderables:boundingInfo', error);
        }
      }
    }
    return isFinite(minY) ? minY : null;
  }

  const NAME_TO_PART = {
    hair: 'hair',
    skin: 'skin',
    eyes: 'eyes',
    shorts: 'shorts',
    tshirt: 'tshirt',
    't-shirt': 'tshirt',
    tee: 'tshirt',
    sleeves: 'sleeves',
    sleeve: 'sleeves',
    detail: 'sleeves',
  };
  const partFromName = (name = '') => {
    const s = name.toLowerCase();
    for (const key of Object.keys(NAME_TO_PART)) {
      if (s === key || s.includes(key)) return NAME_TO_PART[key];
    }
    return null;
  };

  function extractCharacterColorsFromHierarchy(root) {
    const found = {};
    const nodes = walkNodes(root);
    for (const n of nodes) {
      if (!isRenderableMesh(n) || n.name === '__root__') continue;
      const mat = n.material;
      if (!mat) continue;

      const cls = mat.getClassName?.();
      if (cls === 'MultiMaterial') {
        const subMats = mat.subMaterials || [];
        const subMeshes = n.subMeshes || [];
        for (let i = 0; i < subMeshes.length; i++) {
          const idx = subMeshes[i].materialIndex;
          const sm = subMats[idx] || null;
          const part =
            partFromName(n.metadata?.materialPartName) ||
            partFromName(sm?.name) ||
            partFromName(n.name) ||
            partFromName(mat.name);
          const color = sm?.albedoColor || sm?.diffuseColor || null;
          const hex = _colToHex(color);
          if (part && hex && !found[part]) found[part] = hex;
        }
      } else {
        const part =
          partFromName(n.metadata?.materialPartName) ||
          partFromName(mat.name) ||
          partFromName(n.name);
        const color = mat?.albedoColor || mat?.diffuseColor || null;
        const hex = _colToHex(color);
        if (part && hex && !found[part]) found[part] = hex;
      }
    }
    return found;
  }

  // ---------- capture original children and debug ----------
  const originalDirectChildren = (currentMesh.getChildren ? currentMesh.getChildren() : []).slice();
  const oldFirstChild = originalDirectChildren.length ? originalDirectChildren[0] : null;
  const oldChildScale = oldFirstChild?.scaling?.clone?.() || null;

  // ---------- create temp new mesh ----------
  const tempId = `${modelName}__temp__${Date.now()}`;
  const isCharacter = block.type === 'load_character';
  let createArgs;

  if (isCharacter) {
    const prev = (currentMesh.metadata && currentMesh.metadata.colors) || {};
    const extracted = extractCharacterColorsFromHierarchy(currentMesh);
    const characterPalette = { ...prev, ...extracted };

    createArgs = Object.keys(characterPalette).length
      ? { modelName, modelId: tempId, colors: characterPalette }
      : { modelName, modelId: tempId };
  } else {
    createArgs = { modelName, modelId: tempId };
  }

  const newMeshName = isCharacter
    ? flock.createCharacter(createArgs)
    : block.type === 'load_model'
      ? flock.createModel(createArgs)
      : flock.createObject(createArgs);

  flock.whenModelReady(newMeshName, (loadedMesh) => {
    if (!loadedMesh) {
      if (wasEnabled) setMeshEnabled(true);
      return;
    }

    try {
      const newChildren = (loadedMesh.getChildren ? loadedMesh.getChildren() : []).slice();
      if (!newChildren.length) return;
      const newChild = newChildren[0];

      // The pivot a re-run produces. Via world matrices: newChild can sit
      // under __root__.
      let freshLocalPosition = null;
      try {
        loadedMesh.computeWorldMatrix(true);
        newChild.computeWorldMatrix(true);
        freshLocalPosition = flock.BABYLON.Vector3.TransformCoordinates(
          newChild.getAbsolutePosition(),
          flock.BABYLON.Matrix.Invert(loadedMesh.getWorldMatrix())
        );
      } catch (error) {
        warnSuppressed('captureFreshLocalPosition', error);
      }

      // Colors to reapply for non-characters
      let nonCharacterColors = null;
      if (!isCharacter) {
        const cols = [];
        for (const oc of originalDirectChildren) {
          if (oc && !oc.isDisposed?.()) {
            const c = extractColorsForChangeOrder(oc);
            if (c.length) cols.push(...c);
          }
        }
        const blockColors = (() => {
          if (block.type === 'load_multi_object') {
            const colorsInput = block.getInput('COLORS');
            const listBlock = colorsInput?.connection?.targetBlock?.();
            if (listBlock?.type === 'lists_create_with') {
              const collected = [];
              for (const input of listBlock.inputList || []) {
                if (!input?.name?.startsWith('ADD')) continue;
                const target = input.connection?.targetBlock?.();
                const hex =
                  target?.getFieldValue?.('COLOR') || target?.getFieldValue?.('COLOUR') || null;
                if (hex) collected.push(hex);
              }
              return collected;
            }
          }
          return null;
        })();

        nonCharacterColors = blockColors && blockColors.length ? blockColors : cols;
      }

      // Measure old base (world) before removing originals
      const oldBaseY = worldBaseYOfRenderables(originalDirectChildren);

      // Remove physics on the temp container to avoid duplicate bodies
      stripPhysicsTree(loadedMesh);

      // Collect bone-attached objects from the target's metadata list.
      // This is more reliable than traversing the BabylonJS hierarchy because
      // it doesn't depend on getChildren() returning bone-attached meshes.
      const boneAttachments = (currentMesh.metadata?._boneAttachments || [])
        .filter((item) => {
          const m = flock.scene?.getMeshByName?.(item.meshName);
          return m && !m.isDisposed?.();
        })
        .slice();
      // Clear the list before disposal (will be repopulated by flock.attach)
      if (currentMesh.metadata) {
        currentMesh.metadata._boneAttachments = [];
      }
      // Detach each tracked object so it survives the old skeleton disposal
      for (const item of boneAttachments) {
        const m = flock.scene?.getMeshByName?.(item.meshName);
        if (m) {
          m.detachFromBone?.();
          m.parent = null;
        }
      }

      // Remove ONLY the original direct children
      const removed = [];
      const skipped = [];
      for (const child of originalDirectChildren) {
        if (!child || child.isDisposed?.()) {
          skipped.push({ name: child?.name, reason: 'already disposed' });
          continue;
        }
        if (child === currentMesh) {
          skipped.push({ name: child.name, reason: 'is parent' });
          continue;
        }
        if (child.parent !== currentMesh) {
          skipped.push({ name: child.name, reason: 'no longer direct child' });
          continue;
        }
        stripPhysicsTree(child);
        disposeTree(child);
        removed.push(child.name);
      }
      for (const child of newChildren) child.parent = currentMesh;
      currentMesh.metadata = currentMesh.metadata || {};
      currentMesh.metadata.modelName = loadedMesh.metadata?.modelName ?? modelName;
      currentMesh.metadata.displayName =
        loadedMesh.metadata?.displayName ?? currentMesh.metadata.displayName;

      // Re-attach any objects that were bone-attached to the old skeleton
      for (const item of boneAttachments) {
        flock.attach(item.meshName, currentMesh.name, {
          boneName: item.boneName,
          x: item.offset?.x ?? 0,
          y: item.offset?.y ?? 0,
          z: item.offset?.z ?? 0,
        });
      }

      // Apply old first child's local scale (if any) to the new child
      if (oldChildScale && newChild.scaling) {
        try {
          newChild.scaling.copyFrom(oldChildScale);
        } catch (error) {
          warnSuppressed('applyOldScale:copyFrom', error);
        }
        try {
          newChild.computeWorldMatrix(true);
          newChild.refreshBoundingInfo?.();
        } catch (error) {
          warnSuppressed('applyOldScale:refreshBounds', error);
        }
      }

      // Bone-attached keeps its own pivot; grounded keeps its base.
      if (isBoneAttached(currentMesh)) {
        if (freshLocalPosition) newChild.position.copyFrom(freshLocalPosition);
        reattachToBone(currentMesh);
      } else if (oldBaseY != null) {
        try {
          const newBaseY = worldBaseYOfRenderables(newChildren);
          if (newBaseY != null) {
            const dy = oldBaseY - newBaseY;
            for (const child of newChildren) {
              const abs = child.getAbsolutePosition();
              child.setAbsolutePosition(new flock.BABYLON.Vector3(abs.x, abs.y + dy, abs.z));
            }
          }
        } catch (error) {
          warnSuppressed('baseAlignment:setAbsolutePosition', error);
        }
      }

      // Apply material/colour from the block, then fall back to saved colours
      const { color: blockColor, materialInfo } = resolveColorAndMaterialForBlock(block);

      if (materialInfo || blockColor) {
        try {
          handleMaterialOrColorChange(newChild, block, 'COLOR', blockColor, materialInfo);
        } catch (e) {
          console.warn('handleMaterialOrColorChange failed', e);
        }
      }

      if (isCharacter) {
        const palette = (currentMesh.metadata && currentMesh.metadata.colors) || null;
        if (palette && Object.keys(palette).length) {
          try {
            flock.applyColorsToCharacter(currentMesh, palette);
          } catch (error) {
            warnSuppressed('applyCharacterColors', error);
          }
        }
      } else if (nonCharacterColors && nonCharacterColors.length) {
        try {
          //flock.changeColorMesh(newChild, nonCharacterColors);
        } catch (e) {
          console.warn('changeColorMesh failed', e);
        }
      }

      // Dispose the now-empty loader wrapper (physics already stripped)
      if (!loadedMesh.isDisposed?.()) {
        try {
          loadedMesh.setParent?.(null);
        } catch (error) {
          warnSuppressed('disposeLoadedMesh:setParent', error);
        }
        try {
          loadedMesh.dispose?.();
        } catch (error) {
          warnSuppressed('disposeLoadedMesh:dispose', error);
        }
      }

      if (animationInfo?.name) {
        flock.switchAnimation(currentMesh.name, {
          animationName: animationInfo.name,
          restart: true,
          loop: animationInfo.isLooping ?? true, // defaults to true if undefined
        });
      }
    } finally {
      if (wasEnabled) setMeshEnabled(true);
    }
  });
}

const CHARACTER_COLOR_PARTS = ['hair', 'skin', 'eyes', 'tshirt', 'shorts', 'sleeves'];
const MULTI_COLOUR_SOURCE_TYPES = new Set(['load_model', 'load_multi_object', 'create_group']);

function meshColorHex(mesh) {
  const colour = mesh?.material?.albedoColor || mesh?.material?.diffuseColor;
  return colour?.toHexString ? colour.toHexString() : '#ffffff';
}

// Same slot order as changeColorMesh uses for a colour list.
function getCloneColorSlots(cloneRoot, mesh) {
  const parts = [cloneRoot, ...cloneRoot.getChildMeshes()];
  if (parts.some((part) => flock.getCanonicalPartName(part))) {
    const colors = CHARACTER_COLOR_PARTS.map((name) =>
      meshColorHex(parts.find((part) => flock.getCanonicalPartName(part) === name))
    );
    return {
      colors,
      index: CHARACTER_COLOR_PARTS.indexOf(flock.getCanonicalPartName(mesh)),
      isCharacter: true,
    };
  }

  const sourceType = meshMap[cloneRoot.metadata?.sourceBlockKey]?.type;
  if (sourceType && !MULTI_COLOUR_SOURCE_TYPES.has(sourceType)) {
    return { colors: [meshColorHex(mesh)], index: 0, isCharacter: false };
  }

  const slots = flock.getColorSlots(cloneRoot, { includeRoot: true });
  const colors = [];
  slots.forEach(({ mesh: slotMesh, index }) => {
    colors[index] ??= meshColorHex(slotMesh);
  });
  return {
    colors,
    index: slots.find((slot) => slot.mesh === mesh)?.index ?? 0,
    isCharacter: false,
  };
}

function colourListSpec(colors) {
  return {
    type: 'lists_create_with',
    extraState: { itemCount: colors.length },
    inline: true,
    inputs: Object.fromEntries(
      colors.map((c, i) => [`ADD${i}`, { shadow: { type: 'colour', fields: { COLOR: c } } }])
    ),
  };
}

// Keeps any extra entries the user added; colour lists wrap across slots
// (see applyMaterialToHierarchy), characters take one entry per part.
function setCloneColor(cloneBlock, cloneRoot, mesh, color) {
  const { colors, index, isCharacter } = getCloneColorSlots(cloneRoot, mesh);
  if (index < 0) return;
  colors[index] = color;

  const { block } = findOrCreateDoBlock(cloneBlock, {
    type: 'change_color',
    varField: 'MODEL_VAR',
    varId: getOwnVar(cloneBlock),
    inputs: {
      COLOR: {
        shadow: { type: 'colour', fields: { COLOR: color } },
        block: colourListSpec(colors),
      },
    },
  });

  const workspace = block.workspace;
  const input = block.getInput('COLOR');
  let list = input.connection.targetBlock();
  const countEntries = (b) => b.inputList.filter((inp) => /^ADD\d+$/.test(inp.name)).length;
  const usable =
    list?.type === 'lists_create_with' && countEntries(list) > (isCharacter ? index : 0);
  if (!usable) {
    if (list && !list.isShadow()) list.dispose(false);
    list = Blockly.serialization.blocks.append(colourListSpec(colors), workspace);
    input.connection.connect(list.outputConnection);
  }

  const length = countEntries(list);
  const entryIndex = isCharacter ? index : index % length;
  const entry = list.getInputTargetBlock(`ADD${entryIndex}`);
  if (entry?.getField?.('COLOR')) {
    entry.setFieldValue(color, 'COLOR');
  } else {
    if (entry && !entry.isShadow()) entry.dispose(false);
    const colourBlock = Blockly.serialization.blocks.append(
      { type: 'colour', fields: { COLOR: color } },
      workspace
    );
    list.getInput(`ADD${entryIndex}`).connection.connect(colourBlock.outputConnection);
  }

  const listColors = Array.from({ length }, (_, i) => {
    const target = list.getInputTargetBlock(`ADD${i}`);
    return target?.getField?.('COLOR')
      ? target.getFieldValue('COLOR')
      : (colors[i] ?? colors[i % colors.length]);
  });

  getMeshesFromBlock(cloneBlock).forEach((clone) => flock.changeColorMesh(clone, listColors));
  highlightBlockById(Blockly.getMainWorkspace(), block);
}

export function updateBlockColorAndHighlight(mesh, selectedColor, { letter } = {}) {
  // ---------- helpers
  const withUndoGroup = (fn) => {
    try {
      Blockly.Events.setGroup(true);
      fn();
    } finally {
      Blockly.Events.setGroup(false);
    }
  };

  const setColorOnTargetOrField = (targetBlock, parentBlock, colorHex) => {
    if (targetBlock) {
      if (targetBlock.getField?.('COLOR')) {
        targetBlock.setFieldValue(colorHex, 'COLOR');
        return true;
      }
      if (targetBlock.getField?.('COLOUR')) {
        targetBlock.setFieldValue(colorHex, 'COLOUR');
        return true;
      }
    }
    if (parentBlock) {
      if (parentBlock.getField?.('COLOR')) {
        parentBlock.setFieldValue(colorHex, 'COLOR');
        return true;
      }
      if (parentBlock.getField?.('COLOUR')) {
        parentBlock.setFieldValue(colorHex, 'COLOUR');
        return true;
      }
    }
    return false;
  };

  // Ensure a colour target exists on an input: connect shadow if needed, then return the target block.
  const ensureColorTargetOnInput = (input) => {
    if (!input?.connection) return null;
    let tgt = input.connection.targetBlock?.();
    const ws = input.sourceBlock_?.workspace;
    if (!tgt && ws) {
      // materialize existing shadow if present
      const shadowDom = input.connection.getShadowDom?.();
      if (shadowDom) {
        const shadowBlock = Blockly.Xml.domToBlock(shadowDom, ws);
        if (shadowBlock?.outputConnection) input.connection.connect(shadowBlock.outputConnection);
        tgt = input.connection.targetBlock?.();
      }
      // or create a new colour picker shadow
      if (!tgt) {
        const picker = ws.newBlock('colour_picker');
        picker.setShadow(true);
        picker.initSvg();
        picker.render();
        input.connection.connect(picker.outputConnection);
        tgt = picker;
      }
    }
    return tgt || null;
  };

  const isColorishName = (name) => /(?:^|_)(MAP_)?COL(?:OU)?R$/i.test(name || '');

  const findNestedColorTarget = (rootBlock, visited = new Set()) => {
    if (!rootBlock || visited.has(rootBlock.id)) return null;
    visited.add(rootBlock.id);

    if (rootBlock.getField?.('COLOR') || rootBlock.getField?.('COLOUR')) {
      return { input: null, targetBlock: rootBlock, ownerBlock: rootBlock };
    }

    for (const inp of rootBlock.inputList || []) {
      if (isColorishName(inp?.name)) {
        const targetBlock = ensureColorTargetOnInput(inp);
        return { input: inp, targetBlock, ownerBlock: rootBlock };
      }
    }

    for (const inp of rootBlock.inputList || []) {
      const child = inp?.connection?.targetBlock?.();
      if (!child) continue;
      const found = findNestedColorTarget(child, visited);
      if (found) return found;
    }

    return null;
  };

  const materialToFieldMap = {
    Hair: 'HAIR_COLOR',
    Skin: 'SKIN_COLOR',
    Eyes: 'EYES_COLOR',
    Sleeves: 'SLEEVES_COLOR',
    Detail: 'SLEEVES_COLOR',
    Shorts: 'SHORTS_COLOR',
    TShirt: 'TSHIRT_COLOR',
  };

  // ---------- main ----------
  let block = null;

  // Special case: background/sky fallback
  if (!mesh || mesh.type === 'set_sky_color') {
    const ws = Blockly.getMainWorkspace();
    const wsBlocks = ws?.getAllBlocks(false) ?? [];
    const backgroundBlock =
      wsBlocks.find((b) => b.type === 'set_background_color' && b.isEnabled()) ??
      wsBlocks.find((b) => b.type === 'set_background_color');
    const skyBlock =
      wsBlocks.find((b) => b.type === 'set_sky_color' && b.isEnabled()) ??
      wsBlocks.find((b) => b.type === 'set_sky_color');

    block = backgroundBlock || skyBlock || meshMap?.['sky'];

    if (!block) {
      // Create sky block
      block = createBlockWithShadows('set_sky_color', null, selectedColor);
      meshMap['sky'] = block;
      // Create start block
      const startBlock = Blockly.getMainWorkspace().newBlock('start');
      startBlock.initSvg();
      startBlock.render();
      // Wrap sky block around start block
      const connection = startBlock.getInput('DO').connection;
      if (connection && block.previousConnection) connection.connect(block.previousConnection);
    }

    withUndoGroup(() => {
      const found = findNestedColorTarget(block);
      if (!found) {
        console.warn('[color] No color target found on background/sky block');
        return;
      }
      setColorOnTargetOrField(found.targetBlock, found.ownerBlock, selectedColor);
      block.initSvg?.();
      highlightBlockById(Blockly.getMainWorkspace(), block);
    });
    return;
  }

  if (isPrefabPart(findParentWithBlockId(mesh))) {
    let prefab = null;
    let slot;
    for (let node = mesh; node && !prefab; node = node.parent) {
      if (node.metadata?.isPrefab) prefab = node;
      slot ??= node.metadata?.prefabMaterialIndex;
    }
    const prefabBlock = meshMap?.[prefab?.metadata?.blockKey];
    if (!prefabBlock || prefabBlock.disposed || slot === undefined) return;
    const input = prefabBlock.getInput(prefabBlock.argInputNames_()[slot]);
    const found = findNestedColorTarget(ensureColorTargetOnInput(input));
    if (!found) return;
    withUndoGroup(() => {
      setColorOnTargetOrField(found.targetBlock, found.ownerBlock, selectedColor);
      highlightBlockById(Blockly.getMainWorkspace(), prefabBlock);
    });
    return;
  }

  const owner = findParentWithBlockId(mesh);
  const ownerBlock = meshMap?.[owner?.metadata?.blockKey];
  if (CLONE_LIKE_TYPES.has(ownerBlock?.type)) {
    withUndoGroup(() => setCloneColor(ownerBlock, owner, mesh, selectedColor));
    return;
  }

  // Mesh → block (per member inside groups - see getColorRoot)
  const root = getColorRoot(mesh);
  const blockKey = root?.metadata?.blockKey;

  if (!blockKey || !meshMap?.[blockKey]) {
    const ws = Blockly.getMainWorkspace();
    const fallbackBlock = blockKey ? ws?.getBlockById(blockKey) : null;
    if (fallbackBlock) {
      meshMap[blockKey] = fallbackBlock;
      meshBlockIdMap[blockKey] = fallbackBlock.id;
    } else {
      console.warn('[color] Block not found for mesh', {
        mesh: mesh?.name,
        blockKey,
        root: root?.name,
      });
      return;
    }
  }

  if (!meshMap?.[blockKey]) {
    console.warn('[color] Block not found for mesh', {
      mesh: mesh?.name,
      blockKey,
      root: root?.name,
    });
    return;
  }
  block = meshMap[blockKey];

  const materialName = mesh?.material?.name?.replace(/_clone$/, '');
  const colorIndex = mesh?.metadata?.materialIndex;

  if (block.type === 'load_model') {
    const index =
      colorIndex ??
      flock.getColorSlots(root, { ownOnly: true }).find((slot) => slot.mesh === mesh)?.index;
    if (index === undefined) return;
    withUndoGroup(() => {
      block.updateColorAtIndex?.(selectedColor, index);
      block.initSvg?.();
      highlightBlockById(Blockly.getMainWorkspace(), block);
    });
    return;
  }

  if (materialName && Object.prototype.hasOwnProperty.call(materialToFieldMap, materialName)) {
    const fieldName = materialToFieldMap[materialName];
    const input = block.getInput(fieldName);
    if (!input) {
      console.warn(`[color] Character field input '${fieldName}' not found on '${block.type}'`);
      return;
    }
    withUndoGroup(() => {
      const target = ensureColorTargetOnInput(input);
      setColorOnTargetOrField(target, block, selectedColor);
      block.initSvg?.();
      highlightBlockById(Blockly.getMainWorkspace(), block);
    });
    return;
  }

  if (block.type === 'load_multi_object') {
    withUndoGroup(() => {
      block.updateColorAtIndex?.(selectedColor, colorIndex);
      block.initSvg?.();
      highlightBlockById(Blockly.getMainWorkspace(), block);
    });
    return;
  }

  // A picked 3D text letter recolours its own entry in a colour list, which
  // the letters cycle through.
  const colourList =
    block.type === 'create_3d_text' && letter !== undefined
      ? block.getInputTargetBlock('COLOR')
      : null;
  if (colourList?.type === 'lists_create_with') {
    const slots = colourList.inputList.filter((input) => /^ADD\d+$/.test(input.name));
    if (slots.length) {
      withUndoGroup(() => {
        const target = ensureColorTargetOnInput(slots[letter % slots.length]);
        setColorOnTargetOrField(target, colourList, selectedColor);
        highlightBlockById(Blockly.getMainWorkspace(), block);
      });
      return;
    }
  }

  const found = findNestedColorTarget(block);
  if (!found) {
    console.warn(
      `[color] No nested color target found under block '${block.type}' for mesh '${mesh.name}'`
    );
    return;
  }

  const isDefaultPurple = selectedColor?.toLowerCase?.() === '#9932cc';
  let finalColor = selectedColor;
  if (block.type === 'load_object' && isDefaultPurple && typeof objectColours === 'object') {
    finalColor = objectColours[block.getFieldValue?.('MODELS')] || '#FFD700';
  }

  withUndoGroup(() => {
    setColorOnTargetOrField(found.targetBlock, found.ownerBlock, finalColor);
    block.initSvg?.();
    highlightBlockById(Blockly.getMainWorkspace(), block);
  });
}
