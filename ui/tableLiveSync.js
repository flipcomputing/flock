import * as Blockly from 'blockly';
import { flock } from '../flock.js';
import {
  startColumnSpecs,
  startColumns,
  startData,
  startRows,
  storeTableData,
} from '../blocks/tableData.js';
import {
  liveTable,
  observeTables,
  removeTable,
  renameTable,
  setTableLoader,
} from '../api/tables.js';
import { isProjectLoading } from '../main/projectLoading.js';

function isStartDataChange(event) {
  return (
    event.type === Blockly.Events.BLOCK_CHANGE &&
    event.element === 'mutation' &&
    String(event.name ?? '').startsWith('start_data_') &&
    !!event.diff
  );
}

export function mirrorStartRows(api, name, columns, { start, removed, added }) {
  const table = api.tables?.get(name);
  if (!table || start > table.rows.length) return false;
  const toLive = (row) =>
    table.columns.map((column) => {
      const i = columns.indexOf(column);
      return i === -1 ? '' : (row[i] ?? '');
    });
  const kept = Math.min(removed.length, added.length);
  for (let i = 0; i < kept; i++) {
    if (start + i < table.rows.length) api.setTableRow(name, start + i + 1, toLive(added[i]));
    else api.addTableRow(name, toLive(added[i]));
  }
  const extra = Math.min(removed.length - kept, table.rows.length - start - kept);
  for (let i = 0; i < extra; i++) api.deleteTableRow(name, start + kept + 1);
  for (let i = kept; i < added.length; i++) {
    api.insertTableRow(name, Math.min(start + i, table.rows.length) + 1, toLive(added[i]));
  }
  return true;
}

const sameName = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const sameRows = (a, b) =>
  a.length === b.length &&
  a.every((row, r) => row.length === b[r].length && row.every((cell, c) => Object.is(cell, b[r][c])));
const nameOf = (block) => block.getField('VAR')?.getText() ?? '';
const enabledBlocks = (workspace, type) =>
  workspace.getBlocksByType(type, false).filter((block) => block.isEnabled());
const tableBlocks = (workspace) => enabledBlocks(workspace, 'table_create');

export function storeLiveTable(workspace, name) {
  const table = liveTable(name);
  if (!table) return false;
  let stored = false;
  for (const block of tableBlocks(workspace)) {
    if (!sameName(nameOf(block), name)) continue;
    stored = storeTableData(block, table.columns, table.rows, table.specs) || stored;
  }
  return stored;
}

export function loadTable(api, block) {
  const name = nameOf(block);
  const columns = startColumns(block);
  if (!name) return false;
  api.createTable(name, columns, startRows(block, columns), Object.entries(startData(block).types));
  return true;
}

function columnsChanged(block) {
  const table = liveTable(nameOf(block));
  const specs = startColumnSpecs(block);
  return !!table && JSON.stringify(table.specs) !== JSON.stringify(specs);
}

function variableType(workspace, id) {
  return (workspace.getVariableMap?.() ?? workspace).getVariableById(id)?.type;
}

export function installTableLiveSync(workspace, api = flock) {
  const names = () =>
    new Set(
      [...tableBlocks(workspace), ...enabledBlocks(workspace, 'table_from')]
        .map(nameOf)
        .filter(Boolean)
    );
  let known = names();

  const renamed = (event) => {
    if (variableType(workspace, event.varId) !== 'Table') return;
    if (renameTable(event.oldName, event.newName) && known.delete(event.oldName)) {
      known.add(event.newName);
    }
  };

  const followData = (event) => {
    const block = workspace.getBlockById(event.blockId);
    if (block?.type !== 'table_create' || !block.isEnabled()) return;
    if (columnsChanged(block)) {
      loadTable(api, block);
      return;
    }
    const name = nameOf(block);
    const table = liveTable(name);
    if (!table || !event.diff.rows) return;
    if (sameRows(table.rows, startRows(block, table.columns))) return;
    mirrorStartRows(api, name, startColumns(block), event.diff.rows);
  };

  const followTables = () => {
    const now = names();
    for (const block of tableBlocks(workspace)) {
      if (!liveTable(nameOf(block))) loadTable(api, block);
    }
    for (const name of known) if (!now.has(name)) removeTable(name);
    known = now;
  };

  const listener = workspace.addChangeListener((event) => {
    if (event.type === Blockly.Events.FINISHED_LOADING) {
      known = names();
      return;
    }
    if (event.isUiEvent || isProjectLoading()) return;
    if (event.type === Blockly.Events.VAR_RENAME) renamed(event);
    if (isStartDataChange(event)) followData(event);
    followTables();
  });

  const stopLoading = setTableLoader(() => {
    if (workspace.isDisposed?.()) return;
    for (const block of tableBlocks(workspace)) loadTable(api, block);
  });
  const stopStoring = observeTables((name) => {
    if (name !== null && !workspace.isDisposed?.()) storeLiveTable(workspace, name);
  });
  return () => {
    workspace.removeChangeListener(listener);
    stopLoading();
    stopStoring();
  };
}
