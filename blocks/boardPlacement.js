import * as Blockly from 'blockly';
import { handleBlockChange, handleBlockCreateEvent } from './blocks.js';
import { addUIAlignment } from './uiAlignment.js';
import { translate } from '../main/translation.js';
import { isProjectLoading } from '../main/projectLoading.js';
import { deleteMeshFromBlock } from '../ui/blockmesh.js';
import {
  handleUIControlBlockEvent,
  refreshUIControlPreview,
  removeUIControlsForBlock,
} from '../ui/uicontrolgizmo.js';
import { SCREEN, SCREEN_BOARD_DEFAULTS, WORLD } from './boardPlacementOptions.js';

const WORLD_ONLY = ['X', 'Y', 'Z'];
const SCREEN_ONLY = ['SCREEN_X', 'SCREEN_Y', 'ALIGN'];
const WORLD_OPTIONS = [
  'ROTATE_TOGGLE',
  'ROTATE_X',
  'ROTATE_Y',
  'ROTATE_Z',
  'DO_TOGGLE',
  'DO',
  'THEN_BUTTON',
  'THEN',
];

function showPlacement(block) {
  const screen = block.placement_ === SCREEN;
  for (const name of WORLD_ONLY) block.getInput(name)?.setVisible(!screen);
  for (const name of SCREEN_ONLY) block.getInput(name)?.setVisible(screen);
  block.getInput('PLACEMENT_ROW')?.setVisible(block.optionsOpen_);
  if (screen) for (const name of WORLD_OPTIONS) block.getInput(name)?.setVisible(false);
}

function ensureScreenShadows(block) {
  for (const [name, value] of [
    ['SCREEN_X', SCREEN_BOARD_DEFAULTS.x],
    ['SCREEN_Y', SCREEN_BOARD_DEFAULTS.y],
  ]) {
    const connection = block.getInput(name)?.connection;
    if (connection && !connection.targetBlock()) {
      connection.setShadowState({ type: 'math_number', fields: { NUM: value } });
    }
  }
}

function isPlacementChange(block, event) {
  return (
    event.type === Blockly.Events.BLOCK_CHANGE &&
    event.blockId === block.id &&
    event.element === 'field' &&
    event.name === 'PLACEMENT'
  );
}

function switchPlacement(block, event) {
  if (isProjectLoading() && !event.recordUndo) return;
  if (event.newValue === SCREEN) {
    const previousGroup = Blockly.Events.getGroup();
    Blockly.Events.setGroup(event.group || true);
    try {
      ensureScreenShadows(block);
    } finally {
      Blockly.Events.setGroup(previousGroup || false);
    }
    deleteMeshFromBlock(block.id);
    refreshUIControlPreview(block);
  } else {
    removeUIControlsForBlock(block.id);
  }
}

export function addBoardPlacement(block) {
  block.placement_ = WORLD;
  block.appendValueInput('SCREEN_X').setCheck('Number').appendField('x:');
  block.appendValueInput('SCREEN_Y').setCheck('Number').appendField('y:');
  addUIAlignment(block, { after: 'SCREEN_Y', hAlign: SCREEN_BOARD_DEFAULTS.hAlign });
}

export function addPlacementOption(block) {
  const placement = new Blockly.FieldDropdown(
    [
      [translate('board_placement_world'), WORLD],
      [translate('board_placement_screen'), SCREEN],
    ],
    function (value) {
      const owner = this.getSourceBlock();
      if (owner && (value === WORLD || value === SCREEN)) {
        owner.placement_ = value;
        owner.syncSections_?.();
      }
      return value;
    }
  );
  block.appendEndRowInput('PLACEMENT_ROW').appendField(placement, 'PLACEMENT');
  block.moveInputBefore('PLACEMENT_ROW', 'ROTATE_TOGGLE');

  const syncTransformRows = block.syncOptionsRow_;
  block.syncOptionsRow_ = function () {
    syncTransformRows.call(this);
    showPlacement(this);
  };
  const transformCode = block.optionsHaveCode_;
  block.optionsHaveCode_ = function () {
    return this.placement_ === SCREEN || transformCode.call(this);
  };
  block.syncSections_?.();
}

export function handleBoardBlockEvent(block, event) {
  if (isPlacementChange(block, event)) switchPlacement(block, event);
  if (block.placement_ === SCREEN) {
    handleBlockCreateEvent(block, event, 'board');
    handleUIControlBlockEvent(block, event);
  } else {
    handleBlockChange(block, event, 'board');
  }
}
