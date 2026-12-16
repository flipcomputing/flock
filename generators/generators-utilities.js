import * as Blockly from 'blockly';
import { javascriptGenerator } from 'blockly/javascript';
import { meshMap, meshBlockIdMap } from './mesh-state.js';
import { optionValue } from '../runtime/engine/data.js';
import { localVariableIds } from '../blocks/variableScope.js';

// ---------------------------------
//  Utility functions for generators
// ---------------------------------

// Reuses init's scope analysis for the whole generation pass.
export function passLocalVariableIds(workspace) {
  const pass = javascriptGenerator.localVariablePass_;
  return javascriptGenerator.isInitialized && pass?.workspace === workspace
    ? pass.ids
    : localVariableIds(workspace);
}

export function getFieldValue(block, fieldName, defaultValue) {
  return (
    javascriptGenerator.valueToCode(block, fieldName, javascriptGenerator.ORDER_ATOMIC) ||
    defaultValue
  );
}

export function getVariableInfo(block, fieldName) {
  const variableId = block.getFieldValue(fieldName);
  const generatedName = javascriptGenerator.nameDB_.getName(
    variableId,
    Blockly.Names.NameType.VARIABLE
  );
  const variableModel = block.workspace?.getVariableMap?.()?.getVariableById(variableId);
  const userVariableName = variableModel?.name || generatedName;

  return { generatedName, userVariableName };
}

const SIDE_OPTIONS = {
  PLACE_CENTER: 'center',
  PLACE_ON_TOP: 'on_top',
  PLACE_UNDER: 'under',
  PLACE_LEFT: 'left',
  PLACE_RIGHT: 'right',
  PLACE_FRONT: 'front',
  PLACE_BEHIND: 'behind',
  PLACE_NEAR: 'near',
};

export function getSideValue(block) {
  return optionValue(SIDE_OPTIONS, block.getFieldValue('SIDE')) ?? null;
}

export function getSideOption(block) {
  const side = getSideValue(block);
  return side ? `, side: ${JSON.stringify(side)}` : '';
}

export function getPositionTuple(block) {
  const posX = getFieldValue(block, 'X', '0');
  const posY = getFieldValue(block, 'Y', '0');
  const posZ = getFieldValue(block, 'Z', '0');

  return `[${posX}, ${posY}, ${posZ}]`;
}

export function getInitialTransformParams(block) {
  const params = [];
  if (block.positionShown_) {
    const [x, y, z] = ['X', 'Y', 'Z'].map((axis) =>
      getFieldValue(block, `POSITION_${axis}`, 'null')
    );
    params.push(`position: { x: ${x}, y: ${y}, z: ${z} }`);
  }
  if (block.rotateShown_) {
    const [x, y, z] = ['X', 'Y', 'Z'].map((axis) => getFieldValue(block, `ROTATE_${axis}`, '0'));
    params.push(`rotation: { x: ${x}, y: ${y}, z: ${z} }`);
  }
  if (block.resizeShown_) {
    const [width, height, depth] = ['X', 'Y', 'Z'].map((axis) =>
      getFieldValue(block, `SIZE_${axis}`, '1')
    );
    params.push(`size: { width: ${width}, height: ${height}, depth: ${depth} }`);
  }
  return params;
}

// The "then" mutator section, wrapped for an options object: it runs once the
// constructor callback has completed. Returns '' when the section is absent.
export function getThenCallback(block, variableName) {
  if (!block.getInput('THEN')) return '';
  const code = javascriptGenerator.statementToCode(block, 'THEN') || '';
  return code ? `,\nthen: async function(${variableName}) {\n${code}\n}` : '';
}

const TARGET_VAR_FIELDS = {
  rotate_to: 'MODEL',
  resize: 'BLOCK_NAME',
  move_to_xyz: 'MODEL',
  change_color: 'MODEL_VAR',
};

export function getOwnVar(block) {
  const field = block?.type === 'clone_mesh' ? 'CLONE_VAR' : 'ID_VAR';
  return block?.getFieldValue?.(field) ?? null;
}

export function getOwnDoOwner(block) {
  const targetField = TARGET_VAR_FIELDS[block?.type];
  if (!targetField || !block.isEnabled?.()) return null;

  let top = block;
  while (top.getPreviousBlock?.()?.getNextBlock?.() === top) {
    top = top.getPreviousBlock();
  }

  const owner = top.getParent?.();
  const ownVar = owner?.getInputWithBlock?.(top)?.name === 'DO' ? getOwnVar(owner) : null;
  return ownVar && ownVar === block.getFieldValue(targetField) ? owner : null;
}

let currentGroupParent = null;

export function withGroupParent(parentVar, generateFn) {
  const previous = currentGroupParent;
  currentGroupParent = parentVar;
  try {
    return generateFn();
  } finally {
    currentGroupParent = previous;
  }
}

export function maybeParentToGroup(variableName) {
  return currentGroupParent ? `joinGroup(${currentGroupParent}, ${variableName});\n` : '';
}

export function createMesh(block, meshType, params) {
  const { generatedName: variableName, userVariableName } = getVariableInfo(block, 'ID_VAR');

  const meshId = `${userVariableName}__${block.id}`;

  meshMap[block.id] = block;
  meshBlockIdMap[block.id] = block.id;

  const parentCode = maybeParentToGroup(variableName);
  const doBody = block.getInput('DO') ? javascriptGenerator.statementToCode(block, 'DO') || '' : '';
  const doCode = doBody
    ? `runDo(${variableName}, async function(${variableName}) {\n${doBody}\n});\n`
    : '';
  const thenBody = block.getInput('THEN')
    ? javascriptGenerator.statementToCode(block, 'THEN') || ''
    : '';
  const thenCode = thenBody
    ? `runThen(${variableName}, async function(${variableName}) {\n${thenBody}\n});\n`
    : '';

  const options = [...params, ...getInitialTransformParams(block)];
  if (doBody) options.push('hasDo: true');

  return `${variableName} = create${meshType}(${JSON.stringify(meshId)}, { ${options.join(', ')} });\n${parentCode}${doCode}${thenCode}`;
}

// Blockly's own generators look their dropdown value up in a plain object, so a value
// that isn't one of the options could reach an inherited built-in.
export function requireKnownOption(generator, type, fieldName) {
  const original = generator.forBlock[type];
  generator.forBlock[type] = function (block, ...rest) {
    const field = block.getField(fieldName);
    const value = field?.getValue();
    const known = field?.getOptions(false).some((option) => option[1] === value);
    if (!known) return block.outputConnection ? ['undefined', generator.ORDER_ATOMIC] : '';
    return original.call(this, block, ...rest);
  };
}
