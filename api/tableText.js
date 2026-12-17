import {
  columnSpec,
  findTableCell,
  flockTables,
  liveTable,
  columnIndex,
  typedCell,
} from './tables.js';
import { cellText } from '../ui/tableCellText.js';

function specFor(tableName, column) {
  const table = liveTable(tableName);
  const index = table ? columnIndex(table.columns, column) : -1;
  return index === -1 ? null : table.specs[index];
}

function shown(spec, value) {
  if (!spec) return String(value ?? '');
  if (spec.type === 'checkbox') {
    const cell = typedCell(spec, value);
    if (cell.ok) return cell.value ? '☑' : '☐';
  }
  return cellText(spec, value);
}

export const flockTableText = {
  getTableText(name, row, column) {
    const cell = findTableCell('getTableText', name, row, column);
    return cell ? shown(cell.spec, cell.value) : '';
  },
  getRowText(row, column) {
    const value = flockTables.getRowValue(row, column);
    return shown(row?.table === undefined ? null : specFor(row.table, column), value);
  },
  convertTo(value, type, asText) {
    const spec = columnSpec({ ...type, name: '' });
    if (!spec.type || value === '' || value == null) return '';
    const cell = typedCell(spec, value);
    if (!cell.ok) return '';
    return asText ? shown(spec, cell.value) : cell.value;
  },
  getRowTexts(row) {
    const values = flockTables.getRowValues(row);
    return values.map((value, i) => shown(specFor(row.table, row.columns[i]), value));
  },
};
