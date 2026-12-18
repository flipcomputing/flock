import * as Blockly from 'blockly';
import { categoryColours } from '../toolbox.js';
import {
  handleBlockChange,
  handleBlockCreateEvent,
  handleMeshLifecycleChange,
  handleFieldOrChildChange,
  addDoMutatorWithToggleBehavior,
  getHelpUrlFor,
  registerBlockHandler,
  isValueInputDescendantOf,
} from './blocks.js';
import { flock } from '../flock.js';
import { isProjectLoading } from '../main/projectLoading.js';
import { nextVariableName } from './variableNames.js';
import { isInsideProcedureDefinition } from './variableScope.js';
import { mapNames } from '../config.js';
import {
  handleCollectionRotationChange,
  updateOrCreateMeshFromBlock,
  watchCloneSources,
} from '../ui/blockmesh.js';
import { addInitialTransformRows, defineSameNumberBlock } from './initialTransformRows.js';
import { translate, getTooltip, getOption } from '../main/translation.js';
import { grabVariableOnDrag } from './procedureParams.js';
import { clearAxisLinksForVolume, fillCopyColumnsOnTableChange } from './tables.js';
import { NO_LINK, TABLE_COPIES_TYPE } from '../api/copies.js';

function initSceneJsonBlock(block, { type, args0, inputsInline = true }) {
  block.jsonInit({
    type,
    message0: translate(type),
    args0,
    previousStatement: null,
    nextStatement: null,
    inputsInline,
    colour: categoryColours['Scene'],
    tooltip: getTooltip(type),
  });

  block.setHelpUrl(getHelpUrlFor(block.type));
  block.setStyle('scene_blocks');
}

function buildMapNameDropdownArgs() {
  return [
    {
      type: 'field_dropdown',
      name: 'MAP_NAME',
      options: [[getOption('FLAT'), 'NONE']].concat(mapNames()),
    },
  ];
}

function buildInputValueArg({ name, check, colour }) {
  const arg = { type: 'input_value', name };
  if (check) arg.check = check;
  if (colour) arg.colour = colour;
  return arg;
}

function makeInSubtree(ws) {
  return (rootBlock, id) => {
    if (!id || !rootBlock) return false;
    const b = ws.getBlockById(id);
    if (!b) return false;
    if (b === rootBlock) return true;
    return rootBlock.getDescendants(false).some((x) => x.id === b.id);
  };
}

export function makeTouchesInputSubtree(block, ws, inputName) {
  const inSubtree = makeInSubtree(ws);
  return (id) => {
    if (!id) return false;
    if (id === block.id) return true;
    const child = block.getInputTargetBlock(inputName);
    if (!child) return false;
    return inSubtree(child, id);
  };
}

export function changeEventHitsTouches(changeEvent, touches) {
  return (
    touches(changeEvent.blockId) ||
    (Array.isArray(changeEvent.ids) && changeEvent.ids.some(touches)) ||
    touches(changeEvent.newParentId) ||
    touches(changeEvent.oldParentId)
  );
}

export function wasBlockDeleted(changeEvent, blockId) {
  return (
    changeEvent.type === Blockly.Events.BLOCK_DELETE &&
    Array.isArray(changeEvent.ids) &&
    changeEvent.ids.includes(blockId)
  );
}

const SETTING_EVENT_TYPES = [
  Blockly.Events.BLOCK_CREATE,
  Blockly.Events.BLOCK_CHANGE,
  Blockly.Events.BLOCK_MOVE,
  Blockly.Events.BLOCK_DELETE,
];

function isSettingLive(block) {
  if (!block.isEnabled()) return false;
  if (block.previousConnection && !block.previousConnection.isConnected()) return false;
  return block.getRootBlock().isEnabled() && !isInsideProcedureDefinition(block);
}

function editsSetting(block, changeEvent) {
  const ws = block.workspace;
  if (changeEvent.type === Blockly.Events.BLOCK_CREATE) return !!changeEvent.ids?.includes(block.id);
  const changesLiveness =
    changeEvent.type === Blockly.Events.BLOCK_MOVE ||
    (changeEvent.type === Blockly.Events.BLOCK_CHANGE && changeEvent.element === 'disabled');
  if (changesLiveness) {
    for (let b = block; b; b = b.getParent()) if (b.id === changeEvent.blockId) return true;
  }
  return [changeEvent.blockId, changeEvent.newParentId, changeEvent.oldParentId].some((id) =>
    isValueInputDescendantOf(block, id && ws.getBlockById(id))
  );
}

function applyLiveSettingOrReset(ws, type, apply, reset) {
  const live = ws
    .getBlocksByType(type, false)
    .find((b) => !b.disposed && isSettingLive(b));
  if (live) apply(live);
  else reset();
}

export function attachSceneSettingLiveUpdate(block, { apply, reset }) {
  const ws = block.workspace;
  registerBlockHandler(block, (changeEvent) => {
    if (!SETTING_EVENT_TYPES.includes(changeEvent.type) || !flock.scene) return;
    if (isProjectLoading() && !changeEvent.recordUndo) return;

    if (wasBlockDeleted(changeEvent, block.id)) {
      applyLiveSettingOrReset(ws, block.type, apply, reset);
      return;
    }
    if (block.disposed || !editsSetting(block, changeEvent)) return;

    if (isSettingLive(block)) apply(block);
    else applyLiveSettingOrReset(ws, block.type, apply, reset);
  });
}

function attachMeshSyncOnChange(block, config) {
  const ws = block.workspace;

  const eventTypes = config.listenToMove
    ? [
        Blockly.Events.BLOCK_CREATE,
        Blockly.Events.BLOCK_CHANGE,
        Blockly.Events.BLOCK_MOVE,
        Blockly.Events.BLOCK_DELETE,
      ]
    : [
        Blockly.Events.BLOCK_CREATE,
        Blockly.Events.BLOCK_CHANGE,
        Blockly.Events.BLOCK_DELETE,
      ];

  const touches = makeTouchesInputSubtree(block, ws, config.subtreeInputName);

  registerBlockHandler(block, (changeEvent) => {
    if (block.disposed || !eventTypes.includes(changeEvent.type)) return;

    const relevant =
      (config.includeSelfDelete && wasBlockDeleted(changeEvent, block.id)) ||
      changeEventHitsTouches(changeEvent, touches);

    if (!relevant) return;

    if (handleMeshLifecycleChange(block, changeEvent)) return;
    if (handleFieldOrChildChange(block, changeEvent)) return;

    updateOrCreateMeshFromBlock(block, changeEvent);
  });
}

function initSceneColourLikeBlock(block, cfg) {
  const inputName = cfg.inputName || 'COLOR';

  const args0 = [];
  if (cfg.hasDropdown) args0.push(...buildMapNameDropdownArgs());
  args0.push(
    buildInputValueArg({
      name: inputName,
      colour: cfg.inputColor,
      check: cfg.check || ['Colour', 'Array', 'Material'],
    })
  );

  initSceneJsonBlock(block, { type: cfg.type, args0 });
  attachMeshSyncOnChange(block, {
    listenToMove: !!cfg.listenToMove,
    subtreeInputName: inputName,
    includeSelfDelete: false,
  });

  if (cfg.inputColor) {
    const input = block.getInput(inputName);
    if (input?.connection) {
      const shadowDom = Blockly.utils.xml.textToDom(
        `<shadow type="colour"><field name="COLOR">${cfg.inputColor}</field></shadow>`
      );
      input.connection.setShadowDom(shadowDom);
      input.connection.respawnShadow_();
    }
  }
}

// ---------------------------------------------------------------------------
// Shadow-container machinery
//
// A "shadow container" input keeps a shadow block (e.g. a `material` or a
// `text_join`) as its default. To let users drag blocks *into* that container
// it is promoted to a real block on the canvas (a shadow cannot hold non-shadow
// children); to leave a placeholder behind when the container is dragged out it
// is respawned. State is cached so edits survive the respawn. These generic
// helpers are parameterised by `opts`:
//   { inputName, containerType, cacheKey, makeDefault(ws) -> Block }
// ---------------------------------------------------------------------------

export function cacheContainerState(block, opts) {
  const c = block.getInputTargetBlock(opts.inputName);
  if (!c || c.type !== opts.containerType) return;
  if (c.isShadow?.()) return;

  block[opts.cacheKey] = Blockly.serialization.blocks.save(c);
}

function refillContainerFromCache(block, opts) {
  const ws = block.workspace;
  if (!ws || ws.isFlyout) return false;

  const conn = block.getInput(opts.inputName)?.connection;
  if (!conn || conn.isConnected()) return false;

  const state = block[opts.cacheKey];
  if (!state) return false;

  const clone = Blockly.serialization.blocks.append(state, ws);
  if (!clone?.outputConnection) return false;

  clone.outputConnection.connect(conn);
  return true;
}

export function replaceShadowContainerWithCache(block, opts) {
  const ws = block.workspace;
  if (!ws || ws.isFlyout) return false;

  const state = block[opts.cacheKey];
  if (!state) return false;

  const c = block.getInputTargetBlock(opts.inputName);
  if (!c || c.type !== opts.containerType) return false;
  if (!c.isShadow?.()) return false;

  const conn = block.getInput(opts.inputName)?.connection;
  if (!conn) return false;

  c.dispose(false);

  const clone = Blockly.serialization.blocks.append(state, ws);
  if (!clone?.outputConnection) return false;

  clone.outputConnection.connect(conn);
  return true;
}

export function promoteContainerFromShadow(block, opts) {
  const ws = block.workspace;
  if (!ws || ws.isFlyout) return;

  const c = block.getInputTargetBlock(opts.inputName);
  if (!c || c.type !== opts.containerType) return;

  if (!c.isShadow?.()) return;

  // setShadow(false) alone doesn't re-initialise the field DOM, so the
  // blocklyDropdownRect is never created and keyboard-focus styling is lost.
  // Instead, dispose the shadow and recreate as a real block so the field
  // initialises with isShadow()===false and gets its border rect.
  const state = Blockly.serialization.blocks.save(c);
  if (!state) {
    c.setShadow(false);
    return;
  }
  delete state.shadow;

  const conn = block.getInput(opts.inputName)?.connection;
  if (!conn) return;

  c.dispose(false);

  const clone = Blockly.serialization.blocks.append(state, ws);
  if (!clone?.outputConnection) return;

  clone.outputConnection.connect(conn);
}

export function respawnContainer(block, opts) {
  const ws = block.workspace;
  if (!ws || ws.isFlyout) return;

  const conn = block.getInput(opts.inputName)?.connection;
  if (!conn || conn.isConnected()) return;

  if (refillContainerFromCache(block, opts)) return;

  const fresh = opts.makeDefault(ws);
  if (typeof fresh.initSvg === 'function') fresh.initSvg();
  if (typeof fresh.render === 'function') fresh.render();

  if (fresh?.outputConnection) {
    fresh.outputConnection.connect(conn);
  }
}

// Wires the full shadow-container lifecycle to a block's onChange handler.
export function attachShadowContainerOnChange(block, opts) {
  const ws = block.workspace;
  const touches = makeTouchesInputSubtree(block, ws, opts.inputName);

  registerBlockHandler(block, (changeEvent) => {
    const eventTypes = [
      Blockly.Events.BLOCK_CREATE,
      Blockly.Events.BLOCK_CHANGE,
      Blockly.Events.BLOCK_MOVE,
      Blockly.Events.BLOCK_DELETE,
    ];
    if (block.disposed || !eventTypes.includes(changeEvent.type)) return;

    const relevant =
      wasBlockDeleted(changeEvent, block.id) ||
      changeEventHitsTouches(changeEvent, touches) ||
      (changeEvent.type === Blockly.Events.BLOCK_CREATE && changeEvent.blockId === block.id) ||
      (changeEvent.type === Blockly.Events.BLOCK_MOVE &&
        changeEvent.oldParentId === block.id &&
        changeEvent.oldInputName === opts.inputName);

    if (!relevant) return;

    if (replaceShadowContainerWithCache(block, opts)) return;

    promoteContainerFromShadow(block, opts);

    if (!block.getInputTargetBlock(opts.inputName)) {
      respawnContainer(block, opts);
      return;
    }

    cacheContainerState(block, opts);
  });
}

// Material-specific wrappers (preserve the original API used by materials.js).
const MATERIAL_OPTS = {
  inputName: 'MATERIAL',
  containerType: 'material',
  cacheKey: '_cachedMaterialState',
  makeDefault: (ws) => ws.newBlock('material'),
};

export function cacheMaterialState(mapBlock) {
  return cacheContainerState(mapBlock, MATERIAL_OPTS);
}

export function replaceShadowMaterialWithCache(mapBlock) {
  return replaceShadowContainerWithCache(mapBlock, MATERIAL_OPTS);
}

export function promoteMaterialContainerFromShadow(mapBlock) {
  return promoteContainerFromShadow(mapBlock, MATERIAL_OPTS);
}

export function respawnMaterialShadow(mapBlock) {
  return respawnContainer(mapBlock, MATERIAL_OPTS);
}

function attachCreateMapOnChange(block) {
  const ws = block.workspace;
  const touches = makeTouchesInputSubtree(block, ws, 'MATERIAL');
  const touchesMap = makeTouchesInputSubtree(block, ws, 'MAP');

  registerBlockHandler(block, (changeEvent) => {
    const eventTypes = [
      Blockly.Events.BLOCK_CREATE,
      Blockly.Events.BLOCK_CHANGE,
      Blockly.Events.BLOCK_MOVE,
      Blockly.Events.BLOCK_DELETE,
    ];
    if (block.disposed || !eventTypes.includes(changeEvent.type)) return;

    const relevant =
      wasBlockDeleted(changeEvent, block.id) ||
      changeEventHitsTouches(changeEvent, touches) ||
      changeEventHitsTouches(changeEvent, touchesMap) ||
      (changeEvent.type === Blockly.Events.BLOCK_CREATE && changeEvent.blockId === block.id) ||
      (changeEvent.type === Blockly.Events.BLOCK_MOVE &&
        changeEvent.oldParentId === block.id &&
        changeEvent.oldInputName === 'MATERIAL');

    if (!relevant) return;

    if (replaceShadowMaterialWithCache(block)) return;

    promoteMaterialContainerFromShadow(block);

    if (!block.getInputTargetBlock('MATERIAL')) {
      respawnMaterialShadow(block);
      return;
    }

    cacheMaterialState(block);

    if (handleMeshLifecycleChange(block, changeEvent)) return;
    if (handleFieldOrChildChange(block, changeEvent)) return;

    updateOrCreateMeshFromBlock(block, changeEvent);
  });
}

export function defineSceneBlocks() {
  defineSameNumberBlock();

  Blockly.Blocks['set_sky_color'] = {
    init: function () {
      initSceneColourLikeBlock(this, {
        type: 'set_sky_color',
        inputColor: '#6495ED',
        listenToMove: true,
      });
    },
  };

  Blockly.Blocks['create_ground'] = {
    init: function () {
      initSceneColourLikeBlock(this, {
        type: 'create_ground',
        inputColor: '#71BC78',
        listenToMove: true,
      });
    },
  };

  Blockly.Blocks['set_background_color'] = {
    init: function () {
      initSceneColourLikeBlock(this, {
        type: 'set_background_color',
        inputColor: '#6495ED',
        check: ['Colour'],
        listenToMove: true,
      });
    },
  };

  Blockly.Blocks['create_map'] = {
    init: function () {
      const args0 = [
        buildInputValueArg({ name: 'MAP', check: ['MapName', 'Table'] }),
        buildInputValueArg({
          name: 'MATERIAL',
          check: ['Material', 'Array', 'Colour', 'material_like', 'colour_array'],
        }),
      ];

      initSceneJsonBlock(this, { type: 'create_map', args0 });
      attachCreateMapOnChange(this);
    },
  };

  Blockly.Blocks['map_name'] = {
    init: function () {
      this.jsonInit({
        type: 'map_name',
        message0: '%1',
        args0: buildMapNameDropdownArgs(),
        output: 'MapName',
        colour: categoryColours['Scene'],
        tooltip: getTooltip('create_map'),
      });
      this.setStyle('scene_blocks');
    },
  };

  Blockly.Blocks['show'] = {
    init: function () {
      initSceneJsonBlock(this, {
        type: 'show',
        args0: [
          {
            type: 'field_variable',
            name: 'MODEL_VAR',
            variable: window.currentMesh,
          },
        ],
        inputsInline: false,
      });
    },
  };

  Blockly.Blocks['hide'] = {
    init: function () {
      initSceneJsonBlock(this, {
        type: 'hide',
        args0: [
          {
            type: 'field_variable',
            name: 'MODEL_VAR',
            variable: window.currentMesh,
          },
        ],
        inputsInline: false,
      });
    },
  };

  Blockly.Blocks['dispose'] = {
    init: function () {
      initSceneJsonBlock(this, {
        type: 'dispose',
        args0: [
          {
            type: 'field_variable',
            name: 'MODEL_VAR',
            variable: window.currentMesh,
          },
        ],
      });
    },
  };

  Blockly.Blocks['clone_mesh'] = {
    init: function () {
      const variableNamePrefix = 'clone';
      const variableName = nextVariableName(this, variableNamePrefix);

      this.jsonInit({
        message0: translate('clone_mesh'),
        args0: [
          {
            type: 'field_variable',
            name: 'CLONE_VAR',
            variable: variableName,
          },
          {
            type: 'field_variable',
            name: 'SOURCE_MESH',
            variable: window.currentMesh,
          },
          {
            type: 'field_dropdown',
            name: 'MODE',
            options: [
              [getOption('COPY'), 'COPY'],
              [getOption('LINKED'), 'LINKED'],
            ],
          },
        ],
        inputsInline: true,
        colour: categoryColours['Scene'],
        tooltip: getTooltip('clone_mesh'),
        helpUrl: '',
        previousStatement: null,
        nextStatement: null,
      });

      registerBlockHandler(
        this,
        (changeEvent) => {
          handleBlockChange(this, changeEvent, variableNamePrefix, 'CLONE_VAR');
          watchCloneSources(this, changeEvent);
        },
        { allEvents: true }
      );

      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('scene_blocks');
      addDoMutatorWithToggleBehavior(this);
      addInitialTransformRows(this, { resize: true, position: true });
    },
  };

  Blockly.Blocks['create_copies'] = {
    init: function () {
      initCopiesBlock(this, [{ type: 'input_value', name: 'COUNT', check: 'Number' }]);
    },
  };

  Blockly.Blocks[TABLE_COPIES_TYPE] = {
    init: function () {
      const link = (name, numeric) => ({
        type: 'field_table_chart_column',
        name,
        value: NO_LINK,
        numeric,
        special: { value: NO_LINK, label: 'copies_link_none', first: true },
      });
      initCopiesBlock(
        this,
        [{ type: 'field_table_variable', name: 'TABLE', variable: 'table1' }],
        [
          link('WIDTH', true),
          link('HEIGHT', true),
          link('DEPTH', true),
          link('SIZE', true),
          link('COLOR', false),
          link('MATERIAL', false),
          link('ALPHA', true),
          link('LABEL', false),
          link('NOTE', true),
          {
            type: 'field_dropdown',
            name: 'SCALE_MODE',
            options: ['AUTO', 'UNIT'].map((value) => [getOption(`copies_scale_${value}`), value]),
          },
          { type: 'input_dummy', name: 'SCALE_ROW' },
          { type: 'input_value', name: 'SCALE', check: 'Number' },
          { type: 'input_dummy', name: 'LINKS' },
        ],
        [{ type: 'field_grabbable_variable', name: 'ROW_VAR', variable: 'row' }]
      );
      const showAxisLinks = (volume) => {
        for (const name of ['WIDTH', 'HEIGHT', 'DEPTH']) {
          const field = this.getField(name);
          const row = field.getParentInput().fieldRow;
          const label = row[row.indexOf(field) - 1];
          field.setVisible(volume === NO_LINK);
          label?.setVisible(volume === NO_LINK);
        }
        if (this.rendered) this.queueRender();
        return volume;
      };
      this.getField('SIZE').setValidator(showAxisLinks);
      showAxisLinks(this.getFieldValue('SIZE'));
      this.getInput('SCALE').connection.setShadowState({ type: 'math_number', fields: { NUM: 1 } });
      const showScale = (mode) => {
        this.getInput('SCALE').setVisible(mode === 'UNIT');
        if (this.rendered) this.queueRender();
        return mode;
      };
      this.getField('SCALE_MODE').setValidator(showScale);
      showScale(this.getFieldValue('SCALE_MODE'));
    },
  };
}

const COPIES_STYLE = { create_copies: 'scene_blocks', [TABLE_COPIES_TYPE]: 'list_blocks' };

function initCopiesBlock(block, sourceArgs, linkArgs = [], rowArgs = []) {
  const dropdown = (name, values) => ({
    type: 'field_dropdown',
    name,
    options: values.map((value) => [getOption(`copies_${value}`), value]),
  });
  block.jsonInit({
    message0: translate(block.type),
    args0: [
      { type: 'field_variable', name: 'ID_VAR', variable: nextVariableName(block, 'collection') },
      { type: 'field_variable', name: 'SOURCE_MESH', variable: window.currentMesh },
      ...sourceArgs,
      dropdown('LAYOUT', ['ROW', 'STACK', 'GRID', 'CIRCLE']),
      { type: 'input_value', name: 'SPACING', check: 'Number' },
      { type: 'input_value', name: 'PER_ROW', check: 'Number' },
      ...linkArgs,
      { type: 'field_grabbable_variable', name: 'ITEM_VAR', variable: 'item' },
      ...rowArgs,
      { type: 'field_grabbable_variable', name: 'INDEX', variable: 'count' },
      { type: 'input_dummy', name: 'EACH' },
    ],
    inputsInline: true,
    colour: categoryColours['Scene'],
    tooltip: getTooltip(block.type),
    previousStatement: null,
    nextStatement: null,
  });
  block.getField('ITEM_VAR').defaultVariableName = 'item';
  const showPerRow = (layout) => {
    block.getInput('PER_ROW')?.setVisible(layout === 'GRID');
    if (block.rendered) block.queueRender();
    return layout;
  };
  block.getField('LAYOUT').setValidator(showPerRow);
  showPerRow(block.getFieldValue('LAYOUT'));
  block.getField('INDEX').defaultVariableName = 'count';
  if (block.getField('ROW_VAR')) block.getField('ROW_VAR').defaultVariableName = 'row';

  registerBlockHandler(
    block,
    (changeEvent) => {
      handleBlockCreateEvent(block, changeEvent, 'collection');
      if (changeEvent.blockId === block.id && handleMeshLifecycleChange(block, changeEvent)) {
        return;
      }
      if (block.type === TABLE_COPIES_TYPE) {
        fillCopyColumnsOnTableChange(block, changeEvent);
        clearAxisLinksForVolume(block, changeEvent);
      }
      if (handleCollectionRotationChange(block, changeEvent)) return;
      if (handleFieldOrChildChange(block, changeEvent)) return;
      if (changeEvent.type === Blockly.Events.BLOCK_CREATE && changeEvent.ids?.includes(block.id)) {
        updateOrCreateMeshFromBlock(block, changeEvent);
      }
      watchCloneSources(block, changeEvent);
    },
    { allEvents: true }
  );

  block.setHelpUrl(getHelpUrlFor(block.type));
  block.setStyle(COPIES_STYLE[block.type]);
  block.syncOptionsRow_ = function () {
    this.getInput('EACH').setVisible(Boolean(this.isDoOpen?.()));
  };
  addDoMutatorWithToggleBehavior(block);
  grabVariableOnDrag(block);
  const toggle = block.getField('TOGGLE_BUTTON').getParentInput();
  block.inputList.splice(block.inputList.indexOf(toggle), 1);
  block.inputList.splice(block.inputList.indexOf(block.getInput('PER_ROW')) + 1, 0, toggle);
  addInitialTransformRows(block);
  const eachAt = block.inputList.indexOf(block.getInput('EACH'));
  const eachRow = block.inputList.splice(eachAt - 1, 2);
  block.inputList.push(...eachRow);
  const syncRows = block.syncOptionsRow_;
  block.syncOptionsRow_ = function () {
    syncRows.call(this);
    eachRow.forEach((input) => input.setVisible(Boolean(this.isDoOpen?.())));
  };
  block.syncOptionsRow_();
}
