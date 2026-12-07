import * as Blockly from 'blockly';
//import "@blockly/block-plus-minus";
import * as BlockDynamicConnection from '@blockly/block-dynamic-connection';
import { ScrollBlockDragger, ScrollMetricsManager } from '@blockly/plugin-scroll-options';
import { toolbox, categoryColours } from '../toolbox.js';
import { translate, getTooltip, getDropdownOption, getOption } from '../main/translation.js';
import { isFeatureEnabled } from '../main/features.js';
import { UNIT_LENGTH } from '../api/tables.js';
import { convertDataChoices, placesChoices } from './tableData.js';
import { createPlusField } from '@blockly/block-plus-minus/src/field_plus.js';
import { createMinusField } from '@blockly/block-plus-minus/src/field_minus.js';
import { flock } from '../flock.js';

import {
  deleteMeshFromBlock,
  updateOrCreateMeshFromBlock,
  handleInitialTransformRowsChange,
  getMeshFromBlock,
  getMeshesFromBlock,
  getActiveSceneControllerBlockId,
  clearSkyMesh,
  setClearSkyToBlack,
  syncGroupParentOnMove,
  getCloneDoOwner,
} from '../ui/blockmesh.js';
import { removeUIControlsForBlock } from '../ui/uicontrolgizmo.js';
import { handleError } from '../ui/notifications.js';
import { FieldColour, registerFieldColour } from '@blockly/field-colour';
import { FieldMultilineInput } from '@blockly/field-multilineinput';
import { createThemeConfig } from '../main/themes.js';
import { FieldBlockSearch } from './fieldBlockSearch.js';
import './fieldPickPosition.js'; // registers field_pick_position
import './fieldCameraButtons.js'; // registers field_capture_view, field_view_camera
import { setupProcedureParams } from './procedureParams.js';
import { outOfScopeLocalIds, VariableNameDropdown } from './variableScope.js';
import { lowestFreeName, nextVariableName, rememberObjectBlock } from './variableNames.js';
import { isProjectLoading } from '../main/projectLoading.js';
import { registerRangedNumberField } from './fieldRangedNumber.js';

registerFieldColour();
registerRangedNumberField();

const normaliseHexColour = (value) => {
  if (typeof value !== 'string') return '';
  let hex = value.trim().toLowerCase();
  if (!hex) return '';
  if (!hex.startsWith('#')) hex = `#${hex}`;
  if (/^#[\da-f]{3}$/.test(hex)) {
    hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  return hex;
};

// When using keyboard navigation, when the colour in a block isn't one of those in the grid this makes the editor start with the container selected so you can use arrow keys to navigate to the swatches.
const flockFocusPatchKey = Symbol.for('flock.fieldColourFocusPatch');
const fieldColourPrototype = FieldColour.prototype;

// Blockly 13.2 may apply colour before initializing the border rectangle.
const flockApplyColourPatchKey = Symbol.for('flock.fieldColourApplyColourPatch');
if (!fieldColourPrototype[flockApplyColourPatchKey]) {
  const originalApplyColour = fieldColourPrototype.applyColour;
  fieldColourPrototype.applyColour = function () {
    if (this.fieldGroup_ && !this.borderRect_ && !this.isFullBlockField()) return;
    return originalApplyColour.call(this);
  };
  fieldColourPrototype[flockApplyColourPatchKey] = true;
}

if (!fieldColourPrototype[flockFocusPatchKey]) {
  const originalShowEditor = fieldColourPrototype.showEditor_;
  fieldColourPrototype.showEditor_ = function (e) {
    const picker = window.flockColorPicker;
    const sourceBlock = this.getSourceBlock?.();

    // Painting mode: picker already open — apply the current colour directly to the field
    if (picker?.isOpen && sourceBlock && !sourceBlock.isInFlyout) {
      this.setValue(picker.currentColor);
      return;
    }

    // Fallback: Blockly's built-in grid dropdown with focus patch
    originalShowEditor.call(this, e);

    const currentValue = normaliseHexColour(this.getValue?.());
    if (!currentValue) return;

    const hasMatchingSwatch = this.getOptions?.(false)?.some(
      (option) => normaliseHexColour(option?.[1]) === currentValue
    );
    if (hasMatchingSwatch) return;
    const openedWithKeyboard = e === undefined || e instanceof KeyboardEvent;
    if (!openedWithKeyboard) return;

    Blockly.DropDownDiv.getContentDiv().querySelector('.blocklyFieldGrid')?.focus();
  };
  fieldColourPrototype[flockFocusPatchKey] = true;
}

// v13.1.0: FieldGridDropdown.recomputeAriaContext (FieldColour's base class)
// calls getFocusableElement() unconditionally, which throws "This field
// currently has no representative DOM element" if the field hasn't rendered
// yet (no fieldGroup_). Blockly's shadow-block respawn (setShadow, used when
// loading a saved workspace) and our own refreshReporterAriaLabels both call
// recomputeAriaContext on fields that may not be rendered yet. Guard the same
// way applyColour() already does upstream.
const flockAriaPatchKey = Symbol.for('flock.fieldColourAriaPatch');
if (!fieldColourPrototype[flockAriaPatchKey]) {
  const originalRecomputeAriaContext = fieldColourPrototype.recomputeAriaContext;
  fieldColourPrototype.recomputeAriaContext = function () {
    if (!this.fieldGroup_) return true;
    return originalRecomputeAriaContext.call(this);
  };
  fieldColourPrototype[flockAriaPatchKey] = true;
}

// A `lists_create_with` whose items are all one output type reads better in
// that type's category colour than the generic list colour — it visually
// *is* a list of colours, or a list of numbers, not a generic list.
const flockListCreateWithStylePatchKey = Symbol.for('flock.listCreateWithStylePatch');
const listCreateWithBlockType = Blockly.Blocks['lists_create_with'];
const stockRound = Blockly.Blocks['math_round'];
const ROUND_PLACES = ['0', '1', '2', '3'];
if (listCreateWithBlockType && !listCreateWithBlockType[flockListCreateWithStylePatchKey]) {
  const stylesByOutputCheck = [
    { check: 'Colour', style: 'materials_blocks' },
    { check: 'Material', style: 'materials_blocks' },
    { check: 'Number', style: 'math_blocks' },
    { check: 'String', style: 'text_blocks' },
  ];

  const styleForChildren = (block) => {
    let matchedStyle = null;
    for (const input of block.inputList) {
      if (!input.name?.startsWith('ADD')) continue;
      const target = input.connection?.targetBlock();
      if (!target) return null;
      const check = target.outputConnection?.getCheck();
      const match = stylesByOutputCheck.find(
        ({ check: c }) => Array.isArray(check) && check.includes(c)
      );
      if (!match || (matchedStyle && match.style !== matchedStyle)) return null;
      matchedStyle = match.style;
    }
    return matchedStyle;
  };

  const updateListStyle = (block) => {
    const style = styleForChildren(block) || 'list_blocks';
    if (block.flockListStyle === style) return;
    block.setStyle(style);
    block.flockListStyle = style;
  };

  const originalInit = listCreateWithBlockType.init;
  listCreateWithBlockType.init = function () {
    originalInit.call(this);

    const eventTypes = [
      Blockly.Events.BLOCK_CREATE,
      Blockly.Events.BLOCK_CHANGE,
      Blockly.Events.BLOCK_MOVE,
      Blockly.Events.BLOCK_DELETE,
    ];
    const onChange = (changeEvent) => {
      if (this.disposed || !eventTypes.includes(changeEvent.type)) return;
      updateListStyle(this);
    };
    if (this.workspace.isFlyout) this.setOnChange(onChange);
    else registerBlockHandler(this, onChange);
  };
  listCreateWithBlockType[flockListCreateWithStylePatchKey] = true;
}

const isTargetIn = (element, target) => element && (element === target || element.contains(target));

// When the colour picker is open, sniff pointerdown (fires before the picker's
// capture-phase click handler) to check whether the pointer landed on a colour
// field's SVG click target or anywhere on a CSS colour block.  The result is
// stored as a flag on the picker so that excludeFromClose can let the click
// through only for those hits.
document.addEventListener(
  'pointerdown',
  (e) => {
    const picker = window.flockColorPicker;
    if (!picker?.isOpen) return;

    const blocklyDiv = document.getElementById('blocklyDiv');
    if (!blocklyDiv?.contains(e.target)) return;

    const workspace = Blockly.getMainWorkspace();
    if (!workspace) return;

    picker._colourFieldPointerDown = workspace.getAllBlocks(false).some(
      (block) => {
        if (block.isInFlyout) return false;
        if (block.type === 'colour_from_string') return isTargetIn(block.getSvgRoot(), e.target);
        return block.inputList?.some((input) =>
          input.fieldRow?.some(
            (field) =>
              field instanceof FieldColour &&
              isTargetIn(field.clickTarget_ ?? field.fieldGroup_, e.target)
          )
        );
      }
    );
  },
  true
);

// ---------------------------------------------------------------------------
// Workspace-level block-change dispatcher
//  A single workspace addChangeListener in blockhandling.js passes each event
//  to dispatchBlockEvent, which calls only the handlers it concerns.
// ---------------------------------------------------------------------------

/**
 * Map subclass that caches its entries array and invalidates the cache
 * whenever the map is mutated, giving a stable snapshot that is safe to
 * iterate even if a handler registers or removes entries mid-loop.
 */
class HandlerRegistry extends Map {
  #snapshot = null;
  #allEvents = new Set();

  set(key, value) {
    this.#snapshot = null;
    return super.set(key, value);
  }

  delete(key) {
    this.#snapshot = null;
    this.#allEvents.delete(key);
    return super.delete(key);
  }

  clear() {
    this.#snapshot = null;
    this.#allEvents.clear();
    return super.clear();
  }

  setWantsAllEvents(key, wantsAll) {
    if (wantsAll) this.#allEvents.add(key);
    else this.#allEvents.delete(key);
  }

  wantsAllEvents(key) {
    return this.#allEvents.has(key);
  }

  /** Returns a cached snapshot of current [blockId, handler] entries. */
  cachedEntries() {
    if (!this.#snapshot) this.#snapshot = [...super.entries()];
    return this.#snapshot;
  }
}

/** @type {HandlerRegistry} */
export const blockHandlerRegistry = new HandlerRegistry();

const dispatchedWorkspaces = new WeakSet();

/**
 * Marks a workspace whose events are passed to dispatchBlockEvent. Blocks on
 * any other workspace (flyouts, the headless search index) register nothing,
 * since their delete events would never remove the handler.
 */
export function enableBlockHandlers(workspace) {
  dispatchedWorkspaces.add(workspace);
}

/**
 * Register a block's change handler with the workspace dispatcher.
 * Blocks on a workspace not passed to enableBlockHandlers are skipped.
 *
 * A handler sees events whose blocks are its own block, above it, or (for
 * moves, creates and enable changes) below it, plus events with no block.
 * Pass allEvents for a handler that reacts to unrelated blocks.
 *
 * @param {Blockly.Block} block
 * @param {(changeEvent: object) => void} handler
 * @param {{allEvents?: boolean}} [options]
 */
export function registerBlockHandler(block, handler, { allEvents = false } = {}) {
  if (!dispatchedWorkspaces.has(block.workspace)) return;
  blockHandlerRegistry.set(block.id, handler);
  blockHandlerRegistry.setWantsAllEvents(block.id, allEvents);
}

// Ids of the blocks an event concerns, or null when it concerns no block in
// particular (variable changes, finished loading) and goes to every handler.
function relatedBlockIds(workspace, event) {
  const touched = [event.blockId, ...(event.ids ?? []), event.newParentId, event.oldParentId].filter(
    Boolean
  );
  if (!touched.length) return null;

  const related = new Set(touched);
  const includeBelow =
    event.type === Blockly.Events.BLOCK_MOVE ||
    event.type === Blockly.Events.BLOCK_CREATE ||
    (event.type === Blockly.Events.BLOCK_CHANGE && event.element === 'disabled');
  for (const id of touched) {
    const block = workspace.getBlockById(id);
    if (!block) continue;
    for (let above = block.getParent(); above; above = above.getParent()) related.add(above.id);
    if (includeBelow) {
      for (const below of block.getDescendants(false)) related.add(below.id);
    }
  }
  return related;
}

/**
 * Calls the registered handlers an event concerns, in registration order.
 * Deleted blocks' handlers receive their own delete event, then are removed.
 * A handler that throws is reported, and the remaining handlers still run.
 */
export function dispatchBlockEvent(workspace, event) {
  if (event.isUiEvent) return;

  const related = relatedBlockIds(workspace, event);
  const entries = blockHandlerRegistry.cachedEntries();
  for (const [id, handler] of entries) {
    if (!related || related.has(id) || blockHandlerRegistry.wantsAllEvents(id)) {
      try {
        handler(event);
      } catch (error) {
        handleError(error, { source: 'block-handler' });
      }
    }
  }
  if (event.type === Blockly.Events.BLOCK_DELETE && Array.isArray(event.ids)) {
    for (const id of event.ids) {
      if (!workspace.getBlockById(id)) blockHandlerRegistry.delete(id);
    }
  }
}

// "at" or "to" first, then the sides of the other object's box. Glide says
// "to center of", so its center label differs but its value doesn't.
export function placementOptions(first, centerLabel = 'PLACE_CENTER') {
  return [
    getDropdownOption(first),
    [getOption(centerLabel), 'PLACE_CENTER'],
    ...[
      'PLACE_ON_TOP',
      'PLACE_UNDER',
      'PLACE_LEFT',
      'PLACE_RIGHT',
      'PLACE_FRONT',
      'PLACE_BEHIND',
    ].map(getDropdownOption),
  ];
}

const CONVERT_TYPES = ['INT', 'FLOAT', 'TEXT', 'BOOLEAN', 'BINARY', 'HEX'];

function convertTypeOptions(current) {
  const data = convertDataChoices().filter(
    ([, value]) => isFeatureEnabled('dataScience') || value === current
  );
  return [...CONVERT_TYPES.map(getDropdownOption), ...data];
}

class FieldConvertType extends Blockly.FieldDropdown {
  constructor() {
    super(function () {
      return convertTypeOptions(this.getValue());
    });
  }

  static fromJson() {
    return new FieldConvertType();
  }

  getOptions() {
    return super.getOptions(false);
  }

  doClassValidation_(value) {
    return convertTypeOptions(value).some((option) => option[1] === value) ? value : null;
  }
}

if (!Blockly.registry.hasItem(Blockly.registry.Type.FIELD, 'field_convert_type')) {
  Blockly.fieldRegistry.register('field_convert_type', FieldConvertType);
}

export function getHelpUrlFor(_blockType) {
  return 'https://hub.flockxr.com';
}

// Text of the static labels immediately preceding an input on its row (e.g.
// "x:" for the X input of `scale %1 x: %2`). Only the contiguous trailing run of
// label fields is used, so a leading block prefix or an editable field before
// them (like the variable in `scale`) isn't pulled into the input's label.
function inputFieldRowLabel(input) {
  const fields = input.fieldRow || [];
  const labels = [];
  for (let i = fields.length - 1; i >= 0; i--) {
    if (!(fields[i] instanceof Blockly.FieldLabel)) break;
    labels.unshift(fields[i].getText ? fields[i].getText() : '');
  }
  const text = labels.join(' ').replace(/\s+/g, ' ').trim();
  // Strip surrounding punctuation/separators so "x:" reads as "x" and
  // "| skin:" reads as "skin" (messages separate fields with "|").
  return text.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[^\p{L}\p{N}]+$/u, '');
}

// Derived field-row labels that add no useful per-input context: connectors and
// prepositions, plus trailing units. The latter matters because a unit sits
// after the input it describes, so "for %2 seconds %3" would otherwise label the
// %3 input "seconds". Meaningful nouns (hair, skin, x, size, color) are kept.
const SKIP_DERIVED_LABELS = new Set([
  'for',
  'to',
  'on',
  'with',
  'at',
  'by',
  'from',
  'of',
  'in',
  'into',
  'and',
  'or',
  'the',
  'a',
  'an',
  'seconds',
  'second',
  's',
  'ms',
  'milliseconds',
  'degrees',
  'degree',
  'deg',
  'times',
  'ms.',
]);

// Gives value/statement inputs an ARIA label so screen readers announce the
// input's context (e.g. "x", "hair") when navigating onto a reporter in that
// slot. Blockly v13 derives this for the whole-block label but not for per-input
// focus, where a custom provider is required. Labels default to the input's
// localized field-row text (skipping connector/unit words); pass `overrides`
// (keyed by input name) to set a custom label or suppress one with null/"".
export function applyInputAriaLabels(block, overrides) {
  if (!block || !Array.isArray(block.inputList)) return;
  // The ESM bundle doesn't reliably expose the inputTypes enum, so fall back to
  // its numeric values (VALUE = 1, STATEMENT = 3).
  const inputTypes = Blockly.inputs?.inputTypes ?? {};
  const VALUE = inputTypes.VALUE ?? 1;
  const STATEMENT = inputTypes.STATEMENT ?? 3;
  const isSlot = (i) => i.type === VALUE || i.type === STATEMENT;
  // Auto-derived labels only help when there are sibling slots to disambiguate
  // (e.g. x/y/z); a single slot is already conveyed by the block's own readout.
  // Explicit overrides always apply regardless of slot count.
  const multipleSlots = block.inputList.filter(isSlot).length >= 2;
  for (const input of block.inputList) {
    if (!isSlot(input)) continue;
    let label;
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, input.name)) {
      label = overrides[input.name];
    } else if (multipleSlots) {
      const derived = inputFieldRowLabel(input);
      if (derived && !SKIP_DERIVED_LABELS.has(derived.toLowerCase())) {
        label = derived;
      }
    }
    if (label && typeof input.setAriaLabelProvider === 'function') {
      input.setAriaLabelProvider(label);
    }
  }
}

// A simple reporter's field announces only its own value; the parent-slot label
// is injected by the recomputeAriaContext patch in blocklyinit.js, but the
// field's ARIA is only refreshed on render/value-change, not when it's plugged
// into a slot. Recompute affected fields so e.g. a number moved into scale's X
// slot updates from "number" to "x, number". Called from a workspace listener.
export function refreshReporterAriaLabels(block) {
  if (!block || typeof block.getDescendants !== 'function') return;
  for (const descendant of block.getDescendants(false)) {
    if (descendant.isSimpleReporter?.()) {
      descendant.getFullBlockField?.()?.recomputeAriaContext?.();
    }
  }
}

// A slot can carry a hint distinct from whatever's plugged into it — e.g. say's
// DURATION means "seconds to show", not just "a number". Parents declare these
// via an `inputHints` map (jsonInit, stashed by blocklyinit.js); this applies
// the hint to whatever currently occupies the slot, and restores the original
// tooltip if the block later moves elsewhere.
export function applyInputHint(block) {
  if (!block) return;
  const parentConnection =
    block.outputConnection?.targetConnection ?? block.previousConnection?.targetConnection;
  const input = parentConnection?.getParentInput?.();
  const hint = input && input.getSourceBlock?.()?.inputHints?.[input.name];

  if (hint) {
    if (!block.hasOwnInputHint) block._tooltipBeforeInputHint = block.tooltip;
    block.setTooltip(hint);
    block.hasOwnInputHint = true;
  } else if (block.hasOwnInputHint) {
    block.setTooltip(block._tooltipBeforeInputHint);
    delete block._tooltipBeforeInputHint;
    block.hasOwnInputHint = false;
  }
}

// Shared utility for the mutationToDom function
export function mutationToDom(block) {
  const container = document.createElement('mutation');
  container.setAttribute('inline', block.isInline);
  return container;
}

// Shared utility for the domToMutation function
export function domToMutation(block, xmlElement) {
  const isInline = xmlElement.getAttribute('inline') === 'true';
  block.updateShape_(isInline);
}

// Shared utility to update the shape of the block
export function updateShape(block, isInline) {
  block.isInline = isInline;
  if (isInline) {
    block.setPreviousStatement(true);
    block.setNextStatement(true);
  } else {
    block.setPreviousStatement(false);
    block.setNextStatement(false);
  }
}

function setInlineShape(block, isInline) {
  const extraState = () => Blockly.Events.BlockChange.getExtraBlockState_(block);
  const oldState = extraState();
  (block.updateInlineShape_ ?? block.updateShape_).call(block, isInline);
  const newState = extraState();
  Blockly.Events.fire(new Blockly.Events.BlockChange(block, 'mutation', null, oldState, newState));
}

class InlineOnDragStrategy extends Blockly.dragging.BlockDragStrategy {
  shouldHealStack() {
    return true;
  }

  startDrag(e) {
    if (!this.block.isInline && !this.block.isInFlyout) {
      if (!Blockly.Events.getGroup()) Blockly.Events.setGroup(true);
      setInlineShape(this.block, true);
      this.block.queueRender();
      Blockly.renderManagement.triggerQueuedRenders(this.block.workspace);
      const origin = this.block.getRelativeToSurfaceXY();
      this.block.previousConnection?.moveToOffset(origin);
      this.block.nextConnection?.moveToOffset(origin);
    }
    const draggable = super.startDrag(e);
    this.previewShape_(!this.connectionCandidate);
    return draggable;
  }

  drag(newLoc, e) {
    super.drag(newLoc, e);
    this.previewShape_(!this.connectionCandidate);
  }

  previewShape_(topLevel) {
    if (this.block.renderAsTopLevel_ === topLevel) return;
    this.block.renderAsTopLevel_ = topLevel;
    this.block.queueRender();
  }

  endDrag(e, disposition) {
    super.endDrag(e, disposition);
    this.settleShape_();
  }

  revertDrag() {
    super.revertDrag();
    this.settleShape_();
  }

  settleShape_() {
    const block = this.block;
    if (block.isDeadOrDying()) return;
    this.previewShape_(false);
    if (!block.isInline) return;
    if (block.getParent() || block.getNextBlock()) return;
    setInlineShape(block, false);
  }
}

export function addInlineOnDrag(block) {
  block.setDragStrategy?.(new InlineOnDragStrategy(block));
}

export function addProcedureInlineOnDrag(block) {
  block.isInline = false;
  block.updateInlineShape_ = function (isInline) {
    updateShape(this, isInline);
  };

  const saveExtraState = block.saveExtraState;
  block.saveExtraState = function (...args) {
    const state = saveExtraState.apply(this, args);
    if (!this.isInline) return state;
    return { ...state, inline: true };
  };

  const loadExtraState = block.loadExtraState;
  block.loadExtraState = function (state) {
    loadExtraState.call(this, state);
    updateShape(this, state?.inline === true);
  };

  addInlineOnDrag(block);
}

export function handleBlockDelete(event) {
  if (event.type === Blockly.Events.BLOCK_DELETE) {
    event.ids?.forEach(removeUIControlsForBlock);
    const activeControllerBlockId = getActiveSceneControllerBlockId();

    const makeRestoreEvent = (b) => ({
      type: Blockly.Events.BLOCK_CHANGE,
      blockId: b.id,
      workspaceId: b.workspace?.id,
      element: 'field',
      name: '__restore__',
      oldValue: null,
      newValue: null,
      recordUndo: false,
    });

    // Recursively delete meshes for qualifying blocks
    function deleteMeshesRecursively(blockJson) {
      // Check if block type matches the prefixes
      if (
        blockJson.type.startsWith('load_') ||
        blockJson.type.startsWith('create_') ||
        blockJson.type === 'clone_mesh' ||
        blockJson.type === 'mirror_mesh' ||
        blockJson.type === 'procedures_callprefab'
      ) {
        deleteMeshFromBlock(blockJson.id);
        if (blockJson.type === 'create_map') {
          const ws = Blockly.getMainWorkspace();
          const nextMapBlock = ws
            ?.getAllBlocks(false)
            .find(
              (b) =>
                b.type === 'create_map' && b.id !== blockJson.id && b.isEnabled() && b.getParent()
            );
          if (nextMapBlock)
            updateOrCreateMeshFromBlock(nextMapBlock, makeRestoreEvent(nextMapBlock));
        }
      } else if (blockJson.type === 'set_background_color') {
        deleteMeshFromBlock(blockJson.id);
        if (activeControllerBlockId === blockJson.id) {
          clearSkyMesh();
          const ws = Blockly.getMainWorkspace();
          const nextSkyBlock = ws
            ?.getAllBlocks(false)
            .find(
              (b) =>
                (b.type === 'set_sky_color' || b.type === 'set_background_color') &&
                b.id !== blockJson.id &&
                b.isEnabled() &&
                b.getParent()
            );
          if (nextSkyBlock)
            updateOrCreateMeshFromBlock(nextSkyBlock, makeRestoreEvent(nextSkyBlock));
          else setClearSkyToBlack();
        }
      } else if (blockJson.type === 'set_sky_color') {
        if (activeControllerBlockId === blockJson.id) {
          clearSkyMesh();
          const ws = Blockly.getMainWorkspace();
          const nextSkyBlock = ws
            ?.getAllBlocks(false)
            .find(
              (b) =>
                (b.type === 'set_sky_color' || b.type === 'set_background_color') &&
                b.id !== blockJson.id &&
                b.isEnabled() &&
                b.getParent()
            );
          if (nextSkyBlock)
            updateOrCreateMeshFromBlock(nextSkyBlock, makeRestoreEvent(nextSkyBlock));
          else setClearSkyToBlack();
        }
      }

      // Check inputs for child blocks
      if (blockJson.inputs) {
        for (const key in blockJson.inputs) {
          const inputBlock = blockJson.inputs[key].block;
          if (inputBlock) {
            deleteMeshesRecursively(inputBlock);
          }
        }
      }

      // Check 'next' for connected blocks
      if (blockJson.next && blockJson.next.block) {
        deleteMeshesRecursively(blockJson.next.block);
      }
    }

    // Process the main deleted block and its connections
    deleteMeshesRecursively(event.oldJson);
  }
}

export function handleMeshLifecycleChange(block, changeEvent) {
  if (!block || block.disposed || !block.workspace || block.workspace.isFlyout) {
    return false;
  }

  const mesh = getMeshFromBlock(block);

  if (changeEvent.type === Blockly.Events.BLOCK_MOVE && changeEvent.blockId === block.id) {
    if (block.getParent() && !mesh) {
      updateOrCreateMeshFromBlock(block, changeEvent);
    } else if (mesh) {
      // The move may have changed which group (if any) this block's mesh is
      // a direct child of - convert once, in place, so nothing jumps.
      syncGroupParentOnMove(mesh, block);
      // Blockly fires one move event for the head of a dragged stack; blocks
      // chained after it moved along with it get no event of their own.
      let sibling = block.getNextBlock?.();
      while (sibling) {
        getMeshesFromBlock(sibling).forEach((m) => syncGroupParentOnMove(m, sibling));
        sibling = sibling.getNextBlock?.();
      }
    }
    return true;
  }

  if (
    changeEvent.type === Blockly.Events.BLOCK_CHANGE &&
    changeEvent.blockId === block.id &&
    changeEvent.element === 'disabled'
  ) {
    const isDisabling = changeEvent.newValue === true || changeEvent.newValue === 'true';

    if (!isDisabling) {
      setTimeout(() => {
        const stillExists = block.workspace?.getBlockById?.(block.id);

        if (stillExists) {
          updateOrCreateMeshFromBlock(block, changeEvent);
        }
      }, 0);
    } else {
      deleteMeshFromBlock(block.id);
      if (
        (block.type === 'set_background_color' || block.type === 'set_sky_color') &&
        getActiveSceneControllerBlockId() === block.id
      ) {
        clearSkyMesh();
        setClearSkyToBlack();
      }
    }
    return true;
  }

  if (changeEvent.type === Blockly.Events.BLOCK_CREATE && block.workspace.getBlockById(block.id)) {
    const createdBlockIds = Array.isArray(changeEvent.ids)
      ? changeEvent.ids
      : [changeEvent.blockId];

    if (!createdBlockIds.includes(block.id)) return false;
    // Skip mesh creation when loading saved code (recordUndo=false), but
    // not when the user drops a block or snippet (recordUndo=true).
    if (isProjectLoading() && !changeEvent.recordUndo) return true;
    updateOrCreateMeshFromBlock(block, changeEvent);
    return true;
  }

  return false;
}

export function isValueInputDescendantOf(containerBlock, changedBlock) {
  if (!containerBlock || !changedBlock) return false;
  if (changedBlock.id === containerBlock.id) return true;

  let child = changedBlock;
  while (child && child.id !== containerBlock.id) {
    const parent = child.getParent?.();
    if (!parent) return false;

    const viaValueInput = (parent.inputList || []).some(
      (inp) => inp?.type === Blockly.INPUT_VALUE && inp?.connection?.targetBlock?.() === child
    );

    if (!viaValueInput) return false;
    child = parent;
  }

  return child?.id === containerBlock.id;
}

export function handleFieldOrChildChange(containerBlock, changeEvent) {
  if (changeEvent.type !== Blockly.Events.BLOCK_CHANGE || changeEvent.element !== 'field') {
    return false;
  }

  const ws = Blockly.getMainWorkspace?.();
  const changedBlock = ws?.getBlockById?.(changeEvent.blockId);
  if (!changedBlock) return false;

  if (changedBlock.id === containerBlock.id) {
    updateOrCreateMeshFromBlock(containerBlock, changeEvent);
    return true;
  }

  if (isValueInputDescendantOf(containerBlock, changedBlock)) {
    updateOrCreateMeshFromBlock(containerBlock, changeEvent);
    return true;
  }

  return false;
}

// Blockly fires one move event for the head of a dropped stack, so a block
// further down the stack checks whether it travelled with that head.
export function handleCloneDoBlockChange(block, changeEvent) {
  if (!getCloneDoOwner(block)) return false;

  if (changeEvent.type === Blockly.Events.BLOCK_MOVE && changeEvent.newParentId) {
    let moved = block.workspace.getBlockById(changeEvent.blockId);
    while (moved && moved !== block) moved = moved.getNextBlock();
    if (moved) updateOrCreateMeshFromBlock(block, changeEvent);
    return true;
  }

  handleFieldOrChildChange(block, changeEvent);
  return true;
}

export function handleParentLinkedUpdate(containerBlock, changeEvent) {
  if (
    changeEvent.type !== Blockly.Events.BLOCK_CREATE &&
    changeEvent.type !== Blockly.Events.BLOCK_CHANGE
  )
    return false;

  const ws = containerBlock.workspace;
  const changedBlocks =
    changeEvent.type === Blockly.Events.BLOCK_CREATE && Array.isArray(changeEvent.ids)
      ? changeEvent.ids.map((id) => ws.getBlockById(id)).filter(Boolean)
      : [ws.getBlockById(changeEvent.blockId)].filter(Boolean);

  for (const changed of changedBlocks) {
    const parent = findCreateBlock(changed);

    if (changed && parent === containerBlock && isValueInputDescendantOf(containerBlock, changed)) {
      if (!isProjectLoading()) {
        updateOrCreateMeshFromBlock(containerBlock, changeEvent);
      }
      return true;
    }
  }

  return false;
}

export function findCreateBlock(block) {
  if (!block || typeof block.getParent !== 'function') {
    return null;
  }

  let parent = block;

  while (parent) {
    if (parent.type === 'scale' || parent.type === 'rotate_to' || parent.type === 'resize') {
      // Don't update parent if we're modifying a nested scale or rotate
      return null;
    }

    if (
      parent.type.startsWith('create_') ||
      parent.type.startsWith('load_') ||
      parent.type === 'set_sky_color' ||
      parent.type === 'set_background_color'
    ) {
      return parent;
    }

    // Move up the hierarchy
    parent = parent.getParent();
  }

  // No matching parent found
  return null;
}

export function handleBlockChange(block, changeEvent, variableNamePrefix, fieldName = 'ID_VAR') {
  // Always run first to handle variable naming
  handleBlockCreateEvent(block, changeEvent, variableNamePrefix, fieldName);

  // Handle lifecycle events like enable/disable/move on the block directly.
  // Also handle BLOCK_CREATE events where this block is in the created ids
  // (e.g. when the block is nested inside a snippet's root block).
  const isThisBlockCreated =
    changeEvent.type === Blockly.Events.BLOCK_CREATE &&
    Array.isArray(changeEvent.ids) &&
    changeEvent.ids.includes(block.id);
  if (changeEvent.blockId === block.id || isThisBlockCreated) {
    if (handleMeshLifecycleChange(block, changeEvent)) return;
  }

  if (handleInitialTransformRowsChange(block, changeEvent)) return;

  // Handle field changes on self or attached unchainable children
  if (handleFieldOrChildChange(block, changeEvent)) return;

  // Handle BLOCK_CREATE or BLOCK_CHANGE if a child is attached
  const ws = block.workspace;
  if (
    (changeEvent.type === Blockly.Events.BLOCK_CREATE ||
      changeEvent.type === Blockly.Events.BLOCK_CHANGE ||
      changeEvent.type === Blockly.Events.BLOCK_MOVE) &&
    changeEvent.workspaceId === ws.id
  ) {
    if (flock.blockDebug) console.log('The changed block is', changeEvent.block);
    if (flock.blockDebug) console.log('The changed block is', changeEvent.blockId);
    const changedBlock = ws.getBlockById(changeEvent.blockId);

    const createdBlocks =
      changeEvent.type === Blockly.Events.BLOCK_CREATE && Array.isArray(changeEvent.ids)
        ? changeEvent.ids.map((id) => ws.getBlockById(id)).filter(Boolean)
        : [changedBlock].filter(Boolean);

    if (!createdBlocks.length) {
      if (flock.blockDebug) console.log('Changed block not found in workspace');
      return;
    }

    const parents = createdBlocks.map((cb) => findCreateBlock(cb));
    if (flock.blockDebug) console.log('The type of the changed block is', changedBlock.type);
    if (changedBlock.getParent()) {
      if (flock.blockDebug)
        console.log('The ID of the parent of the changed block is', changedBlock.getParent().id);
      if (flock.blockDebug)
        console.log(
          'The type of the parent of the changed block is',
          changedBlock.getParent().type
        );
    }
    if (flock.blockDebug) console.log('This block is', block.id);
    if (flock.blockDebug) console.log('The type of this block is', block.type);
    if (changedBlock && parents.includes(block) && isValueInputDescendantOf(block, changedBlock)) {
      // Only configuration inputs (value-input subtree) affect preview mesh; runtime statement blocks do not.
      const blockInWorkspace = ws.getBlockById(block.id);
      if (blockInWorkspace) {
        updateOrCreateMeshFromBlock(block, changeEvent);
      }
    }
  }
}

const _pendingRetarget = new WeakMap(); // block -> { from, to, type, prefix } | undefined

function getBlockly(opts) {
  return (opts && opts.Blockly) || (typeof Blockly !== 'undefined' ? Blockly : null);
}

function getVariableFieldsOnBlock(block, BlocklyNS) {
  const out = [];
  for (const input of block.inputList || []) {
    for (const field of input.fieldRow || []) {
      if (field instanceof BlocklyNS.FieldVariable) out.push(field);
    }
  }
  return out;
}

function isVariableUsedElsewhere(workspace, varId, excludingBlockId, BlocklyNS, allBlocks) {
  if (!varId) return false;
  const blocks = allBlocks ?? workspace.getAllBlocks(false);
  for (const b of blocks) {
    if (b.id === excludingBlockId) continue;
    const fields = getVariableFieldsOnBlock(b, BlocklyNS);
    for (const f of fields) {
      if (f.getValue && f.getValue() === varId) return true;
    }
  }
  return false;
}

function getFieldVariableType(block, fieldName) {
  const field = block.getField(fieldName);
  if (!field) return '';
  const model = typeof field.getVariable === 'function' ? field.getVariable() : null;
  if (model && typeof model.type === 'string') return model.type || '';
  const varId = field.getValue && field.getValue();
  const byId = varId ? block.workspace.getVariableMap().getVariableById(varId) : null;
  return (byId && byId.type) || '';
}

function deriveVariableNameParts(name, fallbackPrefix) {
  if (typeof name !== 'string' || !name.length) {
    return { prefix: fallbackPrefix, suffix: null };
  }
  const numberMatch = name.match(/^(.*?)(\d+)$/);
  if (numberMatch) {
    const base = numberMatch[1];
    const suffix = parseInt(numberMatch[2], 10);
    return {
      prefix: base || fallbackPrefix,
      suffix: Number.isFinite(suffix) ? suffix : null,
    };
  }
  return { prefix: name, suffix: null };
}

function createFreshVariable(workspace, prefix, type, start) {
  return workspace.getVariableMap().createVariable(lowestFreeName(workspace, prefix, start), type);
}

function retargetDescendantsVariables(rootBlock, fromVarId, toVarId, BlocklyNS, createdIds = null) {
  if (!fromVarId || !toVarId || fromVarId === toVarId) return 0;

  // Get descendants but ONLY through input connections, not the root's own next/previous
  const descendants = [];

  function collectInputDescendants(block) {
    for (const input of block.inputList || []) {
      if (input.connection && input.connection.targetBlock()) {
        let childBlock = input.connection.targetBlock();
        while (childBlock) {
          // Only include if it was created in the same event (if createdIds is provided)
          if (!createdIds || createdIds.has(childBlock.id)) {
            descendants.push(childBlock);
            collectInputDescendants(childBlock);
          }
          childBlock = childBlock.getNextBlock();
        }
      }
    }
  }

  collectInputDescendants(rootBlock);

  let changes = 0;
  for (const b of descendants) {
    const fields = getVariableFieldsOnBlock(b, BlocklyNS);
    for (const f of fields) {
      if (f.getValue && f.getValue() === fromVarId) {
        f.setValue(toVarId);
        changes++;
      }
    }
  }

  return changes;
}

function subtreeHasVarId(rootBlock, fromVarId, BlocklyNS, createdIds = null) {
  const descendants = rootBlock.getDescendants(false);
  for (const b of descendants) {
    if (createdIds && !createdIds.has(b.id)) continue;
    const fields = getVariableFieldsOnBlock(b, BlocklyNS);
    for (const f of fields) {
      if (f.getValue && f.getValue() === fromVarId) return true;
    }
  }
  return false;
}

function buildDescendantIdSet(rootBlock) {
  const set = new Set();
  for (const b of rootBlock.getDescendants(false)) set.add(b.id);
  return set;
}

function adoptIsolatedDefaultVarsTo(
  rootBlock,
  toVarId,
  varType,
  prefix,
  workspace,
  BlocklyNS,
  createdIds,
  allBlocks
) {
  const descendantIds = buildDescendantIdSet(rootBlock);
  let adopted = 0;

  // Single O(n) pass over all workspace blocks to build:
  //   varCountMap  – total field-reference count per varId (for orphan detection)
  //   outsideVarIds – varIds referenced by at least one block outside the subtree
  // This replaces the O(d×n) pattern of calling getAllBlocks inside the inner loop.
  const varCountMap = new Map();
  const outsideVarIds = new Set();
  for (const bb of allBlocks ?? workspace.getAllBlocks(false)) {
    const isOutside = !descendantIds.has(bb.id);
    for (const f2 of getVariableFieldsOnBlock(bb, BlocklyNS)) {
      const vid2 = f2.getValue && f2.getValue();
      if (!vid2) continue;
      varCountMap.set(vid2, (varCountMap.get(vid2) ?? 0) + 1);
      if (isOutside) outsideVarIds.add(vid2);
    }
  }

  function collectInputDescendants(block) {
    const descendants = [];
    for (const input of block.inputList || []) {
      if (input.connection && input.connection.targetBlock()) {
        for (
          let childBlock = input.connection.targetBlock();
          childBlock;
          childBlock = childBlock.getNextBlock()
        ) {
          descendants.push(childBlock);
          descendants.push(...collectInputDescendants(childBlock));
        }
      }
    }
    return descendants;
  }

  for (const b of collectInputDescendants(rootBlock)) {
    if (createdIds && !createdIds.has(b.id)) continue;
    const fields = getVariableFieldsOnBlock(b, BlocklyNS);
    for (const f of fields) {
      const vid = f.getValue && f.getValue();
      if (!vid || vid === toVarId) continue;

      const model = workspace.getVariableMap().getVariableById(vid);
      if (!model) continue;

      const typeOk = model.type === varType || !model.type || !varType;
      if (!typeOk) continue;
      if (!model.name || !model.name.startsWith(prefix)) continue;

      // O(1) containment check using the pre-built set
      if (outsideVarIds.has(vid)) continue;

      f.setValue(toVarId);
      adopted++;

      // Decrement count to reflect the field no longer referencing vid,
      // then clean up the variable if it is now completely unreferenced.
      const remaining = (varCountMap.get(vid) ?? 1) - 1;
      varCountMap.set(vid, remaining);
      if (remaining === 0) {
        try {
          workspace.getVariableMap().deleteVariable(model);
        } catch (error) {
          console.warn('Failed to delete unreferenced variable by id:', error);
        }
      }
    }
  }

  return adopted;
}

export function ensureFreshVarOnDuplicate(block, changeEvent, variableNamePrefix, opts = {}) {
  const BlocklyNS = getBlockly(opts);
  if (!BlocklyNS) return false;

  const fieldName = opts.fieldName || 'ID_VAR';

  // Finish any pending work (retarget, adopt, normalize) from earlier in the same dup group.
  const pending = _pendingRetarget.get(block);
  if (pending && pending.from && pending.to) {
    BlocklyNS.Events.setGroup(changeEvent.group || null);
    try {
      BlocklyNS.Events.disable();

      // Only retarget blocks that were created in the same copy operation
      retargetDescendantsVariables(block, pending.from, pending.to, BlocklyNS, pending.createdIds);
      adoptIsolatedDefaultVarsTo(
        block,
        pending.to,
        pending.type,
        pending.prefix,
        block.workspace,
        BlocklyNS,
        pending.createdIds
      );

      if (!subtreeHasVarId(block, pending.from, BlocklyNS, pending.createdIds)) {
        _pendingRetarget.set(block, undefined);
      }
    } finally {
      BlocklyNS.Events.enable();
      BlocklyNS.Events.setGroup(false);
    }
  }

  // Only act on *this block's* create event.
  if (changeEvent.type !== BlocklyNS.Events.BLOCK_CREATE) return false;
  if (changeEvent.blockId !== block.id) return false;

  const ws = block.workspace;
  const idField = block.getField(fieldName);
  if (!idField) return false;

  const oldVarId = idField.getValue && idField.getValue();
  if (!oldVarId) return false;
  const oldVarModel = ws.getVariableMap().getVariableById(oldVarId);
  const { prefix: duplicatePrefix, suffix: duplicateSuffix } = deriveVariableNameParts(
    oldVarModel?.name,
    variableNamePrefix
  );

  // Duplicate/copy/duplicate-parent case?
  const allBlocks = ws.getAllBlocks(false);
  if (!isVariableUsedElsewhere(ws, oldVarId, block.id, BlocklyNS, allBlocks)) return false;

  const varType = getFieldVariableType(block, fieldName, BlocklyNS);
  const group = changeEvent.group || `auto-split-${block.id}-${Date.now()}`;

  // Track which blocks were created in this event
  const createdIds = new Set(changeEvent.ids || [changeEvent.blockId]);

  BlocklyNS.Events.setGroup(group);
  try {
    BlocklyNS.Events.disable();

    const newVarModel = createFreshVariable(
      ws,
      duplicatePrefix,
      varType,
      Number.isInteger(duplicateSuffix) ? duplicateSuffix + 1 : 1
    );
    const newVarId =
      newVarModel.id || (typeof newVarModel.getId === 'function' ? newVarModel.getId() : null);
    if (!newVarId) return false;

    // Point the creator at the fresh variable.
    idField.setValue(newVarId);

    // Pass 1: retarget descendants old -> new (ONLY blocks created in this event)
    retargetDescendantsVariables(block, oldVarId, newVarId, BlocklyNS, createdIds);

    // Pass 2: adopt any isolated default-looking vars inside subtree to the new var
    adoptIsolatedDefaultVarsTo(
      block,
      newVarId,
      varType,
      duplicatePrefix,
      ws,
      BlocklyNS,
      createdIds,
      allBlocks
    );

    // If more children will connect later, remember to finish on subsequent events.
    _pendingRetarget.set(block, {
      from: oldVarId,
      to: newVarId,
      type: varType,
      prefix: duplicatePrefix,
      createdIds: createdIds,
    });
    return true;
  } finally {
    BlocklyNS.Events.enable();
    BlocklyNS.Events.setGroup(false);
  }
}

/*
export default Blockly.Theme.defineTheme("flock", {
  base: Blockly.Themes.Modern,
  componentStyles: {
    workspaceBackgroundColour: "white",
    toolboxBackgroundColour: "#ffffff66",
    //'toolboxForegroundColour': '#fff',
    //'flyoutBackgroundColour': '#252526',
    //'flyoutForegroundColour': '#ccc',
    //'flyoutOpacity': 1,
    //'scrollbarColour': '#797979',
    insertionMarkerColour: "#defd6c",
    insertionMarkerOpacity: 0.3,
    scrollbarOpacity: 0.4,
    cursorColour: "#defd6c",
    //'blackBackground': '#333',
  },
});
*/

export class CustomConstantProvider extends Blockly.zelos.ConstantProvider {
  constructor() {
    super();

    this.NOTCH_OFFSET_LEFT = 2 * this.GRID_UNIT;
    this.NOTCH_HEIGHT = 2 * this.GRID_UNIT;
    this.FIELD_DROPDOWN_SVG_ARROW_DATAURI =
      'data:image/svg+xml;base64,PHN2ZyBpZD0iTGF5ZXJfMSIgZGF0YS1uYW1lPSJMYXllciAxIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMi43MSIgaGVpZ2h0PSI4Ljc5IiB2aWV3Qm94PSIwIDAgMTIuNzEgOC43OSI+PHRpdGxlPmRyb3Bkb3duLWFycm93PC90aXRsZT48ZyBvcGFjaXR5PSIwLjEiPjxwYXRoIGQ9Ik0xMi43MSwyLjQ0QTIuNDEsMi40MSwwLDAsMSwxMiw0LjE2TDguMDgsOC4wOGEyLjQ1LDIuNDUsMCwwLDEtMy40NSwwTDAuNzIsNC4xNkEyLjQyLDIuNDIsMCwwLDEsMCwyLjQ0LDIuNDgsMi40OCwwLDAsMSwuNzEuNzFDMSwwLjQ3LDEuNDMsMCw2LjM2LDBTMTEuNzUsMC40NiwxMiwuNzFBMi40NCwyLjQ0LDAsMCwxLDEyLjcxLDIuNDRaIiBmaWxsPSIjMjMxZjIwIi8+PC9nPjxwYXRoIGQ9Ik02LjM2LDcuNzlhMS40MywxLjQzLDAsMCwxLTEuNDItTDEuNDIsMy40NWExLjQ0LDEuNDQsMCwwLDEsMC0yYzAuNTYtLjU2LDkuMzEtMC41Niw5Ljg3LDBhMS40NCwxLjQ0LDAsMCwxLDAsMkw3LjM3LDcuMzdBMS40MywxLjQzLDAsMCwxLDYuMzYsNy43OVoiIGZpbGw9IiMwMDAiLz48L3N2Zz4=';
  }
}

const MODE = { IF: 'IF', ELSEIF: 'ELSEIF', ELSE: 'ELSE' };

// Section blocks manually position their contained blocks instead of really
// connecting them (see sectionContainment.js), so once the block is widened
// to fit a wide child, the comment field needs to be stretched to match too -
// otherwise it looks like a narrower box floating inside a wider block.
{
  const originalUpdateSize = FieldMultilineInput.prototype.updateSize_;
  FieldMultilineInput.prototype.updateSize_ = function (...args) {
    originalUpdateSize.apply(this, args);
    if (this.name !== 'COMMENT') return;
    const block = this.getSourceBlock?.();
    const minWidth = block?.type === 'section' ? block.commentMinWidth_ || 0 : 0;
    if (minWidth > this.size_.width) {
      this.size_.width = minWidth;
      this.borderRect_?.setAttribute('width', minWidth);
    }
  };
}

class CustomRenderInfo extends Blockly.zelos.RenderInfo {
  constructor(renderer, block) {
    super(renderer, block);
  }

  adjustXPosition_() {}

  populateTopRow_() {
    this.withoutConnection_('previousConnection', () => super.populateTopRow_());
  }

  withoutConnection_(name, populate) {
    const connection = this.block_[name];
    if (this.block_.renderAsTopLevel_) this.block_[name] = null;
    try {
      populate();
    } finally {
      this.block_[name] = connection;
    }
  }

  populateBottomRow_() {
    this.withoutConnection_('nextConnection', () => super.populateBottomRow_());
    const last = this.block_.inputList.at(-1);
    if (last instanceof Blockly.inputs.StatementInput && !last.isVisible()) {
      this.bottomRow.minHeight = this.constants_.BOTTOM_ROW_MIN_HEIGHT;
    }
  }

  // Zelos left-aligns an inline row, so the slack that widens a mutator-button
  // row to the block width lands in the spacer after the button. Shift it in
  // front of the button so the +/- sits at the block's right edge.
  alignRowElements_() {
    super.alignRowElements_();

    const isPinnedRight = (field) =>
      field.pinRight_ ?? (field.name === 'TOGGLE_BUTTON' || field.name === 'THEN_TOGGLE_BUTTON');
    const edgeMargin = (this.constants_.GRID_UNIT || 4) * 2;

    for (const row of this.rows) {
      const elements = row.elements || [];
      const buttonIndex = elements.findIndex((el) => el.field && isPinnedRight(el.field));
      if (buttonIndex <= 0 || buttonIndex >= elements.length - 1) continue;

      const spacerBefore = elements[buttonIndex - 1];
      const spacerAfter = elements[elements.length - 1];
      if (
        typeof spacerBefore.width !== 'number' ||
        typeof spacerAfter.width !== 'number' ||
        spacerBefore === spacerAfter
      ) {
        continue;
      }

      const shift = spacerAfter.width - edgeMargin;
      if (shift <= 0) continue;

      spacerBefore.width += shift;
      spacerAfter.width -= shift;
    }
  }

  finalizeVerticalAlignment_() {
    super.finalizeVerticalAlignment_();
    if (this.outputConnection) return;

    const { SMALL_PADDING, MEDIUM_PADDING } = this.constants_;
    const isSpacer = (el) => Blockly.blockRendering.Types.isSpacer(el);
    for (let i = 4; i < this.rows.length - 1; i += 2) {
      const [prev, row, next] = [this.rows[i - 1], this.rows[i], this.rows[i + 1]];
      if (!prev.followsStatement) continue;
      const fields = row.elements.filter((el) => !isSpacer(el));
      if (
        fields.length < 2 ||
        !fields.some((el) => el.field?.pinRight_) ||
        !fields.every(
          (el) => el.field instanceof Blockly.FieldImage || el.field instanceof Blockly.FieldLabel
        )
      ) {
        continue;
      }
      const isLast = i + 2 >= this.rows.length - 1;
      const precedesStatement = isLast ? !!this.bottomRow.hasNextConnection : !!next.precedesStatement;
      if (!precedesStatement) prev.height -= SMALL_PADDING;
      prev.height -= SMALL_PADDING;
      next.height -= SMALL_PADDING;
      row.height -= MEDIUM_PADDING;
    }
  }

  addElemSpacing_() {
    super.addElemSpacing_();

    // Add extra height to the top row for IF blocks only
    if (this.block_.type === 'if_clause') {
      const mode = this.block_.getFieldValue?.('MODE');
      if (mode === MODE.IF && this.rows.length > 0) {
        // Find the first row with fields or inputs (skip the top cap row)
        for (let i = 0; i < this.rows.length; i++) {
          const row = this.rows[i];

          // Check if this row has elements (fields, inputs, etc.)
          if (row.elements && row.elements.length > 0) {
            // Check if it's not just a top/bottom cap or connection row
            const hasContent = row.elements.some(
              (el) => el.field || el.input || (el.type && el.type !== 0)
            );

            if (hasContent) {
              // Add extra height to this row
              const extraHeight = 20;
              row.height += extraHeight;
              row.minHeight = row.height;
              break; // Only modify the first content row
            }
          }
        }
      }
    }

    if (this.block_.type === 'section') {
      const desired = this.block_.desiredMouthHeight_ || 0;
      for (const row of this.rows) {
        if (row.hasStatement && desired > row.height) {
          row.height = desired;
          row.minHeight = desired;
          break;
        }
      }
    }
  }
}

class CustomZelosDrawer extends Blockly.zelos.Drawer {
  constructor(block, info) {
    super(block, info);
  }

  drawTop_() {
    const b = this.block_;
    if (b?.type !== 'if_clause') return super.drawTop_();

    // Never change shape for insertion markers.
    if (b.isInsertionMarker?.()) return super.drawTop_();

    const mode = b.getFieldValue?.('MODE');
    const isClause = mode === MODE.ELSE || mode === MODE.ELSEIF;

    // Require an ACTUAL previous connection to a real if_clause block.
    const prevConn = b.previousConnection;
    const prev = prevConn && prevConn.isConnected() ? prevConn.targetBlock() : null;

    const prevIsRealIfClause = prev && prev.type === 'if_clause' && !prev.isInsertionMarker?.();

    if (isClause && prevIsRealIfClause) {
      this.drawFlatTop_();
      return;
    }

    super.drawTop_();
  }

  drawBottom_() {
    const b = this.block_;
    if (b?.type !== 'if_clause') return super.drawBottom_();

    // Never change shape for insertion markers.
    if (b.isInsertionMarker?.()) return super.drawBottom_();

    const mode = b.getFieldValue?.('MODE');

    // Only clauses that can legally have something after them in the same chain.
    const canContinueChain = mode === MODE.IF || mode === MODE.ELSEIF;
    if (!canContinueChain) return super.drawBottom_();

    // Require an ACTUAL next connection to a real if_clause block.
    const nextConn = b.nextConnection;
    const next = nextConn && nextConn.isConnected() ? nextConn.targetBlock() : null;

    const nextIsRealIfClause = next && next.type === 'if_clause' && !next.isInsertionMarker?.();

    if (!nextIsRealIfClause) return super.drawBottom_();

    // Only flatten when the NEXT clause is a joined clause (else/else if),
    // not when it’s a new IF statement.
    const nextMode = next.getFieldValue?.('MODE');
    const nextIsJoinedClause = nextMode === MODE.ELSE || nextMode === MODE.ELSEIF;

    if (nextIsJoinedClause) {
      this.drawFlatBottom_();
      return;
    }

    super.drawBottom_();
  }

  // drawStatementInput_ always draws a connector notch, even when the input
  // can never actually connect - skip it for section blocks.
  drawStatementInput_(row) {
    if (this.block_?.type !== 'section') {
      super.drawStatementInput_(row);
      return;
    }
    const input = row.getLastInput();
    if (!input) return;
    this.outlinePath_ += `H ${input.xPos} v ${row.height} H ${row.xPos + row.width}`;
    this.positionStatementInputConnection_(row);
  }

  colorizeAxisInput_() {
    const b = this.block_;
    const svgRoot = b.getSvgRoot?.();
    if (!svgRoot) return;
    svgRoot.removeAttribute('data-axis');
    if (!b.outputConnection?.isConnected()) return;
    const targetConn = b.outputConnection.targetConnection;
    if (!targetConn) return;
    const parentBlock = b.outputConnection.targetBlock();
    if (!parentBlock) return;
    const parentInput = (parentBlock.inputList || []).find(
      (input) => input.connection === targetConn
    );
    if (!parentInput) return;
    const axis = parentInput.name.match(/^(?:(?:ROTATE|SIZE)_)?([XYZ])$/)?.[1];
    if (axis) svgRoot.setAttribute('data-axis', axis);
  }

  draw() {
    super.draw();
    this.colorizeAxisInput_();

    const b = this.block_;
    if (b?.type !== 'if_clause') return;

    // Don’t paint seam covers on insertion markers / connection previews.
    if (typeof b.isInsertionMarker === 'function' && b.isInsertionMarker()) return;

    const svgRoot = b.getSvgRoot?.();
    if (!svgRoot) return;

    // Always remove any previous cover (so disabling can hide it).
    const existing = svgRoot.querySelector?.(':scope > rect.ifclause-seam-cover');
    if (existing) existing.remove();

    // If the block is disabled, we’re done (no cover).
    // Use isEnabled (covers setDisabledReason etc), with a fallback to `disabled`.
    const isDisabled = (typeof b.isEnabled === 'function' ? !b.isEnabled() : false) || !!b.disabled;
    if (isDisabled) return;

    const prev = b.getPreviousBlock?.();
    const prevIsIfClause = prev && prev.type === 'if_clause';

    const mode = b.getFieldValue?.('MODE');
    const isJoinedClause = mode === MODE.ELSE || mode === MODE.ELSEIF;

    if (!prevIsIfClause || !isJoinedClause) return;

    // Get the actual rendered fill from the block path (avoids black during previews).
    const pathObj = this.pathObject_;
    const mainPath = pathObj?.svgPath_ || pathObj?.svgPath || pathObj?.path_ || null;

    const fill =
      (mainPath?.getAttribute && mainPath.getAttribute('fill')) ||
      mainPath?.style?.fill ||
      (typeof b.getColour === 'function' ? b.getColour() : null);

    if (!fill || fill === 'none') return;

    const coverPx = 16;
    const strokePx = this.constants_?.OUTLINE_WIDTH ?? this.constants_?.STROKE_WIDTH ?? 1;

    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('class', 'ifclause-seam-cover');
    rect.setAttribute('x', '1');
    rect.setAttribute('y', String(-strokePx * 2));
    rect.setAttribute('width', String(coverPx));
    rect.setAttribute('height', String(strokePx * 4));
    rect.setAttribute('fill', fill);
    rect.setAttribute('stroke', 'none');
    rect.setAttribute('pointer-events', 'none');

    svgRoot.appendChild(rect);
  }
}

export class CustomZelosRenderer extends Blockly.zelos.Renderer {
  constructor(name) {
    super(name);
  }

  makeConstants_() {
    return new CustomConstantProvider();
  }

  makeRenderInfo_(block) {
    return new CustomRenderInfo(this, block);
  }

  makeDrawer_(block, info) {
    return new CustomZelosDrawer(block, info);
  }
}

function getBlocklyMediaPath() {
  let baseUrl = import.meta.env.BASE_URL || '/';
  if (!baseUrl.endsWith('/')) baseUrl += '/';
  return `${baseUrl}blockly/media/`;
}

const mediaPath = getBlocklyMediaPath();

class VerticalScrollBlockDragger extends ScrollBlockDragger {
  scrollDirections_ = ['top', 'bottom'];
}

export const options = {
  //theme: FlockTheme,
  theme: createThemeConfig('light'),
  //theme: "flockTheme",
  //renderer: "zelos",
  renderer: 'custom_zelos_renderer',
  media: mediaPath,
  modalInputs: false,
  zoom: {
    controls: true,
    wheel: false,
    startScale: 0.7,
    maxScale: 3,
    minScale: 0.3,
    scaleSpeed: 1.2,
  },
  move: {
    scrollbars: {
      horizontal: true,
      vertical: true,
    },
    drag: true,
    //dragSurface: false,
    wheel: true,
  },
  toolbox: toolbox,
  oneBasedIndex: false,
  searchAllBlocks: false,
  plugins: {
    connectionPreviewer: BlockDynamicConnection.decoratePreviewer(),
    blockDragger: VerticalScrollBlockDragger,
    metricsManager: ScrollMetricsManager,
  },
  // Double click the blocks to collapse/expand
  // them (A feature from MIT App Inventor).
  useDoubleClick: false,
  // Bump neighbours after dragging to avoid overlapping.
  bumpNeighbours: false,

  // Keep the fields of multiple selected same-type blocks with the same value
  // See note below.
  multiFieldUpdate: true,

  // Auto focus the workspace when the mouse enters.
  workspaceAutoFocus: true,

  comments: true,
};

export function defineBlocks() {
  //BlockDynamicConnection.overrideOldBlockDefinitions();
  //Blockly.Blocks['dynamic_list_create'].minInputs = 1;

  //     Blockly.Blocks['lists_create_with'] = Blockly.Blocks['dynamic_list_create'];

  //     Blockly.Blocks['text_join'] = Blockly.Blocks['dynamic_text_join'];

  Blockly.Blocks['create_wall'] = {
    init: function () {
      const variableNamePrefix = 'wall';
      const variableName = nextVariableName(this, variableNamePrefix);
      this.jsonInit({
        type: 'create_wall',
        message0: 'new wall %1 type %2 color %3 \n start x %4 z %5 end x %6 z %7 y position %8',
        args0: [
          {
            type: 'field_variable',
            name: 'ID_VAR',
            variable: variableName,
          },
          {
            type: 'field_dropdown',
            name: 'WALL_TYPE',
            options: [
              ['solid', 'SOLID_WALL'],
              ['door', 'WALL_WITH_DOOR'],
              ['window', 'WALL_WITH_WINDOW'],
              ['floor/roof', 'FLOOR'],
            ],
          },
          {
            type: 'input_value',
            name: 'COLOR',
            check: 'Colour',
          },
          {
            type: 'input_value',
            name: 'START_X',
            check: 'Number',
          },
          {
            type: 'input_value',
            name: 'START_Z',
            check: 'Number',
          },
          {
            type: 'input_value',
            name: 'END_X',
            check: 'Number',
          },
          {
            type: 'input_value',
            name: 'END_Z',
            check: 'Number',
          },
          {
            type: 'input_value',
            name: 'Y_POSITION',
            check: 'Number',
          },
        ],
        inputsInline: true,
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Scene'],
        tooltip:
          'Create a wall with the selected type and color between specified start and end positions.\nKeyword: wall',
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      registerBlockHandler(this, (changeEvent) => {
        handleBlockCreateEvent(this, changeEvent, variableNamePrefix);
      });
    },
  };

  Blockly.Extensions.register('dynamic_mesh_dropdown', function () {
    const dropdown = new VariableNameDropdown(() => [
      [translate('everywhere_option'), '__everywhere__'],
    ]);

    // Attach the dropdown to the block
    this.getInput('MESH_INPUT').appendField(dropdown, 'MESH_NAME');
  });

  Blockly.Blocks['rotate_camera'] = {
    init: function () {
      this.jsonInit({
        type: 'rotate_camera',
        message0: translate('rotate_camera'),
        args0: [
          {
            type: 'input_value',
            name: 'DEGREES',
            check: 'Number',
          },
        ],
        inputsInline: true,
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Transform'],
        tooltip: getTooltip('rotate_camera'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
    },
  };

  Blockly.Blocks['up'] = {
    init: function () {
      this.jsonInit({
        type: 'up',
        message0: translate('up'),
        args0: [
          {
            type: 'field_variable',
            name: 'MODEL_VAR',
            variable: window.currentMesh,
          },
          {
            type: 'input_value',
            name: 'UP_FORCE',
            check: 'Number',
          },
        ],
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Transform'],
        tooltip: getTooltip('up'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
    },
  };

  Blockly.Blocks['random_seeded_int'] = {
    init: function () {
      this.jsonInit({
        type: 'random_seeded_int',
        message0: translate('random_seeded_int'),
        args0: [
          {
            type: 'input_value',
            name: 'FROM',
            check: 'Number',
            align: 'RIGHT',
          },
          {
            type: 'input_value',
            name: 'TO',
            check: 'Number',
            align: 'RIGHT',
          },
          {
            type: 'input_value',
            name: 'SEED',
            check: 'Number',
            align: 'RIGHT',
          },
        ],
        inputsInline: true,
        output: 'Number',
        colour: 230,
        tooltip: getTooltip('random_seeded_int'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('math_blocks');
    },
  };

  Blockly.Blocks['vector'] = {
    init: function () {
      this.jsonInit({
        type: 'vector',
        message0: translate('vector'),
        args0: [
          {
            type: 'input_value',
            name: 'X',
            check: 'Number',
          },
          {
            type: 'input_value',
            name: 'Y',
            check: 'Number',
          },
          {
            type: 'input_value',
            name: 'Z',
            check: 'Number',
          },
        ],
        inputsInline: true,
        output: 'Vector',
        colour: 230,
        tooltip: getTooltip('vector'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('math_blocks');
    },
  };

  Blockly.Blocks['lists_add_item'] = {
    init: function () {
      this.jsonInit({
        type: 'lists_add_item',
        message0: 'add %1 to %2',
        args0: [
          {
            type: 'input_value',
            name: 'TO',
          },
          {
            type: 'field_variable',
            name: 'LIST',
            variable: 'list1',
          },
        ],
        previousStatement: null,
        nextStatement: null,
        tooltip: 'Add an item to the end of a list.',
      });
      this.setStyle('list_blocks');
      this.setHelpUrl(getHelpUrlFor(this.type));
    },
  };

  Blockly.Blocks['lists_shuffle'] = {
    init: function () {
      this.jsonInit({
        type: 'lists_shuffle',
        message0: translate('lists_shuffle'),
        args0: [
          {
            type: 'input_value',
            name: 'LIST',
            check: 'Array',
          },
        ],
        output: 'Array',
        tooltip: getTooltip('lists_shuffle'),
      });
      this.setStyle('list_blocks');
      this.setHelpUrl(getHelpUrlFor(this.type));
    },
  };

  Blockly.Blocks['lists_delete_nth'] = {
    init: function () {
      this.jsonInit({
        type: 'lists_delete_nth',
        message0: 'delete %1 from %2',
        args0: [
          {
            type: 'input_value',
            name: 'INDEX',
            check: 'Number',
          },
          {
            type: 'field_variable',
            name: 'LIST',
            variable: 'list1',
          },
        ],
        previousStatement: null,
        nextStatement: null,
        tooltip: 'Delete item at index n from a list (0-based).',
      });
      this.setStyle('list_blocks');
      this.setHelpUrl(getHelpUrlFor(this.type));
    },
  };

  Blockly.Blocks['to_number'] = {
    init: function () {
      this.jsonInit({
        type: 'to_number',
        message0: translate('to_number'),
        args0: [
          {
            type: 'input_value',
            name: 'STRING',
          },
          {
            type: 'field_convert_type',
            name: 'TYPE',
          },
          {
            type: 'field_dropdown',
            name: 'AS',
            options: [
              [translate('table_cell_value_option'), 'VALUE'],
              [translate('table_cell_text_option'), 'TEXT'],
            ],
          },
          { type: 'field_dropdown', name: 'PLACES', options: placesChoices },
          { type: 'field_label', name: 'UNIT_LABEL', text: translate('table_add_column_unit') },
          { type: 'field_input', name: 'UNIT', text: '' },
        ],
        inputsInline: true,
        output: null,
        tooltip: getTooltip('to_number'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('variable_blocks');
      const showFormat = (type, as) => {
        const typed = type === 'FLOAT' || !CONVERT_TYPES.includes(type);
        const text = typed && as === 'TEXT';
        this.getField('AS').setVisible(typed);
        this.getField('PLACES').setVisible(text && ['FLOAT', 'NUMBER_PERCENT'].includes(type));
        this.getField('UNIT_LABEL').setVisible(text && type === 'FLOAT');
        this.getField('UNIT').setVisible(text && type === 'FLOAT');
        if (this.rendered) this.queueRender();
      };
      this.getField('TYPE').setValidator((type) => {
        showFormat(type, this.getFieldValue('AS'));
        return type;
      });
      this.getField('AS').setValidator((as) => {
        showFormat(this.getFieldValue('TYPE'), as);
        return as;
      });
      this.getField('UNIT').setValidator((unit) => unit.trim().slice(0, UNIT_LENGTH));
      showFormat(this.getFieldValue('TYPE'), this.getFieldValue('AS'));
    },
  };

  Blockly.Blocks['convert_using'] = {
    init: function () {
      this.pairCount_ = 0;
      this.appendValueInput('VALUE')
        .appendField(createPlusField(), 'PLUS')
        .appendField(translate('convert_using_convert'));
      this.appendEndRowInput('USING')
        .appendField(translate('convert_using_using'))
        .appendField(
          new Blockly.FieldDropdown([
            ['=', 'EQ'],
            ['\u2260', 'NEQ'],
            ['\u200F<', 'LT'],
            ['\u200F\u2264', 'LTE'],
            ['\u200F>', 'GT'],
            ['\u200F\u2265', 'GTE'],
          ]),
          'OP'
        );
      this.appendValueInput('OTHERWISE').appendField(translate('convert_using_otherwise'));
      this.setInputsInline(true);
      this.setOutput(true, null);
      this.setTooltip(getTooltip('convert_using'));
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('variable_blocks');
      this.updateShape_(2);
    },
    saveExtraState: function () {
      return { pairs: this.pairCount_ };
    },
    loadExtraState: function (state) {
      this.updateShape_(Math.max(1, Math.floor(Number(state?.pairs)) || 1));
    },
    updateShape_: function (count) {
      while (this.pairCount_ < count) this.addPair_();
      while (this.pairCount_ > count) this.removePair_();
      this.updateMinus_();
    },
    plus: function () {
      this.addPair_();
      const from = this.getInput(`FROM${this.pairCount_ - 1}`).connection;
      if (!from.targetBlock()) {
        const equality = ['EQ', 'NEQ'].includes(this.getFieldValue('OP'));
        const shadow = this.workspace.newBlock(equality ? 'text' : 'math_number');
        shadow.setShadow(true);
        shadow.initSvg?.();
        shadow.render?.();
        from.connect(shadow.outputConnection);
      }
      this.updateMinus_();
    },
    minus: function () {
      if (this.pairCount_ <= 1) return;
      this.removePair_();
      this.updateMinus_();
    },
    addPair_: function () {
      const i = this.pairCount_;
      this.appendValueInput(`FROM${i}`);
      this.appendValueInput(`TO${i}`).appendField('→');
      this.appendEndRowInput(`ROW${i}`);
      for (const part of ['FROM', 'TO', 'ROW']) this.moveInputBefore(`${part}${i}`, 'OTHERWISE');
      this.pairCount_++;
    },
    removePair_: function () {
      this.pairCount_--;
      for (const part of ['FROM', 'TO', 'ROW']) this.removeInput(`${part}${this.pairCount_}`);
    },
    updateMinus_: function () {
      const minus = this.getField('MINUS');
      const input = this.getInput('VALUE');
      if (!minus && this.pairCount_ > 1) input.insertFieldAt(1, createMinusField(), 'MINUS');
      else if (minus && this.pairCount_ <= 1) input.removeField('MINUS');
    },
  };

  Blockly.Blocks['math_round'] = {
    ...stockRound,
    init: function () {
      stockRound.init.call(this);
      this.appendDummyInput('PLACES_ROW')
        .appendField(translate('math_round_to'))
        .appendField(
          new Blockly.FieldDropdown(
            ROUND_PLACES.map((places) => [translate(`table_number_places_${places}`), places])
          ),
          'PLACES'
        );
      this.setInputsInline(true);
      this.setTooltip(getTooltip('math_round'));
    },
  };

  Blockly.Blocks['convert_range'] = {
    init: function () {
      this.jsonInit({
        type: 'convert_range',
        message0: translate('convert_range'),
        args0: ['VALUE', 'FROM_LOW', 'FROM_HIGH', 'TO_LOW', 'TO_HIGH'].map((name) => ({
          type: 'input_value',
          name,
          check: 'Number',
        })),
        inputsInline: true,
        output: 'Number',
        tooltip: getTooltip('convert_range'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('math_blocks');
    },
  };

  Blockly.Blocks['keyword'] = {
    init: function () {
      this.appendDummyInput().appendField(new FieldBlockSearch(''), 'KEYWORD');
      this.setTooltip(translate('block_search_tooltip'));
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setPreviousStatement(true);
      this.setNextStatement(true);
    },

    onBlockSearchSelect: function (definition) {
      if (this.isDisposed() || this.isReplaced || !definition?.type) {
        return;
      }
      this.isReplaced = true;

      const ownsGroup = !Blockly.Events.getGroup();
      if (ownsGroup) Blockly.Events.setGroup(true);

      try {
        const workspace = this.workspace;
        const pos = this.getRelativeToSurfaceXY();
        const newBlock = buildChosenBlock(workspace, definition, pos);

        const parentConnection = this.previousConnection?.targetConnection ?? null;
        const nextBlock = this.getNextBlock();
        parentConnection?.disconnect();

        // Hat blocks and value blocks have no previous connection, so they
        // cannot take this block's place in the stack — they are left floating
        // where the placeholder was, and the stack closes up below.
        if (newBlock.previousConnection) {
          parentConnection?.connect(newBlock.previousConnection);

          let tailBlock = newBlock;
          while (tailBlock.getNextBlock?.()) {
            tailBlock = tailBlock.getNextBlock();
          }
          if (nextBlock && tailBlock.nextConnection) {
            tailBlock.nextConnection.connect(nextBlock.previousConnection);
          }
        } else {
          newBlock.moveTo(pos);
        }

        // Whatever is still hanging below would be disposed along with this
        // block, so put it back on the stack, or leave it as its own stack.
        if (nextBlock && this.getNextBlock() === nextBlock) {
          this.nextConnection.disconnect();
          if (parentConnection && !parentConnection.isConnected()) {
            parentConnection.connect(nextBlock.previousConnection);
          }
        }

        window.currentBlock = newBlock;
        // The chosen block is usually a different size than the placeholder it
        // replaces, so fix up stack spacing immediately (as a paste would) and
        // mark the focus that follows as expected, the same way the picker's
        // own creation does — otherwise scrollBoundsIntoView jumps the
        // workspace and/or the debounced tidy pass yanks it 300ms later.
        workspace.markKeywordBlockCreated?.(newBlock);
        workspace.layoutTopLevelBlocks?.();

        this.dispose(true);
        setTimeout(() => focusNewlyChosenBlock(newBlock), 0);
      } finally {
        if (ownsGroup) Blockly.Events.setGroup(false);
      }
    },
  };

  // The rounded picker: same field, but it sits in a value socket and is
  // replaced by whatever rounded block is chosen.
  Blockly.Blocks['keyword_value'] = {
    init: function () {
      this.appendDummyInput().appendField(new FieldBlockSearch(''), 'KEYWORD');
      this.setTooltip(translate('block_search_tooltip'));
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setOutput(true);
    },

    getBlockSearchOptions: function () {
      return {
        valueOnly: true,
        outputCheck: this.outputConnection?.targetConnection?.getCheck() ?? null,
      };
    },

    onBlockSearchSelect: function (definition) {
      if (this.isDisposed() || this.isReplaced || !definition?.type) {
        return;
      }
      this.isReplaced = true;

      const ownsGroup = !Blockly.Events.getGroup();
      if (ownsGroup) Blockly.Events.setGroup(true);

      try {
        const workspace = this.workspace;
        const pos = this.getRelativeToSurfaceXY();
        const newBlock = buildChosenBlock(workspace, definition, pos);

        // A chosen block that cannot fill the socket — a statement, or a value
        // of the wrong type — is left floating where the placeholder was, and
        // the socket falls back to whatever it held before.
        const socket = this.outputConnection?.targetConnection ?? null;
        this.outputConnection?.disconnect();
        if (
          socket &&
          newBlock.outputConnection &&
          workspace.connectionChecker.canConnect(socket, newBlock.outputConnection, false)
        ) {
          socket.connect(newBlock.outputConnection);
        } else {
          newBlock.moveTo(pos);
        }

        window.currentBlock = newBlock;
        // See the statement picker's onBlockSearchSelect above: fix up stack
        // spacing immediately and mark this focus as expected, so it doesn't
        // trigger (or get corrected by) a workspace jump.
        workspace.markKeywordBlockCreated?.(newBlock);
        workspace.layoutTopLevelBlocks?.();

        this.dispose(false);
        setTimeout(() => focusNewlyChosenBlock(newBlock), 0);
      } finally {
        if (ownsGroup) Blockly.Events.setGroup(false);
      }
    },
  };

  // A bare focusNode() only updates the focus manager's bookkeeping; without
  // also moving real DOM focus onto the block's own element, the disposed
  // placeholder's input (which just lost focus to document.body) sometimes
  // leaves the block registered as focused but not actually focused — it
  // renders with the dimmed "passive" outline, or with no focus at all if the
  // block's focusable element wasn't focusable yet on the first attempt.
  function focusNewlyChosenBlock(block) {
    if (block.isDisposed()) return;

    const previouslySelected = Blockly.common?.getSelected?.();
    if (previouslySelected && previouslySelected !== block) {
      previouslySelected.unselect?.();
    }
    Blockly.common?.setSelected?.(block);
    Blockly.getFocusManager()?.focusNode?.(block);
    block.select?.();

    const focusableElement = block.getFocusableElement?.() || block.getSvgRoot?.();
    focusableElement?.focus?.({ preventScroll: true });

    // The block's SVG can still be mid-render right after connecting (Blockly
    // batches some layout to the next frame), so the element above may not
    // yet be focusable. Confirm on the next frame and retry once if it didn't
    // stick, rather than leaving the editor with no keyboard focus at all.
    requestAnimationFrame(() => {
      if (block.isDisposed()) return;
      if (document.activeElement === focusableElement) return;
      Blockly.getFocusManager()?.focusNode?.(block);
      (block.getFocusableElement?.() || block.getSvgRoot?.())?.focus?.({ preventScroll: true });
    });
  }

  // pos, if given, is applied before the first render() — a block created at
  // Blockly's default new-block position often overlaps existing content, and
  // render() reacts to that by auto-bumping the overlapping neighbour out of
  // the way. That bump runs inside Blockly's own render pipeline under a
  // *fresh* event group it opens unconditionally (the same "doesn't check for
  // one already open" behavior main/blockhandling.js's layoutTopLevelBlocks
  // had), which splits the caller's group in two.
  //
  // Rendering at pos (the placeholder's own position) still overlaps the
  // placeholder itself, which is still connected and on-screen at that point
  // — so it still bumps. The block usually doesn't need to render at pos at
  // all: whichever caller connects it into a socket gets snapped into place
  // by that connect() regardless of where it started, so parking it well
  // clear of everything for the first render sidesteps the bump entirely.
  // Only the "no matching connection, left floating" fallback actually needs
  // pos, and does its own moveTo after this returns.
  function buildChosenBlock(workspace, definition, pos) {
    const variablesBefore = new Set(
      workspace
        .getVariableMap()
        .getAllVariables()
        .map((variable) => variable.getId())
    );
    const newBlock = workspace.newBlock(definition.type);
    newBlock.initSvg();
    if (pos) newBlock.moveTo({ x: pos.x, y: pos.y + 10000 });
    newBlock.render();
    applyBlockDefinition(newBlock, definition);
    discardUnusedNewVariables(workspace, variablesBefore);
    return newBlock;
  }

  // Creating a block instantiates whatever variable its variable field defaults
  // to; when the definition then points the field at another one, that default
  // is left behind unused.
  function discardUnusedNewVariables(workspace, existingIds) {
    const variableMap = workspace.getVariableMap();
    const stranded = variableMap
      .getAllVariables()
      .filter((variable) => !existingIds.has(variable.getId()));
    if (!stranded.length) return;

    const used = new Set(
      Blockly.Variables.allUsedVarModels(workspace).map((variable) => variable.getId())
    );
    for (const variable of stranded) {
      if (!used.has(variable.getId())) variableMap.deleteVariable(variable);
    }
  }

  function applyBlockDefinition(block, definition) {
    if (!block || !definition) {
      return;
    }

    if (definition.extraState && block.loadExtraState) {
      block.loadExtraState(definition.extraState);
    }

    if (typeof definition.inline === 'boolean' && typeof block.setInputsInline === 'function') {
      block.setInputsInline(definition.inline);
    }

    if (definition.fields) {
      for (const fieldName in definition.fields) {
        const fieldValue = definition.fields[fieldName];
        const field = block.getField?.(fieldName);

        if (
          typeof fieldValue === 'string' ||
          typeof fieldValue === 'number' ||
          typeof fieldValue === 'boolean'
        ) {
          block.setFieldValue(fieldValue, fieldName);
          continue;
        }

        if (!fieldValue || typeof fieldValue !== 'object') {
          continue;
        }

        if (
          typeof block.setVariableFieldValue === 'function' &&
          typeof fieldValue.name === 'string'
        ) {
          block.setVariableFieldValue(fieldValue.name, fieldName);
          continue;
        }

        if (typeof field?.loadState === 'function') {
          field.loadState(fieldValue);
          continue;
        }

        if (fieldValue.id && typeof block.setFieldValue === 'function') {
          block.setFieldValue(fieldValue.id, fieldName);
          continue;
        }

        if (fieldValue.name && typeof block.setFieldValue === 'function') {
          block.setFieldValue(fieldValue.name, fieldName);
        }
      }
    }

    if (definition.inputs) {
      applyToolboxSettings(block, definition.inputs);
    }

    if (definition.next?.block && block.nextConnection) {
      const nextDefinition = definition.next.block;
      const nextBlock = block.workspace.newBlock(nextDefinition.type);
      nextBlock.initSvg();
      nextBlock.render();
      applyBlockDefinition(nextBlock, nextDefinition);

      if (nextBlock.previousConnection) {
        block.nextConnection.connect(nextBlock.previousConnection);
      } else {
        nextBlock.dispose();
      }
    }

    block.render?.();
  }

  function connectToolboxBlock(targetBlock, inputName, definition, asShadow) {
    if (!definition?.type) {
      return;
    }

    const input = targetBlock.getInput(inputName);
    const connection = input?.connection;
    if (!connection) {
      return;
    }

    const childBlock = targetBlock.workspace.newBlock(definition.type);
    if (asShadow) {
      childBlock.setShadow(true);
    }

    childBlock.initSvg();
    childBlock.render();
    applyBlockDefinition(childBlock, definition);

    const childConnection = childBlock.outputConnection || childBlock.previousConnection;
    if (!childConnection) {
      childBlock.dispose();
      return;
    }

    connection.connect(childConnection);
  }

  // Function to apply settings from the toolbox definition to the new block
  function applyToolboxSettings(newBlock, inputs) {
    for (const inputName in inputs) {
      const input = inputs[inputName];
      if (input.block) {
        connectToolboxBlock(newBlock, inputName, input.block, false);
      } else if (input.shadow) {
        connectToolboxBlock(newBlock, inputName, input.shadow, true);
      }
    }
  }
}

const DO_MUTATOR_ICON = (glyph) =>
  'data:image/svg+xml;base64,' +
  btoa(
    '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30">' +
      '<rect x="3" y="3" width="24" height="24" rx="6" fill="none" stroke="white" stroke-width="2"/>' +
      glyph +
      '</svg>'
  );
// Plus while the DO part is absent, minus once it is present, both boxed so the
// bare minus stays legible against the block.
export const DO_MUTATOR_PLUS = DO_MUTATOR_ICON(
  '<path fill="white" d="M13.5 8h3v5.5H22v3h-5.5V22h-3v-5.5H8v-3h5.5z"/>'
);
export const DO_MUTATOR_MINUS = DO_MUTATOR_ICON('<path fill="white" d="M8 13.5h14v3H8z"/>');

const DISCLOSURE_ICON = (path, solid) =>
  'data:image/svg+xml;base64,' +
  btoa(
    '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30">' +
      `<path d="${path}" fill="${solid ? 'white' : 'none'}" stroke="white" stroke-width="1.8" stroke-linejoin="round"/>` +
      '</svg>'
  );
export const CLOSED_ARROW = 'M8 4L15 4L23.5 15L15 26L8 26L16.5 15Z';
export const OPEN_ARROW = 'M26 8L26 15L15 23.5L4 15L4 8L15 16.5Z';
export const DISCLOSURE_CLOSED = DISCLOSURE_ICON(CLOSED_ARROW, false);
export const DISCLOSURE_CLOSED_CODE = DISCLOSURE_ICON(CLOSED_ARROW, true);
export const DISCLOSURE_OPEN = DISCLOSURE_ICON(OPEN_ARROW, false);
export const DISCLOSURE_OPEN_CODE = DISCLOSURE_ICON(OPEN_ARROW, true);
const OPEN_INLINE_ARROW = 'M22 4L15 4L6.5 15L15 26L22 26L13.5 15Z';
export const DISCLOSURE_OPEN_INLINE = DISCLOSURE_ICON(OPEN_INLINE_ARROW, false);
export const DISCLOSURE_OPEN_INLINE_CODE = DISCLOSURE_ICON(OPEN_INLINE_ARROW, true);

export function setDisclosureIcon(field, open, hasCode, label, { inline = false } = {}) {
  if (!field) return;
  const openIcons = inline
    ? [DISCLOSURE_OPEN_INLINE, DISCLOSURE_OPEN_INLINE_CODE]
    : [DISCLOSURE_OPEN, DISCLOSURE_OPEN_CODE];
  const icons = open ? openIcons : [DISCLOSURE_CLOSED, DISCLOSURE_CLOSED_CODE];
  const icon = icons[hasCode ? 1 : 0];
  const alt = `${open ? 'hide' : 'show'} ${label}${!open && hasCode ? ' (has hidden code)' : ''}`;
  const altChanged = field.altText !== alt;
  field.setAlt(alt);
  if (field.getValue() !== icon) field.setValue(icon);
  else if (altChanged) field.recomputeAriaContext();
}

const disclosureSyncQueued = new WeakSet();
export function queueDisclosureSync(event) {
  if (event.isUiEvent) return;
  const workspace = Blockly.Workspace.getById(event.workspaceId);
  if (!workspace || disclosureSyncQueued.has(workspace)) return;
  disclosureSyncQueued.add(workspace);
  requestAnimationFrame(() => {
    disclosureSyncQueued.delete(workspace);
    Blockly.Events.disable();
    try {
      for (const block of workspace.getAllBlocks(false)) block.syncDisclosureIcons_?.();
    } finally {
      Blockly.Events.enable();
    }
  });
}

export function fireLayoutMove(block) {
  const event = new Blockly.Events.BlockMove(block);
  event.recordUndo = false;
  Blockly.Events.fire(event);
}

export function addDoMutatorWithToggleBehavior(block) {
  // Closing a section hides it rather than removing it, so its blocks are kept
  // and still run. The "then" toggle button only exists while DO is open; keep
  // it in sync and refresh both icons (+ while closed, - while open). The
  // "then" label rides on the button's row - only while "then" is open - so a
  // translated word never widens the statement rows below it.
  // A block with an options row (hasOptionsRow_) opens that row from the main
  // button instead; DO then has its own DO_BUTTON on that row and only shows
  // while the row is open.
  const isOpen = (name) => Boolean(block.getInput(name)?.isVisible());
  const optionsOpen = () => !block.hasOptionsRow_ || block.optionsOpen_;
  block.doHidden_ = false;
  block.optionsOpen_ = false;

  const syncMutatorButtons = function () {
    block.getInput('DO')?.setVisible(optionsOpen() && !block.doHidden_);
    const hasDo = isOpen('DO');
    block.getInput('THEN')?.setVisible(hasDo && !block.thenHidden_);
    const hasThen = isOpen('THEN');

    if (block.getInput('DO') && !block.getInput('THEN_BUTTON')) {
      const thenButton = new Blockly.FieldImage(DISCLOSURE_CLOSED, 30, 30, 'show then', () =>
        block.toggleThenBlock()
      );
      block.appendDummyInput('THEN_BUTTON').appendField(thenButton, 'THEN_TOGGLE_BUTTON');
      if (block.getInput('THEN')) {
        block.moveInputBefore('THEN_BUTTON', 'THEN');
      }
    }
    block.getInput('THEN_BUTTON')?.setVisible(hasDo);

    const thenButtonInput = block.getInput('THEN_BUTTON');
    if (thenButtonInput) {
      const hasLabel = Boolean(block.getField('THEN_LABEL'));
      if (hasThen && !hasLabel) {
        thenButtonInput.insertFieldAt(0, translate('then_label'), 'THEN_LABEL');
      } else if (!hasThen && hasLabel) {
        thenButtonInput.removeField('THEN_LABEL');
      }
    }

    block.syncOptionsRow_?.();
    block.syncDisclosureIcons_();
  };
  block.syncSections_ = syncMutatorButtons;

  block.syncDisclosureIcons_ = function () {
    const hasDo = isOpen('DO');
    const thenCode = Boolean(this.getInputTargetBlock('THEN'));
    const doCode = Boolean(this.getInputTargetBlock('DO')) || thenCode;
    const mainOpen = this.hasOptionsRow_ ? this.optionsOpen_ : hasDo;
    const mainCode = doCode || Boolean(this.hasOptionsRow_ && this.optionsHaveCode_?.());
    const mainLabel = this.hasOptionsRow_ ? 'options' : 'first';
    setDisclosureIcon(this.getField('TOGGLE_BUTTON'), mainOpen, mainCode, mainLabel);
    setDisclosureIcon(this.getField('DO_BUTTON'), hasDo, doCode, 'first');
    setDisclosureIcon(this.getField('THEN_TOGGLE_BUTTON'), isOpen('THEN'), thenCode, 'then');
  };

  const mutationText = function () {
    const dom = block.mutationToDom && block.mutationToDom();
    return dom ? Blockly.Xml.domToText(dom) : '';
  };

  // Re-render, reflow, and fire a mutation change so code regeneration runs.
  // The BlockMove matches the other toggle mutators (see blocks/events.js) and
  // re-triggers layoutTopLevelBlocks so a taller block reflows the stack below.
  const finishMutation = function (oldState) {
    syncMutatorButtons();
    if (block.rendered) {
      block.render();
      block.bumpNeighbours?.();
    }
    const newState = mutationText();
    if (oldState !== newState) {
      Blockly.Events.fire(new Blockly.Events.BlockChange(block, 'mutation', '', oldState, newState));
      fireLayoutMove(block);
    }
  };

  const showSection = function (name, show) {
    const input = block.getInput(name);
    if (input) input.setVisible(show);
    else if (show) block.appendStatementInput(name).setCheck(null).appendField('');
  };

  block.isDoOpen = function () {
    return isOpen('DO');
  };

  // Toggle the "do" (constructor) section. Closing it also hides "then";
  // opening it also opens the options row.
  block.toggleDoBlock = function () {
    const oldState = mutationText();
    const show = !isOpen('DO');
    showSection('DO', show);
    this.doHidden_ = !show;
    if (show) this.optionsOpen_ = true;
    finishMutation(oldState);
  };

  // Show or hide the options row, and with it DO and "then".
  block.setOptionsOpen = function (open) {
    if (!this.hasOptionsRow_ || this.optionsOpen_ === open) return false;
    const oldState = mutationText();
    this.optionsOpen_ = open;
    finishMutation(oldState);
    return true;
  };

  block.removeDoSection = function () {
    if (!this.getInput('DO')) return;
    const oldState = mutationText();
    for (const name of ['THEN', 'THEN_BUTTON', 'DO']) this.removeInput(name, true);
    this.doHidden_ = false;
    this.thenHidden_ = true;
    finishMutation(oldState);
  };

  block.toggleMainSection = function () {
    if (this.hasOptionsRow_) this.setOptionsOpen(!this.optionsOpen_);
    else this.toggleDoBlock();
  };

  // Toggle the "then" section, which runs once the constructor has completed.
  block.toggleThenBlock = function () {
    if (!isOpen('DO')) return;
    const oldState = mutationText();
    this.thenHidden_ = isOpen('THEN');
    if (!this.thenHidden_) showSection('THEN', true);
    finishMutation(oldState);
  };

  // Add the toggle button to the block
  const toggleButton = new Blockly.FieldImage(
    DISCLOSURE_CLOSED,
    30,
    30,
    'show first', // Width, Height, Alt text
    () => block.toggleMainSection()
  );

  // Add the button to the block
  block
    .appendDummyInput()
    .setAlign(Blockly.inputs.Align.RIGHT)
    .appendField(toggleButton, 'TOGGLE_BUTTON');
  block.syncDisclosureIcons_();

  // Save the mutation state
  block.mutationToDom = function () {
    const container = document.createElement('mutation');
    const hasDo = Boolean(this.getInput('DO'));
    container.setAttribute('has_do', hasDo ? 'true' : 'false');
    container.setAttribute('has_then', hasDo && this.getInput('THEN') ? 'true' : 'false');
    if (hasDo && this.doHidden_) container.setAttribute('do_hidden', 'true');
    if (hasDo && this.getInput('THEN') && this.thenHidden_) {
      container.setAttribute('then_hidden', 'true');
    }
    if (this.hasOptionsRow_) container.setAttribute('options', String(this.optionsOpen_));
    return container;
  };

  // Restore the mutation state. Saves from before the options row have no
  // "options" attribute; their row was open exactly when DO was.
  block.domToMutation = function (xmlElement) {
    const hasDo = xmlElement.getAttribute('has_do') === 'true';
    const hasThen = xmlElement.getAttribute('has_then') === 'true';
    if (hasDo && !this.getInput('DO')) {
      this.appendStatementInput('DO').setCheck(null).appendField('');
    }
    if (hasDo && hasThen && !this.getInput('THEN')) {
      this.appendStatementInput('THEN').setCheck(null).appendField('');
    }
    this.doHidden_ = !hasDo || xmlElement.getAttribute('do_hidden') === 'true';
    const options = xmlElement.getAttribute('options');
    this.optionsOpen_ = options === null ? !this.doHidden_ : options === 'true';
    this.thenHidden_ = !hasThen || xmlElement.getAttribute('then_hidden') === 'true';
    syncMutatorButtons();
    if (this.rendered) this.queueRender();
  };
}

let snippetFlyoutOpen = false;

// Blocks dragged out of a Snippets category keep their variable names, so
// several snippets can share one variable such as 'player'.
export function setSnippetFlyoutOpen(open) {
  snippetFlyoutOpen = open;
}

export function handleBlockCreateEvent(
  blockInstance,
  changeEvent,
  variableNamePrefix,
  fieldName = 'ID_VAR'
) {
  if (isProjectLoading() || snippetFlyoutOpen) return;

  ensureFreshVarOnDuplicate(blockInstance, changeEvent, variableNamePrefix, { fieldName });

  if (
    changeEvent.type === Blockly.Events.BLOCK_CREATE &&
    changeEvent.recordUndo &&
    !blockInstance.isInFlyout &&
    changeEvent.ids?.includes(blockInstance.id)
  ) {
    rememberObjectBlock(blockInstance);
  }
}

for (const type of ['procedures_defreturn', 'procedures_defnoreturn']) {
  const originalInit = Blockly.Blocks[type].init;
  Blockly.Blocks[type].init = function () {
    originalInit.call(this);
    setupProcedureParams(this);
    addProcedureInlineOnDrag(this);
  };
}

// Define unique IDs for each option
Blockly.FieldVariable.ADD_VARIABLE_ID = 'ADD_VARIABLE_ID';
Blockly.FieldVariable.RENAME_VARIABLE_ID = 'RENAME_VARIABLE_ID';
Blockly.FieldVariable.DELETE_VARIABLE_ID = 'DELETE_VARIABLE_ID';

// Extend `getOptions` to include "New variable..." at the top of the dropdown
const originalGetOptions = Blockly.FieldVariable.prototype.getOptions;
Blockly.FieldVariable.prototype.getOptions = function (...args) {
  // Retrieve the default options
  let options = originalGetOptions.apply(this, args);

  const hidden = outOfScopeLocalIds(this.getSourceBlock());
  if (hidden.size) options = options.filter(([, id]) => !hidden.has(id));

  // Add the "New variable..." option at the beginning
  options.unshift([translate('new_variable_decision'), Blockly.FieldVariable.ADD_VARIABLE_ID]);

  return options;
};

const originalLoadState = Blockly.FieldVariable.prototype.loadState;
Blockly.FieldVariable.prototype.loadState = function (state) {
  const nameOnly = state && typeof state === 'object' && !state.id && !state.type && state.name;
  const variableMap =
    nameOnly && !this.variableTypes && this.getSourceBlock()?.workspace.getVariableMap();
  if (variableMap && !variableMap.getVariable(state.name, '')) {
    const key = state.name.toLowerCase();
    const typed = variableMap.getAllVariables().find((v) => v.getName().toLowerCase() === key);
    if (typed) state = { ...state, id: typed.getId() };
  }
  originalLoadState.call(this, state);
};

// Save a reference to the original `onItemSelected_` method
const originalOnItemSelected = Blockly.FieldVariable.prototype.onItemSelected_;
Blockly.FieldVariable.prototype.onItemSelected_ = function (menu, menuItem) {
  const id = menuItem.getValue();

  if (id === Blockly.FieldVariable.ADD_VARIABLE_ID) {
    // Open the variable creation dialog, receiving the new variable name
    Blockly.Variables.createVariableButtonHandler(
      this.sourceBlock_.workspace,
      (newVariableName) => {
        if (newVariableName) {
          // Find the variable by its name to get the full variable object
          const newVariable = this.sourceBlock_.workspace
            .getVariableMap()
            .getVariable(newVariableName);

          if (newVariable) {
            // Set the new variable as selected
            this.doValueUpdate_(newVariable.getId());
            this.forceRerender(); // Refresh the UI to show the new selection
          }
        }
      }
    );
  } else {
    // Use the stored reference to avoid recursion
    originalOnItemSelected.call(this, menu, menuItem);
  }
};

(function () {
  const dynamicIf = Blockly.Blocks['dynamic_if'];
  if (!dynamicIf) return;

  const originalFinalize = dynamicIf.finalizeConnections;
  const originalMutationToDom = dynamicIf.mutationToDom;

  dynamicIf.mutationToDom = function () {
    if (this._skipFinalizeInMutationToDom) {
      if (!this.elseifCount && !this.elseCount) return null;
      const container = Blockly.utils.xml.createElement('mutation');
      if (this.elseifCount) {
        container.setAttribute('elseif', `${this.elseifCount}`);
      }
      if (this.elseCount) {
        container.setAttribute('else', '1');
      }
      return container;
    }
    return originalMutationToDom.call(this);
  };

  dynamicIf.finalizeConnections = function () {
    // Capture the old state without causing recursion.
    this._skipFinalizeInMutationToDom = true;
    const oldStateDOM = this.mutationToDom();
    const oldState = oldStateDOM ? Blockly.Xml.domToText(oldStateDOM) : null;
    this._skipFinalizeInMutationToDom = false;

    // Disable events during the rebuild so extra events aren’t recorded.
    Blockly.Events.disable();
    try {
      originalFinalize.call(this);
    } finally {
      Blockly.Events.enable();
    }

    // Capture the new state.
    this._skipFinalizeInMutationToDom = true;
    const newStateDOM = this.mutationToDom();
    const newState = newStateDOM ? Blockly.Xml.domToText(newStateDOM) : null;
    this._skipFinalizeInMutationToDom = false;

    // Fire one synthetic mutation event to represent the entire rebuild.
    let mutationEvent;
    if (typeof Blockly.Events.Mutation === 'function') {
      mutationEvent = new Blockly.Events.Mutation(this, oldState, newState);
    } else {
      mutationEvent = new Blockly.Events.BlockChange(this, 'mutation', '', oldState, newState);
    }
    Blockly.Events.fire(mutationEvent);
  };
})();

// Message overrides are now handled by the translation system in main/translation.js
