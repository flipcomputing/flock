import * as Blockly from 'blockly';
import { flock } from '../flock.js';
import { startData } from '../blocks/tableData.js';

function isStartDataChange(event) {
  return (
    event.type === Blockly.Events.BLOCK_CHANGE &&
    event.element === 'mutation' &&
    String(event.name ?? '').startsWith('start_data_') &&
    !!event.diff?.rows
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

export function installTableLiveSync(workspace) {
  workspace.addChangeListener((event) => {
    if (!isStartDataChange(event)) return;
    const block = workspace.getBlockById(event.blockId);
    if (block?.type !== 'table_create' || !block.isEnabled()) return;
    const name = block.getField('VAR')?.getText();
    if (!name) return;
    const columns = event.diff.columns?.after ?? startData(block).columns;
    mirrorStartRows(flock, name, columns, event.diff.rows);
  });
}
