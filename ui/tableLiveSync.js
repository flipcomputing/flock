import * as Blockly from 'blockly';
import { flock } from '../flock.js';
import { blockTable, tableDataStored } from '../blocks/tableData.js';
import {
  liveTable,
  observeTableEdits,
  registerTable,
  removeTable,
  renameTable,
  setTableLoader,
  tableKey,
} from '../api/tables.js';
import { isProjectLoading } from '../main/projectLoading.js';

const nameOf = (block) => block.getField('VAR')?.getText() ?? '';
const enabledBlocks = (workspace, type) =>
  workspace.getBlocksByType(type, false).filter((block) => block.isEnabled());
const tableBlocks = (workspace) => enabledBlocks(workspace, 'table_create');

export const blockTableKey = (block) => tableKey(nameOf(block), block.id);

const TABLE_MAKERS = new Set(['table_create', 'table_from']);

export function tableRefOf(block, field = 'TABLE') {
  const id = block?.getFieldValue?.(field);
  if (!id) return '';
  const running = flock._readVariable?.(id);
  if (typeof running === 'string' && liveTable(running)) return running;
  const owner = block.workspace
    ?.getAllBlocks(false)
    .find(
      (each) => TABLE_MAKERS.has(each.type) && each.isEnabled() && each.getFieldValue('VAR') === id
    );
  return owner ? blockTableKey(owner) : (block.getField(field)?.getText() ?? '');
}

function variableType(workspace, id) {
  return (workspace.getVariableMap?.() ?? workspace).getVariableById(id)?.type;
}

const isStartDataEvent = (event) =>
  event instanceof Blockly.Events.BlockChange && String(event.name ?? '').startsWith('start_data_');

function dropUndoSteps(workspace, blockIds) {
  const owned = (event) => isStartDataEvent(event) && blockIds.has(event.blockId);
  for (const stack of [workspace.getUndoStack(), workspace.getRedoStack()]) {
    const groups = new Set(
      stack
        .filter(owned)
        .map((event) => event.group)
        .filter(Boolean)
    );
    for (let i = stack.length - 1; i >= 0; i--) {
      if (owned(stack[i]) || groups.has(stack[i].group)) stack.splice(i, 1);
    }
  }
}

export function installTableLiveSync(workspace) {
  let registered = new Map();

  const sync = () => {
    const now = new Map();
    for (const block of tableBlocks(workspace)) {
      const name = nameOf(block);
      if (!name) continue;
      const table = blockTable(block);
      table.name = name;
      now.set(blockTableKey(block), { name, table });
    }
    for (const block of enabledBlocks(workspace, 'table_from')) {
      if (nameOf(block)) now.set(blockTableKey(block), { name: nameOf(block), table: null });
    }
    for (const [key] of registered) if (!now.has(key)) removeTable(key);
    for (const [key, { table }] of now) if (table) registerTable(key, table);
    registered = now;
  };

  const renamed = (event) => {
    if (variableType(workspace, event.varId) !== 'Table') return;
    renameTable(event.oldName, event.newName);
  };

  const listener = workspace.addChangeListener((event) => {
    if (event.type === Blockly.Events.FINISHED_LOADING) {
      sync();
      return;
    }
    if (event.isUiEvent || isProjectLoading()) return;
    if (event.type === Blockly.Events.VAR_RENAME) renamed(event);
    sync();
  });

  const stopLoading = setTableLoader(() => {
    if (workspace.isDisposed?.()) return;
    registered = new Map();
    sync();
  });

  const stopEdits = observeTableEdits((table) => {
    if (workspace.isDisposed?.()) return;
    const owners = workspace
      .getBlocksByType('table_create', false)
      .filter((block) => block.table_ === table);
    if (!owners.length) return;
    dropUndoSteps(workspace, new Set(owners.map((block) => block.id)));
    for (const block of owners) tableDataStored(block);
  });

  sync();

  return () => {
    workspace.removeChangeListener(listener);
    stopLoading();
    stopEdits();
  };
}
