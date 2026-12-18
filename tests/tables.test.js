import { expect } from 'chai';
import * as Blockly from 'blockly';
import { compileFlockProject } from './utils/flockCompilerTestUtils.js';
import { toolbox, tableFlyoutBlocks } from '../toolbox.js';
import { EXAMPLES } from '../main/examples.js';
import {
  COLUMN_TYPES,
  NUMBER_FORMATS,
  columnSpec,
  liveTable,
  numberText,
  observeTables,
  registerTable,
  renameTable,
  resetTables,
  tableKey,
  tableRowText,
  typedCell,
} from '../api/tables.js';
import { cellText } from '../ui/tableCellText.js';
import { installTableLiveSync } from '../ui/tableLiveSync.js';
import { loadWorkspaceAndExecute } from '../main/files.js';
import { validateBlocklyJson } from '../main/projectJson.js';
import {
  defineTableBlocks,
  installTableColumnRenames,
  tableColumnWarningFor,
  tableStartDataWarningFor,
  tableValueWarningFor,
} from '../blocks/tables.js';
import {
  cellFromText,
  clearStartCells,
  columnTypeChoice,
  columnTypeChoices,
  configureStartColumn,
  deleteStartColumn,
  deleteStartRow,
  insertStartColumn,
  insertStartRow,
  moveStartColumn,
  moveStartRow,
  pasteStartCells,
  renameStartColumn,
  replaceStartData,
  setStartCell,
  setStartColumnType,
  sortStartRows,
  startColumnSpecs,
  startColumns,
  startData,
  startDataVersion,
  startRows,
  saveStartData,
  withSavedRowLimit,
} from '../blocks/tableData.js';
import { openTableEditor, openTableView } from '../ui/tableEditor.js';
import { freeTableName, importTableFile, tableNameFromFile } from '../ui/tableDrop.js';
import { TABLE_DISPLAYS, addTableDisplay } from '../ui/tableDisplays.js';
import { autosaveHeld } from '../main/autosaveHold.js';
import {
  AUTOSAVE_TABLE_MAX_ROWS,
  TABLE_CATEGORY_MAX_VALUES,
  TABLE_COLUMN_NAME_MAX_LENGTH,
} from '../config.js';
import {
  BOM,
  CSV_LIMITS,
  CsvImportError,
  csvFileName,
  csvTable,
  decodeCsv,
  guessHeader,
  isHeaderLine,
  parseClipboardText,
  parseCsv,
  regionDates,
  tableToCsv,
  tableToText,
} from '../main/tableCsv.js';
import enLocale from '../locale/en.js';
import esLocale from '../locale/es.js';

const text = (TEXT) => ({ shadow: { type: 'text', fields: { TEXT } } });
const num = (NUM) => ({ shadow: { type: 'math_number', fields: { NUM } } });
const list = (...items) => ({
  block: {
    type: 'lists_create_with',
    extraState: { itemCount: items.length },
    inputs: Object.fromEntries(items.map((item, i) => [`ADD${i}`, item])),
  },
});
const block = (type, { fields = {}, inputs = {}, next } = {}) => ({
  type,
  fields,
  inputs,
  ...(next && { next: { block: next } }),
});
const tableCreate = (VAR, columns, state = {}) => {
  const rows = (state.rows ?? []).map((row) =>
    columns.map((name) => {
      const i = (state.columns ?? columns).indexOf(name);
      return i === -1 ? '' : (row[i] ?? '');
    })
  );
  return {
    ...block('table_create', { fields: { VAR } }),
    extraState: { ...state, columns, rows },
  };
};
const chain = (...blocks) => blocks.reduceRight((next, b) => ({ ...b, next: { block: next } }));
const savedTable = (json, name) => {
  const workspace = new Blockly.Workspace();
  try {
    Blockly.serialization.workspaces.load(validateBlocklyJson(structuredClone(json)), workspace);
    const creator = workspace
      .getBlocksByType('table_create', false)
      .find((each) => each.getField('VAR')?.getText() === name);
    return structuredClone(startData(creator));
  } finally {
    workspace.dispose();
  }
};
const value = (b) => ({ block: b });
const table = (name) => ({ name });
const countVar = () => ({ type: 'variables_get', fields: { VAR: { name: 'count' } } });
const rowVar = () => ({ block: { type: 'variables_get', fields: { VAR: { name: 'row' } } } });
const rowValue = (column) => ({
  type: 'table_row_value',
  fields: {},
  inputs: { COLUMN: text(column), ROW: rowVar() },
});

const print = (textInput) =>
  block('print_text', {
    inputs: {
      TEXT: textInput,
      DURATION: num(1),
      COLOR: { shadow: { type: 'colour', fields: { COLOR: '#000000' } } },
    },
  });

const project = (...stacks) => ({
  blocks: {
    languageVersion: 0,
    blocks: stacks.map((stack, i) => ({
      ...block('start', { inputs: { DO: { block: stack } } }),
      x: 0,
      y: i * 200,
    })),
  },
});

const createBuildings = () => [
  tableCreate(table('Buildings'), ['Name', 'Height']),
  block('table_add_row', {
    fields: { TABLE: table('Buildings') },
    inputs: { VALUES: list(text('Burj Khalifa'), num(828)) },
  }),
  block('table_add_row', {
    fields: { TABLE: table('Buildings') },
    inputs: { VALUES: list(text('Merdeka 118'), num(679)) },
  }),
];

export function runTablesTests(flock) {
  const tableNamed = (name) =>
    [...(flock.tables?.values() ?? [])].find((each) => each.name === name) ?? null;
  describe('Tables @tables', function () {
    this.timeout(20000);
    let reported;
    let originalReport;

    beforeEach(function () {
      flock.tables = new Map();
      reported = [];
      originalReport = flock.reportBlockError;
      flock.reportBlockError = (problem) => reported.push(problem);
    });

    afterEach(function () {
      flock.reportBlockError = originalReport;
    });

    const keys = () => reported.map((problem) => problem.key);

    function makeShop() {
      flock.createTable('Shop', ['Name', 'Price']);
      flock.addTableRow('Shop', ['Apple', 0.5]);
      flock.addTableRow('Shop', ['Pear', 0.75]);
    }

    describe('API', function () {
      it('tells observers which tables changed, once per batch', async function () {
        const seen = [];
        const stop = observeTables((name) => seen.push(name));
        try {
          makeShop();
          flock.createTable('Other', ['A']);
          flock.getTableValue('Shop', 1, 'Name');
          await Promise.resolve();
          expect(seen).to.deep.equal(['Shop', 'Other']);
          seen.length = 0;
          flock.setTableValue('Shop', 1, 'Price', 1);
          flock.sortTable('Shop', 'Price', 'ASCENDING');
          flock.deleteTableRow('Shop', 1);
          await Promise.resolve();
          expect(seen).to.deep.equal(['Shop']);
          seen.length = 0;
          resetTables();
          await Promise.resolve();
          expect(seen).to.deep.equal([null]);
          expect(flock.tables.size).to.equal(0);
        } finally {
          stop();
        }
        flock.createTable('Shop', ['Name']);
        await Promise.resolve();
        expect(seen).to.deep.equal([null]);
      });

      it('does not rename a table onto one that already exists', function () {
        flock.createTable('Shop', ['Name']);
        flock.createTable('Stock', ['Count']);
        expect(renameTable('Shop', 'Stock')).to.equal(false);
        expect(flock.tables.get('Stock').columns).to.deep.equal(['Count']);
        expect(flock.tables.get('Shop').columns).to.deep.equal(['Name']);
        expect(renameTable('Shop', 'Store')).to.equal(true);
        expect(flock.tables.get('Store').columns).to.deep.equal(['Name']);
      });

      it('creates a table and returns its name', function () {
        expect(flock.createTable('Shop', ['Name', 'Price'])).to.equal('Shop');
        expect(flock.getTableRowCount('Shop')).to.equal(0);
      });

      it('cuts column names added by code and finds them by the long name', function () {
        const long = 'c'.repeat(150);
        const cut = 'c'.repeat(TABLE_COLUMN_NAME_MAX_LENGTH);
        flock.createTable('Shop', ['Item']);
        flock.addTableColumn('Shop', long);
        flock.addTableColumn('Shop', `${long}d`);
        expect(flock.getTableColumnNames('Shop')).to.deep.equal(['Item', cut]);
        flock.addTableRow('Shop', ['Apple', 'Red']);
        flock.setTableValue('Shop', 1, long, 'Green');
        expect(flock.getTableValue('Shop', 1, long)).to.equal('Green');
        expect(flock.getTableColumn('Shop', long)).to.deep.equal(['Green']);
        expect(flock.getRowValue(flock.getTableRow('Shop', 1), long)).to.equal('Green');
        expect(reported).to.deep.equal([]);
      });

      it('finds a column made unique past the limit by its full name', function () {
        const cut = 'c'.repeat(TABLE_COLUMN_NAME_MAX_LENGTH);
        flock.createTable('Shop', [cut, cut]);
        expect(flock.getTableColumnNames('Shop')).to.deep.equal([cut, `${cut} 2`]);
        flock.addTableRow('Shop', ['first', 'second']);
        expect(flock.getTableValue('Shop', 1, `${cut} 2`)).to.equal('second');
        expect(flock.getTableValue('Shop', 1, cut)).to.equal('first');
      });

      it('reads cells, columns, rows and the row count', function () {
        makeShop();
        expect(flock.getTableValue('Shop', 2, 'Name')).to.equal('Pear');
        expect(flock.getTableValue('Shop', 1, 'Price')).to.equal(0.5);
        expect(flock.getTableColumn('Shop', 'Price')).to.deep.equal([0.5, 0.75]);
        expect(flock.getTableRowCount('Shop')).to.equal(2);
        expect(reported).to.deep.equal([]);
      });

      it('changes a cell', function () {
        makeShop();
        flock.setTableValue('Shop', 1, 'Price', 0.6);
        expect(flock.getTableValue('Shop', 1, 'Price')).to.equal(0.6);
      });

      it('accepts a row number given as text', function () {
        makeShop();
        expect(flock.getTableValue('Shop', '2', 'Name')).to.equal('Pear');
      });

      it('gives a row that reads columns by name', function () {
        makeShop();
        const row = flock.getTableRow('Shop', 2);
        expect(flock.getRowValue(row, 'Name')).to.equal('Pear');
        expect(flock.getRowValue(row, 'Price')).to.equal(0.75);
        expect(tableRowText(row)).to.equal('Name: Pear, Price: 0.75');
        expect(reported).to.deep.equal([]);
      });

      it('gives a cell as the text the table shows', function () {
        flock.createTable(
          'Stats',
          ['Name', 'Share', 'Cost', 'Time', 'Size', 'Done', 'Note'],
          [
            ['Ann', 8.2, 1234.5, 250, 1.5, true, 0.1 + 0.2],
            ['Bo', '', '', '', '', false, ''],
          ],
          {
            Share: { type: 'number', format: 'percent' },
            Cost: { type: 'money', currency: 'GBP' },
            Time: { type: 'number', unit: 'ms' },
            Size: { type: 'number', places: 2 },
            Done: { type: 'checkbox' },
          }
        );
        const texts = ['Name', 'Share', 'Cost', 'Time', 'Size', 'Done', 'Note'].map((column) =>
          flock.getTableText('Stats', 1, column)
        );
        expect(texts).to.deep.equal([
          'Ann',
          '8.2%',
          '£1,234.50',
          '250 ms',
          '1.50',
          '☑',
          '0.3',
        ]);
        expect(flock.getTableText('Stats', 2, 'Done')).to.equal('☐');
        expect(flock.getTableText('Stats', 3, 'Done')).to.equal('');
        expect(keys()).to.deep.equal(['table_row_out_of_range']);
        reported.length = 0;
        expect(flock.getTableText('Stats', 2, 'Share')).to.equal('');
        const row = flock.getTableRow('Stats', 1);
        expect(flock.getRowText(row, 'Done')).to.equal('☑');
        expect(flock.getRowText(row, 'Share')).to.equal('8.2%');
        expect(flock.getRowText(row, 'Cost')).to.equal('£1,234.50');
        expect(flock.getRowTexts(row)).to.deep.equal(texts);
        expect(flock.getRowTexts('')).to.deep.equal([]);
        expect(flock.getTableValue('Stats', 1, 'Share')).to.equal(8.2);
        expect(reported).to.deep.equal([]);
      });

      it('reports a missing cell when asked for its text', function () {
        makeShop();
        expect(flock.getTableText('Shop', 1, 'Colour')).to.equal('');
        expect(flock.getRowText('', 'Name')).to.equal('');
        expect(flock.getRowText(flock.getTableRow('Shop', 1), 'Colour')).to.equal('');
        expect(keys()).to.deep.equal(['table_column_not_found', 'table_column_not_found']);
      });

      it('gives copies of columns and rows', function () {
        makeShop();
        flock.getTableColumn('Shop', 'Name').push('Plum');
        const row = flock.getTableRow('Shop', 1);
        expect(Object.isFrozen(row) && Object.isFrozen(row.values)).to.equal(true);
        flock.setTableValue('Shop', 1, 'Name', 'Changed');
        expect(flock.getRowValue(row, 'Name')).to.equal('Apple');
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Changed', 'Pear']);
      });

      it('reports a missing column in a row and values that are not rows', function () {
        makeShop();
        const row = flock.getTableRow('Shop', 1);
        expect(flock.getRowValue(row, 'Prise')).to.equal('');
        expect(flock.getRowValue(['Apple', 0.5], 'Name')).to.equal('');
        expect(flock.getRowValue(5, 'Name')).to.equal('');
        expect(keys()).to.deep.equal([
          'table_column_not_found',
          'table_not_a_row',
          'table_not_a_row',
        ]);
        expect(reported[0].values).to.deep.equal({ table: 'Shop', column: 'Prise' });
      });

      it("gives a row's values as a new list in column order", function () {
        makeShop();
        const values = flock.getRowValues(flock.getTableRow('Shop', 2));
        expect(values).to.deep.equal(['Pear', 0.75]);
        values.push('extra');
        expect(flock.getRowValues(flock.getTableRow('Shop', 2))).to.deep.equal(['Pear', 0.75]);
        expect(flock.getRowValues(['Pear', 0.75])).to.deep.equal([]);
        expect(flock.getRowValues('')).to.deep.equal([]);
        expect(keys()).to.deep.equal(['table_not_a_row']);
      });

      it('stays quiet when a row is missing because of an earlier problem', function () {
        makeShop();
        const row = flock.getTableRow('Shop', 10);
        expect(flock.getRowValue(row, 'Name')).to.equal('');
        expect(keys()).to.deep.equal(['table_row_out_of_range']);
      });

      it('empties a table that is made again and leaves it usable', function () {
        makeShop();
        flock.createTable('Shop', ['Item']);
        expect(flock.getTableRowCount('Shop')).to.equal(0);
        expect(reported).to.deep.equal([]);
        flock.addTableRow('Shop', ['Plum']);
        expect(flock.getTableValue('Shop', 1, 'Item')).to.equal('Plum');
        expect(flock.getTableRowCount('Shop')).to.equal(1);
        expect(reported).to.deep.equal([]);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal([]);
      });

      it('keeps only text, numbers and true/false in cells', function () {
        flock.createTable('Mixed', ['A', 'B', 'C', 'D', 'E']);
        flock.addTableRow('Mixed', ['x', 2, true, { a: 1 }, NaN]);
        expect([...flock.getTableRow('Mixed', 1).values]).to.deep.equal(['x', 2, true, '', '']);
      });

      it('reports a table that was never made', function () {
        expect(flock.getTableValue(undefined, 1, 'Name')).to.equal('');
        expect(keys()).to.deep.equal(['table_not_made']);
      });

      it('adds a column filled from a list or with blank cells', function () {
        makeShop();
        flock.addTableColumn('Shop', 'Stock', [3, 7]);
        flock.addTableColumn('Shop', 'Notes');
        expect(flock.getTableColumnNames('Shop')).to.deep.equal([
          'Name',
          'Price',
          'Stock',
          'Notes',
        ]);
        expect(flock.getTableColumn('Shop', 'Stock')).to.deep.equal([3, 7]);
        expect(flock.getTableColumn('Shop', 'Notes')).to.deep.equal(['', '']);
        expect([...flock.getTableRow('Shop', 2).values]).to.deep.equal(['Pear', 0.75, 7, '']);
        flock.addTableRow('Shop', ['Plum', 0.4, 1, 'new']);
        expect(flock.getTableValue('Shop', 3, 'Notes')).to.equal('new');
        expect(reported).to.deep.equal([]);
      });

      it('does nothing when the table already has the column', function () {
        makeShop();
        flock.addTableColumn('Shop', 'Stock', [3, 7]);
        flock.addTableColumn('Shop', 'Stock', [1, 2], { type: 'money', currency: 'GBP' });
        flock.addTableColumn('Shop', 'Name', ['a', 'b', 'c']);
        expect(flock.getTableColumnNames('Shop')).to.deep.equal(['Name', 'Price', 'Stock']);
        expect(flock.getTableColumn('Shop', 'Stock')).to.deep.equal([3, 7]);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Apple', 'Pear']);
        expect(keys()).to.deep.equal([]);
      });

      it('adds a column with a type and checks its values', function () {
        makeShop();
        flock.addTableColumn('Shop', 'Stock', ['3', 'lots'], { type: 'number' });
        flock.addTableColumn('Shop', 'Cost', undefined, { type: 'money', currency: 'GBP' });
        expect(flock.getTableColumn('Shop', 'Stock')).to.deep.equal([3, 'lots']);
        expect(keys()).to.deep.equal(['table_value_not_number']);
        flock.setTableValue('Shop', 1, 'Cost', '£1.50');
        expect(flock.getTableValue('Shop', 1, 'Cost')).to.equal(1.5);
      });

      it('reports a column list of the wrong length and a missing table', function () {
        makeShop();
        flock.addTableColumn('Shop', 'Stock', [3]);
        flock.addTableColumn('Nope', 'Stock');
        expect(flock.getTableColumn('Shop', 'Stock')).to.deep.equal([3, '']);
        expect(keys()).to.deep.equal(['table_column_length', 'table_not_found']);
        expect(reported[0].values).to.deep.equal({ table: 'Shop', given: 1, count: 2 });
      });

      it('replaces all the values in a column', function () {
        makeShop();
        flock.setTableColumn('Shop', 'Price', [1, 2]);
        expect(flock.getTableColumn('Shop', 'Price')).to.deep.equal([1, 2]);
        flock.setTableColumn('Shop', 'Price', [5]);
        flock.setTableColumn('Shop', 'Colour', [1, 2]);
        flock.setTableColumn('Nope', 'Price', [1, 2]);
        expect(flock.getTableColumn('Shop', 'Price')).to.deep.equal([5, '']);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Apple', 'Pear']);
        expect(keys()).to.deep.equal([
          'table_column_length',
          'table_column_not_found',
          'table_not_found',
        ]);
      });

      it('deletes a column and its values from every row', function () {
        makeShop();
        flock.addTableColumn('Shop', 'Stock', [3, 7]);
        const before = flock.getTableRow('Shop', 1);
        flock.deleteTableColumn('Shop', 'Price');
        expect(flock.getTableColumnNames('Shop')).to.deep.equal(['Name', 'Stock']);
        expect([...flock.getTableRow('Shop', 2).values]).to.deep.equal(['Pear', 7]);
        expect(flock.getRowValue(before, 'Price')).to.equal(0.5);
        flock.addTableRow('Shop', ['Plum', 1]);
        expect(flock.getTableColumn('Shop', 'Stock')).to.deep.equal([3, 7, 1]);
        flock.deleteTableColumn('Shop', 'Price');
        flock.deleteTableColumn('Nope', 'Name');
        expect(keys()).to.deep.equal(['table_column_not_found', 'table_not_found']);
      });

      it('gives a copy of the column names', function () {
        makeShop();
        const names = flock.getTableColumnNames('Shop');
        names.push('Extra');
        expect(flock.getTableColumnNames('Shop')).to.deep.equal(['Name', 'Price']);
        expect(flock.getTableColumnNames('Nope')).to.deep.equal([]);
        expect(keys()).to.deep.equal(['table_not_found']);
      });

      it('reports a missing table', function () {
        expect(flock.getTableColumn('Nope', 'Name')).to.deep.equal([]);
        expect(flock.getTableRowCount('Nope')).to.equal(0);
        expect(keys()).to.deep.equal(['table_not_found', 'table_not_found']);
        expect(reported[0].values).to.deep.equal({ table: 'Nope' });
      });

      it('reports a missing column', function () {
        makeShop();
        expect(flock.getTableValue('Shop', 1, 'Prise')).to.equal('');
        expect(reported[0]).to.include({ key: 'table_column_not_found' });
        expect(reported[0].values).to.deep.equal({ table: 'Shop', column: 'Prise' });
      });

      it('reports rows out of range for empty, one-row and longer tables', function () {
        flock.createTable('Empty', ['A']);
        flock.getTableRow('Empty', 1);
        flock.createTable('One', ['A']);
        flock.addTableRow('One', ['x']);
        flock.getTableRow('One', 2);
        makeShop();
        expect(flock.getTableValue('Shop', 8, 'Name')).to.equal('');
        flock.getTableRow('Shop', -1);
        flock.getTableRow('Shop', 0.5);
        expect(keys()).to.deep.equal([
          'table_no_rows',
          'table_row_out_of_range_one',
          'table_row_out_of_range',
          'table_row_out_of_range',
          'table_row_out_of_range',
        ]);
        expect(reported[2].values).to.deep.equal({ table: 'Shop', count: 2, row: '8' });
      });

      it('reports row 0 as the header row', function () {
        makeShop();
        expect(flock.getTableValue('Shop', 0, 'Name')).to.equal('');
        flock.setTableValue('Shop', 0, 'Name', 'x');
        flock.insertTableRow('Shop', 0, ['Fig']);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Apple', 'Pear']);
        expect(keys()).to.deep.equal(['table_row_header', 'table_row_header', 'table_row_header']);
        expect(reported[0].values).to.deep.equal({ table: 'Shop' });
      });

      it('pads a short row and drops extra values', function () {
        flock.createTable('Shop', ['Name', 'Price', 'Stock']);
        flock.addTableRow('Shop', ['Apple']);
        flock.addTableRow('Shop', ['Pear', 1, 2, 3]);
        expect([...flock.getTableRow('Shop', 1).values]).to.deep.equal(['Apple', '', '']);
        expect([...flock.getTableRow('Shop', 2).values]).to.deep.equal(['Pear', 1, 2]);
        expect(keys()).to.deep.equal(['table_row_length', 'table_row_length']);
        expect(reported[0].values).to.deep.equal({ table: 'Shop', given: 1, count: 3 });
      });

      it('renames repeated column names', function () {
        flock.createTable('Shop', ['Name', 'Name', 'Name']);
        flock.addTableRow('Shop', ['a', 'b', 'c']);
        expect(flock.getTableColumn('Shop', 'Name 3')).to.deep.equal(['c']);
        expect(keys()).to.deep.equal(['table_duplicate_column', 'table_duplicate_column']);
        expect(reported[0].values).to.deep.equal({
          table: 'Shop',
          column: 'Name',
          renamed: 'Name 2',
        });
      });

      it('changes nothing when setting a missing row or column', function () {
        makeShop();
        flock.setTableValue('Shop', 6, 'Name', 'x');
        flock.setTableValue('Shop', 1, 'Colour', 'x');
        expect([...flock.getTableRow('Shop', 1).values]).to.deep.equal(['Apple', 0.5]);
        expect(keys()).to.deep.equal(['table_row_out_of_range', 'table_column_not_found']);
      });

      it('inserts a row at a number and moves the later rows down', function () {
        makeShop();
        flock.insertTableRow('Shop', 2, ['Plum', 0.4]);
        flock.insertTableRow('Shop', 1, ['Fig', 1]);
        flock.insertTableRow('Shop', 5, ['Kiwi']);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal([
          'Fig',
          'Apple',
          'Plum',
          'Pear',
          'Kiwi',
        ]);
        expect(flock.getTableColumn('Shop', 'Price')).to.deep.equal([1, 0.5, 0.4, 0.75, '']);
        flock.insertTableRow('Shop', 7, ['Lime', 2]);
        flock.insertTableRow('Shop', -1, ['Lime', 2]);
        expect(flock.getTableRowCount('Shop')).to.equal(5);
        expect(keys()).to.deep.equal([
          'table_row_length',
          'table_row_out_of_range',
          'table_row_out_of_range',
        ]);
      });

      it('inserts the first row of an empty table at 1', function () {
        flock.createTable('Shop', ['Name']);
        flock.insertTableRow('Shop', 2, ['Fig']);
        flock.insertTableRow('Shop', 1, ['Fig']);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Fig']);
        expect(keys()).to.deep.equal(['table_no_rows']);
      });

      it('replaces all the values in a row', function () {
        makeShop();
        flock.setTableRow('Shop', 2, ['Plum', 0.4]);
        flock.setTableRow('Shop', 1, ['Fig']);
        flock.setTableRow('Shop', 3, ['Kiwi', 1]);
        flock.setTableRow('Nope', 1, ['Kiwi', 1]);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Fig', 'Plum']);
        expect(flock.getTableColumn('Shop', 'Price')).to.deep.equal(['', 0.4]);
        expect(keys()).to.deep.equal([
          'table_row_length',
          'table_row_out_of_range',
          'table_not_found',
        ]);
      });

      it('deletes one row and moves the later rows up', function () {
        makeShop();
        flock.addTableRow('Shop', ['Plum', 0.4]);
        flock.deleteTableRow('Shop', 2);
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Apple', 'Plum']);
        flock.deleteTableRow('Shop', 6);
        expect(flock.getTableRowCount('Shop')).to.equal(2);
        expect(keys()).to.deep.equal(['table_row_out_of_range']);
      });

      it('deletes all rows and keeps the columns', function () {
        makeShop();
        flock.deleteAllTableRows('Shop');
        expect(flock.getTableRowCount('Shop')).to.equal(0);
        flock.addTableRow('Shop', ['Plum', 0.4]);
        expect(flock.getTableValue('Shop', 1, 'Price')).to.equal(0.4);
        flock.deleteAllTableRows('Nope');
        expect(keys()).to.deep.equal(['table_not_found']);
      });

      it('picks the first, last and a random row', function () {
        makeShop();
        flock.addTableRow('Shop', ['Plum', 0.4]);
        expect(flock.getRowValue(flock.pickTableRow('Shop', 'first'), 'Name')).to.equal('Apple');
        const last = flock.pickTableRow('Shop', 'last');
        expect(flock.getRowValue(last, 'Name')).to.equal('Plum');
        expect(last.number).to.equal(3);
        const seen = new Set();
        for (let i = 0; i < 60; i++) seen.add(flock.pickTableRow('Shop', 'random').number);
        expect([...seen].sort()).to.deep.equal([1, 2, 3]);
        expect(reported).to.deep.equal([]);
      });

      it('reports picking a row from an empty table', function () {
        flock.createTable('Empty', ['A']);
        expect(flock.pickTableRow('Empty', 'first')).to.equal('');
        expect(flock.pickTableRow('Empty', 'random')).to.equal('');
        expect(flock.pickTableRow('Nope', 'last')).to.equal('');
        expect(keys()).to.deep.equal(['table_empty', 'table_empty', 'table_not_found']);
        expect(reported[0].values).to.deep.equal({ table: 'Empty' });
      });

      it('finds the first or last row with a value in a column', function () {
        makeShop();
        flock.addTableRow('Shop', ['Pear', 0.8]);
        expect(flock.findTableRow('Shop', 'Name', 'Pear')).to.equal(2);
        expect(flock.findTableRow('Shop', 'Price', 0.5)).to.equal(1);
        expect(flock.findTableRow('Shop', 'Price', '0.75')).to.equal(2);
        expect(flock.findTableRow('Shop', 'Name', 'pear')).to.equal(-1);
        expect(flock.findTableRow('Shop', 'Name', 'Plum')).to.equal(-1);
        expect(flock.findTableRow('Shop', 'Name', 'Pear', 'last')).to.equal(3);
        expect(flock.findTableRow('Shop', 'Name', 'Apple', 'last')).to.equal(1);
        expect(flock.findTableRow('Shop', 'Name', 'Plum', 'last')).to.equal(-1);
        expect(reported).to.deep.equal([]);
      });

      it('reports finding in a missing table or column', function () {
        makeShop();
        expect(flock.findTableRow('Nope', 'Name', 'Pear')).to.equal(-1);
        expect(flock.findTableRow('Shop', 'Colour', 'red')).to.equal(-1);
        expect(keys()).to.deep.equal(['table_not_found', 'table_column_not_found']);
      });

      it('sorts rows by a column of numbers', function () {
        flock.createTable('Scores', ['Name', 'Score']);
        for (const [name, score] of [
          ['Ana', 10],
          ['Ben', 9],
          ['Cy', -2],
          ['Di', 0.5],
          ['Ed', '100'],
        ]) {
          flock.addTableRow('Scores', [name, score]);
        }
        flock.sortTable('Scores', 'Score', 'ASCENDING');
        expect(flock.getTableColumn('Scores', 'Name')).to.deep.equal([
          'Cy',
          'Di',
          'Ben',
          'Ana',
          'Ed',
        ]);
        flock.sortTable('Scores', 'Score', 'DESCENDING');
        expect(flock.getTableColumn('Scores', 'Name')).to.deep.equal([
          'Ed',
          'Ana',
          'Ben',
          'Di',
          'Cy',
        ]);
        expect(reported).to.deep.equal([]);
      });

      it('sorts text ignoring capitals, keeps ties in order and puts numbers first', function () {
        flock.createTable('Pets', ['Name', 'Kind']);
        for (const [name, kind] of [
          ['rex', 'dog'],
          ['Ace', 'cat'],
          ['bo', 'dog'],
          ['pet 10', 'fish'],
          ['pet 2', 'fish'],
          [7, 'cat'],
        ]) {
          flock.addTableRow('Pets', [name, kind]);
        }
        flock.sortTable('Pets', 'Name', 'ASCENDING');
        expect(flock.getTableColumn('Pets', 'Name')).to.deep.equal([
          7,
          'Ace',
          'bo',
          'pet 2',
          'pet 10',
          'rex',
        ]);
        flock.sortTable('Pets', 'Kind', 'ASCENDING');
        expect(flock.getTableColumn('Pets', 'Name')).to.deep.equal([
          7,
          'Ace',
          'bo',
          'rex',
          'pet 2',
          'pet 10',
        ]);
        flock.sortTable('Pets', 'Name', 'DESCENDING');
        expect(flock.getTableColumn('Pets', 'Name')).to.deep.equal([
          'rex',
          'pet 10',
          'pet 2',
          'bo',
          'Ace',
          7,
        ]);
      });

      it('shuffles the rows into a random order and keeps every row whole', function () {
        flock.createTable('Pets', ['Name', 'Legs']);
        for (const [name, legs] of [
          ['rex', 4],
          ['tweet', 2],
          ['nemo', 0],
          ['spider', 8],
        ]) {
          flock.addTableRow('Pets', [name, legs]);
        }
        const original = Math.random;
        const picks = [0, 0, 0];
        Math.random = () => picks.shift();
        try {
          flock.shuffleTable('Pets');
        } finally {
          Math.random = original;
        }
        expect(flock.getTableColumn('Pets', 'Name')).to.deep.equal([
          'tweet',
          'nemo',
          'spider',
          'rex',
        ]);
        expect(flock.getTableColumn('Pets', 'Legs')).to.deep.equal([2, 0, 8, 4]);
        flock.shuffleTable('Nope');
        expect(keys()).to.deep.equal(['table_not_found']);
      });

      it('puts blank cells last in both directions', function () {
        flock.createTable('Scores', ['Name', 'Score']);
        for (const [name, score] of [
          ['Ana', ''],
          ['Ben', 3],
          ['Cy', 1],
        ]) {
          flock.addTableRow('Scores', [name, score]);
        }
        flock.sortTable('Scores', 'Score', 'ASCENDING');
        expect(flock.getTableColumn('Scores', 'Name')).to.deep.equal(['Cy', 'Ben', 'Ana']);
        flock.sortTable('Scores', 'Score', 'DESCENDING');
        expect(flock.getTableColumn('Scores', 'Name')).to.deep.equal(['Ben', 'Cy', 'Ana']);
      });

      it('reports sorting a missing table or column and changes nothing', function () {
        makeShop();
        flock.sortTable('Nope', 'Name', 'ASCENDING');
        flock.sortTable('Shop', 'Colour', 'DESCENDING');
        expect(flock.getTableColumn('Shop', 'Name')).to.deep.equal(['Apple', 'Pear']);
        expect(keys()).to.deep.equal(['table_not_found', 'table_column_not_found']);
      });
    });

    describe('generators', function () {
      it('generates code that passes the code check', function () {
        const code = compileFlockProject(
          project(
            chain(
              ...createBuildings(),
              block('table_set_value', {
                fields: { TABLE: table('Buildings') },
                inputs: { ROW: num(0), COLUMN: text('Height'), VALUE: num(830) },
              }),
              print(
                value(
                  block('table_get_value', {
                    fields: { TABLE: table('Buildings') },
                    inputs: { ROW: num(1), COLUMN: text('Name') },
                  })
                )
              ),
              print(
                value(
                  block('table_get_row', {
                    fields: { TABLE: table('Buildings') },
                    inputs: { ROW: num(0) },
                  })
                )
              ),
              print(
                value(
                  block('table_get_column', {
                    fields: { TABLE: table('Buildings') },
                    inputs: { COLUMN: text('Name') },
                  })
                )
              ),
              print(value(block('table_row_count', { fields: { TABLE: table('Buildings') } }))),
              block('table_delete_row', {
                fields: { MODE: 'ROW', TABLE: table('Buildings') },
                inputs: { ROW: num(1) },
              }),
              block('table_delete_row', {
                fields: { MODE: 'ALL', TABLE: table('Buildings') },
                inputs: { ROW: num(0) },
              })
            )
          )
        );
        expect(code, code).to.match(/Buildings = useTable\("Buildings", "Buildings__[^"]{20}"\);/);
        expect(code, code).to.include("addTableRow(Buildings, ['Burj Khalifa', 828]);");
        expect(code, code).to.include("setTableValue(Buildings, 0, 'Height', 830);");
        expect(code, code).to.include('deleteTableRow(Buildings, 1);');
        expect(code, code).to.include('deleteAllTableRows(Buildings);');
        expect(code, code).to.include("getTableValue(Buildings, 1, 'Name')");
        expect(code, code).to.include('getTableRow(Buildings, 0)');
        expect(code, code).to.include("getTableColumn(Buildings, 'Name')");
        expect(code, code).to.include('getTableRowCount(Buildings)');
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('generates picking, finding and sorting rows', function () {
        const pick = (MODE) =>
          print(
            value(
              block('table_get_row', {
                fields: { MODE, TABLE: table('Buildings') },
                inputs: { ROW: num(3) },
              })
            )
          );
        const code = compileFlockProject(
          project(
            chain(
              ...createBuildings(),
              pick('FIRST'),
              pick('LAST'),
              pick('RANDOM'),
              print(
                value(
                  block('table_find_row', {
                    fields: { TABLE: table('Buildings') },
                    inputs: { COLUMN: text('Name'), VALUE: text('Merdeka 118') },
                  })
                )
              ),
              print(
                value(
                  block('table_find_row', {
                    fields: { WHERE: 'LAST', TABLE: table('Buildings') },
                    inputs: { COLUMN: text('Height'), VALUE: num(828) },
                  })
                )
              ),
              block('table_sort', {
                fields: { TABLE: table('Buildings'), ORDER: 'DESCENDING' },
                inputs: { COLUMN: text('Height') },
              }),
              block('table_sort', {
                fields: { TABLE: table('Buildings'), ORDER: 'ASCENDING' },
                inputs: { COLUMN: text('Name') },
              }),
              block('table_sort', {
                fields: { TABLE: table('Buildings'), ORDER: 'RANDOM' },
                inputs: { COLUMN: text('Floors') },
              })
            )
          )
        );
        expect(code, code).to.include("pickTableRow(Buildings, 'first')");
        expect(code, code).to.include("pickTableRow(Buildings, 'last')");
        expect(code, code).to.include("pickTableRow(Buildings, 'random')");
        expect(code, code).not.to.include('getTableRow(Buildings, 3)');
        expect(code, code).to.include("findTableRow(Buildings, 'Name', 'Merdeka 118', 'first')");
        expect(code, code).to.include("findTableRow(Buildings, 'Height', 828, 'last')");
        expect(code, code).to.include("sortTable(Buildings, 'Height', 'DESCENDING');");
        expect(code, code).to.include("sortTable(Buildings, 'Name', 'ASCENDING');");
        expect(code, code).to.include('shuffleTable(Buildings);');
        expect(code, code).not.to.include('Floors');
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('generates reading a cell as text', function () {
        const code = compileFlockProject(
          project(
            chain(
              ...createBuildings(),
              print(
                value(
                  block('table_get_value', {
                    fields: { AS: 'TEXT', TABLE: table('Buildings') },
                    inputs: { ROW: num(1), COLUMN: text('Height') },
                  })
                )
              )
            )
          )
        );
        expect(code, code).to.include("getTableText(Buildings, 1, 'Height')");
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('generates adding a column with a type', function () {
        const code = compileFlockProject(
          project(
            chain(
              ...createBuildings(),
              block('table_add_column', {
                fields: { TABLE: table('Buildings'), TYPE: 'NUMBER' },
                inputs: { NAME: text('Floors'), VALUES: list(num(163), num(118)) },
              }),
              block('table_add_column', {
                fields: { TABLE: table('Buildings'), TYPE: 'MONEY_GBP' },
                inputs: { NAME: text('Cost') },
              }),
              block('table_add_column', {
                fields: { TABLE: table('Buildings'), TYPE: 'NUMBER', PLACES: '1', UNIT: 'm' },
                inputs: { NAME: text('Width') },
              })
            )
          )
        );
        expect(code, code).to.include(
          `addTableColumn(Buildings, 'Width', undefined, {"type":"number","places":1,"unit":"m"});`
        );
        expect(code, code).to.include(
          `addTableColumn(Buildings, 'Floors', [163, 118], {"type":"number"});`
        );
        expect(code, code).to.include(
          `addTableColumn(Buildings, 'Cost', undefined, {"type":"money","currency":"GBP"});`
        );
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('offers the same column types in the add column block as the table editor', function () {
        const values = columnTypeChoices().map(([, value]) => value);
        const formats = NUMBER_FORMATS.map((format) => `NUMBER_${format.toUpperCase()}`);
        expect(values).to.deep.equal([
          'ANY',
          ...COLUMN_TYPES.flatMap((type) => {
            if (type === 'money') return ['MONEY_USD', 'MONEY_GBP', 'MONEY_EUR'];
            return type === 'number' ? ['NUMBER', ...formats] : [type.toUpperCase()];
          }),
        ]);
        expect(values.map((value) => columnTypeChoice(value))).to.deep.equal([
          null,
          ...COLUMN_TYPES.flatMap((type) => {
            if (type === 'money') {
              return ['USD', 'GBP', 'EUR'].map((currency) => ({ type, currency }));
            }
            if (type === 'number') {
              return [{ type }, ...NUMBER_FORMATS.map((format) => ({ type, format }))];
            }
            return [{ type }];
          }),
        ]);
      });

      it('builds number columns with decimal places and units from the add column block', function () {
        expect(columnTypeChoice('NUMBER', '2', ' ms ')).to.deep.equal({
          type: 'number',
          places: 2,
          unit: 'ms',
        });
        expect(columnTypeChoice('NUMBER_PERCENT', '1', 'ms')).to.deep.equal({
          type: 'number',
          format: 'percent',
          places: 1,
        });
        expect(columnTypeChoice('NUMBER_TALLY', '2', 'ms')).to.deep.equal({
          type: 'number',
          format: 'tally',
        });
        expect(columnTypeChoice('NUMBER', 'ANY', '')).to.deep.equal({ type: 'number' });
        expect(columnTypeChoice('DATE', '2', 'ms')).to.deep.equal({ type: 'date' });
        expect(columnTypeChoice('NUMBER_ODD')).to.equal(null);
      });

      it('generates adding a column with and without values and reading column names', function () {
        const code = compileFlockProject(
          project(
            chain(
              ...createBuildings(),
              block('table_add_column', {
                fields: { TABLE: table('Buildings') },
                inputs: { NAME: text('Floors'), VALUES: list(num(163), num(118)) },
              }),
              block('table_add_column', {
                fields: { TABLE: table('Buildings') },
                inputs: { NAME: text('City') },
              }),
              print(value(block('table_column_names', { fields: { TABLE: table('Buildings') } }))),
              block('table_set_column', {
                fields: { TABLE: table('Buildings') },
                inputs: { COLUMN: text('Height'), VALUES: list(num(1), num(2)) },
              }),
              block('table_delete_column', {
                fields: { TABLE: table('Buildings') },
                inputs: { COLUMN: text('City') },
              })
            )
          )
        );
        expect(code, code).to.include("addTableColumn(Buildings, 'Floors', [163, 118]);");
        expect(code, code).to.include("addTableColumn(Buildings, 'City');");
        expect(code, code).to.include('getTableColumnNames(Buildings)');
        expect(code, code).to.include("setTableColumn(Buildings, 'Height', [1, 2]);");
        expect(code, code).to.include("deleteTableColumn(Buildings, 'City');");
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('generates adding a row at a number and setting a whole row', function () {
        const pair = list(text('Taipei 101'), num(508));
        const code = compileFlockProject(
          project(
            chain(
              ...createBuildings(),
              block('table_add_row', {
                fields: { TABLE: table('Buildings'), POSITION: 'ROW' },
                inputs: { ROW: num(1), VALUES: pair },
              }),
              block('table_add_row', {
                fields: { TABLE: table('Buildings'), POSITION: 'END' },
                inputs: { ROW: num(7), VALUES: pair },
              }),
              block('table_set_row', {
                fields: { TABLE: table('Buildings') },
                inputs: { ROW: num(2), VALUES: pair },
              })
            )
          )
        );
        expect(code, code).to.include("insertTableRow(Buildings, 1, ['Taipei 101', 508]);");
        expect(code, code).to.include("addTableRow(Buildings, ['Taipei 101', 508]);");
        expect(code, code).not.to.include('insertTableRow(Buildings, 7');
        expect(code, code).to.include("setTableRow(Buildings, 2, ['Taipei 101', 508]);");
        expect(code, code).to.include("addTableRow(Buildings, ['Burj Khalifa', 828]);");
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('loads a saved row getter with no mode as a numbered row', function () {
        const code = compileFlockProject(
          project(
            print(
              value(
                block('table_get_row', {
                  fields: { TABLE: table('Buildings') },
                  inputs: { ROW: num(1) },
                })
              )
            )
          )
        );
        expect(code, code).to.include('getTableRow(Buildings, 1)');
      });

      it('puts each row and its number in the loop variables', function () {
        const loop = block('table_for_each_row', {
          fields: { VAR: { name: 'row' }, INDEX: { name: 'count' }, TABLE: table('A') },
          inputs: {
            DO: {
              block: chain(print(value(rowValue('x'))), print(value(countVar()))),
            },
          },
        });
        const code = compileFlockProject(project(loop));
        expect(code, code).to.include(
          'for (let row_index = 1; row_index <= getTableRowCount(A); row_index++)'
        );
        expect(code, code).to.include('row = getTableRow(A, row_index);');
        expect(code, code).to.include('count = row_index;');
        expect(code, code).to.include("getRowValue(row, 'x')");
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('gives the row when one variable is picked for both the row and its number', function () {
        const loop = block('table_for_each_row', {
          fields: { VAR: { name: 'row' }, INDEX: { name: 'row' }, TABLE: table('A') },
          inputs: { DO: { block: print(value(rowValue('x'))) } },
        });
        const code = compileFlockProject(project(loop));
        expect(code, code).to.include('row = getTableRow(A, row_index);');
        expect(code, code).not.to.match(/row = row_index/);
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });
    });

    describe('running projects', function () {
      let printed;
      let originalPrintText;

      before(async function () {
        await flock.disposeOldScene();
      });

      beforeEach(function () {
        printed = [];
        originalPrintText = flock.printText;
        flock.printText = ({ text: shown }) => printed.push(shown);
      });

      afterEach(function () {
        flock.printText = originalPrintText;
      });

      const run = (json) => flock.runCode(compileFlockProject(json), { focusCanvas: false });
      const waitForPrints = async (count) => {
        for (let i = 0; i < 100 && printed.length < count; i++) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      };

      it('loops over rows with their numbers and reads whole columns', async function () {
        const loop = block('table_for_each_row', {
          fields: { VAR: { name: 'row' }, INDEX: { name: 'count' }, TABLE: table('Buildings') },
          inputs: {
            DO: {
              block: chain(print(value(rowValue('Name'))), print(value(countVar()))),
            },
          },
        });
        const tallest = print(
          value(
            block('math_on_list', {
              fields: { OP: 'MAX' },
              inputs: {
                LIST: value(
                  block('table_get_column', {
                    fields: { TABLE: table('Buildings') },
                    inputs: { COLUMN: text('Height') },
                  })
                ),
              },
            })
          )
        );
        await run(project(chain(...createBuildings(), loop, tallest)));
        await waitForPrints(5);
        expect(printed).to.deep.equal(['Burj Khalifa', 1, 'Merdeka 118', 2, 828]);
      });

      it('copies rows into another table with their values', async function () {
        const copy = tableCreate(table('Copy'), ['Name', 'Height']);
        const loop = block('table_for_each_row', {
          fields: { VAR: { name: 'row' }, INDEX: { name: 'count' }, TABLE: table('Buildings') },
          inputs: {
            DO: {
              block: block('table_add_row', {
                fields: { TABLE: table('Copy') },
                inputs: { VALUES: value(block('table_row_values', { inputs: { ROW: rowVar() } })) },
              }),
            },
          },
        });
        const last = print(
          value(
            block('table_get_value', {
              fields: { TABLE: table('Copy') },
              inputs: { ROW: num(2), COLUMN: text('Name') },
            })
          )
        );
        await run(project(chain(...createBuildings(), copy, loop, last)));
        await waitForPrints(1);
        expect(printed).to.deep.equal(['Merdeka 118']);
        expect(tableNamed('Copy').rows.map((row) => row[1])).to.deep.equal([828, 679]);
      });

      it('still visits every row when one variable is picked for both', async function () {
        const loop = block('table_for_each_row', {
          fields: { VAR: { name: 'row' }, INDEX: { name: 'row' }, TABLE: table('Buildings') },
          inputs: { DO: { block: print(value(rowValue('Name'))) } },
        });
        await run(project(chain(...createBuildings(), loop)));
        await waitForPrints(2);
        expect(printed).to.deep.equal(['Burj Khalifa', 'Merdeka 118']);
      });

      it('starts each run with no tables', async function () {
        await run(project(chain(...createBuildings())));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(tableNamed('Buildings')).to.not.equal(null);
        reported = [];
        await run(
          project(print(value(block('table_row_count', { fields: { TABLE: table('Buildings') } }))))
        );
        await waitForPrints(1);
        expect(tableNamed('Buildings')).to.equal(null);
        expect(printed).to.deep.equal([0]);
        expect(keys()).to.include('table_not_found');
      });
    });

    describe('tallest buildings example', function () {
      it('compiles to code that passes the code check and uses the table', async function () {
        const res = await fetch('/examples/tallest_buildings_tables.flock');
        const code = compileFlockProject(await res.json());
        expect(code).to.include('useTable("Buildings"');
        expect(code).to.include("getTableColumn(Buildings, 'Height')");
        expect(code).not.to.match(/lists_split|\bcompleted\b|\bstarted\b/);
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      async function runExample(edit = (json) => json) {
        const original = {
          wait: flock.wait,
          glideTo: flock.glideTo,
          printText: flock.printText,
          broadcastEvent: flock.broadcastEvent,
        };
        const printed = [];
        const events = [];
        flock.wait = (seconds) => original.wait.call(flock, seconds / 20);
        flock.glideTo = async () => {};
        flock.printText = ({ text: shown }) => printed.push(shown);
        flock.broadcastEvent = (name) => {
          events.push(name);
          return original.broadcastEvent.call(flock, name);
        };
        try {
          await flock.disposeOldScene();
          const res = await fetch('/examples/tallest_buildings_tables.flock');
          const code = compileFlockProject(edit(await res.json()));
          await flock.runCode(code, { focusCanvas: false });
          for (let i = 0; i < 400 && !events.includes('side'); i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return {
            names: printed.filter((shown) => shown !== "World's tallest buildings "),
            events,
            problems: keys(),
          };
        } finally {
          Object.assign(flock, original);
          await flock.disposeOldScene();
        }
      }

      function removeRow(json, name) {
        const visit = (holder) => {
          const b = holder?.block;
          if (!b) return;
          if (b.type === 'table_create') {
            b.extraState.rows = b.extraState.rows.filter((row) => row[0] !== name);
          }
          Object.values(b.inputs ?? {}).forEach(visit);
          visit(b.next);
        };
        json.blocks.blocks.forEach((top) => visit({ block: top }));
        return json;
      }

      it('runs the timeline in start order and reaches the side tour @slow', async function () {
        this.timeout(60000);
        const { names, events, problems } = await runExample();
        expect(names).to.deep.equal([
          'Makkah Royal Clock Tower',
          'Burj Khalifa',
          'Shanghai Tower',
          'Ping An Finance Center',
          'Merdeka 118',
        ]);
        expect(events).to.include('side');
        expect(problems).to.deep.equal([]);
      });

      it('still reaches the side tour when the last building is removed @slow', async function () {
        this.timeout(60000);
        const { names, events, problems } = await runExample((json) =>
          removeRow(json, 'Merdeka 118')
        );
        expect(names).not.to.include('Merdeka 118');
        expect(names).to.have.length(4);
        expect(events).to.include('side');
        expect(problems).to.deep.equal([]);
      });
    });

    describe('letter frequency example', function () {
      it('prepares Letters from the 26 saved rows of English letters', async function () {
        const res = await fetch('/examples/letter_frequency.flock');
        const json = await res.json();
        const code = compileFlockProject(json);
        const data = savedTable(json, 'English letters');
        const { rows } = data;
        expect(rows).to.have.length(26);
        expect(rows[0]).to.deep.equal(['A', 8.2, 'vowel']);
        expect(data.types).to.deep.equal({ Frequency: { type: 'number', format: 'percent' } });
        expect(rows.every(([, frequency]) => typeof frequency === 'number')).to.equal(true);
        expect(
          rows.every(([letter, , type]) => type === ('AEIOU'.includes(letter) ? 'vowel' : 'consonant')),
        ).to.equal(true);
        expect(data.columns).to.include('Type');
        expect(code).to.match(/Letters = copyTable\("Letters", \w+, "Letters__[^"]{20}"\);/);
        expect(code).to.match(/addTableColumn\(Letters, ['"]Colour['"]\)/);
        expect(code).to.match(/getRowText\(\w+, 'Frequency'\)/);
        expect(code).not.to.include("'%'");
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });
    });

    describe('reaction time example', function () {
      it('works out seconds, rating and colour before adding each row', async function () {
        const res = await fetch('/examples/reaction_time.flock');
        const json = await res.json();
        const code = compileFlockProject(json);
        expect(code).to.match(/Reactions = useTable\("Reactions", "Reactions__[^"]{20}"\);/);
        expect(savedTable(json, 'Reactions')).to.deep.equal({
          columns: ['Try', 'Milliseconds', 'Seconds', 'Rating', 'Colour'],
          rows: [],
          types: {
            Milliseconds: { type: 'number', unit: 'ms' },
            Seconds: { type: 'number', unit: 's' },
            Colour: { type: 'color' },
          },
        });
        expect(code).to.match(/addTableRow\(Reactions, \[\w+, \w+, \w+, \w+, \w+\]\)/);
        expect(code).to.match(/addTableRow\(Reactions, \['Average', \w+, \w+, \w+, \w+\]\)/);
        expect(code).not.to.match(/insertTableRow\(Reactions/);
        expect(code).to.match(/getTableColumn\(Reactions, 'Milliseconds'\)/);
        expect(code).to.match(/getTableText\(Reactions, \w+, 'Seconds'\)/);
        expect(code).to.match(/getRowText\(\w+, 'Seconds'\)/);
        expect(code).not.to.include("' seconds, '");
        expect(EXAMPLES.map((ex) => ex.i18nKey)).to.include('reaction_time');
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });
    });

    describe('periodic discovery example', function () {
      it('prepares Elements from the 118 saved PubChem elements, leaving gaps to code', async function () {
        const res = await fetch('/examples/periodic_discovery.flock');
        const json = await res.json();
        const code = compileFlockProject(json);
        const { rows } = savedTable(json, 'PubChem elements');
        expect(rows.map(([number]) => number)).to.deep.equal(
          Array.from({ length: 118 }, (_, i) => i + 1)
        );
        expect(rows[0]).to.deep.equal([1, 'H', 'Hydrogen', 1766, 1, 1, 'Nonmetal', '#ffffff']);
        expect(rows.filter((row) => row[3] === '')).to.have.length(13);
        expect(code).to.match(/setTableValue\(Elements, findTableRow\(Elements, ['"]Symbol['"], ['"]Al['"]/);
        expect(rows.filter((row) => row[7] === '')).to.have.length(10);
        expect(rows[45][7]).to.equal('#66998855');
        expect(code).to.match(/findTableRow\(Elements, ['"]Symbol['"], ['"]Pd['"]/);
        expect(rows.every((row) => row[3] === '' || typeof row[3] === 'number')).to.equal(true);
        expect(code).to.match(/setTableValue\(Elements, [^,]+, ['"]Year['"]/);
        expect(code).to.match(/Elements = copyTable\("Elements", \w+, "Elements__[^"]{20}"\);/);
        expect(code).to.match(/addTableColumn\(Elements, ['"]Description['"]\)/);
        expect(code).to.match(/setTableValue\(Elements, [^,]+, ['"]Description['"]/);
        expect(() => flock.prepareUserCode(code)).not.to.throw();
        expect(EXAMPLES.map((ex) => ex.i18nKey)).to.include('periodic_discovery');
      });
    });

    describe('variable type', function () {
      let workspace;

      before(function () {
        if (!Blockly.Blocks.table_create) defineTableBlocks();
      });

      beforeEach(function () {
        workspace = new Blockly.Workspace();
      });

      afterEach(function () {
        workspace.dispose();
      });

      const tableVariable = (name) =>
        workspace
          .getVariableMap()
          .getAllVariables()
          .find((variable) => variable.getName() === name);

      it('makes table variables that only table dropdowns and not the Variables flyout list', function () {
        Blockly.serialization.workspaces.load(project(...createBuildings().slice(0, 1)), workspace);
        workspace.createVariable('score', '', 'score-id');
        expect(tableVariable('Buildings').getType()).to.equal('Table');
        const [creator] = workspace.getBlocksByType('table_create', false);
        const options = creator
          .getField('VAR')
          .getOptions(false)
          .map(([label]) => label);
        expect(options).to.include('Buildings');
        expect(options).not.to.include('score');
        const untyped = workspace.getVariableMap().getVariablesOfType('');
        expect(untyped.map((variable) => variable.getName())).to.deep.equal(['score']);
      });

      it('words the dropdown actions for tables', function () {
        Blockly.serialization.workspaces.load(project(...createBuildings().slice(0, 1)), workspace);
        const [creator] = workspace.getBlocksByType('table_create', false);
        const labels = creator
          .getField('VAR')
          .getOptions(false)
          .map(([label]) => label);
        expect(labels).to.include.members([
          'New table...',
          "Rename the 'Buildings' table",
          "Delete the 'Buildings' table",
        ]);
      });

      it('creates a table variable from New table...', function () {
        Blockly.serialization.workspaces.load(project(...createBuildings().slice(0, 1)), workspace);
        const [creator] = workspace.getBlocksByType('table_create', false);
        workspace.getFlyout = () => null;
        let promptText;
        Blockly.dialog.setPrompt((message, _default, callback) => {
          promptText = message;
          callback('Scores');
        });
        try {
          creator
            .getField('VAR')
            .onItemSelected_(null, { getValue: () => Blockly.FieldVariable.ADD_VARIABLE_ID });
        } finally {
          Blockly.dialog.setPrompt();
        }
        expect(promptText).to.equal('New table name:');
        expect(creator.getField('VAR').getText()).to.equal('Scores');
        expect(tableVariable('Scores').getType()).to.equal('Table');
        expect(Blockly.Msg.NEW_VARIABLE_TITLE).not.to.equal('New table name:');
      });

      it('retypes an untyped variable from an older project and keeps it on the block', function () {
        const json = {
          ...project(
            tableCreate({ id: 'old-id' }, ['Name'])
          ),
          variables: [{ name: 'Buildings', id: 'old-id' }],
        };
        Blockly.serialization.workspaces.load(json, workspace);
        const [creator] = workspace.getBlocksByType('table_create', false);
        expect(creator.getFieldValue('VAR')).to.equal('old-id');
        expect(workspace.getVariableById('old-id').getType()).to.equal('Table');
        expect(workspace.getVariableMap().getAllVariables()).to.have.length(1);
      });

      it('keeps a name-only getter on the same variable as its retyped table', function () {
        const json = {
          ...project(
            chain(
              tableCreate({ name: 'Buildings' }, ['Name']),
              print(value(block('variables_get', { fields: { VAR: { name: 'Buildings' } } })))
            )
          ),
          variables: [{ name: 'Buildings', id: 'old-id' }],
        };
        Blockly.serialization.workspaces.load(json, workspace);
        const [getter] = workspace.getBlocksByType('variables_get', false);
        expect(getter.getFieldValue('VAR')).to.equal('old-id');
        expect(workspace.getVariableMap().getAllVariables()).to.have.length(1);
      });

      it('reuses an untyped variable by name when the field id is stale', function () {
        const json = {
          ...project(
            tableCreate({ id: 'old-id', name: 'Buildings' }, ['Name'])
          ),
          variables: [{ name: 'Buildings', id: 'current-id' }],
        };
        Blockly.serialization.workspaces.load(json, workspace);
        const [creator] = workspace.getBlocksByType('table_create', false);
        expect(creator.getFieldValue('VAR')).to.equal('current-id');
        expect(workspace.getVariableById('current-id').getType()).to.equal('Table');
        expect(workspace.getVariableMap().getAllVariables()).to.have.length(1);
      });
    });

    describe('loading start data', function () {
      let workspace;

      before(function () {
        if (!Blockly.Blocks.table_create) defineTableBlocks();
      });

      beforeEach(function () {
        workspace = new Blockly.Workspace();
      });

      afterEach(function () {
        workspace.dispose();
      });

      const loadCreator = (extraState) => {
        Blockly.serialization.workspaces.load(
          project({ ...block('table_create', { fields: { VAR: { name: 'T' } } }), extraState }),
          workspace
        );
        return workspace.getBlocksByType('table_create', false)[0];
      };

      it('blanks cells that are not text, numbers or ticks', function () {
        const creator = loadCreator({
          columns: ['a', 'b', 'c', 'd', 'e', 'f'],
          rows: [[{ x: 1 }, [1, 2], null, 'ok', 7, true]],
        });
        expect(startData(creator).rows).to.deep.equal([['', '', '', 'ok', 7, true]]);
      });

      it('keeps columns and cells within the limits and every row', function () {
        const columns = Array.from({ length: CSV_LIMITS.columns + 5 }, (_, i) => `c${i}`);
        const rows = Array.from({ length: AUTOSAVE_TABLE_MAX_ROWS + 5 }, () =>
          columns.map(() => 'x'.repeat(CSV_LIMITS.cell + 5))
        );
        const data = startData(loadCreator({ columns, rows }));
        expect(data.columns).to.have.length(CSV_LIMITS.columns);
        expect(data.rows).to.have.length(AUTOSAVE_TABLE_MAX_ROWS + 5);
        expect(data.rows[0]).to.have.length(CSV_LIMITS.columns);
        expect(data.rows[0][0]).to.have.length(CSV_LIMITS.cell);
      });

      it('saves every row but autosaves only the first rows', function () {
        const rows = Array.from({ length: AUTOSAVE_TABLE_MAX_ROWS + 5 }, (_, i) => [i]);
        const creator = loadCreator({ columns: ['n'], rows });
        insertStartRow(creator, rows.length);
        expect(saveStartData(creator).rows).to.have.length(AUTOSAVE_TABLE_MAX_ROWS + 6);
        const capped = withSavedRowLimit(AUTOSAVE_TABLE_MAX_ROWS, () => saveStartData(creator));
        expect(capped.rows).to.deep.equal(rows.slice(0, AUTOSAVE_TABLE_MAX_ROWS));
        expect(saveStartData(creator).rows).to.have.length(AUTOSAVE_TABLE_MAX_ROWS + 6);
      });

      it('imports more rows than are autosaved', function () {
        const text = ['n', ...Array.from({ length: AUTOSAVE_TABLE_MAX_ROWS + 5 }, (_, i) => i)].join('\n');
        const parsed = parseCsv(text);
        expect(parsed.moreRows).to.equal(false);
        expect(csvTable(parsed.lines, true, () => '').rows).to.have.length(AUTOSAVE_TABLE_MAX_ROWS + 5);
      });

      it('shapes and pastes a 400,000-row CSV', function () {
        const text = ['n', ...Array.from({ length: 400000 }, (_, i) => i % 10)].join('\n');
        const table = csvTable(parseCsv(text).lines, true, () => '');
        expect(table.rows).to.have.length(400000);
        const creator = loadCreator({ columns: ['n'], rows: [] });
        pasteStartCells(creator, 0, 0, table.rows);
        expect(startData(creator).rows).to.have.length(400000);
      });

      it("replaces the live tables with the loaded project's tables", async function () {
        const stop = installTableLiveSync(workspace);
        const consoleError = console.error;
        const loadErrors = [];
        workspace.scroll = () => {};
        console.error = (...args) => loadErrors.push(args);
        try {
          flock.createTable('T', ['n'], [[1], [99]]);
          flock.createTable('Old', ['n'], [[3]]);
          await Promise.resolve();
          loadWorkspaceAndExecute(
            project({
              ...block('table_create', { fields: { VAR: { name: 'T' } } }),
              extraState: { columns: ['n'], rows: [[7]] },
            }),
            workspace,
            () => {},
            { keepCanvasAspect: true }
          );
          expect(loadErrors).to.deep.equal([]);
          expect(tableNamed('T').rows).to.deep.equal([[7]]);
          expect(tableNamed('Old')).to.equal(null);
        } finally {
          console.error = consoleError;
          stop();
          resetTables();
        }
      });
    });

    describe('add a chart from the table editor', function () {
      let workspace;
      const types = (first) => {
        const list = [];
        for (let b = first; b; b = b.getNextBlock()) list.push(b.type);
        return list;
      };
      const x = (owner) => owner.getInputTargetBlock('X').getFieldValue('NUM');

      before(function () {
        if (!Blockly.Blocks.table_create) defineTableBlocks();
      });

      beforeEach(function () {
        workspace = new Blockly.Workspace();
        Blockly.serialization.workspaces.load(
          project(chain(tableCreate(table('Pets'), ['Pet', 'Count']), print(text('hi')))),
          workspace
        );
      });

      afterEach(function () {
        workspace.dispose();
      });

      it('adds charts after the table and its charts, in the order chosen', function () {
        const [creator] = workspace.getBlocksByType('table_create', false);
        const pie = addTableDisplay(creator, 'create_pie_chart');
        const pictogram = addTableDisplay(creator, 'create_pictogram');
        expect(types(creator)).to.deep.equal([
          'table_create',
          'create_pie_chart',
          'create_pictogram',
          'print_text',
        ]);
        expect(pie.getField('TABLE').getText()).to.equal('Pets');
        expect(pie.getFieldValue('LABELS')).to.equal('Pet');
        expect([x(pie), x(pictogram)]).to.deep.equal([0, 6]);
      });

      it('undoes and redoes adding a chart in one step', async function () {
        const tick = () => new Promise((resolve) => setTimeout(resolve, 50));
        const [creator] = workspace.getBlocksByType('table_create', false);
        await tick();
        workspace.clearUndo();
        addTableDisplay(creator, 'create_pie_chart');
        await tick();
        workspace.undo(false);
        await tick();
        expect(workspace.getBlocksByType('create_pie_chart', false)).to.have.length(0);
        expect(types(creator)).to.deep.equal(['table_create', 'print_text']);
        workspace.undo(true);
        await tick();
        expect(types(creator)).to.deep.equal(['table_create', 'create_pie_chart', 'print_text']);
      });

      it('lists one menu entry for each chart type', function () {
        expect(TABLE_DISPLAYS.map((display) => display.type)).to.deep.equal([
          'create_board',
          'create_pie_chart',
          'create_pictogram',
          'create_table_copies',
        ]);
        for (const display of TABLE_DISPLAYS) {
          expect(enLocale[display.label], display.label).to.be.a('string');
        }
      });
    });

    describe('column menu', function () {
      let workspace;
      const menu =(COLUMN) => ({ shadow: { type: 'table_column_menu', fields: { COLUMN } } });
      const getColumn = (name, column) =>
        block('table_get_column', {
          fields: { TABLE: table(name) },
          inputs: { COLUMN: menu(column) },
        });
      const creator = (name, ...columns) => tableCreate(table(name), columns);
      const options = (owner) =>
        owner
          .getInputTargetBlock('COLUMN')
          .getField('COLUMN')
          .getOptions(false)
          .map(([, value]) => value);

      before(function () {
        if (!Blockly.Blocks.table_create) defineTableBlocks();
      });

      beforeEach(function () {
        workspace = new Blockly.Workspace();
      });

      afterEach(function () {
        workspace.dispose();
      });

      it('lists the source columns and added columns of a table made from another', function () {
        const json = project(
          chain(
            creator('Buildings', 'Name', 'Height'),
            {
              ...block('table_from', {
                fields: { VAR: table('Tall'), SOURCE: table('Buildings') },
                inputs: {
                  DO: {
                    block: block('table_add_column', {
                      fields: { TABLE: table('Tall') },
                      inputs: { NAME: text('Floors') },
                    }),
                  },
                },
              }),
            },
            print(value(getColumn('Tall', 'Name')))
          )
        );
        Blockly.serialization.workspaces.load(json, workspace);
        const [owner] = workspace.getBlocksByType('table_get_column', false);
        expect(options(owner)).to.deep.equal(['Name', 'Height', 'Floors']);
        const code = compileFlockProject(json);
        expect(code).to.match(
          /Tall = copyTable\("Tall", Buildings, "Tall__[^"]{20}"\);\n {2}addTableColumn\(Tall, 'Floors'\);/
        );
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it("lists the plain text columns of the table's create blocks once each, in order", function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('Buildings', 'Name', 'Height'),
              creator('Buildings', 'Height', 'City'),
              creator('Other', 'Score'),
              print(value(getColumn('Buildings', 'Name')))
            )
          ),
          workspace
        );
        const [owner] = workspace.getBlocksByType('table_get_column', false);
        expect(options(owner)).to.deep.equal(['Name', 'Height', 'City']);
      });

      it("lists the loop's table for a row value in a loop, and every table outside one", function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('A', 'Name'),
              creator('B', 'Score'),
              block('table_for_each_row', {
                fields: { VAR: { name: 'row' }, INDEX: { name: 'count' }, TABLE: table('B') },
                inputs: {
                  DO: {
                    block: print(
                      value({
                        type: 'table_row_value',
                        inputs: { COLUMN: menu('Score'), ROW: rowVar() },
                      })
                    ),
                  },
                },
              }),
              print(
                value({ type: 'table_row_value', inputs: { COLUMN: menu('Name'), ROW: rowVar() } })
              )
            )
          ),
          workspace
        );
        const inLoop = (b) => {
          for (let outer = b.getSurroundParent(); outer; outer = outer.getSurroundParent()) {
            if (outer.type === 'table_for_each_row') return true;
          }
          return false;
        };
        const rowValues = workspace.getBlocksByType('table_row_value', false);
        const inside = rowValues.find(inLoop);
        const outside = rowValues.find((b) => !inLoop(b));
        expect(options(inside)).to.deep.equal(['Score']);
        expect(options(outside)).to.deep.equal(['Name', 'Score']);
      });

      it('warns when a menu or text names a column the table does not have', function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('Buildings', 'Name', 'Height'),
              print(value(getColumn('Buildings', 'Floors'))),
              print(value(getColumn('Buildings', 'Height'))),
              print(
                value(
                  block('table_get_column', {
                    fields: { TABLE: table('Buildings') },
                    inputs: { COLUMN: text('City') },
                  })
                )
              )
            )
          ),
          workspace
        );
        const warnings = workspace
          .getBlocksByType('table_get_column', false)
          .map((owner) => tableColumnWarningFor(owner));
        expect(warnings).to.deep.equal([
          "Buildings doesn't have a column called 'Floors'. Its columns are: Name, Height.",
          null,
          "Buildings doesn't have a column called 'City'. Its columns are: Name, Height.",
        ]);
      });

      it('shows the row number of add row only when adding at a row', function () {
        const visible = (owner) =>
          owner.inputList.filter((input) => input.isVisible()).map((input) => input.name);
        const add = workspace.newBlock('table_add_row');
        expect(visible(add)).to.deep.equal(['POSITION_ROW', 'VALUES']);
        add.getField('POSITION').setValue('ROW');
        expect(visible(add)).to.deep.equal(['POSITION_ROW', 'ROW', 'VALUES']);
        Blockly.serialization.workspaces.load(
          project(block('table_add_row', { fields: { TABLE: table('A'), POSITION: 'ROW' } })),
          workspace
        );
        const [loaded] = workspace.getBlocksByType('table_add_row', false);
        expect(visible(loaded)).to.deep.equal(['POSITION_ROW', 'ROW', 'VALUES']);
      });

      it('hides the column of a random sort and does not warn about it', function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('Buildings', 'Name'),
              block('table_sort', {
                fields: { TABLE: table('Buildings'), ORDER: 'RANDOM' },
                inputs: { COLUMN: menu('Floors') },
              })
            )
          ),
          workspace
        );
        const sort = workspace.getBlocksByType('table_sort', false)[0];
        expect(sort.getInput('COLUMN').isVisible()).to.equal(false);
        expect(tableColumnWarningFor(sort)).to.equal(null);
        sort.getField('ORDER').setValue('ASCENDING');
        expect(sort.getInput('COLUMN').isVisible()).to.equal(true);
        expect(tableColumnWarningFor(sort)).to.contain("'Floors'");
      });

      it('lists columns added by add column and warns only while every name is known', function () {
        const adder = (name, nameInput) =>
          block('table_add_column', {
            fields: { TABLE: table(name) },
            inputs: { NAME: nameInput },
          });
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('Buildings', 'Name'),
              adder('Buildings', text('Floors')),
              adder('Other', text('Colour')),
              print(value(getColumn('Buildings', 'Floors'))),
              print(value(getColumn('Buildings', 'City')))
            )
          ),
          workspace
        );
        const [floors, city] = workspace.getBlocksByType('table_get_column', false);
        expect(options(floors)).to.deep.equal(['Name', 'Floors']);
        expect(tableColumnWarningFor(floors)).to.equal(null);
        expect(tableColumnWarningFor(city)).to.contain("'City'");
        const [first] = workspace.getBlocksByType('table_add_column', false);
        first.getInput('NAME').connection.targetBlock().dispose();
        expect(tableColumnWarningFor(city)).to.equal(null);
      });

      it('lists a column only once when an add column block repeats it', function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('Buildings', 'Name'),
              block('table_add_column', {
                fields: { TABLE: table('Buildings') },
                inputs: { NAME: text('Name') },
              }),
              print(value(getColumn('Buildings', 'Name')))
            )
          ),
          workspace
        );
        const [reader] = workspace.getBlocksByType('table_get_column', false);
        expect(options(reader)).to.deep.equal(['Name']);
        expect(tableColumnWarningFor(reader)).to.equal(null);
      });

      it('lists and accepts the names given to repeated columns', function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('Shop', 'Name', 'Name', 'Name'),
              print(value(getColumn('Shop', 'Name 3'))),
              print(value(getColumn('Shop', 'Name 4')))
            )
          ),
          workspace
        );
        const [third, fourth] = workspace.getBlocksByType('table_get_column', false);
        expect(options(third)).to.deep.equal(['Name', 'Name 2', 'Name 3']);
        expect(tableColumnWarningFor(third)).to.equal(null);
        expect(tableColumnWarningFor(fourth)).to.equal(
          "Shop doesn't have a column called 'Name 4'. Its columns are: Name, Name 2, Name 3."
        );
      });

      it('does not warn when the editor cannot see every column or the table', function () {
        const heading = value(block('variables_get', { fields: { VAR: { name: 'heading' } } }));
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('Buildings', 'Name'),
              block('table_add_column', {
                fields: { TABLE: table('Buildings') },
                inputs: { NAME: heading },
              }),
              creator('Other', 'Score'),
              print(value(getColumn('Buildings', 'Floors'))),
              print(value(getColumn('Missing', 'Floors'))),
              print(
                value({
                  type: 'table_row_value',
                  inputs: { COLUMN: menu('Floors'), ROW: rowVar() },
                })
              )
            )
          ),
          workspace
        );
        const owners = [
          ...workspace.getBlocksByType('table_get_column', false),
          ...workspace.getBlocksByType('table_row_value', false),
        ];
        expect(owners).to.have.length(3);
        expect(owners.map((owner) => tableColumnWarningFor(owner))).to.deep.equal([
          null,
          null,
          null,
        ]);
      });

      it('has Spanish defaults and warning text', function () {
        for (const key of [
          'table_default_column_name',
          'table_default_value_column_name',
          'table_column_missing_warning',
          'table_column_menu_tooltip',
        ]) {
          expect(esLocale[key], key).to.be.a('string').and.not.equal(enLocale[key]);
        }
      });

      describe('renaming a column', function () {
        const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
        const tableBlock = (name) =>
          workspace
            .getBlocksByType('table_create', false)
            .find((b) => b.getField('VAR').getText() === name);
        const menuValues = () =>
          workspace
            .getBlocksByType('table_column_menu', false)
            .map((m) => `${m.getParent().type}:${m.getFieldValue('COLUMN')}`);

        beforeEach(function () {
          installTableColumnRenames(workspace);
          Blockly.serialization.workspaces.load(
            project(
              chain(
                creator('A', 'Name', 'Height'),
                creator('B', 'Height'),
                print(value(getColumn('A', 'Height'))),
                print(value(getColumn('B', 'Height'))),
                print(
                  value({
                    type: 'table_row_value',
                    inputs: { COLUMN: menu('Height'), ROW: rowVar() },
                  })
                ),
                print(
                  value(
                    block('table_get_column', {
                      fields: { TABLE: table('A') },
                      inputs: { COLUMN: text('Height') },
                    })
                  )
                )
              )
            ),
            workspace
          );
          workspace.clearUndo();
        });

        it('puts the menus back when a rename onto another column name is undone', async function () {
          const nameMenu = readColumn('A', 'Name');
          await settle();
          workspace.clearUndo();
          renameStartColumn(tableBlock('A'), 0, 'Height');
          await settle();
          expect(startColumns(tableBlock('A'))).to.deep.equal(['Height 2', 'Height']);
          expect(nameMenu.getFieldValue('COLUMN')).to.equal('Height 2');
          expect(menuValues()[0]).to.equal('table_get_column:Height');
          workspace.undo(false);
          await settle();
          expect(nameMenu.getFieldValue('COLUMN')).to.equal('Name');
          workspace.undo(true);
          await settle();
          expect(nameMenu.getFieldValue('COLUMN')).to.equal('Height 2');
        });

        it("renames only that table's menus", async function () {
          renameStartColumn(tableBlock('A'), 1, 'Tall');
          await settle();
          expect(menuValues()).to.deep.equal([
            'table_get_column:Tall',
            'table_get_column:Height',
            'table_row_value:Height',
          ]);
          const typed = workspace
            .getBlocksByType('text', false)
            .filter((b) => b.getParent()?.type === 'table_get_column');
          expect(typed.map((b) => b.getFieldValue('TEXT'))).to.deep.equal(['Height']);
        });

        const tableId = (name) => workspace.getVariableMap().getVariable(name, 'Table').getId();
        const addColumnTo = (tableName, columnName) => {
          const adder = workspace.newBlock('table_add_column');
          adder.getField('TABLE').setValue(tableId(tableName));
          const name = workspace.newBlock('text');
          name.setFieldValue(columnName, 'TEXT');
          adder.getInput('NAME').connection.connect(name.outputConnection);
          return name;
        };
        const readColumn = (tableName, columnName) => {
          const reader = workspace.newBlock('table_get_column');
          reader.getField('TABLE').setValue(tableId(tableName));
          const menuBlock = workspace.newBlock('table_column_menu');
          menuBlock.setFieldValue(columnName, 'COLUMN');
          reader.getInput('COLUMN').connection.connect(menuBlock.outputConnection);
          return menuBlock;
        };

        it('renames menus when the name in an add column block changes', async function () {
          const name = addColumnTo('A', 'Floors');
          const menuBlock = readColumn('A', 'Floors');
          await settle();
          name.setFieldValue('Levels', 'TEXT');
          await settle();
          expect(menuBlock.getFieldValue('COLUMN')).to.equal('Levels');
        });

        it('leaves menus alone when an add column block that repeats a column changes', async function () {
          const name = addColumnTo('A', 'Name');
          await settle();
          const original = readColumn('A', 'Name');
          await settle();
          name.setFieldValue('City', 'TEXT');
          await settle();
          expect(original.getFieldValue('COLUMN')).to.equal('Name');
        });

        it('moves the menus of a create column that an add column block repeats', async function () {
          addColumnTo('A', 'Name');
          await settle();
          const created = readColumn('A', 'Name');
          await settle();
          renameStartColumn(tableBlock('A'), 0, 'Title');
          await settle();
          expect(created.getFieldValue('COLUMN')).to.equal('Title');
        });

        it('renames the menus of copies, and copies of copies, by their own columns', async function () {
          for (const [name, source] of [
            ['Copy', 'A'],
            ['Copy2', 'Copy'],
          ]) {
            Blockly.serialization.blocks.append(
              block('table_from', { fields: { VAR: table(name), SOURCE: table(source) } }),
              workspace
            );
          }
          addColumnTo('Copy', 'Floors');
          await settle();
          const copied = readColumn('Copy', 'Name');
          const added = readColumn('Copy', 'Floors');
          const indirect = readColumn('Copy2', 'Name');
          await settle();
          renameStartColumn(tableBlock('A'), 0, 'Title');
          await settle();
          expect(copied.getFieldValue('COLUMN')).to.equal('Title');
          expect(added.getFieldValue('COLUMN')).to.equal('Floors');
          expect(indirect.getFieldValue('COLUMN')).to.equal('Title');
        });

        it('keeps the menus when another create block still has the old name', async function () {
          Blockly.serialization.blocks.append(creator('A', 'Height'), workspace);
          await settle();
          renameStartColumn(tableBlock('A'), 1, 'Tall');
          await settle();
          expect(menuValues()[0]).to.equal('table_get_column:Height');
        });

        it('moves the menus of the first add column block when a repeat of it follows', async function () {
          const first = addColumnTo('A', 'City');
          await settle();
          addColumnTo('A', 'City');
          await settle();
          const menu = readColumn('A', 'City');
          await settle();
          first.setFieldValue('Town', 'TEXT');
          await settle();
          expect(menu.getFieldValue('COLUMN')).to.equal('Town');
        });

        it('undoes the rename and the menus in one step', async function () {
          renameStartColumn(tableBlock('A'), 0, 'Title');
          await settle();
          renameStartColumn(tableBlock('A'), 1, 'Tall');
          await settle();
          expect(menuValues()[0]).to.equal('table_get_column:Tall');
          workspace.undo(false);
          await settle();
          expect(menuValues()[0]).to.equal('table_get_column:Height');
          expect(startColumns(tableBlock('A'))).to.deep.equal(['Title', 'Height']);
          workspace.undo(true);
          await settle();
          expect(menuValues()[0]).to.equal('table_get_column:Tall');
        });
      });

      it('lists the table named by a row getter', function () {
        const getRow = block('table_get_row', {
          fields: { TABLE: table('B') },
          inputs: { ROW: num(0) },
        });
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creator('A', 'Name'),
              creator('B', 'Score'),
              print(
                value({
                  type: 'table_row_value',
                  inputs: { COLUMN: menu('Score'), ROW: value(getRow) },
                })
              )
            )
          ),
          workspace
        );
        const [owner] = workspace.getBlocksByType('table_row_value', false);
        expect(options(owner)).to.deep.equal(['Score']);
      });

      it('keeps a column that is not in the menu through save and load', function () {
        const json = project(
          print(value(getColumn('Buildings', 'Floors'))),
          creator('Buildings', 'Name')
        );
        Blockly.serialization.workspaces.load(json, workspace);
        const [owner] = workspace.getBlocksByType('table_get_column', false);
        const field = owner.getInputTargetBlock('COLUMN').getField('COLUMN');
        expect(field.getValue()).to.equal('Floors');
        expect(field.getText()).to.equal('Floors');
        expect(options(owner)).to.deep.equal(['Name', 'Floors']);
        const saved = Blockly.serialization.workspaces.save(workspace);
        workspace.clear();
        Blockly.serialization.workspaces.load(saved, workspace);
        const [reloaded] = workspace.getBlocksByType('table_get_column', false);
        expect(reloaded.getInputTargetBlock('COLUMN').getFieldValue('COLUMN')).to.equal('Floors');
      });

      it('generates the same code as a text block with the same name', function () {
        const compile = (column) =>
          compileFlockProject(
            project(
              chain(
                creator('Buildings', 'Name'),
                print(
                  value(
                    block('table_get_column', {
                      fields: { TABLE: table('Buildings') },
                      inputs: { COLUMN: column },
                    })
                  )
                )
              )
            )
          );
        const withoutKeys = (code) => code.replace(/__[^"]{20}"/g, '__"');
        const code = compile(menu("Bob's name"));
        expect(withoutKeys(code)).to.equal(withoutKeys(compile(text("Bob's name"))));
        expect(code).to.include("getTableColumn(Buildings, 'Bob\\'s name')");
      });

      it('puts a column menu in every column input of the flyout', function () {
        const columnInputs = tableFlyoutBlocks('Buildings', 'table2', 'Height')
          .filter((item) => item.inputs?.COLUMN)
          .map((item) => [item.type, item.inputs.COLUMN.shadow]);
        expect(columnInputs).to.have.length(8);
        for (const [type, shadow] of columnInputs) {
          expect(shadow, type).to.deep.equal({
            type: 'table_column_menu',
            fields: { COLUMN: 'Height' },
          });
        }
      });

      it('offers a table reporter for the newest table in the flyout', function () {
        const reporter = tableFlyoutBlocks('Buildings', 'table2').find(
          (item) => item.type === 'table_get'
        );
        expect(reporter.fields).to.deep.equal({ TABLE: { name: 'Buildings' } });
      });

      it('generates the table variable for a table reporter', function () {
        const code = compileFlockProject(
          project(
            chain(
              ...createBuildings(),
              block('variables_set', {
                fields: { VAR: { name: 'kept' } },
                inputs: {
                  VALUE: value(block('table_get', { fields: { TABLE: table('Buildings') } })),
                },
              })
            )
          )
        );
        expect(code).to.match(/kept\w* = Buildings\w*;/);
      });
    });

    describe('start data', function () {
      let workspace;
      const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
      const creatorWith = (extraState, ...columns) =>
        tableCreate(table('Buildings'), columns, extraState ?? {});
      const load = (extraState, ...columns) => {
        Blockly.serialization.workspaces.load(
          project(creatorWith(extraState, ...columns)),
          workspace
        );
        workspace.clearUndo();
        return workspace.getBlocksByType('table_create', false)[0];
      };
      const columnTexts = (creator) => startColumns(creator);
      const undo = async () => {
        await settle();
        workspace.undo(false);
        await settle();
      };

      before(function () {
        if (!Blockly.Blocks.table_create) defineTableBlocks();
      });

      beforeEach(function () {
        workspace = new Blockly.Workspace();
        installTableColumnRenames(workspace);
      });

      afterEach(function () {
        workspace.dispose();
      });

      it('makes a table with its start rows', function () {
        flock.createTable('Shop', ['Name', 'Price'], [['Apple', 0.5], ['Pear']]);
        expect(flock.getTableColumn('Shop', 'Price')).to.deep.equal([0.5, '']);
        expect(flock.getTableValue('Shop', 2, 'Name')).to.equal('Pear');
        expect(keys()).to.deep.equal(['table_row_length']);
      });

      it('keeps start rows matched to the columns by name, out of the code', function () {
        const extraState = { columns: ['Height', 'Name', 'Gone'], rows: [[828, 'Burj "Khalifa"', 'x']] };
        const code = compileFlockProject(project(creatorWith(extraState, 'Name', 'Height', 'New')));
        expect(code, code).to.match(/Buildings = useTable\("Buildings", "Buildings__[^"]{20}"\);/);
        expect(code).not.to.include('Khalifa');
        const creator = load(extraState, 'Name', 'Height', 'New');
        expect(startData(creator).rows).to.deep.equal([['Burj "Khalifa"', 828, '']]);
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('saves rows with the block and nothing when there are none', function () {
        const creator = load({ columns: ['Name'], rows: [['Burj']] }, 'Name');
        expect(Blockly.serialization.blocks.save(creator).extraState).to.deep.equal({
          columns: ['Name'],
          rows: [['Burj']],
        });
        expect(creator.getFieldValue('ROW_COUNT')).to.equal('1 row');
        const empty = load(null, 'Name');
        expect(Blockly.serialization.blocks.save(empty).extraState).to.deep.equal({
          columns: ['Name'],
          rows: [],
        });
      });

      it('stores typed numbers as numbers and keeps other text as typed', function () {
        const creator = load({ columns: ['Name'], rows: [['a'], ['b'], ['c'], ['d']] }, 'Name');
        ['828', ' 8.5 ', '007', 'Burj'].forEach((typed, row) =>
          setStartCell(creator, row, 0, typed)
        );
        expect(startRows(creator)).to.deep.equal([[828], [8.5], ['007'], ['Burj']]);
      });

      it('undoes each edit on its own', async function () {
        const creator = load({ columns: ['Name'], rows: [['Burj']] }, 'Name');
        setStartCell(creator, 0, 0, 'Merdeka');
        await settle();
        insertStartRow(creator, 1);
        expect(startRows(creator)).to.deep.equal([['Merdeka'], ['']]);
        expect(creator.getFieldValue('ROW_COUNT')).to.equal('2 rows');
        await undo();
        expect(startRows(creator)).to.deep.equal([['Merdeka']]);
        await undo();
        expect(startRows(creator)).to.deep.equal([['Burj']]);
      });

      it('keeps only the changed row in the undo step and redoes it', async function () {
        const rows = Array.from({ length: 500 }, (_, i) => [`Building ${i}`]);
        const creator = load({ columns: ['Name'], rows }, 'Name');
        setStartCell(creator, 250, 0, 'Burj');
        await settle();
        const [event] = workspace.getUndoStack();
        expect(JSON.stringify(event.diff).length).to.be.below(200);
        await undo();
        expect(startRows(creator)[250]).to.deep.equal(['Building 250']);
        workspace.undo(true);
        await settle();
        expect(startRows(creator)[250]).to.deep.equal(['Burj']);
        expect(startRows(creator)).to.have.length(500);
      });

      it('undoes several edits made in one group as one step', async function () {
        const creator = load({ columns: ['Name'], rows: [['a'], ['b']] }, 'Name');
        Blockly.Events.setGroup(true);
        try {
          setStartCell(creator, 0, 0, 'x');
          insertStartRow(creator, 2);
          setStartCell(creator, 1, 0, 'y');
        } finally {
          Blockly.Events.setGroup(false);
        }
        expect(startRows(creator)).to.deep.equal([['x'], ['y'], ['']]);
        await undo();
        expect(startRows(creator)).to.deep.equal([['a'], ['b']]);
        expect(creator.getFieldValue('ROW_COUNT')).to.equal('2 rows');
        workspace.undo(true);
        await settle();
        expect(startRows(creator)).to.deep.equal([['x'], ['y'], ['']]);
      });

      it('moves a row past several others and keeps their order', function () {
        const creator = load({ columns: ['Name'], rows: [['a'], ['b'], ['c'], ['d']] }, 'Name');
        moveStartRow(creator, 0, 3);
        expect(startRows(creator)).to.deep.equal([['b'], ['c'], ['d'], ['a']]);
        moveStartRow(creator, 3, 0);
        expect(startRows(creator)).to.deep.equal([['a'], ['b'], ['c'], ['d']]);
      });

      it('moves rows and undoes the move', async function () {
        const creator = load({ columns: ['Name'], rows: [['a'], ['b'], ['c']] }, 'Name');
        await settle();
        expect(moveStartRow(creator, 2, 0)).to.equal(true);
        expect(startRows(creator)).to.deep.equal([['c'], ['a'], ['b']]);
        expect(moveStartRow(creator, 0, -1)).to.equal(false);
        expect(moveStartRow(creator, 2, 3)).to.equal(false);
        await undo();
        expect(startRows(creator)).to.deep.equal([['a'], ['b'], ['c']]);
      });

      it('sorts the start rows and undoes the sort', async function () {
        const creator = load(
          { columns: ['Name', 'Height'], rows: [['b', 2], ['a', ''], ['c', 1]] },
          'Name',
          'Height'
        );
        await settle();
        expect(sortStartRows(creator, 1, 'DESCENDING')).to.equal(true);
        expect(startRows(creator)).to.deep.equal([['b', 2], ['c', 1], ['a', '']]);
        await undo();
        expect(startRows(creator)).to.deep.equal([['b', 2], ['a', ''], ['c', 1]]);
        expect(sortStartRows(creator, 2, 'ASCENDING')).to.equal(false);
        expect(sortStartRows(creator, 0, 'RANDOM')).to.equal(false);
      });

      it('adds, moves and deletes columns in the list with their cells', async function () {
        const creator = load({ columns: ['Name', 'Height'], rows: [['Burj', 828]] }, 'Name', 'Height');
        expect(insertStartColumn(creator, 1)).to.equal('Column 3');
        expect(columnTexts(creator)).to.deep.equal(['Name', 'Column 3', 'Height']);
        expect(startRows(creator)).to.deep.equal([['Burj', '', 828]]);
        await settle();
        moveStartColumn(creator, 2, 0);
        expect(columnTexts(creator)).to.deep.equal(['Height', 'Name', 'Column 3']);
        expect(startRows(creator)).to.deep.equal([[828, 'Burj', '']]);
        await settle();
        moveStartColumn(creator, 0, 2);
        expect(columnTexts(creator)).to.deep.equal(['Name', 'Column 3', 'Height']);
        expect(startRows(creator)).to.deep.equal([['Burj', '', 828]]);
        await settle();
        moveStartColumn(creator, 2, 0);
        await settle();
        deleteStartColumn(creator, 1);
        expect(columnTexts(creator)).to.deep.equal(['Height', 'Column 3']);
        expect(startRows(creator)).to.deep.equal([[828, '']]);
        await undo();
        expect(columnTexts(creator)).to.deep.equal(['Height', 'Name', 'Column 3']);
        expect(startRows(creator)).to.deep.equal([[828, 'Burj', '']]);
      });

      it('keeps cells with their column when it is renamed', async function () {
        const creator = load({ columns: ['Name', 'Height'], rows: [['Burj', 828]] }, 'Name', 'Height');
        renameStartColumn(creator, 1, 'Metres');
        expect(columnTexts(creator)).to.deep.equal(['Name', 'Metres']);
        expect(startRows(creator)).to.deep.equal([['Burj', 828]]);
        await settle();
        renameStartColumn(creator, 0, 'Tower');
        await settle();
        expect(startRows(creator)).to.deep.equal([['Burj', 828]]);
        expect(startData(creator).columns).to.deep.equal(['Tower', 'Metres']);
      });

      it('renames start data only on the create block whose column changed', async function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creatorWith({ columns: ['Height'], rows: [[1]] }, 'Height'),
              creatorWith({ columns: ['Height'], rows: [[2]] }, 'Height')
            )
          ),
          workspace
        );
        const [first, second] = workspace.getBlocksByType('table_create', false);
        renameStartColumn(first, 0, 'Tall');
        await settle();
        expect(startRows(first)).to.deep.equal([[1]]);
        expect(startData(first).columns).to.deep.equal(['Tall']);
        expect(startData(second).columns).to.deep.equal(['Height']);
      });

      it('renames a column to the name of another column once', async function () {
        const creator = load({ columns: ['A', 'B'], rows: [[10, 20]] }, 'A', 'B');
        renameStartColumn(creator, 0, 'B');
        await settle();
        expect(startColumns(creator)).to.deep.equal(['B 2', 'B']);
        expect(startRows(creator)).to.deep.equal([[10, 20]]);
      });

      it('keeps cells with their column when a rename is undone', async function () {
        const creator = load({ columns: ['A', 'B'], rows: [[10, 20]] }, 'A', 'B');
        renameStartColumn(creator, 0, 'B');
        await settle();
        expect(startRows(creator)).to.deep.equal([[10, 20]]);
        await undo();
        expect(columnTexts(creator)).to.deep.equal(['A', 'B']);
        expect(startRows(creator)).to.deep.equal([[10, 20]]);
      });

      it('keeps text that is not an ordinary number as text', function () {
        expect(['NaN', 'Infinity', '-Infinity', '1e999'].map(cellFromText)).to.deep.equal([
          'NaN',
          'Infinity',
          '-Infinity',
          '1e999',
        ]);
      });

      it('keeps start data through the XML reload used when the language changes', function () {
        const creator = load({ columns: ['Name', 'Height'], rows: [['Burj', 828]] }, 'Name', 'Height');
        const xml = Blockly.Xml.workspaceToDom(workspace);
        workspace.clear();
        Blockly.Xml.domToWorkspace(xml, workspace);
        const reloaded = workspace.getBlockById(creator.id);
        expect(startRows(reloaded)).to.deep.equal([['Burj', 828]]);
        expect(reloaded.getFieldValue('ROW_COUNT')).to.equal('1 row');
      });

      it('keeps cells with their names when the columns list is changed with blocks', function () {
        const creator = load({ columns: ['Name', 'Height'], rows: [['Burj', 828]] }, 'Height');
        expect(startRows(creator)).to.deep.equal([[828]]);
      });

      it('replaces columns and start rows in one undo step and keeps types by name', async function () {
        const creator = load(
          {
            columns: ['Name', 'Height'],
            rows: [['Burj', 828]],
            types: [['Height', { type: 'number' }]],
          },
          'Name',
          'Height'
        );
        replaceStartData(
          creator,
          ['Height', 'City', 'City'],
          [
            ['310', 'London', 'x'],
            ['tall', '', ''],
          ]
        );
        expect(columnTexts(creator)).to.deep.equal(['Height', 'City', 'City 2']);
        expect(startRows(creator)).to.deep.equal([
          [310, 'London', 'x'],
          ['tall', '', ''],
        ]);
        expect(startColumnSpecs(creator)[0].type).to.equal('number');
        expect(startColumnSpecs(creator)[1].type).to.equal(null);
        await undo();
        expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
        expect(startRows(creator)).to.deep.equal([['Burj', 828]]);
      });

      it('leaves no stray column list behind when a column change is undone', async function () {
        const creator = load({ columns: ['Name'], rows: [['Burj']] }, 'Name');
        const before = workspace.getAllBlocks(false).length;
        insertStartColumn(creator, 1);
        replaceStartData(creator, ['A', 'B', 'C'], [['1', '2', '3']]);
        await undo();
        await undo();
        expect(workspace.getAllBlocks(false).length).to.equal(before);
        expect(columnTexts(creator)).to.deep.equal(['Name']);
      });

      it('pastes cells from a cell onwards in one undo step, adding rows and typed columns', async function () {
        const creator = load(
          {
            columns: ['Name', 'Height'],
            rows: [['Burj', 828]],
            types: [['Height', { type: 'number' }]],
          },
          'Name',
          'Height'
        );
        const result = pasteStartCells(
          creator,
          0,
          1,
          [
            ['310', '£2.50'],
            ['tall', '£1'],
          ],
          { found: [null, { type: 'money', currency: 'GBP' }] }
        );
        expect(result).to.deep.include({ rows: 2, columns: 2 });
        expect(columnTexts(creator)).to.deep.equal(['Name', 'Height', 'Column 3']);
        expect(startRows(creator)).to.deep.equal([
          ['Burj', 310, 2.5],
          ['', 'tall', 1],
        ]);
        expect(startColumnSpecs(creator)[1].type).to.equal('number');
        expect(startColumnSpecs(creator)[2]).to.include({ type: 'money', currency: 'GBP' });
        await undo();
        expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
        expect(startRows(creator)).to.deep.equal([['Burj', 828]]);
      });

      it('clears a block of cells and deletes several rows or columns, each in one undo step', async function () {
        const creator = load(
          {
            columns: ['A', 'B', 'C'],
            rows: [
              ['1', '2', '3'],
              ['4', '5', '6'],
              ['7', '8', '9'],
            ],
          },
          'A',
          'B',
          'C'
        );
        const original = startRows(creator);
        clearStartCells(creator, { top: 0, bottom: 1, left: 1, right: 2 });
        expect(startRows(creator)).to.deep.equal([
          ['1', '', ''],
          ['4', '', ''],
          ['7', '8', '9'],
        ]);
        await undo();
        expect(startRows(creator)).to.deep.equal(original);
        deleteStartRow(creator, 0, 2);
        expect(startRows(creator)).to.deep.equal([['7', '8', '9']]);
        await undo();
        expect(startRows(creator)).to.deep.equal(original);
        expect(deleteStartColumn(creator, 0, 2)).to.equal('A, B');
        expect(columnTexts(creator)).to.deep.equal(['C']);
        await undo();
        expect(columnTexts(creator)).to.deep.equal(['A', 'B', 'C']);
        expect(startRows(creator)).to.deep.equal(original);
      });

      it('turns region dates into dates only in date columns', function () {
        const creator = load(
          {
            columns: ['Note', 'Kind', 'When'],
            rows: [['25/12/2026', '25/12/2026', '2026-01-01']],
            types: [
              ['Note', { type: 'text' }],
              ['Kind', { type: 'category', values: ['25/12/2026'] }],
              ['When', { type: 'date' }],
            ],
          },
          'Note',
          'Kind',
          'When'
        );
        const reimport = () => {
          const specs = startColumnSpecs(creator);
          const csv = tableToCsv(startColumns(creator), startRows(creator), specs);
          const table = csvTable(parseCsv(csv).lines, true, () => '', undefined, specs);
          replaceStartData(creator, table.columns, table.rows, table.types, table.dated);
        };
        reimport();
        expect(startRows(creator)).to.deep.equal([['25/12/2026', '25/12/2026', '2026-01-01']]);
        expect(startColumnSpecs(creator)[1].values).to.deep.equal(['25/12/2026']);
        const pasted = csvTable([['25/12/2026', '25/12/2026', '25/12/2026']], false, () => '');
        pasteStartCells(creator, 0, 0, pasted.rows, { found: pasted.types, dated: pasted.dated });
        expect(startRows(creator)).to.deep.equal([['25/12/2026', '25/12/2026', '2026-12-25']]);
        expect(startColumnSpecs(creator)[1].values).to.deep.equal(['25/12/2026']);
      });

      it('renames only the pasted columns and keeps names unique', function () {
        const creator = load(
          {
            columns: ['A', 'B', 'C'],
            rows: [['1', '2', '3']],
            types: [['A', { type: 'number' }]],
          },
          'A',
          'B',
          'C'
        );
        pasteStartCells(creator, 0, 0, [['4', '5']], { names: ['C', ''] });
        expect(columnTexts(creator)).to.deep.equal(['C 2', 'B', 'C']);
        expect(startColumnSpecs(creator)[0].type).to.equal('number');
        expect(startRows(creator)).to.deep.equal([[4, 5, '3']]);
      });

      it('takes a pasted unit for an existing number column', function () {
        const creator = load(
          { columns: ['Time'], rows: [], types: [['Time', { type: 'number', unit: 'ms' }]] },
          'Time'
        );
        pasteStartCells(creator, 0, 0, [], {
          names: ['Speed'],
          found: [{ type: 'number', unit: 'km/h' }],
        });
        expect(columnTexts(creator)).to.deep.equal(['Speed']);
        expect(startColumnSpecs(creator)[0]).to.include({ type: 'number', unit: 'km/h' });
      });

      it('pastes column names that are object keys as plain names', function () {
        const creator = load({ columns: ['A'], rows: [] }, 'A');
        pasteStartCells(creator, 0, 0, [['1', '2']], {
          names: ['__proto__', 'constructor'],
          found: [null, { type: 'number' }],
        });
        expect(columnTexts(creator)).to.deep.equal(['__proto__', 'constructor']);
        expect(startColumnSpecs(creator)[1].type).to.equal('number');
        expect(Object.getPrototypeOf(startData(creator).types)).to.equal(Object.prototype);
      });

      it('adds new category values found in pasted cells', function () {
        const creator = load(
          { columns: ['Kind'], rows: [], types: [['Kind', { type: 'category', values: ['big'] }]] },
          'Kind'
        );
        const result = pasteStartCells(creator, 0, 0, [['Big'], ['small'], ['']]);
        expect(startRows(creator)).to.deep.equal([['big'], ['small'], ['']]);
        expect(startColumnSpecs(creator)[0].values).to.deep.equal(['big', 'small']);
        expect(result.added).to.deep.equal(['small']);
      });

      it('adds new category values found in imported rows', function () {
        const creator = load(
          { columns: ['Kind'], rows: [], types: [['Kind', { type: 'category', values: ['big'] }]] },
          'Kind'
        );
        replaceStartData(creator, ['Kind'], [['Big'], ['small']]);
        expect(startRows(creator)).to.deep.equal([['big'], ['small']]);
        expect(startColumnSpecs(creator)[0].values).to.deep.equal(['big', 'small']);
      });

      it('imports a CSV that Flock exported with the same values and types', function () {
        const types = [
          ['Share', { type: 'number', format: 'percent' }],
          ['Price', { type: 'money', currency: 'EUR' }],
          ['Time', { type: 'number', unit: 'ms' }],
          ['Done', { type: 'checkbox' }],
          ['Day', { type: 'date' }],
          ['At', { type: 'time' }],
          ['When', { type: 'datetime' }],
          ['Colour', { type: 'color' }],
        ];
        const columns = ['Name', ...types.map(([name]) => name)];
        const rows = [
          ['Ann', 8.2, 1234.5, 250, true, '2026-12-06', '09:30', '2026-12-06 09:30', '#ff0000'],
          ['Bo', 0.25, -2, 0.5, false, '', '', '', ''],
        ];
        const source = load({ columns, rows, types }, ...columns);
        const csv = tableToCsv(columns, startRows(source), startColumnSpecs(source));
        const fresh = load({ columns: [], rows: [] });
        const table = csvTable(parseCsv(csv).lines, true, (i) => `Column ${i + 1}`);
        replaceStartData(fresh, table.columns, table.rows, table.types);
        expect(startColumns(fresh)).to.deep.equal(columns);
        expect(startRows(fresh)).to.deep.equal(rows);
        expect(startColumnSpecs(fresh)).to.deep.equal(startColumnSpecs(source));
      });

      it('keeps the table column settings when a CSV is imported back into it', function () {
        const types = [
          ['Share', { type: 'number', format: 'percent', places: 1 }],
          ['Time', { type: 'number', unit: 'ms', places: 2 }],
          ['Votes', { type: 'number', format: 'tally' }],
          ['Kind', { type: 'category', values: ['big', 'small'] }],
        ];
        const columns = types.map(([name]) => name);
        const creator = load({ columns, rows: [[8.2, 250, 3, 'big']], types }, ...columns);
        const before = startColumnSpecs(creator);
        const csv = tableToCsv(columns, startRows(creator), before);
        const table = csvTable(parseCsv(csv).lines, true, (i) => `Column ${i + 1}`);
        replaceStartData(creator, table.columns, table.rows, table.types);
        expect(startColumnSpecs(creator)).to.deep.equal(before);
        expect(startRows(creator)).to.deep.equal([[8.2, 250, 3, 'big']]);
      });

      it('keeps a unit column when a CSV with a wrong value is imported back into it', function () {
        const types = [['Time', { type: 'number', unit: 'ms', places: 2 }]];
        const creator = load({ columns: ['Time'], rows: [[250], ['slow']], types }, 'Time');
        const before = startColumnSpecs(creator);
        const csv = tableToCsv(['Time'], startRows(creator), before);
        expect(csv).to.equal('Time (ms)\r\n250\r\nslow\r\n');
        const name = (i) => `Column ${i + 1}`;
        const table = csvTable(parseCsv(csv).lines, true, name, undefined, before);
        replaceStartData(creator, table.columns, table.rows, table.types);
        expect(startColumnSpecs(creator)).to.deep.equal(before);
        expect(startRows(creator)).to.deep.equal([[250], ['slow']]);
        expect(csvTable(parseCsv(csv).lines, true, name).columns).to.deep.equal(['Time (ms)']);
      });

      it('cuts long column names from a CSV header', function () {
        const table = csvTable(parseCsv(`${'n'.repeat(150)},b\n1,2`).lines, true, () => '');
        expect(table.columns).to.deep.equal(['n'.repeat(TABLE_COLUMN_NAME_MAX_LENGTH), 'b']);
      });

      it('uses the type found in the CSV when the old type does not fit its values', function () {
        const creator = load(
          { columns: ['Price'], rows: [], types: [['Price', { type: 'date' }]] },
          'Price'
        );
        replaceStartData(creator, ['Price'], [['£2.50']], [{ type: 'money', currency: 'GBP' }]);
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Price',
          type: 'money',
          currency: 'GBP',
        });
        expect(startRows(creator)).to.deep.equal([[2.5]]);
      });

      it('pastes past the autosave row limit without dropping rows', function () {
        const rows = Array.from({ length: 1000 }, (_, i) => [i]);
        const creator = load({ columns: ['n'], rows }, 'n');
        openTableEditor(creator);
        const grid = document.querySelector('.table-editor table');
        const press = (key, extra = {}) =>
          grid.dispatchEvent(
            new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
          );
        press('End', { ctrlKey: true });
        for (let i = 0; i < 9; i++) press('ArrowUp');
        const pasted = Array.from({ length: 1005 }, (_, i) => 5000 + i);
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', pasted.join('\r\n'));
        grid.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
        );
        const after = startRows(creator);
        expect(after).to.have.length(1995);
        expect(after.slice(0, 990)).to.deep.equal(rows.slice(0, 990));
        expect(after.slice(990).map(([n]) => n)).to.deep.equal(pasted);
      });

      it('imports a CSV file straight away and keeps or undoes it from the dialog', async function () {
        const creator = load({ columns: ['Name'], rows: [['Old']] }, 'Name');
        const original = Object.getOwnPropertyDescriptor(window, 'showOpenFilePicker');
        const file = new File(['Name,Height\r\nBurj,828\r\nShard,310\r\n'], 'towers.csv');
        window.showOpenFilePicker = async () => [{ getFile: async () => file }];
        try {
          openTableEditor(creator);
          const editor = document.querySelector('.table-editor');
          const openButton = () =>
            [...editor.querySelectorAll('button')].find(
              (each) => each.getAttribute('aria-label') === 'Open CSV file'
            );
          const dialogButton = (dialog, text) =>
            [...dialog.querySelectorAll('button')].find((each) => each.textContent === text);
          const pick = async () => {
            openButton().click();
            await settle();
            return document.querySelector('.table-editor-import-dialog');
          };

          let dialog = await pick();
          expect(dialog.open).to.equal(true);
          expect(dialog.querySelector('h3').textContent).to.equal('Import towers.csv');
          expect(autosaveHeld()).to.equal(true);
          const header = dialog.querySelector('input[type="checkbox"]');
          expect(header.checked).to.equal(true);
          expect(document.activeElement).to.equal(header);
          expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
          expect(startRows(creator)).to.deep.equal([
            ['Burj', 828],
            ['Shard', 310],
          ]);
          expect(editor.querySelectorAll('tbody tr[role="row"]').length).to.equal(2);
          header.checked = false;
          header.dispatchEvent(new Event('change'));
          expect(columnTexts(creator)).to.deep.equal(['Column 1', 'Column 2']);
          expect(startRows(creator)[0]).to.deep.equal(['Name', 'Height']);
          dialogButton(dialog, 'Cancel').click();
          expect(document.querySelector('.table-editor-import-dialog')).to.equal(null);
          expect(autosaveHeld()).to.equal(false);
          expect(columnTexts(creator)).to.deep.equal(['Name']);
          expect(startRows(creator)).to.deep.equal([['Old']]);
          expect(document.activeElement).to.equal(openButton());
          await settle();
          expect(workspace.getUndoStack().length).to.equal(0);

          dialog = await pick();
          dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
          expect(document.querySelector('.table-editor-import-dialog')).to.equal(null);
          expect(startRows(creator)).to.deep.equal([['Old']]);

          dialog = await pick();
          const other = workspace.newBlock('table_create');
          openTableEditor(other);
          expect(document.querySelector('.table-editor-import-dialog')).to.equal(null);
          expect(startRows(creator)).to.deep.equal([['Old']]);
          expect(autosaveHeld()).to.equal(false);
          other.dispose(false);
          openTableEditor(creator);

          dialog = await pick();
          dialogButton(dialog, 'OK').click();
          expect(document.querySelector('.table-editor-import-dialog')).to.equal(null);
          expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
          expect(startRows(creator)).to.deep.equal([
            ['Burj', 828],
            ['Shard', 310],
          ]);
          await undo();
          expect(columnTexts(creator)).to.deep.equal(['Name']);
          expect(startRows(creator)).to.deep.equal([['Old']]);
        } finally {
          if (original) Object.defineProperty(window, 'showOpenFilePicker', original);
          else delete window.showOpenFilePicker;
          document.querySelector('.table-editor-import-dialog')?.remove();
          document.querySelector('.table-editor').hidden = true;
        }
      });

      describe('dropping a table file', function () {
        const dialog = () => document.querySelector('.table-editor-import-dialog');
        const dialogButton = (text) =>
          [...dialog().querySelectorAll('button')].find((each) => each.textContent === text);
        const towers = () =>
          new File(['Name,Height\r\nBurj,828\r\nShard,310\r\n'], 'Tall towers.csv');
        const variableNames = () =>
          workspace
            .getVariableMap()
            .getAllVariables()
            .map((variable) => variable.name);
        let originalAlert;
        let alerts;

        beforeEach(function () {
          originalAlert = window.alert;
          alerts = [];
          window.alert = (message) => alerts.push(message);
        });

        afterEach(function () {
          window.alert = originalAlert;
          dialog()?.dispatchEvent(new Event('cancel', { cancelable: true }));
          dialog()?.remove();
          const panel = document.querySelector('.table-editor');
          if (panel) panel.hidden = true;
        });

        it('names the table after the file', function () {
          expect(tableNameFromFile('cities.csv')).to.equal('cities');
          expect(tableNameFromFile('my_cities.csv')).to.equal('my cities');
          expect(tableNameFromFile('My data (2).txt')).to.equal('My data 2');
          expect(tableNameFromFile('  rainfall  __ 2024 .csv')).to.equal('rainfall 2024');
          expect(tableNameFromFile('2024 sales.csv')).to.equal('2024 sales');
          expect(tableNameFromFile('données.csv')).to.equal('données');
          expect(tableNameFromFile('‮evil​name.csv')).to.equal('evil name');
          expect(tableNameFromFile('<b>.csv')).to.equal('b');
          expect(tableNameFromFile('.csv')).to.equal('');
          expect(tableNameFromFile(`${'a'.repeat(40)}.csv`)).to.equal('a'.repeat(30));
          expect(tableNameFromFile(`${'a'.repeat(29)} b.csv`)).to.equal('a'.repeat(29));
        });

        it('picks a free name when the file name is taken or unusable', function () {
          const variables = workspace.getVariableMap();
          variables.createVariable('My Cities', '');
          expect(freeTableName(workspace, 'my_cities.csv')).to.equal('my cities 2');
          variables.createVariable('my cities 2', '');
          expect(freeTableName(workspace, 'my_cities.csv')).to.equal('my cities 3');
          expect(freeTableName(workspace, '!!!.csv')).to.equal('table1');
        });

        it('creates a start block holding a new table and opens the import', async function () {
          const creator = await importTableFile(towers(), workspace);
          expect(creator.type).to.equal('table_create');
          expect(creator.getParent().type).to.equal('start');
          expect(creator.getField('VAR').getText()).to.equal('Tall towers');
          expect(dialog().open).to.equal(true);
          expect(dialog().querySelector('h3').textContent).to.equal('Import Tall towers.csv');
          expect(autosaveHeld()).to.equal(true);
          expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
        });

        it('keeps the imported table as one undo step', async function () {
          const creator = await importTableFile(towers(), workspace);
          dialogButton('OK').click();
          expect(autosaveHeld()).to.equal(false);
          expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
          expect(startRows(creator)).to.deep.equal([
            ['Burj', 828],
            ['Shard', 310],
          ]);
          await undo();
          expect(workspace.getAllBlocks(false)).to.deep.equal([]);
          expect(variableNames()).to.deep.equal([]);
          workspace.undo(true);
          await settle();
          const redone = workspace.getBlocksByType('table_create', false)[0];
          expect(redone.getParent().type).to.equal('start');
          expect(startRows(redone)).to.deep.equal([
            ['Burj', 828],
            ['Shard', 310],
          ]);
        });

        it('removes the new blocks without a trace when cancelled', async function () {
          load({ columns: ['Name'], rows: [['Old']] }, 'Name');
          const existing = workspace.getAllBlocks(false).length;
          const creator = workspace.getBlocksByType('table_create', false)[0];
          setStartCell(creator, 0, 0, 'Changed');
          await undo();
          const redo = workspace.getRedoStack().length;
          expect(redo).to.be.above(0);

          await importTableFile(towers(), workspace);
          dialogButton('Cancel').click();
          expect(dialog()).to.equal(null);
          expect(autosaveHeld()).to.equal(false);
          expect(document.querySelector('.table-editor').hidden).to.equal(true);
          expect(workspace.getAllBlocks(false).length).to.equal(existing);
          expect(variableNames()).to.deep.equal(['Buildings']);
          expect(workspace.getUndoStack().length).to.equal(0);
          expect(workspace.getRedoStack().length).to.equal(redo);
        });

        it('removes the new blocks when another table is opened during the import', async function () {
          await importTableFile(towers(), workspace);
          const other = workspace.newBlock('table_create');
          openTableEditor(other);
          expect(dialog()).to.equal(null);
          expect(workspace.getAllBlocks(false)).to.deep.equal([other]);
        });

        it('creates nothing when the file cannot be read', async function () {
          const result = await importTableFile(new File([''], 'empty.csv'), workspace);
          expect(result).to.equal(null);
          expect(alerts).to.deep.equal([enLocale.table_csv_empty]);
          expect(workspace.getAllBlocks(false)).to.deep.equal([]);
          expect(dialog()).to.equal(null);
        });
      });

      it('offers CSV export in the editor only when the table has columns', function () {
        const panel = () => document.querySelector('.table-editor');
        const exportButton = () =>
          [...panel().querySelectorAll('.table-editor-button')].find(
            (button) => button.getAttribute('aria-label') === 'Save as CSV file'
          );
        try {
          openTableEditor(load({ columns: ['Name'], rows: [['Burj']] }, 'Name'));
          expect(exportButton().disabled).to.equal(false);
          openTableEditor(load(null));
          expect(exportButton().disabled).to.equal(true);
        } finally {
          panel().hidden = true;
        }
      });

      it('keeps showing the start data when the running table changes', async function () {
        const creator = load({ columns: ['Name', 'Height'], rows: [['Burj', 828]] }, 'Name', 'Height');
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const shown = () =>
          [...panel.querySelectorAll('tbody tr[role="row"]')].map((row) =>
            [...row.querySelectorAll('td')].map((cell) => cell.textContent)
          );
        try {
          flock.createTable('Buildings', ['Name', 'Height'], [['Shard', 310]]);
          flock.addTableRow('Buildings', ['Gherkin', 180]);
          await new Promise((resolve) => setTimeout(resolve, 400));
          expect(shown()).to.deep.equal([['Burj', '828']]);
          expect(panel.querySelector('.table-editor-views')).to.equal(null);
        } finally {
          panel.hidden = true;
        }
      });

      it('edits cells from the keyboard in the editor', async function () {
        const creator = load({ columns: ['Name', 'Height'], rows: [['Burj', 828]] }, 'Name', 'Height');
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        try {
          const key = (target, keyName, options = {}) =>
            target.dispatchEvent(
              new KeyboardEvent('keydown', { key: keyName, bubbles: true, ...options })
            );
          expect(panel.hidden).to.equal(false);
          expect(document.activeElement.textContent).to.equal('Burj');
          key(document.activeElement, 'ArrowRight');
          expect(document.activeElement.textContent).to.equal('828');
          key(document.activeElement, 'Enter');
          const input = panel.querySelector('.table-editor-input');
          expect(input.getAttribute('aria-label')).to.equal('Height, row 1');
          input.value = '830';
          key(input, 'Tab');
          expect(startRows(creator)).to.deep.equal([['Burj', 830], ['', '']]);
          expect(document.activeElement.dataset.row).to.equal('1');
          key(document.activeElement, 'ArrowUp');
          key(document.activeElement, 'ArrowUp');
          key(document.activeElement, 'Enter');
          const header = panel.querySelector('.table-editor-input');
          header.value = 'Tower';
          key(header, 'Enter');
          expect(columnTexts(creator)).to.deep.equal(['Tower', 'Height']);
          key(document.activeElement, 'x');
          key(panel.querySelector('.table-editor-input'), 'Escape');
          expect(startRows(creator)[0][0]).to.equal('Burj');
          key(document.activeElement, 'Escape');
          expect(panel.hidden).to.equal(true);
        } finally {
          panel.hidden = true;
        }
      });

      it('shows and edits untyped numbers without floating point leftovers', function () {
        const creator = load({ columns: ['Sum'], rows: [[0.1 + 0.2], [0.1 + 0.2]] }, 'Sum');
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        try {
          const key = (target, keyName) =>
            target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true }));
          expect(document.activeElement.textContent).to.equal('0.3');
          key(document.activeElement, 'Enter');
          const input = panel.querySelector('.table-editor-input');
          expect(input.value).to.equal('0.3');
          key(input, 'Enter');
          expect(startRows(creator)).to.deep.equal([[0.1 + 0.2], [0.1 + 0.2]]);
          key(document.activeElement, 'Enter');
          const second = panel.querySelector('.table-editor-input');
          second.value = '0.3';
          second.dispatchEvent(new Event('input', { bubbles: true }));
          key(second, 'Enter');
          expect(startRows(creator)[1]).to.deep.equal([0.3]);
        } finally {
          panel.hidden = true;
        }
      });

      it('selects everything from the corner cell and clears the cells in one undo step', async function () {
        const creator = load(
          { columns: ['Name', 'Height'], rows: [['Burj', 828], ['Shard', 310]] },
          'Name',
          'Height'
        );
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        try {
          const corner = panel.querySelector('[data-row="-2"][data-column="-1"]');
          expect(corner.getAttribute('aria-label')).to.equal('Select all');
          corner.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
          expect(document.activeElement).to.equal(corner);
          const cells = panel.querySelectorAll('.table-editor-grid tbody td[data-row]');
          const selected = panel.querySelectorAll('.table-editor-grid [aria-selected="true"]');
          expect(selected.length).to.equal(cells.length);
          const clearButton = [...panel.querySelectorAll('.table-editor-button')].find(
            (button) => button.getAttribute('aria-label') === 'Clear all cells'
          );
          expect(clearButton).to.not.equal(undefined);
          corner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
          expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
          expect(startRows(creator)).to.deep.equal([
            ['', ''],
            ['', ''],
          ]);
          expect(document.activeElement.dataset.column).to.equal('-1');
          await undo();
          expect(startRows(creator)).to.deep.equal([
            ['Burj', 828],
            ['Shard', 310],
          ]);
          const first = panel.querySelector('[data-row="0"][data-column="0"]');
          first.focus();
          first.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
          expect(document.activeElement.dataset.column).to.equal('-1');
          expect(document.activeElement.dataset.row).to.equal('-2');
          first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          expect(document.activeElement.textContent).to.equal('A');
        } finally {
          panel.hidden = true;
        }
      });

      it('drops an edit when the rows change under it and resizes from the keyboard', async function () {
        const creator = load({ columns: ['Name'], rows: [['a'], ['b'], ['c']] }, 'Name');
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        try {
          const key = (target, keyName, options = {}) =>
            target.dispatchEvent(
              new KeyboardEvent('keydown', { key: keyName, bubbles: true, ...options })
            );
          key(document.activeElement, 'ArrowDown');
          key(document.activeElement, 'Enter');
          panel.querySelector('.table-editor-input').value = 'changed';
          deleteStartRow(creator, 0);
          await settle();
          expect(panel.querySelector('.table-editor-input')).to.equal(null);
          expect(startRows(creator)).to.deep.equal([['b'], ['c']]);

          const content = panel.querySelector('.table-editor-content');
          const resizer = panel.querySelector('.table-editor-resize');
          const width = content.offsetWidth;
          key(resizer, 'ArrowLeft');
          expect(content.offsetWidth).to.equal(width - 20);
          expect(resizer.getAttribute('aria-label')).to.match(/arrow keys/);
          key(document.activeElement, 'Escape');
        } finally {
          panel.hidden = true;
        }
      });

      it('drops an edit when its own cell is changed from outside', async function () {
        const creator = load({ columns: ['Name'], rows: [['a'], ['b']] }, 'Name');
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        try {
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
          );
          panel.querySelector('.table-editor-input').value = 'draft';
          const version = startDataVersion(creator);
          setStartCell(creator, 0, 0, 'external');
          expect(startDataVersion(creator)).to.not.equal(version);
          workspace.newBlock('text');
          await settle();
          expect(panel.querySelector('.table-editor-input')).to.equal(null);
          expect(startRows(creator)).to.deep.equal([['external'], ['b']]);
        } finally {
          panel.hidden = true;
        }
      });

      it('keeps an edit through other block changes and drops it when undo changes the rows', async function () {
        const creator = load({ columns: ['Name'], rows: [['a'], ['b']] }, 'Name');
        setStartCell(creator, 1, 0, 'x');
        await settle();
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        try {
          const key = (keyName) =>
            document.activeElement.dispatchEvent(
              new KeyboardEvent('keydown', { key: keyName, bubbles: true })
            );
          key('Enter');
          panel.querySelector('.table-editor-input').value = 'changed';
          workspace.newBlock('text');
          await settle();
          expect(panel.querySelector('.table-editor-input')?.value).to.equal('changed');
          workspace.undo(false);
          await settle();
          expect(panel.querySelector('.table-editor-input')?.value).to.equal('changed');
          workspace.undo(false);
          await settle();
          expect(panel.querySelector('.table-editor-input')).to.equal(null);
          expect(startRows(creator)).to.deep.equal([['a'], ['b']]);
        } finally {
          panel.hidden = true;
        }
      });
    });

    describe('typed columns', function () {
      let workspace;
      const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
      const creatorOf = (columns, extraState) =>
        tableCreate(table('Shop'), columns, extraState ?? {});
      const load = (columns, extraState, ...others) => {
        Blockly.serialization.workspaces.load(
          project(creatorOf(columns, extraState), ...others),
          workspace
        );
        workspace.clearUndo();
        return workspace.getBlocksByType('table_create', false)[0];
      };
      const columnTexts = (creator) => startColumns(creator);

      before(function () {
        if (!Blockly.Blocks.table_create) defineTableBlocks();
      });

      beforeEach(function () {
        workspace = new Blockly.Workspace();
        installTableColumnRenames(workspace);
      });

      afterEach(function () {
        workspace.dispose();
      });

      it('converts values to their column types and keeps values that do not fit', function () {
        flock.createTable('Shop', ['Code', 'Stock', 'Price', 'Added', 'Size', 'Colour'], [], {
          Code: { type: 'text' },
          Stock: { type: 'number' },
          Price: { type: 'money', currency: 'GBP' },
          Added: { type: 'date' },
          Size: { type: 'category', values: ['S', 'M', 'L'] },
          Colour: { type: 'color' },
        });
        flock.addTableRow('Shop', [7, '1,200', '£1,200.505', '2026-1-5', 'm', 'ABC']);
        expect(flock.getRowValues(flock.getTableRow('Shop', 1))).to.deep.equal([
          '7',
          1200,
          1200.51,
          '2026-01-05',
          'M',
          '#aabbcc',
        ]);
        expect(reported).to.deep.equal([]);
        flock.addTableRow('Shop', ['x', 'lots', 'free', '2026-02-30', 'XL', 'not a colour']);
        expect(flock.getRowValues(flock.getTableRow('Shop', 2))).to.deep.equal([
          'x',
          'lots',
          'free',
          '2026-02-30',
          'XL',
          'not a colour',
        ]);
        expect(keys()).to.deep.equal([
          'table_value_not_number',
          'table_value_not_money',
          'table_value_not_date',
          'table_value_not_category',
          'table_value_not_color',
        ]);
      });

      it('accepts colours with an alpha', function () {
        flock.createTable('Paint', ['Colour'], [], { Colour: { type: 'color' } });
        flock.addTableRow('Paint', ['#6985']);
        flock.addTableRow('Paint', ['AABBCCDD']);
        expect(flock.getTableColumn('Paint', 'Colour')).to.deep.equal(['#66998855', '#aabbccdd']);
        expect(reported).to.deep.equal([]);
      });

      it('handles times and dates with times', function () {
        flock.createTable('Log', ['At', 'When'], [], {
          At: { type: 'time' },
          When: { type: 'datetime' },
        });
        flock.addTableRow('Log', ['2:30 pm', '2026-1-5 9:05']);
        flock.addTableRow('Log', ['9:05:30', '2026-11-22T14:30']);
        flock.addTableRow('Log', ['25:00', '2026-11-22']);
        expect(flock.getTableColumn('Log', 'At')).to.deep.equal(['14:30', '09:05:30', '25:00']);
        expect(flock.getTableColumn('Log', 'When')).to.deep.equal([
          '2026-01-05 09:05',
          '2026-11-22 14:30',
          '2026-11-22',
        ]);
        expect(keys()).to.deep.equal(['table_value_not_time', 'table_value_not_datetime']);
        flock.sortTable('Log', 'At', 'ASCENDING');
        expect(flock.getTableColumn('Log', 'At')).to.deep.equal(['09:05:30', '14:30', '25:00']);

        const time = workspace.newBlock('time_value');
        time.setFieldValue('2:30pm', 'TIME');
        expect(time.getFieldValue('TIME')).to.equal('14:30');
        time.setFieldValue('nonsense', 'TIME');
        expect(time.getFieldValue('TIME')).to.equal('14:30');
        const when = workspace.newBlock('datetime_value');
        when.setFieldValue('2026-1-5 9:05', 'DATETIME');
        expect(when.getFieldValue('DATETIME')).to.equal('2026-01-05 09:05');
        when.setFieldValue('2026-11-22T14:30', 'DATETIME');
        expect(when.getFieldValue('DATETIME')).to.equal('2026-11-22 14:30');

        const blocks = tableFlyoutBlocks('Log', 'table2', 'At', [
          { name: 'At', type: 'time' },
          { name: 'When', type: 'datetime' },
        ]);
        const adder = blocks.find((item) => item.type === 'table_add_row');
        expect(
          Object.values(adder.inputs.VALUES.block.inputs).map((input) => input.shadow.type)
        ).to.deep.equal(['time_value', 'datetime_value']);
      });

      it('rounds money to the smallest coin without binary drift', function () {
        flock.createTable('Shop', ['Price', 'Yen'], [], {
          Price: { type: 'money', currency: 'GBP' },
          Yen: { type: 'money', currency: 'JPY' },
        });
        flock.addTableRow('Shop', ['1.005', '1.5']);
        flock.addTableRow('Shop', ['-1.005', 2.4]);
        flock.addTableRow('Shop', ['£3.456', '¥1,234']);
        expect(flock.getTableColumn('Shop', 'Price')).to.deep.equal([1.01, -1.01, 3.46]);
        expect(flock.getTableColumn('Shop', 'Yen')).to.deep.equal([2, 2, 1234]);
        const money = workspace.newBlock('money_value');
        money.setFieldValue('GBP', 'CURRENCY');
        money.setFieldValue('1.005', 'AMOUNT');
        expect(money.getFieldValue('AMOUNT')).to.equal('1.01');
        money.setFieldValue('USD', 'CURRENCY');
        expect(money.getFieldValue('AMOUNT')).to.equal('1.01');
        expect(money.getField('CURRENCY').getOptions().map(([label]) => label)).to.deep.equal([
          '$',
          '£',
          '€',
        ]);
      });

      it('keeps column types with their columns when names repeat or collide', function () {
        const creator = load(['A', 'A'], {
          columns: ['A', 'A 2'],
          rows: [],
          types: { A: { type: 'number' }, 'A 2': { type: 'date' } },
        });
        const types = (owner) =>
          startColumnSpecs(owner).map((spec) => `${spec.name}:${spec.type}`);
        moveStartColumn(creator, 0, 1);
        expect(types(creator)).to.deep.equal(['A 2:date', 'A:number']);
        deleteStartColumn(creator, 0);
        expect(types(creator)).to.deep.equal(['A:number']);

        const other = load(['A', 'B'], {
          columns: ['A', 'B'],
          rows: [],
          types: { A: { type: 'number' }, B: { type: 'date' } },
        });
        renameStartColumn(other, 0, 'B');
        expect(types(other)).to.deep.equal(['B 2:number', 'B:date']);
      });

      it('keeps a type for a column called __proto__', function () {
        const creator = load(['__proto__'], { columns: ['__proto__'], rows: [] });
        setStartColumnType(creator, 0, 'number');
        expect(Object.keys(startData(creator).types)).to.deep.equal(['__proto__']);
        const json = Blockly.serialization.workspaces.save(workspace);
        workspace.clear();
        Blockly.serialization.workspaces.load(json, workspace);
        const reloaded = workspace.getBlocksByType('table_create', false)[0];
        expect(startColumnSpecs(reloaded)[0]).to.deep.equal({ name: '__proto__', type: 'number' });
        const code = compileFlockProject(json);
        expect(code, code).to.match(/Shop = useTable\("Shop", "Shop__[^"]{20}"\);/);
        flock.createTable('Odd', ['__proto__'], [['7']], [['__proto__', { type: 'number' }]]);
        expect(flock.getTableValue('Odd', 1, '__proto__')).to.equal(7);
      });

      it('drops column edits and colour picks meant for another table or row', function () {
        Blockly.serialization.workspaces.load(
          project(
            chain(
              creatorOf(['Colour'], {
                columns: ['Colour'],
                rows: [['#ff0000'], ['#0000ff']],
                types: { Colour: { type: 'color' } },
              }),
              {
                ...tableCreate(table('Other'), ['Colour'], {
                  rows: [['#ffffff']],
                  types: { Colour: { type: 'color' } },
                }),
              }
            )
          ),
          workspace
        );
        const [shop, other] = workspace.getBlocksByType('table_create', false);
        const original = window.flockColorPicker;
        const picker = {
          isOpen: false,
          open(start, { onConfirm }) {
            this.isOpen = true;
            this._confirmOverride = onConfirm;
            this.confirm = onConfirm;
          },
          close() {
            this.isOpen = false;
            this._confirmOverride = null;
          },
        };
        window.flockColorPicker = picker;
        const key = (keyName) =>
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: keyName, bubbles: true })
          );
        try {
          openTableEditor(shop);
          key('Enter');
          expect(picker.isOpen).to.equal(true);
          openTableEditor(other);
          expect(picker.isOpen).to.equal(false);
          picker.confirm('#00ff00');
          expect(startRows(shop)).to.deep.equal([['#ff0000'], ['#0000ff']]);
          expect(startRows(other)).to.deep.equal([['#ffffff']]);

          openTableEditor(shop);
          key('Enter');
          insertStartRow(shop, 0);
          picker.confirm('#00ff00');
          expect(startRows(shop)).to.deep.equal([[''], ['#ff0000'], ['#0000ff']]);

          key('Enter');
          picker.confirm('#00ff00');
          expect(startRows(shop)[0]).to.deep.equal(['#00ff00']);

          key('ArrowUp');
          key('Enter');
          expect(document.querySelector('th.table-editor-editing')).to.not.equal(null);
          openTableEditor(other);
          expect(document.querySelector('th.table-editor-editing')).to.equal(null);
          expect(startColumnSpecs(other)).to.deep.equal([{ name: 'Colour', type: 'color' }]);
        } finally {
          window.flockColorPicker = original;
          document.querySelector('.table-editor').hidden = true;
        }
      });

      it('paints a colour cell with the open picker colour when clicked', function () {
        Blockly.serialization.workspaces.load(
          project(
            creatorOf(['Colour', 'Name'], {
              columns: ['Colour', 'Name'],
              rows: [['#ff0000', 'a'], ['#0000ff', 'b']],
              types: { Colour: { type: 'color' } },
            })
          ),
          workspace
        );
        const [shop] = workspace.getBlocksByType('table_create', false);
        const original = window.flockColorPicker;
        let opened = 0;
        const picker = {
          isOpen: true,
          currentColor: '#00ff00',
          open(start, { onConfirm }) {
            opened += 1;
            this.confirm = onConfirm;
          },
        };
        window.flockColorPicker = picker;
        const press = (row, column) =>
          document
            .querySelector(`.table-editor-grid [data-row="${row}"][data-column="${column}"]`)
            .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        try {
          openTableEditor(shop);
          press(1, 0);
          expect(startRows(shop)).to.deep.equal([
            ['#ff0000', 'a'],
            ['#00ff00', 'b'],
          ]);
          expect(picker._colourFieldPointerDown).to.equal(true);
          expect(opened).to.equal(0);
          picker._colourFieldPointerDown = false;
          press(0, 1);
          expect(startRows(shop)[0]).to.deep.equal(['#ff0000', 'a']);
          expect(picker._colourFieldPointerDown).to.equal(false);

          press(0, 0);
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
          );
          expect(opened).to.equal(1);
          picker.currentColor = '#ffff00';
          press(1, 0);
          picker.confirm('#00ffff');
          expect(startRows(shop)).to.deep.equal([
            ['#00ffff', 'a'],
            ['#ffff00', 'b'],
          ]);
        } finally {
          window.flockColorPicker = original;
          document.querySelector('.table-editor').hidden = true;
        }
      });

      it('shows colours with an alpha by their solid colour', function () {
        Blockly.serialization.workspaces.load(
          project(
            creatorOf(['Colour'], {
              columns: ['Colour'],
              rows: [['#11223380']],
              types: { Colour: { type: 'color' } },
            })
          ),
          workspace
        );
        const [shop] = workspace.getBlocksByType('table_create', false);
        const original = window.flockColorPicker;
        let started = null;
        window.flockColorPicker = {
          isOpen: false,
          open(start) {
            started = start;
          },
        };
        try {
          openTableEditor(shop);
          const cell = document.querySelector('.table-editor-colour');
          expect(cell.style.color).to.equal('rgb(255, 255, 255)');
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
          );
          expect(started).to.equal('#112233');
        } finally {
          window.flockColorPicker = original;
          document.querySelector('.table-editor').hidden = true;
        }
      });

      it('does not guess row positions when creators of a table disagree', function () {
        const second = tableCreate(table('Shop'), ['B'], { types: { B: { type: 'date' } } });
        load(
          ['A'],
          { columns: ['A'], rows: [], types: { A: { type: 'number' } } },
          chain(
            second,
            block('table_add_row', {
              fields: { TABLE: table('Shop') },
              inputs: { VALUES: list(text('2026-01-01')) },
            }),
            block('table_set_value', {
              fields: { TABLE: table('Shop') },
              inputs: { ROW: num(0), COLUMN: text('B'), VALUE: text('soon') },
            })
          )
        );
        const adder = workspace.getBlocksByType('table_add_row', false)[0];
        expect(tableValueWarningFor(adder)).to.equal(null);
        const setter = workspace.getBlocksByType('table_set_value', false)[0];
        expect(tableValueWarningFor(setter)).to.match(/dates.*soon/);
      });

      it('ignores a column type when creators give the same name different types', function () {
        const second = tableCreate(table('Shop'), ['A'], { types: { A: { type: 'date' } } });
        load(
          ['A'],
          { columns: ['A'], rows: [], types: { A: { type: 'number' } } },
          chain(
            second,
            block('table_set_value', {
              fields: { TABLE: table('Shop') },
              inputs: { ROW: num(0), COLUMN: text('A'), VALUE: text('soon') },
            })
          )
        );
        const setter = workspace.getBlocksByType('table_set_value', false)[0];
        expect(tableValueWarningFor(setter)).to.equal(null);
      });

      it('ignores a column type when add column blocks give the same name different types', function () {
        const addColumn = (type) =>
          block('table_add_column', {
            fields: { TABLE: table('Shop'), TYPE: type },
            inputs: { NAME: text('B') },
          });
        const setValue = (column, value) =>
          block('table_set_value', {
            fields: { TABLE: table('Shop') },
            inputs: { ROW: num(1), COLUMN: text(column), VALUE: text(value) },
          });
        load(
          ['A'],
          { columns: ['A'], rows: [], types: { A: { type: 'number' } } },
          chain(addColumn('NUMBER'), addColumn('DATE'), addColumn('NUMBER'), setValue('B', 'soon'))
        );
        const [setter] = workspace.getBlocksByType('table_set_value', false);
        expect(tableValueWarningFor(setter)).to.equal(null);
        const [, dated] = workspace.getBlocksByType('table_add_column', false);
        dated.setFieldValue('NUMBER', 'TYPE');
        expect(tableValueWarningFor(setter)).to.match(/numbers.*soon/);
      });

      it('keeps the create column type when an add column block repeats the column', function () {
        load(
          ['A'],
          { columns: ['A'], rows: [], types: { A: { type: 'number' } } },
          chain(
            block('table_add_column', {
              fields: { TABLE: table('Shop'), TYPE: 'DATE' },
              inputs: { NAME: text('A') },
            }),
            block('table_set_value', {
              fields: { TABLE: table('Shop') },
              inputs: { ROW: num(1), COLUMN: text('A'), VALUE: text('soon') },
            })
          )
        );
        const [setter] = workspace.getBlocksByType('table_set_value', false);
        expect(tableValueWarningFor(setter)).to.match(/numbers.*soon/);
      });

      it('closes the column editor when undo moves another column into its place', async function () {
        const creator = load(['A', 'C'], {
          columns: ['A', 'C'],
          rows: [],
          types: { C: { type: 'date' } },
        });
        insertStartColumn(creator, 1);
        await settle();
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const key = (keyName) =>
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: keyName, bubbles: true })
          );
        try {
          key('ArrowRight');
          key('ArrowUp');
          key('Enter');
          expect(panel.querySelector('th.table-editor-editing')).to.not.equal(null);
          workspace.undo(false);
          await settle();
          expect(startColumns(creator)).to.deep.equal(['A', 'C']);
          expect(panel.querySelector('th.table-editor-editing')).to.equal(null);
          expect(startColumnSpecs(creator)[1]).to.deep.equal({ name: 'C', type: 'date' });
        } finally {
          panel.hidden = true;
        }
      });

      it('checks values set by code', function () {
        flock.createTable('Shop', ['Name', 'Stock'], [['Apple', '3']], { Stock: { type: 'number' } });
        expect(flock.getTableValue('Shop', 1, 'Stock')).to.equal(3);
        flock.setTableValue('Shop', 1, 'Stock', 'many');
        expect(flock.getTableValue('Shop', 1, 'Stock')).to.equal('many');
        expect(keys()).to.deep.equal(['table_value_not_number']);
        flock.setTableColumn('Shop', 'Stock', ['5']);
        expect(flock.getTableColumn('Shop', 'Stock')).to.deep.equal([5]);
      });

      it('sorts by the column type', function () {
        flock.createTable('Shop', ['Size', 'Code', 'Colour'], [], {
          Size: { type: 'category', values: ['S', 'M', 'L'] },
          Code: { type: 'text' },
          Colour: { type: 'color' },
        });
        flock.addTableRow('Shop', ['L', '10', '#0000ff']);
        flock.addTableRow('Shop', ['S', '9', '#ff0000']);
        flock.addTableRow('Shop', ['M', 'b', '#00ff00']);
        const column = (name) => flock.getTableColumn('Shop', name);
        flock.sortTable('Shop', 'Size', 'ASCENDING');
        expect(column('Size')).to.deep.equal(['S', 'M', 'L']);
        flock.sortTable('Shop', 'Code', 'ASCENDING');
        expect(column('Code')).to.deep.equal(['9', '10', 'b']);
        flock.sortTable('Shop', 'Colour', 'ASCENDING');
        expect(column('Colour')).to.deep.equal(['#ff0000', '#00ff00', '#0000ff']);
      });

      it('sorts from the arrow on a column letter or the toolbar', async function () {
        const shop = load(['Name', 'Price'], {
          columns: ['Name', 'Price'],
          rows: [['a', 10], ['b', 2], ['c', '']],
          types: { Price: { type: 'number' } },
        });
        const panel = document.querySelector('.table-editor');
        const header = (row, column) =>
          panel.querySelector(`.table-editor-grid [data-row="${row}"][data-column="${column}"]`);
        const mark = (column) => header(-2, column).querySelector('.table-editor-sort');
        const clickArrow = (column, between = () => {}) => {
          mark(column).dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, button: 0 })
          );
          between();
          mark(column).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        };
        const sortButton = () => panel.querySelector('.table-editor-toolbar [aria-label^="Sort"]');
        try {
          openTableEditor(shop);
          clickArrow(1);
          expect(startRows(shop)).to.deep.equal([['b', 2], ['a', 10], ['c', '']]);
          expect(sortButton().title).to.equal('Sort by Price, largest first');
          clickArrow(1);
          expect(startRows(shop)).to.deep.equal([['a', 10], ['b', 2], ['c', '']]);
          expect(document.activeElement).to.equal(header(0, 1));
          sortButton().click();
          expect(startRows(shop)).to.deep.equal([['b', 2], ['a', 10], ['c', '']]);
          expect(document.activeElement).to.equal(sortButton());
          sortButton().click();
          expect(startRows(shop)).to.deep.equal([['a', 10], ['b', 2], ['c', '']]);
          expect(document.activeElement).to.equal(sortButton());
          header(0, 0).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
          expect(sortButton().title).to.equal('Sort by Name, Z to A');
          sortButton().click();
          expect(startRows(shop)).to.deep.equal([['c', ''], ['b', 2], ['a', 10]]);
          expect(sortButton().title).to.equal('Sort by Name, A to Z');
          expect(panel.querySelector('[aria-sort]')).to.equal(null);
          header(2, 0).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
          header(2, 0).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          const input = panel.querySelector('.table-editor-grid input');
          input.value = 'z';
          clickArrow(0, () => input.blur());
          expect(startRows(shop)).to.deep.equal([['b', 2], ['c', ''], ['z', 10]]);
          header(-1, 0).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
          header(-1, 0).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
          await new Promise((resolve) => setTimeout(resolve));
          const nameInput = panel.querySelector('.table-editor-names input');
          nameInput.value = 'Item';
          sortButton().click();
          expect(startColumns(shop)).to.deep.equal(['Item', 'Price']);
          expect(startRows(shop)).to.deep.equal([['z', 10], ['c', ''], ['b', 2]]);
        } finally {
          panel.hidden = true;
        }
      });

      it('generates column types from the extra state, dates and money', function () {
        const types = { Price: { type: 'money', currency: 'USD' }, When: { type: 'date' } };
        const code = compileFlockProject(
          project(
            chain(
              creatorOf(['Price', 'When'], { columns: ['Price', 'When'], rows: [], types }),
              block('table_add_row', {
                fields: { TABLE: table('Shop') },
                inputs: {
                  VALUES: list(
                    value({ type: 'money_value', fields: { CURRENCY: 'USD', AMOUNT: '2.5' } }),
                    value({ type: 'date_value', fields: { DATE: '2026-11-22' } })
                  ),
                },
              })
            )
          )
        );
        expect(code, code).to.match(/Shop = useTable\("Shop", "Shop__[^"]{20}"\);/);
        expect(startData(load(['Price', 'When'], { columns: ['Price', 'When'], rows: [], types })).types).to.deep.equal(types);
        expect(code, code).to.include('addTableRow(Shop, [2.5, "2026-11-22"]);');
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('changes a column type in the extra state and undoes it', async function () {
        const creator = load(['Name', 'Height'], {
          columns: ['Name', 'Height'],
          rows: [
            ['Burj', '828'],
            ['Tower', 'tall'],
          ],
        });
        setStartColumnType(creator, 1, 'number');
        expect(columnTexts(creator)).to.deep.equal(['Name', 'Height']);
        expect(startColumnSpecs(creator)[1]).to.deep.equal({ name: 'Height', type: 'number' });
        expect(startRows(creator)).to.deep.equal([
          ['Burj', 828],
          ['Tower', 'tall'],
        ]);
        expect(tableStartDataWarningFor(creator)).to.match(/row 2.*tall/);
        renameStartColumn(creator, 1, 'Tall');
        expect(startColumnSpecs(creator)[1]).to.deep.equal({ name: 'Tall', type: 'number' });
        renameStartColumn(creator, 1, 'Big');
        await settle();
        expect(startColumnSpecs(creator)[1]).to.deep.equal({ name: 'Big', type: 'number' });
        await settle();
        workspace.undo(false);
        await settle();
        workspace.undo(false);
        await settle();
        workspace.undo(false);
        await settle();
        expect(startColumnSpecs(creator)[1]).to.deep.equal({ name: 'Height', type: null });
        expect(startRows(creator)[0]).to.deep.equal(['Burj', '828']);
      });

      it('only makes a category when the column has few enough different values', function () {
        const rows = (count) => Array.from({ length: count }, (_, i) => [`v${i}`]);
        const many = load(['Id'], { columns: ['Id'], rows: rows(TABLE_CATEGORY_MAX_VALUES + 1) });
        expect(setStartColumnType(many, 0, 'category')).to.equal(null);
        expect(startColumnSpecs(many)[0].type).to.equal(null);
        const few = load(['Id'], { columns: ['Id'], rows: rows(TABLE_CATEGORY_MAX_VALUES) });
        setStartColumnType(few, 0, 'category');
        expect(startColumnSpecs(few)[0].values).to.have.length(TABLE_CATEGORY_MAX_VALUES);
      });

      it('keeps new values as plain text once a category is full', function () {
        const values = Array.from({ length: TABLE_CATEGORY_MAX_VALUES - 1 }, (_, i) => `v${i}`);
        const creator = load(['Id'], {
          columns: ['Id'],
          rows: [['v0'], ['v1']],
          types: [['Id', { type: 'category', values }]],
        });
        expect(setStartCell(creator, 0, 0, 'new')).to.deep.equal({ added: 'new' });
        expect(setStartCell(creator, 1, 0, 'extra')).to.deep.equal({});
        pasteStartCells(creator, 2, 0, [['more'], ['again']]);
        expect(startColumnSpecs(creator)[0].values).to.have.length(TABLE_CATEGORY_MAX_VALUES);
        expect(startColumnSpecs(creator)[0].values).not.to.include.members(['extra', 'more']);
        expect(startRows(creator)).to.deep.equal([['new'], ['extra'], ['more'], ['again']]);
      });

      it('makes category values from the data and adds new ones', function () {
        const creator = load(['Size'], { columns: ['Size'], rows: [['S'], ['M'], ['S']] });
        setStartColumnType(creator, 0, 'category');
        expect(startColumnSpecs(creator)[0].values).to.deep.equal(['S', 'M']);
        expect(setStartCell(creator, 0, 0, 'l')).to.deep.equal({ added: 'l' });
        expect(setStartCell(creator, 1, 0, 'm')).to.deep.equal({});
        expect(startColumnSpecs(creator)[0].values).to.deep.equal(['S', 'M', 'l']);
        expect(startRows(creator)).to.deep.equal([['l'], ['M'], ['S']]);
        const json = Blockly.serialization.workspaces.save(workspace);
        workspace.clear();
        Blockly.serialization.workspaces.load(json, workspace);
        const reloaded = workspace.getBlocksByType('table_create', false)[0];
        expect(startColumnSpecs(reloaded)[0].values).to.deep.equal(['S', 'M', 'l']);
      });

      it('renames, removes and adds category values from the settings', function () {
        const creator = load(['Size'], {
          columns: ['Size'],
          rows: [['S'], ['M']],
          types: { Size: { type: 'category', values: ['S', 'M'] } },
        });
        configureStartColumn(creator, 0, {
          type: 'category',
          values: ['Small', 'Large'],
          renames: new Map([['S', 'Small']]),
        });
        expect(startColumnSpecs(creator)[0].values).to.deep.equal(['Small', 'Large']);
        expect(startRows(creator)).to.deep.equal([['Small'], ['M']]);
        expect(tableStartDataWarningFor(creator)).to.match(/'M'/);
        expect(
          configureStartColumn(creator, 0, { type: 'category', values: ['Small', 'Large'] })
        ).to.equal(null);
        configureStartColumn(creator, 0, { name: 'Sizes', type: 'money', currency: 'JPY' });
        expect(columnTexts(creator)).to.deep.equal(['Sizes']);
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Sizes',
          type: 'money',
          currency: 'JPY',
        });
      });

      it('keeps a tally format on number columns only', function () {
        const creator = load(['Count'], { columns: ['Count'], rows: [[3]] });
        configureStartColumn(creator, 0, { type: 'number', format: 'tally' });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Count',
          type: 'number',
          format: 'tally',
        });
        configureStartColumn(creator, 0, { type: 'number', format: undefined });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({ name: 'Count', type: 'number' });
        configureStartColumn(creator, 0, { type: 'text', format: 'tally' });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({ name: 'Count', type: 'text' });
        expect(startRows(creator)).to.deep.equal([['3']]);
      });

      it('keeps percent and decimal places on number columns only', function () {
        const creator = load(['Share'], { columns: ['Share'], rows: [[0.25]] });
        configureStartColumn(creator, 0, { type: 'number', format: 'percent', places: 1 });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Share',
          type: 'number',
          format: 'percent',
          places: 1,
        });
        configureStartColumn(creator, 0, { type: 'number', format: undefined });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Share',
          type: 'number',
          places: 1,
        });
        configureStartColumn(creator, 0, { type: 'number', format: 'tally' });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Share',
          type: 'number',
          format: 'tally',
        });
        configureStartColumn(creator, 0, { type: 'text', places: 2 });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({ name: 'Share', type: 'text' });
        expect(startRows(creator)).to.deep.equal([['0.25']]);
      });

      it('reads percent cells as the number before the percent sign', function () {
        const spec = { name: 'Share', type: 'number', format: 'percent' };
        expect(typedCell(spec, '25%')).to.deep.equal({ value: 25, ok: true });
        expect(typedCell(spec, ' 7.5 % ')).to.deep.equal({ value: 7.5, ok: true });
        expect(typedCell(spec, '25')).to.deep.equal({ value: 25, ok: true });
        expect(typedCell(spec, '25.%')).to.deep.equal({ value: 25, ok: true });
        expect(typedCell(spec, '%').ok).to.equal(false);
        expect(typedCell(spec, '%%').ok).to.equal(false);
        expect(typedCell(spec, 'abc%').ok).to.equal(false);
        expect(typedCell({ name: 'N', type: 'number' }, '25%').ok).to.equal(false);
      });

      it('keeps a unit on plain number columns only', function () {
        const creator = load(['Time'], { columns: ['Time'], rows: [[352]] });
        configureStartColumn(creator, 0, { type: 'number', unit: '  ms  ', places: 1 });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Time',
          type: 'number',
          places: 1,
          unit: 'ms',
        });
        configureStartColumn(creator, 0, { type: 'number', format: 'percent' });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({
          name: 'Time',
          type: 'number',
          format: 'percent',
          places: 1,
        });
        configureStartColumn(creator, 0, {
          type: 'number',
          format: undefined,
          unit: 'x'.repeat(20),
        });
        expect(startColumnSpecs(creator)[0].unit).to.equal('x'.repeat(12));
        configureStartColumn(creator, 0, { type: 'text' });
        expect(startColumnSpecs(creator)[0]).to.deep.equal({ name: 'Time', type: 'text' });
      });

      it('reads number cells typed with their unit', function () {
        const spec = { name: 'Time', type: 'number', unit: 'ms' };
        expect(typedCell(spec, '352 ms')).to.deep.equal({ value: 352, ok: true });
        expect(typedCell(spec, '352MS')).to.deep.equal({ value: 352, ok: true });
        expect(typedCell(spec, '352')).to.deep.equal({ value: 352, ok: true });
        expect(typedCell(spec, '352 s').ok).to.equal(false);
        expect(typedCell(spec, 'ms').ok).to.equal(false);
        expect(typedCell({ name: 'T', type: 'number', unit: '°C' }, '21.5°C').value).to.equal(21.5);
        const digitUnit = { name: 'N', type: 'number', unit: '2' };
        expect(typedCell(digitUnit, '12')).to.deep.equal({ value: 12, ok: true });
        expect(typedCell(digitUnit, '12 2')).to.deep.equal({ value: 122, ok: true });
        const exponentUnit = { name: 'N', type: 'number', unit: 'e5' };
        expect(typedCell(exponentUnit, '1e5')).to.deep.equal({ value: 100000, ok: true });
        const byteUnit = { name: 'N', type: 'number', unit: 'B' };
        expect(typedCell(byteUnit, '12 B')).to.deep.equal({ value: 12, ok: true });
        expect(typedCell(byteUnit, '12B')).to.deep.equal({ value: 12, ok: true });
      });

      it('shows numbers with their unit', function () {
        const number = (settings) => ({ name: 'N', type: 'number', ...settings });
        expect(numberText(number({ unit: 'ms' }), 352)).to.equal('352 ms');
        expect(numberText(number({ unit: 's', places: 2 }), 0.3524)).to.equal('0.35 s');
        expect(numberText(number({ unit: '°C' }), 21.5)).to.equal('21.5 °C');
        expect(numberText(number({ unit: '°' }), 90)).to.equal('90°');
        expect(cellText(number({ unit: 'cm' }), 12)).to.equal('12 cm');
        expect(cellText(number({ unit: 'cm' }), '')).to.equal('');
      });

      it('shows numbers with their decimal places and percent format', function () {
        const number = (settings) => ({ name: 'N', type: 'number', ...settings });
        expect(numberText(number({}), 2.5)).to.equal('2.5');
        expect(numberText(number({}), 0.1 + 0.2)).to.equal('0.3');
        expect(numberText(number({ unit: 's' }), 0.7 * 3)).to.equal('2.1 s');
        expect(numberText(number({}), 1 / 3)).to.equal('0.333333333333333');
        expect(numberText(number({}), 9007199254740991)).to.equal('9007199254740991');
        expect(numberText(number({ format: 'percent' }), 0.1 + 0.2)).to.equal('0.3%');
        expect(numberText(number({ places: 2 }), 2.5)).to.equal('2.50');
        expect(numberText(number({ places: 0 }), 2.5)).to.equal('3');
        expect(numberText(number({ places: 2 }), 1.005)).to.equal('1.01');
        expect(numberText(number({ places: 1 }), -0.04)).to.equal('0.0');
        expect(numberText(number({ places: 0 }), 1234567)).to.equal('1234567');
        expect(numberText(number({ format: 'percent' }), 8.167)).to.equal('8.167%');
        expect(numberText(number({ format: 'percent', places: 1 }), 100 / 3)).to.equal('33.3%');
        expect(numberText(number({ format: 'percent', places: 0 }), 150)).to.equal('150%');
        expect(cellText(number({ format: 'percent' }), 25)).to.equal('25%');
        expect(cellText({ name: 'N', type: null }, 0.1 + 0.2)).to.equal('0.3');
        expect(cellText(null, 9007199254740991)).to.equal('9007199254740991');
        expect(cellText({ name: 'N', type: null }, '0.30000000000000004')).to.equal(
          '0.30000000000000004'
        );
        expect(cellText(number({ places: 2 }), '')).to.equal('');
        expect(cellText(number({ places: 2 }), 'tall')).to.equal('tall');
      });

      it('forgets the type of a deleted column', function () {
        const creator = load(['Name', 'Height'], {
          columns: ['Name', 'Height'],
          rows: [],
          types: { Height: { type: 'number' } },
        });
        deleteStartColumn(creator, 1);
        expect(startData(creator).types).to.deep.equal({});
      });

      it('warns when a value block does not fit its column', function () {
        load(
          ['Height', 'Colour'],
          {
            columns: ['Height', 'Colour'],
            rows: [],
            types: { Height: { type: 'number' }, Colour: { type: 'color' } },
          },
          block('table_add_row', {
            fields: { TABLE: table('Shop') },
            inputs: { VALUES: list(text('tall'), text('red')) },
          })
        );
        const adder = workspace.getBlocksByType('table_add_row', false)[0];
        expect(tableValueWarningFor(adder)).to.match(/Height.*numbers.*tall/);
        adder.getInputTargetBlock('VALUES').getInputTargetBlock('ADD0').setFieldValue('5', 'TEXT');
        expect(tableValueWarningFor(adder)).to.equal(null);
      });

      it('keeps one emoji in an emoji column and flags anything else', function () {
        flock.createTable('Pets', ['Pet'], [], { Pet: { type: 'emoji' } });
        flock.addTableRow('Pets', [' \u{1F431} ']);
        flock.addTableRow('Pets', ['\u{2764}']);
        flock.addTableRow('Pets', ['cat']);
        expect(flock.getTableColumn('Pets', 'Pet')).to.deep.equal([
          '\u{1F431}',
          '\u{2764}\u{FE0F}',
          'cat',
        ]);
        expect(keys()).to.deep.equal(['table_value_not_emoji']);
      });

      it('generates an emoji block as a string and offers it for emoji columns', function () {
        const types = { Pet: { type: 'emoji' } };
        const code = compileFlockProject(
          project(
            chain(
              creatorOf(['Pet'], { columns: ['Pet'], rows: [], types }),
              block('table_add_row', {
                fields: { TABLE: table('Shop') },
                inputs: {
                  VALUES: list(value({ type: 'emoji_value', fields: { EMOJI: '\u{1F436}' } })),
                },
              })
            )
          )
        );
        expect(code, code).to.include('addTableRow(Shop, ["\u{1F436}"]);');
        expect(() => flock.prepareUserCode(code)).not.to.throw();
        const blocks = tableFlyoutBlocks('Pets', 'table2', 'Pet', [{ name: 'Pet', type: 'emoji' }]);
        const setter = blocks.find((item) => item.type === 'table_set_value');
        expect(setter.inputs.VALUE.shadow.type).to.equal('emoji_value');
      });

      it('keeps material names in a material column and flags anything else', function () {
        flock.createTable('Walls', ['Wall'], [], { Wall: { type: 'material' } });
        flock.addTableRow('Walls', [' Bricks ']);
        flock.addTableRow('Walls', ['planks.png']);
        flock.addTableRow('Walls', ['cheese']);
        expect(flock.getTableColumn('Walls', 'Wall')).to.deep.equal(['bricks', 'planks', 'cheese']);
        expect(keys()).to.deep.equal(['table_value_not_material']);
      });

      it('keeps the emoji block to one emoji', function () {
        const emoji = workspace.newBlock('emoji_value');
        expect(emoji.getFieldValue('EMOJI')).to.equal('\u{1F600}');
        emoji.setFieldValue('not an emoji', 'EMOJI');
        expect(emoji.getFieldValue('EMOJI')).to.equal('\u{1F600}');
        const runner = '\u{1F3C3}\u{1F3FD}\u{200D}\u{2640}\u{FE0F}';
        emoji.setFieldValue(runner, 'EMOJI');
        expect(emoji.getFieldValue('EMOJI')).to.equal(runner);
      });

      it('keeps true or false in a checkbox column and flags anything else', function () {
        flock.createTable('Jobs', ['Job', 'Done'], [['Dishes', 'yes'], ['Bins', '']], {
          Done: { type: 'checkbox' },
        });
        flock.addTableRow('Jobs', ['Walk', true]);
        flock.addTableRow('Jobs', ['Feed', ' 0 ']);
        flock.addTableRow('Jobs', ['Wash', '✔️']);
        flock.addTableRow('Jobs', ['Tidy', 'maybe']);
        flock.addTableColumn('Jobs', { name: 'Paid', type: 'checkbox' });
        expect(flock.getTableColumn('Jobs', 'Done')).to.deep.equal([
          true,
          false,
          true,
          false,
          true,
          'maybe',
        ]);
        expect(flock.getTableColumn('Jobs', 'Paid')).to.deep.equal(Array(6).fill(false));
        expect(keys()).to.deep.equal(['table_value_not_checkbox']);
        flock.deleteTableRow('Jobs', 6);
        expect(flock.findTableRow('Jobs', 'Done', 'no')).to.equal(2);
        flock.sortTable('Jobs', 'Done');
        expect(flock.getTableColumn('Jobs', 'Done')).to.deep.equal([false, false, true, true, true]);
      });

      it('starts checkbox cells unticked and converts a column to and from checkboxes', function () {
        const creator = load(['Done'], { columns: ['Done'], rows: [['yes'], ['no'], ['?']] });
        setStartColumnType(creator, 0, 'checkbox');
        expect(startRows(creator)).to.deep.equal([[true], [false], ['?']]);
        expect(tableStartDataWarningFor(creator)).to.match(/true or false/);
        setStartCell(creator, 2, 0, '');
        insertStartRow(creator, 3);
        expect(startRows(creator)).to.deep.equal([[true], [false], [false], [false]]);
        expect(tableStartDataWarningFor(creator)).to.equal(null);
        replaceStartData(creator, ['Done'], [['TRUE'], ['FALSE'], ['']]);
        expect(startRows(creator)).to.deep.equal([[true], [false], [false]]);
        setStartColumnType(creator, 0, 'text');
        expect(startRows(creator)).to.deep.equal([['true'], ['false'], ['false']]);
      });

      const withEditorStyles = async (test) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/ui/tableEditor.css';
        const loaded = new Promise((resolve) => link.addEventListener('load', resolve));
        document.head.append(link);
        await loaded;
        try {
          await test();
        } finally {
          link.remove();
        }
      };

      it('fits columns to the values on screen, up to a width for each type', async function () {
        const columns = ['Name', 'Note', 'Done', 'Count'];
        const types = {
          Name: { type: 'text' },
          Done: { type: 'checkbox' },
          Count: { type: 'number' },
        };
        const panel = () => document.querySelector('.table-editor');
        const widths = () =>
          [...panel().querySelectorAll('tbody tr[role="row"]:nth-child(2) > td')].map(
            (cell) => cell.getBoundingClientRect().width
          );
        await withEditorStyles(() => {
          openTableEditor(load(columns, { columns, rows: [['a', 'b', true, 1]], types }));
          const [shortText, shortNote, shortDone, shortCount] = widths();
          const long = 'word '.repeat(200);
          openTableEditor(
            load(columns, { columns, rows: [[long, long, true, 12345678901234]], types })
          );
          const [text, note, done, count] = widths();
          expect(shortText).to.be.below(text);
          expect(shortNote).to.be.below(note);
          expect(shortCount).to.be.below(count);
          expect(text).to.be.closeTo(12 * 14, 1);
          expect(note).to.be.closeTo(9 * 14, 1);
          expect(count).to.be.closeTo(7 * 14, 1);
          expect(done).to.equal(shortDone);
          expect(done).to.be.below(count);
          panel().hidden = true;
        });
      });

      it('keeps column widths while scrolling, and fits them again when the panel is resized', async function () {
        const rows = Array.from({ length: 200 }, () => ['a']);
        rows.push(['a much longer name than the others']);
        const panel = document.querySelector('.table-editor');
        const scroller = panel.querySelector('.table-editor-scroll');
        const width = () => panel.querySelector('td[data-row="0"]').getBoundingClientRect().width;
        await withEditorStyles(async () => {
          openTableEditor(load(['Name'], { columns: ['Name'], rows }));
          const before = width();
          scroller.scrollTop = scroller.scrollHeight;
          scroller.dispatchEvent(new Event('scroll'));
          await new Promise((resolve) => requestAnimationFrame(resolve));
          expect(width()).to.equal(before);
          panel
            .querySelector('.table-editor-resize')
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
          expect(width()).to.be.above(before);
          panel.hidden = true;
        });
      });

      it('fits a column again when an edit is confirmed, up to the width for its type', async function () {
        const creator = load(['Name'], {
          columns: ['Name'],
          rows: [['a'], ['b']],
          types: { Name: { type: 'text' } },
        });
        const panel = document.querySelector('.table-editor');
        const width = () => panel.querySelector('td[data-row="0"]').getBoundingClientRect().width;
        const key = (target, keyName) =>
          target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true }));
        const change = async (value) => {
          key(document.activeElement, 'Enter');
          panel.querySelector('.table-editor-input').value = value;
          key(panel.querySelector('.table-editor-input'), 'Enter');
          await settle();
          key(document.activeElement, 'ArrowUp');
        };
        await withEditorStyles(async () => {
          openTableEditor(creator);
          const before = width();
          await change('a longer name');
          const grown = width();
          expect(grown).to.be.above(before);
          expect(grown).to.be.below(12 * 14);
          await change('word '.repeat(100));
          expect(width()).to.be.closeTo(12 * 14, 1);
          await change('a');
          expect(width()).to.be.closeTo(before, 1);
          panel.hidden = true;
        });
      });

      it('fits a column again when the row with its widest value is deleted', async function () {
        const creator = load(['Name'], { columns: ['Name'], rows: [['a'], ['a longer name']] });
        const panel = document.querySelector('.table-editor');
        const width = () => panel.querySelector('td[data-row="0"]').getBoundingClientRect().width;
        await withEditorStyles(async () => {
          openTableEditor(creator);
          const before = width();
          deleteStartRow(creator, 1);
          await settle();
          expect(width()).to.be.below(before);
          panel.hidden = true;
        });
      });

      describe('large tables', function () {
        const panel = () => document.querySelector('.table-editor');
        const scroller = () => panel().querySelector('.table-editor-scroll');
        const drawn = () => panel().querySelectorAll('tbody tr[role="row"]').length;
        const cellAt = (row, column = 0) =>
          panel().querySelector(`td[data-row="${row}"][data-column="${column}"]`);
        const onScreen = (element) => {
          const box = scroller().getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          return rect.top >= box.top && rect.bottom <= box.bottom;
        };
        const scrollTo = (top) => {
          scroller().scrollTop = top;
          scroller().dispatchEvent(new Event('scroll'));
        };
        const key = (keyName, options = {}) =>
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: keyName, bubbles: true, ...options })
          );
        const numbered = (count) => Array.from({ length: count }, (_, i) => [`item ${i + 1}`]);
        const openRows = (count) =>
          openTableEditor(load(['Name'], { columns: ['Name'], rows: numbered(count) }));

        afterEach(function () {
          panel().hidden = true;
          resetTables();
        });

        it('draws only the rows near the screen, and the rest as you scroll', async function () {
          await withEditorStyles(() => {
            openRows(1000);
            expect(drawn()).to.be.below(60);
            expect(panel().querySelector('table').getAttribute('aria-rowcount')).to.equal('1002');
            scrollTo(scroller().scrollHeight);
            expect(drawn()).to.be.below(60);
            expect(cellAt(999).textContent).to.equal('item 1000');
            expect(onScreen(cellAt(999))).to.equal(true);
            expect(cellAt(0)).to.equal(null);
          });
        });

        it('moves to rows that are not drawn yet from the keyboard', async function () {
          await withEditorStyles(() => {
            openRows(1000);
            key('End', { ctrlKey: true });
            expect(document.activeElement).to.equal(cellAt(999));
            expect(onScreen(cellAt(999))).to.equal(true);
            key('PageUp');
            expect(document.activeElement).to.equal(cellAt(989));
            key('Home', { ctrlKey: true });
            key('ArrowDown');
            expect(document.activeElement).to.equal(cellAt(0));
            expect(onScreen(cellAt(0))).to.equal(true);
          });
        });

        it('keeps the keyboard working when the chosen cell scrolls away', async function () {
          await withEditorStyles(() => {
            openRows(1000);
            expect(document.activeElement).to.equal(cellAt(0));
            scrollTo(scroller().scrollHeight);
            expect(cellAt(0)).to.equal(null);
            expect(panel().contains(document.activeElement)).to.equal(true);
            key('ArrowDown');
            expect(document.activeElement).to.equal(cellAt(1));
            expect(onScreen(cellAt(1))).to.equal(true);
          });
        });

        it('keeps a cell being typed in when scrolling near it, and saves it when scrolling far away', async function () {
          await withEditorStyles(() => {
            const creator = load(['Name'], { columns: ['Name'], rows: numbered(1000) });
            openTableEditor(creator);
            key('Enter');
            const input = panel().querySelector('.table-editor-input');
            input.value = 'changed';
            scrollTo(30 * 40);
            expect(input.isConnected).to.equal(true);
            scrollTo(scroller().scrollHeight);
            expect(panel().querySelector('.table-editor-input')).to.equal(null);
            expect(startRows(creator)[0]).to.deep.equal(['changed']);
            expect(onScreen(cellAt(999))).to.equal(true);
            expect(document.activeElement).to.equal(panel().querySelector('table'));
          });
        });

        it('lets Tab reach the grid when the chosen cell is scrolled away', async function () {
          await withEditorStyles(() => {
            openRows(1000);
            const grid = panel().querySelector('table');
            expect(grid.getAttribute('tabindex')).to.equal('-1');
            scrollTo(scroller().scrollHeight);
            expect(grid.getAttribute('tabindex')).to.equal('0');
            grid.focus();
            key('ArrowDown');
            expect(document.activeElement).to.equal(cellAt(1));
            expect(grid.getAttribute('tabindex')).to.equal('-1');
          });
        });

        it('keeps the scroll position when the table is drawn again', async function () {
          await withEditorStyles(async () => {
            const creator = load(['Name'], { columns: ['Name'], rows: numbered(1000) });
            openTableEditor(creator);
            scrollTo(scroller().scrollHeight / 2);
            const top = scroller().scrollTop;
            setStartCell(creator, 0, 0, 'renamed');
            await settle();
            expect(scroller().scrollTop).to.equal(top);
            const shown = [...panel().querySelectorAll('td[data-row]')].filter(onScreen);
            expect(shown.length).to.be.above(0);
            expect(Number(shown[0].dataset.row)).to.be.above(400);
          });
        });

        it('shows the selection on rows drawn while scrolling', async function () {
          await withEditorStyles(() => {
            openRows(1000);
            key('End', { ctrlKey: true, shiftKey: true });
            scrollTo(scroller().scrollHeight / 2);
            const shown = panel().querySelector('td[data-row]:not([data-row="0"])');
            const middle = Number(shown.dataset.row);
            expect(middle).to.be.above(400);
            expect(cellAt(middle).getAttribute('aria-selected')).to.equal('true');
          });
        });

        it('scrolls through a running table too tall to draw at full height', async function () {
          this.timeout(20000);
          const creator = load(['Name']);
          flock.createTable('Shop', ['Name'], numbered(400000));
          registerTable(tableKey('Shop', creator.id), liveTable('Shop'));
          await withEditorStyles(() => {
            openTableView(creator);
            expect(drawn()).to.be.below(60);
            expect(scroller().scrollHeight).to.be.below(10_100_000);
            scrollTo(scroller().scrollHeight);
            expect(cellAt(399999).textContent).to.equal('item 400000');
            expect(onScreen(cellAt(399999))).to.equal(true);
            scrollTo(scroller().scrollHeight / 2);
            const middle = Number(panel().querySelector('td[data-row]').dataset.row);
            expect(middle).to.be.within(190000, 210000);
            key('Home', { ctrlKey: true });
            key('ArrowDown');
            expect(document.activeElement).to.equal(cellAt(0));
            expect(onScreen(cellAt(0))).to.equal(true);
            key('End', { ctrlKey: true });
            expect(document.activeElement).to.equal(cellAt(399999));
            expect(onScreen(cellAt(399999))).to.equal(true);
          });
        });

        it('gives every kind of cell the same row height', async function () {
          const types = {
            Text: { type: 'text' },
            Count: { type: 'number' },
            Done: { type: 'checkbox' },
            Face: { type: 'emoji' },
            Paint: { type: 'color' },
            Look: { type: 'material' },
            Votes: { type: 'number', format: 'tally' },
            When: { type: 'date' },
          };
          const columns = Object.keys(types);
          const values = ['word', 'oops', true, '😀', '#ff0000', 'bricks', 5, '2026-12-12'];
          const rows = [
            columns.map(() => ''),
            ...values.map((value, i) => columns.map((_, c) => (c === i ? value : ''))),
          ];
          await withEditorStyles(() => {
            openTableEditor(load(columns, { columns, rows, types }));
            const heights = [...panel().querySelectorAll('tbody tr[role="row"]')].map(
              (row) => row.getBoundingClientRect().height
            );
            expect(heights).to.have.length(rows.length);
            for (const height of heights) expect(height).to.be.closeTo(heights[0], 0.01);
          });
        });
      });

      it('shows a tally as a number when its marks would not fit the column', function () {
        const creator = load(['Votes'], {
          columns: ['Votes'],
          rows: [[3], [80]],
          types: { Votes: { type: 'number', format: 'tally' } },
        });
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const cell = (row) => panel.querySelector(`td[data-row="${row}"][data-column="0"]`);
        try {
          expect(cell(0).querySelector('.table-editor-tally')).to.not.equal(null);
          expect(cell(1).querySelector('.table-editor-tally')).to.equal(null);
          expect(cell(1).textContent).to.equal('80');
        } finally {
          panel.hidden = true;
        }
      });

      it('ticks a checkbox cell with a mouse click', async function () {
        const creator = load(['Done'], {
          columns: ['Done'],
          rows: [[false]],
          types: { Done: { type: 'checkbox' } },
        });
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const cell = panel.querySelector('td[data-row="0"][data-column="0"]');
        const press = (type) =>
          cell.dispatchEvent(
            new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, pointerType: 'mouse' })
          );
        try {
          press('pointerdown');
          press('pointerup');
          await new Promise((resolve) => setTimeout(resolve, 0));
          expect(startRows(creator)).to.deep.equal([[true]]);
        } finally {
          panel.hidden = true;
        }
      });

      it('ticks checkbox cells with a click, Space, Enter and typed letters', async function () {
        const creator = load(['Done'], {
          columns: ['Done'],
          rows: [[false]],
          types: { Done: { type: 'checkbox' } },
        });
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const key = (keyName) =>
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: keyName, bubbles: true })
          );
        const cell = () => panel.querySelector('td[data-row="0"][data-column="0"]');
        const ticked = () => cell().querySelector('.table-editor-checkbox-tick') !== null;
        try {
          expect(ticked()).to.equal(false);
          expect(cell().getAttribute('aria-label')).to.equal('Done, row 1, not ticked');
          key(' ');
          expect(startRows(creator)).to.deep.equal([[true]]);
          expect(ticked()).to.equal(true);
          expect(cell().getAttribute('aria-label')).to.equal('Done, row 1, ticked');
          key('Enter');
          expect(startRows(creator)).to.deep.equal([[false]]);
          key('y');
          expect(startRows(creator)).to.deep.equal([[true]]);
          key('q');
          expect(startRows(creator)).to.deep.equal([[true]]);
          key('n');
          expect(startRows(creator)).to.deep.equal([[false]]);
          expect(panel.querySelector('.table-editor-input')).to.equal(null);
          cell().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
          cell().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
          await settle();
          expect(startRows(creator)).to.deep.equal([[true]]);
          key('Delete');
          expect(startRows(creator)).to.deep.equal([[false]]);
        } finally {
          panel.hidden = true;
        }
      });

      it('offers a true block for checkbox columns and checks it against the column', function () {
        const types = { Done: { type: 'checkbox' } };
        const blocks = tableFlyoutBlocks('Jobs', 'table2', 'Done', [
          { name: 'Done', type: 'checkbox' },
        ]);
        const setter = blocks.find((item) => item.type === 'table_set_value');
        expect(setter.inputs.VALUE.shadow).to.deep.equal({
          type: 'logic_boolean',
          fields: { BOOL: 'TRUE' },
        });
        load(
          ['Done'],
          { columns: ['Done'], rows: [], types },
          block('table_add_row', {
            fields: { TABLE: table('Shop') },
            inputs: { VALUES: list(value({ type: 'logic_boolean', fields: { BOOL: 'FALSE' } })) },
          })
        );
        const adder = workspace.getBlocksByType('table_add_row', false)[0];
        expect(tableValueWarningFor(adder)).to.equal(null);
      });

      it('rejects bad dates and keeps money to the smallest coin in the blocks', function () {
        const date = workspace.newBlock('date_value');
        date.setFieldValue('2026-2-3', 'DATE');
        expect(date.getFieldValue('DATE')).to.equal('2026-02-03');
        date.setFieldValue('2026-02-30', 'DATE');
        expect(date.getFieldValue('DATE')).to.equal('2026-02-03');
        const money = workspace.newBlock('money_value');
        money.setFieldValue('GBP', 'CURRENCY');
        money.setFieldValue('£3.456', 'AMOUNT');
        expect(money.getFieldValue('AMOUNT')).to.equal('3.46');
      });

      it('matches add row value blocks to the column types in the toolbox', function () {
        const blocks = tableFlyoutBlocks('Shop', 'table2', 'Price', [
          { name: 'Price', type: 'money', currency: 'EUR' },
          { name: 'When', type: 'date' },
          { name: 'Colour', type: 'color' },
        ]);
        const adder = blocks.find((item) => item.type === 'table_add_row');
        const types = Object.values(adder.inputs.VALUES.block.inputs).map(
          (input) => input.shadow.type
        );
        expect(types).to.deep.equal(['money_value', 'date_value', 'colour']);
        const setter = blocks.find((item) => item.type === 'table_set_value');
        expect(setter.inputs.VALUE.shadow.type).to.equal('money_value');
      });

      it('marks cells that do not fit with a warning triangle and says why', function () {
        const creator = load(['Height'], {
          columns: ['Height'],
          rows: [[5], ['tall']],
          types: { Height: { type: 'number' } },
        });
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        try {
          const bad = panel.querySelector('td[data-row="1"][data-column="0"]');
          expect(bad.querySelector('.table-editor-warning-icon')).to.not.equal(null);
          expect(bad.getAttribute('aria-description')).to.match(/numbers.*tall/);
          expect(bad.title).to.equal('');
          const problem = panel.querySelector('.table-editor-problem');
          expect(problem.hidden).to.equal(true);
          document.activeElement.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
          );
          expect(problem.hidden).to.equal(false);
          expect(problem.textContent).to.match(/numbers.*tall/);
          expect(problem.querySelector('.table-editor-warning-icon')).to.not.equal(null);
        } finally {
          panel.hidden = true;
        }
      });

      it('leaves removed category values out of the dropdown', function () {
        const creator = load(['Size'], {
          columns: ['Size'],
          rows: [['L']],
          types: { Size: { type: 'category', values: ['S', 'M'] } },
        });
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const key = (target, keyName) =>
          target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true }));
        try {
          key(document.activeElement, 'Enter');
          const select = panel.querySelector('select.table-editor-input');
          expect([...select.options].map((option) => option.value)).to.not.include('L');
          expect(select.selectedIndex).to.equal(-1);
          key(select, 'Enter');
          expect(startRows(creator)).to.deep.equal([['L']]);
          key(document.activeElement, 'ArrowUp');
          key(document.activeElement, 'ArrowDown');
          key(document.activeElement, 'Enter');
          panel.querySelector('select.table-editor-input').blur();
          expect(startRows(creator)).to.deep.equal([['L']]);
        } finally {
          panel.hidden = true;
        }
      });

      it('picks category values from a dropdown and adds new ones', async function () {
        const creator = load(['Size'], {
          columns: ['Size'],
          rows: [['S']],
          types: { Size: { type: 'category', values: ['S', 'M'] } },
        });
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const key = (target, keyName) =>
          target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true }));
        try {
          key(document.activeElement, 'Enter');
          const select = panel.querySelector('select.table-editor-input');
          const options = [...select.options].map((option) => option.textContent);
          expect(options).to.deep.equal(['S', 'M', '', 'Add…']);
          select.value = 'M';
          select.dispatchEvent(new Event('change'));
          expect(startRows(creator)).to.deep.equal([['M']]);
          key(document.activeElement, 'Enter');
          const again = panel.querySelector('select.table-editor-input');
          again.value = again.options[again.options.length - 1].value;
          again.dispatchEvent(new Event('change'));
          const input = panel.querySelector('input.table-editor-input');
          expect(input).to.not.equal(null);
          input.value = 'XL';
          key(input, 'Enter');
          expect(startRows(creator)).to.deep.equal([['XL']]);
          expect(startColumnSpecs(creator)[0].values).to.deep.equal(['S', 'M', 'XL']);
          const cell = panel.querySelector('td[data-row="0"][data-column="0"]');
          cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
          expect(panel.querySelector('select.table-editor-input')).to.equal(null);
          panel
            .querySelector('td[data-row="0"][data-column="0"]')
            .dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
          await settle();
          expect(panel.querySelector('select.table-editor-input')).to.not.equal(null);
        } finally {
          panel.hidden = true;
        }
      });

      it('shows colours, refuses a bad number and edits column settings', async function () {
        const creator = load(['Colour', 'Height'], {
          columns: ['Colour', 'Height'],
          rows: [['#ff0000', 5]],
          types: { Colour: { type: 'color' }, Height: { type: 'number' } },
        });
        openTableEditor(creator);
        const panel = document.querySelector('.table-editor');
        const key = (target, keyName) =>
          target.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true }));
        try {
          const colourCell = panel.querySelector('td[data-row="0"][data-column="0"]');
          expect(colourCell.style.background).to.include('rgb(255, 0, 0)');
          expect(colourCell.textContent).to.equal('#ff0000');
          const heading = panel.querySelector('th[data-row="-1"][data-column="1"]');
          expect(heading.getAttribute('aria-description')).to.equal('number');
          key(document.activeElement, 'ArrowRight');
          key(document.activeElement, 'Enter');
          const input = panel.querySelector('.table-editor-input');
          input.value = 'abc';
          key(input, 'Enter');
          expect(panel.querySelector('.table-editor-input')).to.equal(input);
          expect(input.getAttribute('aria-invalid')).to.equal('true');
          expect(startRows(creator)[0][1]).to.equal(5);
          key(input, 'Escape');
          key(document.activeElement, 'ArrowUp');
          key(document.activeElement, 'Enter');
          const nameInput = panel.querySelector('th.table-editor-editing input');
          const editor = panel.querySelector('.table-editor-config-cell .table-editor-header-editor');
          const [type, currency] = editor.querySelectorAll('select');
          expect(panel.querySelectorAll('thead tr').length).to.equal(3);
          expect(document.activeElement).to.equal(nameInput);
          expect(nameInput.maxLength).to.equal(TABLE_COLUMN_NAME_MAX_LENGTH);
          expect(currency.hidden).to.equal(true);
          type.value = 'MONEY';
          type.dispatchEvent(new Event('change'));
          expect(currency.hidden).to.equal(false);
          currency.value = 'EUR';
          currency.dispatchEvent(new Event('change'));
          expect(panel.querySelector('td[data-row="0"][data-column="1"]').textContent).to.equal(
            '€5.00'
          );
          expect([...currency.options].map((option) => option.textContent)).to.deep.equal([
            '$',
            '£',
            '€',
          ]);
          expect(startColumnSpecs(creator)[1]).to.deep.equal({
            name: 'Height',
            type: 'money',
            currency: 'EUR',
          });
          expect(startRows(creator)[0][1]).to.equal(5);
          expect(panel.querySelector('th.table-editor-editing')).to.not.equal(null);
          type.value = 'CATEGORY';
          type.dispatchEvent(new Event('change'));
          const values = [...editor.querySelectorAll('li input')].map((input) => input.value);
          expect(values).to.deep.equal(['5']);
          nameInput.value = 'Cost';
          key(nameInput, 'Enter');
          expect(startColumns(creator)).to.deep.equal(['Colour', 'Cost']);
          expect(startColumnSpecs(creator)[1]).to.deep.equal({
            name: 'Cost',
            type: 'category',
            values: ['5'],
          });
          expect(panel.querySelector('th.table-editor-editing')).to.equal(null);
          expect(panel.querySelectorAll('thead tr').length).to.equal(2);
          expect(document.activeElement.dataset.row).to.equal('0');
          const heading2 = panel.querySelector('th[data-row="-1"][data-column="1"]');
          heading2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
          panel
            .querySelector('th[data-row="-1"][data-column="1"]')
            .dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
          await settle();
          expect(panel.querySelector('th.table-editor-editing')).to.not.equal(null);
          key(document.activeElement, 'Escape');
          expect(panel.querySelector('th.table-editor-editing')).to.equal(null);
          expect(panel.hidden).to.equal(false);
          key(document.activeElement, 'Escape');
          await settle();
        } finally {
          panel.hidden = true;
        }
      });
    });

    describe('CSV export', function () {
      it('writes a header row, comma separated rows and CRLF line endings', function () {
        const csv = tableToCsv(['Name', 'Height'], [['Burj', 828], ['Shard', 310]]);
        expect(csv).to.equal('Name,Height\r\nBurj,828\r\nShard,310\r\n');
      });

      it('wraps values that hold commas, quotes or line breaks', function () {
        const csv = tableToCsv(['Line'], [['Hello, world'], ['Say "hi"'], ['one\ntwo'], ['a\rb']]);
        expect(csv).to.equal('Line\r\n"Hello, world"\r\n"Say ""hi"""\r\n"one\ntwo"\r\n"a\rb"\r\n');
      });

      it('keeps text that a spreadsheet would run as a formula as plain text', function () {
        const csv = tableToCsv(
          ['=Name', 'Value'],
          [['=1+2', -5], ['+44 123', 3], ['-x', 0], ['@cmd', ''], ['\tTab', ''], ['\n=1+2', '']]
        );
        expect(csv).to.equal(
          "'=Name,Value\r\n'=1+2,-5\r\n'+44 123,3\r\n'-x,0\r\n'@cmd,\r\n'\tTab,\r\n\"'\n=1+2\",\r\n"
        );
      });

      it('writes percent, money and unit columns the way spreadsheets read them', function () {
        const specs = [
          { type: 'number', format: 'percent' },
          { type: 'money', currency: 'GBP' },
          { type: 'money', currency: 'CHF' },
          { type: 'number', unit: 'ms' },
          { type: 'number', places: 2 },
        ];
        const csv = tableToCsv(
          ['Share', 'Price', 'Fee', 'Time', 'Size'],
          [
            [8.2, 1234.5, -2, 250, 1.5],
            ['', 'free', '', 'slow', ''],
          ],
          specs
        );
        expect(csv).to.equal(
          'Share,Price,Fee,Time (ms),Size\r\n8.2%,"£1,234.50",-CHF 2.00,250,1.5\r\n,free,,slow,\r\n'
        );
      });

      it('writes checkbox values as TRUE and FALSE', function () {
        expect(tableToCsv(['Done'], [[true], [false]])).to.equal('Done\r\nTRUE\r\nFALSE\r\n');
      });

      it('pads short rows and drops cells beyond the columns', function () {
        expect(tableToCsv(['A', 'B'], [['x'], ['1', '2', '3']])).to.equal('A,B\r\nx,\r\n1,2\r\n');
      });

      it('names the file after the table without characters files cannot hold', function () {
        expect(csvFileName('buildings')).to.equal('buildings.csv');
        expect(csvFileName('a/b:c*?"<>|\\d\u0007')).to.equal('abcd.csv');
        expect(csvFileName('  ')).to.equal('table.csv');
      });
    });

    describe('CSV import', function () {
      const columnName = (i) => `Column ${i + 1}`;

      it('splits rows on CRLF, LF and CR line endings', function () {
        expect(parseCsv('a,b\r\n1,2\n3,4\r5,6').lines).to.deep.equal([
          ['a', 'b'],
          ['1', '2'],
          ['3', '4'],
          ['5', '6'],
        ]);
      });

      it('reads wrapped values with commas, doubled quotes and line breaks', function () {
        const { lines } = parseCsv('"x, y","say ""hi""","line\r\nbreak"\r\n5" pipe,"a"b\r\n');
        expect(lines).to.deep.equal([
          ['x, y', 'say "hi"', 'line\r\nbreak'],
          ['5" pipe', 'ab'],
        ]);
      });

      it('skips empty lines but keeps rows of empty values', function () {
        expect(parseCsv('a\n\n""\n,\n').lines).to.deep.equal([['a'], [''], ['', '']]);
      });

      it('stops at the row, column and value length limits and says so', function () {
        const result = parseCsv('abcd,b,c\n1\n2\n3\n', { rows: 2, columns: 2, cell: 3 });
        expect(result.lines).to.deep.equal([['abc', 'b'], ['1'], ['2']]);
        expect(result).to.include({ moreRows: true, moreColumns: true, longCells: true });
      });

      it('runs an unclosed quote to the end of the file', function () {
        const result = parseCsv('a,"b\nc');
        expect(result.lines).to.deep.equal([['a', 'b\nc']]);
        expect(result.unclosedQuote).to.equal(true);
      });

      it('reads dates saved in a region format, day or month first', function () {
        const dayFirst = () => true;
        const monthFirst = () => false;
        expect(regionDates(['25/12/2026', '01/02/2026', ''], monthFirst)).to.deep.equal([
          '2026-12-25',
          '2026-02-01',
          '',
        ]);
        expect(regionDates(['12/25/2026', '01/02/2026'], dayFirst)).to.deep.equal([
          '2026-12-25',
          '2026-01-02',
        ]);
        expect(regionDates(['03/04/2026'], dayFirst)).to.deep.equal(['2026-04-03']);
        expect(regionDates(['03/04/2026'], monthFirst)).to.deep.equal(['2026-03-04']);
        expect(regionDates(['06.12.2026', '6-12-2026'], dayFirst)).to.deep.equal([
          '2026-12-06',
          '2026-12-06',
        ]);
        expect(regionDates(['06/12/26', '01/01/95'], dayFirst)).to.deep.equal([
          '2026-12-06',
          '1995-01-01',
        ]);
        expect(regionDates(['25/12/2026 14:30'], dayFirst)).to.deep.equal(['2026-12-25 14:30']);
      });

      it('leaves values that are not all region dates alone', function () {
        const dayFirst = () => true;
        expect(regionDates(['31/02/2026'], dayFirst)).to.equal(null);
        expect(regionDates(['1.2.26'], dayFirst)).to.equal(null);
        expect(regionDates(['25/12/2026', '12/25/2026'], dayFirst)).to.equal(null);
        expect(regionDates(['25/12/2026', 'soon'], dayFirst)).to.equal(null);
        expect(regionDates(['25/12/2026 later'], dayFirst)).to.equal(null);
        expect(regionDates(['', ''], dayFirst)).to.equal(null);
      });

      it('imports region dates as a date column', function () {
        const csv = 'Name,Born\r\nAnn,25/12/2026\r\nBen,01/02/2026\r\n';
        const table = csvTable(parseCsv(csv).lines, true, (i) => `Column ${i + 1}`);
        expect(table.types[1]).to.deep.equal({ type: 'date' });
        expect(table.rows).to.deep.equal([
          ['Ann', '25/12/2026'],
          ['Ben', '01/02/2026'],
        ]);
        expect(table.dated).to.deep.equal([null, ['2026-12-25', '2026-02-01']]);
      });

      it('guesses whether the first row holds column names', function () {
        expect(guessHeader([['Name', 'Height'], ['Burj', '828']])).to.equal(true);
        expect(guessHeader([['Name', 'Colour'], ['Rex', 'red']])).to.equal(true);
        expect(guessHeader([['', 'Name'], ['0', 'Burj']])).to.equal(true);
        expect(guessHeader([['Burj', '828'], ['Shard', '310']])).to.equal(false);
        expect(guessHeader([['Party', '2026-01-01']])).to.equal(false);
        expect(guessHeader([['Party', '25/12/2026']])).to.equal(false);
        expect(guessHeader([['Name', 'name']])).to.equal(false);
        expect(guessHeader([['', '']])).to.equal(false);
        expect(guessHeader([['2024', 'Total']], ['2024', 'total'])).to.equal(true);
        expect(guessHeader([])).to.equal(false);
      });

      it('makes column names from the first row and pads short rows', function () {
        const lines = [["'=Total", 'a\r\nb', ''], ['1'], ["'-x", 'y', 'z']];
        expect(csvTable(lines, true, columnName)).to.deep.equal({
          columns: ['=Total', 'a b', 'Column 3'],
          rows: [
            ['1', '', ''],
            ['-x', 'y', 'z'],
          ],
          types: [null, null, null],
          dated: [null, null, null],
          moreRows: false,
        });
        expect(csvTable([['a', 'b']], false, columnName)).to.deep.equal({
          columns: ['Column 1', 'Column 2'],
          rows: [['a', 'b']],
          types: [null, null],
          dated: [null, null],
          moreRows: false,
        });
        expect(csvTable([['a'], ['1'], ['2']], true, columnName, 1)).to.include({
          moreRows: true,
        });
      });

      it('works out column types from the values and unit headers', function () {
        const lines = [
          ['Share', 'Price', 'Fee', 'Time (ms)', 'Done', 'Day', 'At', 'When', 'Colour', 'Note (x)'],
          ['8.2%', '£1,234.50', 'CHF 2.00', '250', 'TRUE', '2026-12-06', '09:30', '2026-12-06 09:30', '#ff0000', 'hi'],
          ['', '-£2.00', '', '', 'false', '', '', '', '#00FF0080', ''],
        ];
        const { columns, types } = csvTable(lines, true, columnName);
        expect(columns).to.deep.equal([
          'Share',
          'Price',
          'Fee',
          'Time',
          'Done',
          'Day',
          'At',
          'When',
          'Colour',
          'Note (x)',
        ]);
        expect(types.map((spec) => spec && columnSpec({ ...spec, name: '' }))).to.deep.equal([
          { name: '', type: 'number', format: 'percent' },
          { name: '', type: 'money', currency: 'GBP' },
          { name: '', type: 'money', currency: 'CHF' },
          { name: '', type: 'number', unit: 'ms' },
          { name: '', type: 'checkbox' },
          { name: '', type: 'date' },
          { name: '', type: 'time' },
          { name: '', type: 'datetime' },
          { name: '', type: 'color' },
          null,
        ]);
      });

      it('leaves columns with mixed or plain values without a type', function () {
        const lines = [['A', 'B', 'C', 'D'], ['1', '8%', '$1', ''], ['2', 'x', '£1', '']];
        expect(csvTable(lines, true, columnName).types).to.deep.equal([null, null, null, null]);
      });

      it('does not take a row of typed values for column names', function () {
        expect(guessHeader([['8.2%', '$1.50', 'TRUE'], ['1%', '$2', 'FALSE']])).to.equal(false);
      });

      it('reads back what export writes', function () {
        const columns = ['Name', '=Note'];
        const rows = [
          ['=sum', 'a, "b"\nc'],
          ['', '-x'],
          ["'=sum", "''+1"],
          ["'plain", "it's"],
        ];
        const csv = tableToCsv(columns, rows);
        const table = csvTable(parseCsv(csv).lines, true, columnName);
        expect(table.columns).to.deep.equal(columns);
        expect(table.rows).to.deep.equal(rows);
        const single = tableToCsv(['A'], [[''], ['x']]);
        expect(single).to.equal('A\r\n""\r\nx\r\n');
        expect(parseCsv(single).lines).to.deep.equal([['A'], [''], ['x']]);
      });

      it('decodes UTF-8 with or without a BOM and falls back to Windows-1252', function () {
        expect(decodeCsv(new TextEncoder().encode(`${BOM}£,é`))).to.equal('£,é');
        expect(decodeCsv(new TextEncoder().encode('£'))).to.equal('£');
        expect(decodeCsv(new Uint8Array([0xa3, 0x2c, 0xe9]))).to.equal('£,é');
        expect(() => decodeCsv(new Uint8Array([0x89, 0x50, 0x00]))).to.throw(CsvImportError);
      });
    });

    describe('clipboard text', function () {
      it('splits spreadsheet text on tabs and keeps blank lines inside the pasted block', function () {
        expect(parseClipboardText('a\tb\r\n\r\n1\t\r\n').lines).to.deep.equal([
          ['a', 'b'],
          [''],
          ['1', ''],
        ]);
        expect(parseClipboardText('one value').lines).to.deep.equal([['one value']]);
        expect(parseClipboardText('Smith, Jo\t1,000').lines).to.deep.equal([
          ['Smith, Jo', '1,000'],
        ]);
        expect(parseClipboardText('').lines).to.deep.equal([]);
      });

      it('reads quoted cells but keeps quote marks in cells that only start with one', function () {
        const { lines } = parseClipboardText('"two\nlines"\t"say ""hi"""\r\n"hi" there\t"open\r\n');
        expect(lines).to.deep.equal([
          ['two\nlines', 'say "hi"'],
          ['"hi" there', '"open'],
        ]);
      });

      it('drops NUL characters and refuses text over the size limit', function () {
        expect(parseClipboardText('a\u0000b').lines).to.deep.equal([['ab']]);
        expect(() => parseClipboardText('x'.repeat(1024 * 1024 + 1)))
          .to.throw(CsvImportError)
          .with.property('key', 'table_paste_too_large');
      });

      it('writes tab separated text with formula guards and no padding for empty cells', function () {
        const text = tableToText(
          ['Name', 'Time'],
          [
            ['=1+2', 250],
            ['a\tb', ''],
          ],
          [null, { type: 'number', unit: 'ms' }],
          { delimiter: '\t' }
        );
        expect(text).to.equal('Name\tTime (ms)\r\n\'=1+2\t250\r\n"a\tb"\t\r\n');
        expect(tableToText(['A'], [['']], [], { delimiter: '\t', header: false })).to.equal('\r\n');
        expect(tableToText(['A, B'], [['x']], [], { delimiter: '\t' })).to.equal('A, B\r\nx\r\n');
      });

      it('reads back what it copies', function () {
        const columns = ['Name', 'Note'];
        const rows = [
          ['-x', 'line\nbreak'],
          ['say "hi"', '\ttab'],
        ];
        const text = tableToText(columns, rows, [], { delimiter: '\t' });
        const table = csvTable(parseClipboardText(text).lines, true, (i) => `Column ${i + 1}`);
        expect(table.columns).to.deep.equal(columns);
        expect(table.rows).to.deep.equal(rows);
      });

      it('recognises a copied header row by name or by name with its unit', function () {
        const specs = [null, { type: 'number', unit: 'ms' }];
        expect(isHeaderLine(['name', 'Time (ms)'], ['Name', 'Time'], specs)).to.equal(true);
        expect(isHeaderLine(['Time'], ['Time'], [specs[1]])).to.equal(true);
        expect(isHeaderLine(["'=Total"], ['=Total'])).to.equal(true);
        expect(isHeaderLine(['Name', 'Time', 'Extra'], ['Name', 'Time'])).to.equal(false);
        expect(isHeaderLine(['Burj'], ['Name'])).to.equal(false);
        expect(isHeaderLine(undefined, ['Name'])).to.equal(false);
      });
    });

    describe('feature flag', function () {
      it('shows Tables under Data and lists the table example while the flag is on', function () {
        const data = toolbox.contents.find((item) => item.name === '%{BKY_CATEGORY_VARIABLES}');
        expect(data.contents.map((item) => item.name)).to.include('%{BKY_CATEGORY_TABLES}');
        expect(EXAMPLES.map((ex) => ex.i18nKey)).to.include('tallest_buildings_tables');
      });
    });
  });
}
