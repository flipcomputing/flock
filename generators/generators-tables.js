import * as Blockly from 'blockly';
import { budgetYield } from './generators-control.js';
import { createMesh, getPositionTuple, getVariableInfo } from './generators-utilities.js';
import { localVariableIds } from '../blocks/variableScope.js';
import { optionValue } from '../runtime/engine/data.js';
import { addedColumnType, startColumns, startData, startRows } from '../blocks/tableData.js';
import { isScreenBoard, SCREEN_BOARD_DEFAULTS } from '../blocks/boardPlacementOptions.js';
import {
  PIE_COUNT_ROWS,
  PIE_DEFAULT_COLOURS,
  PIE_RADIUS,
  PIE_THICKNESS,
} from '../api/piegeometry.js';
import { PICTOGRAM_EACH, PICTOGRAM_NONE, PICTOGRAM_SIZE } from '../api/pictogramgeometry.js';

export function registerTablesGenerators(javascriptGenerator) {
  const value = (block, name, fallback) =>
    javascriptGenerator.valueToCode(block, name, javascriptGenerator.ORDER_NONE) || fallback;
  const tableVar = (block, field = 'TABLE') =>
    javascriptGenerator.getVariableName(block.getFieldValue(field));
  const call = (code) => [code, javascriptGenerator.ORDER_FUNCTION_CALL];

  javascriptGenerator.forBlock['table_create'] = function (block) {
    const { generatedName, userVariableName } = getVariableInfo(block, 'VAR');
    const columns = `[${startColumns(block)
      .map((name) => javascriptGenerator.quote_(name))
      .join(', ')}]`;
    const rows = startRows(block);
    const { types } = startData(block);
    const entries = Object.entries(types);
    const typed = entries.length ? `, ${JSON.stringify(entries)}` : '';
    const data = rows.length || typed ? `, ${JSON.stringify(rows)}${typed}` : '';
    return `${generatedName} = createTable(${JSON.stringify(userVariableName)}, ${columns}${data});\n`;
  };

  javascriptGenerator.forBlock['table_from'] = function (block, generator) {
    const { generatedName, userVariableName } = getVariableInfo(block, 'VAR');
    const source = getVariableInfo(block, 'SOURCE').userVariableName;
    const steps = generator.statementToCode(block, 'DO');
    const copy = `copyTable(${JSON.stringify(userVariableName)}, ${JSON.stringify(source)})`;
    return `${generatedName} = ${copy};\n${steps.replace(new RegExp(`^${generator.INDENT}`, 'gm'), '')}`;
  };

  javascriptGenerator.forBlock['create_board'] = function (block) {
    const { userVariableName } = getVariableInfo(block, 'TABLE');
    if (isScreenBoard(block)) {
      const board = getVariableInfo(block, 'ID_VAR');
      const field = (name, fallback) => JSON.stringify(block.getFieldValue(name) || fallback);
      const options = [
        `table: ${JSON.stringify(userVariableName)}`,
        `color: ${value(block, 'COLOR', '"#1f2937"')}`,
        `width: ${value(block, 'WIDTH', '4')}`,
        `height: ${value(block, 'HEIGHT', '3')}`,
        `rows: ${value(block, 'ROWS', '10')}`,
        `size: ${value(block, 'SIZE', '0')}`,
        `placement: "screen"`,
        `x: ${value(block, 'SCREEN_X', String(SCREEN_BOARD_DEFAULTS.x))}`,
        `y: ${value(block, 'SCREEN_Y', String(SCREEN_BOARD_DEFAULTS.y))}`,
        `hAlign: ${field('H_ALIGN', SCREEN_BOARD_DEFAULTS.hAlign)}`,
        `vAlign: ${field('V_ALIGN', SCREEN_BOARD_DEFAULTS.vAlign)}`,
        `blockKey: ${JSON.stringify(block.id)}`,
      ];
      const boardId = JSON.stringify(`${board.userVariableName}__${block.id}`);
      return `${board.generatedName} = createBoard(${boardId}, { ${options.join(', ')} });
`;
    }
    return createMesh(block, 'Board', [
      `table: ${JSON.stringify(userVariableName)}`,
      `color: ${value(block, 'COLOR', '"#1f2937"')}`,
      `width: ${value(block, 'WIDTH', '4')}`,
      `height: ${value(block, 'HEIGHT', '3')}`,
      `rows: ${value(block, 'ROWS', '10')}`,
      `size: ${value(block, 'SIZE', '0')}`,
      `position: ${getPositionTuple(block)}`,
    ]);
  };

  javascriptGenerator.forBlock['create_pie_chart'] = function (block) {
    const { userVariableName } = getVariableInfo(block, 'TABLE');
    const field = (name, fallback) => JSON.stringify(block.getFieldValue(name) ?? fallback);
    return createMesh(block, 'PieChart', [
      `table: ${JSON.stringify(userVariableName)}`,
      `labels: ${field('LABELS', '')}`,
      `sizes: ${field('SIZES', PIE_COUNT_ROWS)}`,
      `colours: ${field('COLOURS', PIE_DEFAULT_COLOURS)}`,
      `radius: ${value(block, 'RADIUS', String(PIE_RADIUS))}`,
      `thickness: ${value(block, 'THICKNESS', String(PIE_THICKNESS))}`,
      `position: ${getPositionTuple(block)}`,
    ]);
  };

  javascriptGenerator.forBlock['create_pictogram'] = function (block) {
    const { userVariableName } = getVariableInfo(block, 'TABLE');
    const field = (name, fallback) => JSON.stringify(block.getFieldValue(name) ?? fallback);
    return createMesh(block, 'Pictogram', [
      `table: ${JSON.stringify(userVariableName)}`,
      `labels: ${field('LABELS', '')}`,
      `sizes: ${field('SIZES', PIE_COUNT_ROWS)}`,
      `each: ${value(block, 'EACH', String(PICTOGRAM_EACH))}`,
      `shape: ${field('SHAPE', 'cube')}`,
      `layout: ${field('LAYOUT', 'ROW')}`,
      `numbers: ${block.getFieldValue('NUMBERS') !== 'FALSE'}`,
      `emoji: ${field('EMOJI', PICTOGRAM_NONE)}`,
      `colours: ${field('COLOURS', PIE_DEFAULT_COLOURS)}`,
      `material: ${field('MATERIAL', PICTOGRAM_NONE)}`,
      `size: ${value(block, 'SIZE', String(PICTOGRAM_SIZE))}`,
      `position: ${getPositionTuple(block)}`,
    ]);
  };

  javascriptGenerator.forBlock['table_add_row'] = function (block) {
    const values = value(block, 'VALUES', '[]');
    if (block.getFieldValue('POSITION') === 'ROW') {
      return `insertTableRow(${tableVar(block)}, ${value(block, 'ROW', '1')}, ${values});\n`;
    }
    return `addTableRow(${tableVar(block)}, ${values});\n`;
  };

  javascriptGenerator.forBlock['table_add_column'] = function (block) {
    const name = value(block, 'NAME', '""');
    const values = javascriptGenerator.valueToCode(block, 'VALUES', javascriptGenerator.ORDER_NONE);
    const type = addedColumnType(block);
    const typeText = type ? `, ${JSON.stringify(type)}` : '';
    const rest = values ? `, ${values}${typeText}` : type ? `, undefined${typeText}` : '';
    return `addTableColumn(${tableVar(block)}, ${name}${rest});\n`;
  };

  javascriptGenerator.forBlock['table_delete_column'] = function (block) {
    return `deleteTableColumn(${tableVar(block)}, ${value(block, 'COLUMN', '""')});\n`;
  };

  javascriptGenerator.forBlock['table_delete_row'] = function (block) {
    if (block.getFieldValue('MODE') === 'ALL') return `deleteAllTableRows(${tableVar(block)});\n`;
    return `deleteTableRow(${tableVar(block)}, ${value(block, 'ROW', '1')});\n`;
  };

  javascriptGenerator.forBlock['table_get_value'] = function (block) {
    const row = value(block, 'ROW', '1');
    const column = value(block, 'COLUMN', '""');
    const api = block.getFieldValue('AS') === 'TEXT' ? 'getTableText' : 'getTableValue';
    return call(`${api}(${tableVar(block)}, ${row}, ${column})`);
  };

  javascriptGenerator.forBlock['table_set_value'] = function (block) {
    const row = value(block, 'ROW', '1');
    const column = value(block, 'COLUMN', '""');
    const newValue = value(block, 'VALUE', '""');
    return `setTableValue(${tableVar(block)}, ${row}, ${column}, ${newValue});\n`;
  };

  javascriptGenerator.forBlock['table_set_row'] = function (block) {
    const row = value(block, 'ROW', '1');
    return `setTableRow(${tableVar(block)}, ${row}, ${value(block, 'VALUES', '[]')});\n`;
  };

  javascriptGenerator.forBlock['table_set_column'] = function (block) {
    const column = value(block, 'COLUMN', '""');
    return `setTableColumn(${tableVar(block)}, ${column}, ${value(block, 'VALUES', '[]')});\n`;
  };

  javascriptGenerator.forBlock['table_get_column'] = function (block) {
    return call(`getTableColumn(${tableVar(block)}, ${value(block, 'COLUMN', '""')})`);
  };

  javascriptGenerator.forBlock['table_column_names'] = function (block) {
    return call(`getTableColumnNames(${tableVar(block)})`);
  };

  javascriptGenerator.forBlock['table_get_row'] = function (block) {
    const picks = { FIRST: 'first', LAST: 'last', RANDOM: 'random' };
    const pick = optionValue(picks, block.getFieldValue('MODE'));
    if (pick) return call(`pickTableRow(${tableVar(block)}, '${pick}')`);
    return call(`getTableRow(${tableVar(block)}, ${value(block, 'ROW', '1')})`);
  };

  javascriptGenerator.forBlock['table_find_row'] = function (block) {
    const column = value(block, 'COLUMN', '""');
    const which = block.getFieldValue('WHERE') === 'LAST' ? 'last' : 'first';
    const wanted = value(block, 'VALUE', '""');
    return call(`findTableRow(${tableVar(block)}, ${column}, ${wanted}, '${which}')`);
  };

  javascriptGenerator.forBlock['table_sort'] = function (block) {
    const field = block.getFieldValue('ORDER');
    if (field === 'RANDOM') return `shuffleTable(${tableVar(block)});\n`;
    const order = field === 'DESCENDING' ? 'DESCENDING' : 'ASCENDING';
    return `sortTable(${tableVar(block)}, ${value(block, 'COLUMN', '""')}, '${order}');\n`;
  };

  javascriptGenerator.forBlock['table_row_count'] = function (block) {
    return call(`getTableRowCount(${tableVar(block)})`);
  };

  javascriptGenerator.forBlock['table_get'] = function (block) {
    return [tableVar(block), javascriptGenerator.ORDER_ATOMIC];
  };

  javascriptGenerator.forBlock['table_for_each_row'] = function (block, generator) {
    const rowId = block.getFieldValue('VAR');
    const indexId = block.getFieldValue('INDEX');
    const row = generator.getVariableName(rowId);
    const index = generator.getVariableName(indexId);
    const table = tableVar(block);
    const local = localVariableIds(block.workspace);
    const declare = (id) => (local.has(id) ? 'let ' : '');
    const counter = generator.nameDB_.getDistinctName(
      `${row}_index`,
      Blockly.Names.NameType.VARIABLE
    );
    const indexAssignment =
      indexId && indexId !== rowId
        ? `${generator.INDENT}${declare(indexId)}${index} = ${counter};\n`
        : '';
    const branch = generator.statementToCode(block, 'DO');
    const y = budgetYield(generator, `${row}_each`);
    return (
      y.decl +
      `for (let ${counter} = 1; ${counter} <= getTableRowCount(${table}); ${counter}++) {\n` +
      `${generator.INDENT}${declare(rowId)}${row} = getTableRow(${table}, ${counter});\n` +
      indexAssignment +
      y.tick +
      branch +
      '}\n'
    );
  };

  javascriptGenerator.forBlock['date_value'] = function (block) {
    return [JSON.stringify(block.getFieldValue('DATE')), javascriptGenerator.ORDER_ATOMIC];
  };

  javascriptGenerator.forBlock['time_value'] = function (block) {
    return [JSON.stringify(block.getFieldValue('TIME')), javascriptGenerator.ORDER_ATOMIC];
  };

  javascriptGenerator.forBlock['datetime_value'] = function (block) {
    return [JSON.stringify(block.getFieldValue('DATETIME')), javascriptGenerator.ORDER_ATOMIC];
  };

  javascriptGenerator.forBlock['emoji_value'] = function (block) {
    return [JSON.stringify(block.getFieldValue('EMOJI')), javascriptGenerator.ORDER_ATOMIC];
  };

  javascriptGenerator.forBlock['money_value'] = function (block) {
    const amount = Number(block.getFieldValue('AMOUNT'));
    const code = String(Number.isFinite(amount) ? amount : 0);
    return [
      code,
      amount < 0 ? javascriptGenerator.ORDER_UNARY_NEGATION : javascriptGenerator.ORDER_ATOMIC,
    ];
  };

  javascriptGenerator.forBlock['table_column_menu'] = function (block) {
    const column = javascriptGenerator.quote_(block.getFieldValue('COLUMN'));
    return [column, javascriptGenerator.ORDER_ATOMIC];
  };

  javascriptGenerator.forBlock['table_row_value'] = function (block) {
    const column = value(block, 'COLUMN', '""');
    const api = block.getFieldValue('AS') === 'TEXT' ? 'getRowText' : 'getRowValue';
    return call(`${api}(${value(block, 'ROW', '""')}, ${column})`);
  };

  javascriptGenerator.forBlock['table_row_values'] = function (block) {
    const api = block.getFieldValue('AS') === 'TEXT' ? 'getRowTexts' : 'getRowValues';
    return call(`${api}(${value(block, 'ROW', '""')})`);
  };
}
