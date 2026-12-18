import * as Blockly from 'blockly';
import { translate } from '../main/translation.js';
import { h, svgIcon } from './dom.js';
import {
  DECIMAL_PLACES,
  UNIT_LENGTH,
  NUMBER_FORMATS,
  cellNumber,
  numberText,
  liveTable,
  tableKey,
  normaliseCheckbox,
  normaliseDate,
  normaliseDateTime,
  normaliseTime,
  observeTables,
  rowsInOrder,
} from '../api/tables.js';
import { cellText, colourRgb, textColourOn } from './tableCellText.js';
import { createEmojiPicker } from './emojiPicker.js';
import { openMaterialPicker } from './materialPicker.js';
import { isTally, tallyCount, tallyStrokes, tallySvg } from './tallyMarks.js';
import {
  TABLE_CATEGORY_MAX_VALUES,
  TABLE_COLUMN_MAX_WIDTHS_EM,
  TABLE_COLUMN_NAME_MAX_LENGTH,
} from '../config.js';
import { checkboxSvg, isCheckbox } from './checkboxMarks.js';
import { saveBlob } from '../main/saveFile.js';
import { holdAutosave } from '../main/autosaveHold.js';
import { TABLE_DISPLAYS, addTableDisplay } from './tableDisplays.js';
import {
  BOM,
  CSV_LIMITS,
  CsvImportError,
  columnName,
  csvFileName,
  csvTable,
  decodeCsv,
  guessHeader,
  isHeaderLine,
  parseClipboardText,
  parseCsv,
  tableToCsv,
  tableToText,
} from '../main/tableCsv.js';
import {
  clearStartCells,
  deleteStartColumn,
  deleteStartRow,
  insertStartColumn,
  insertStartRow,
  moveStartColumn,
  moveStartRow,
  pasteStartCells,
  replaceStartData,
  restoreStartDataSnapshot,
  saveStartDataSnapshot,
  setStartCell,
  sortStartRows,
  configureStartColumn,
  BASE_TYPES,
  baseTypeName,
  currencyOptions,
  moneyTypeName,
  distinctValues,
  startColumnSpecs,
  onTableDataStored,
  startColumns,
  startDataVersion,
  startRows,
  typeProblem,
} from '../blocks/tableData.js';

const PAGE_ROWS = 10;
const MARGIN = 10;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 320;
const RESIZE_STEP = 20;
const HEADER_ROWS = 2;
const COLUMN_WIDTHS = TABLE_COLUMN_MAX_WIDTHS_EM;
const CELL_EDGES = 17;
const GRID_FONT = 14;
const MIN_COLUMN = 2.5 * GRID_FONT;
const ROW_HEIGHT = 30.4;
const OVERSCAN = 10;
const KEEP_ROWS = 200;
const MAX_BODY_HEIGHT = 10_000_000;

function columnWidth(spec) {
  if (isTally(spec)) return COLUMN_WIDTHS.tally;
  if (spec?.type === 'number' && spec.unit) return COLUMN_WIDTHS.unit;
  return COLUMN_WIDTHS[spec?.type] ?? COLUMN_WIDTHS.any;
}

const rowNumberWidth = (rows) => Math.max(3, String(rows).length) * 0.6 + 1.5;

const ICONS = {
  addRow: [
    ['rect', { x: 3, y: 3, width: 18, height: 10, rx: 2 }],
    ['path', { d: 'M3 8h18M12 16v6M9 19h6' }],
  ],
  addColumn: [
    ['rect', { x: 3, y: 3, width: 10, height: 18, rx: 2 }],
    ['path', { d: 'M8 3v18M19 9v6M16 12h6' }],
  ],
  delete: [['path', { d: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3' }]],
  importCsv: [['path', { d: 'M12 15V4M7 9l5-5 5 5M5 20h14' }]],
  exportCsv: [['path', { d: 'M12 4v11M7 10l5 5 5-5M5 20h14' }]],
  sort: [['path', { d: 'M7 9l5-5 5 5M7 15l5 5 5-5' }]],
  addDisplay: [['path', { d: 'M4 20h16M7 16v-5M12 16V6M17 16v-8' }]],
  close: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
};

const PICKERS = {
  date: ['date', normaliseDate],
  time: ['time', normaliseTime],
  datetime: ['datetime-local', (value) => normaliseDateTime(value)?.replace(' ', 'T')],
};

const ADD_VALUE = '\u0000add';
const LETTER_ROW = -2;
const NAME_ROW = -1;

function selectionKind(row, column) {
  if (row >= 0) return column >= 0 ? 'cells' : 'rows';
  if (row === NAME_ROW) return 'cells';
  return row === LETTER_ROW && column >= 0 ? 'columns' : null;
}

const span = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

function columnLetter(index) {
  let letters = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

const icon = (shapes) =>
  svgIcon(
    {
      viewBox: '0 0 24 24',
      width: 20,
      height: 20,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    shapes
  );

const warningIcon = () =>
  svgIcon(
    {
      viewBox: '-1 -1 19 18',
      width: 16,
      height: 16,
      class: 'table-editor-warning-icon',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    [
      [
        'path',
        {
          class: 'table-editor-warning-shape',
          d: 'M2,15Q-1,15 0.5,12L6.5,1.7Q8,-1 9.5,1.7L15.5,12Q17,15 14,15z',
        },
      ],
      [
        'path',
        { class: 'table-editor-warning-symbol', d: 'm7,4.8v3.16l0.27,2.27h1.46l0.27,-2.27v-3.16z' },
      ],
      ['rect', { class: 'table-editor-warning-symbol', x: 7, y: 11, width: 2, height: 2 }],
    ]
  );

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

const SORT_KINDS = {
  number: 'number',
  money: 'number',
  date: 'date',
  time: 'date',
  datetime: 'date',
  color: 'colour',
  checkbox: 'checkbox',
};

function sortKind(spec, cells) {
  if (spec?.type === 'category') return spec.values.length ? 'list' : 'text';
  if (spec?.type) return SORT_KINDS[spec.type] ?? 'text';
  const filled = cells.filter((cell) => cell !== '');
  return filled.length && filled.every((cell) => cellNumber(cell) !== null) ? 'number' : 'text';
}

function typeLabel(spec) {
  if (isTally(spec)) return translate('table_column_type_tally');
  if (spec?.format === 'percent') return translate('table_column_type_percent');
  if (spec?.unit) return translate('table_column_type_unit').replace('%1', spec.unit);
  if (spec?.type !== 'money') return baseTypeName(spec?.type ?? '');
  return moneyTypeName(spec.currency);
}


function visibleArea() {
  const view = window.visualViewport;
  return view
    ? { left: view.offsetLeft, top: view.offsetTop, width: view.width, height: view.height }
    : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

function focusBlockButton(block) {
  for (const node of [block.getField('EDIT_DATA'), block]) {
    try {
      Blockly.getFocusManager().focusNode(node);
      return;
    } catch {
      continue;
    }
  }
}

class TableEditor {
  constructor() {
    this.block = null;
    this.workspace = null;
    this.drag = null;
    this.columns = [];
    this.specs = [];
    this.rows = [];
    this.active = { row: 0, column: 0 };
    this.anchor = null;
    this.editing = null;
    this.panel = null;
    this.size = null;
    this.onChange = (event) => this.workspaceChanged(event);
    this.onViewportChange = () => this.fitToViewport();
    this.onStored = (block) => this.dataStored(block);
    this.storedFrame = 0;
    this.stopStored = null;
    this.view = false;
    this.stopLive = null;
    this.build();
  }

  liveBlock() {
    if (this.block?.isDeadOrDying()) {
      this.block = this.workspace?.getBlockById(this.block.id) ?? null;
    }
    return this.block;
  }

  dataStamp() {
    const block = this.liveBlock();
    return block ? JSON.stringify([startDataVersion(block), startColumnSpecs(block)]) : '';
  }

  record(row) {
    const block = this.liveBlock();
    const current = block && startRows(block, startColumns(block))[row];
    return current ? [...current] : null;
  }

  sameRecord(row, record) {
    const current = this.record(row);
    return (
      !!record &&
      !!current &&
      current.length === record.length &&
      current.every((cell, i) => Object.is(cell, record[i]))
    );
  }

  tableName() {
    return this.liveBlock()?.getField('VAR')?.getText() ?? '';
  }

  build() {
    this.buttons = {};
    const button = (name, action) => {
      const element = h(
        'button',
        { type: 'button', class: 'gizmo-button table-editor-button' },
        icon(ICONS[name])
      );
      element.addEventListener('click', action);
      this.buttons[name] = element;
      return element;
    };

    this.title = h('h2', { id: 'tableEditorTitle', class: 'table-editor-title' });
    this.hint = h('p', { id: 'tableEditorHint', class: 'sr-only' });
    this.message = h('p', { class: 'table-editor-message' });
    this.problem = h('p', { class: 'table-editor-problem', hidden: true });
    this.status = h('div', { class: 'sr-only', 'aria-live': 'polite' });
    this.grid = h('table', {
      class: 'table-editor-grid',
      role: 'grid',
      'aria-labelledby': 'tableEditorTitle',
      'aria-describedby': 'tableEditorHint',
      tabindex: '-1',
    });
    this.selectHandle = h('div', {
      class: 'table-editor-select-handle',
      'aria-hidden': 'true',
      hidden: true,
    });
    this.scroller = h('div', { class: 'table-editor-scroll' }, this.grid, this.selectHandle);
    this.handle = h('div', { class: 'color-picker-drag-handle', 'aria-hidden': 'true' });
    this.resizer = h('button', { type: 'button', class: 'table-editor-resize' });

    this.container = h(
      'div',
      {
        class: 'table-editor',
        role: 'dialog',
        'aria-modal': 'false',
        'aria-labelledby': 'tableEditorTitle',
        hidden: true,
      },
      h(
        'div',
        { class: 'table-editor-content' },
        this.handle,
        h(
          'div',
          { class: 'table-editor-inner' },
          h(
            'div',
            { class: 'table-editor-header' },
            this.title,
            button('close', () => this.close({ restoreFocus: true }))
          ),
          (this.toolbar = h(
            'div',
            { class: 'table-editor-toolbar' },
            button('addRow', () => this.addRow()),
            button('addColumn', () => this.addColumn()),
            button('delete', () => this.deleteSelection()),
            button('sort', () => this.sortColumn(this.active.column, { keepFocus: true })),
            button('importCsv', () => this.importCsv()),
            button('exportCsv', () => this.exportCsv()),
            button('addDisplay', () => this.toggleDisplayMenu())
          )),
          this.message,
          this.scroller,
          this.problem,
          this.hint,
          this.status
        ),
        this.resizer
      )
    );
    this.content = this.container.firstElementChild;
    this.buttons.addDisplay.setAttribute('aria-haspopup', 'menu');
    this.buttons.addDisplay.setAttribute('aria-expanded', 'false');
    document.body.append(this.container);

    this.container.addEventListener('keydown', (event) => this.onKeydown(event));
    this.grid.addEventListener('keydown', (event) => this.onGridKeydown(event));
    this.grid.addEventListener('pointerdown', (event) => this.onGridPointerDown(event));
    this.grid.addEventListener('pointerup', (event) => this.onGridPointerUp(event));
    this.grid.addEventListener('pointerover', (event) => {
      const mark = event.target.closest?.('.table-editor-sort');
      if (!mark || this.view || mark.title) return;
      mark.title = this.sortLabel(Number(mark.closest('[data-row]').dataset.column));
    });
    this.selectHandle.addEventListener('pointerdown', (event) => this.onSelectHandleDown(event));
    this.scroller.addEventListener(
      'scroll',
      () => {
        this.syncRows();
        this.placeSelectHandle();
      },
      { passive: true }
    );
    this.container.addEventListener('copy', (event) => this.onCopy(event));
    this.container.addEventListener('cut', (event) => this.onCopy(event, true));
    this.container.addEventListener('paste', (event) => this.onPaste(event));
    document.addEventListener('translationsapplied', () =>
      requestAnimationFrame(() => {
        if (!this.block || this.container.hidden) return;
        this.applyTranslations();
        this.workspaceChanged({});
      })
    );
    this.setupDragHandle();
    this.setupResizer();
  }

  applyTranslations() {
    const labels = {
      close: 'table_editor_close',
      addRow: 'table_editor_add_row',
      addColumn: 'table_editor_add_column',
      importCsv: 'table_editor_import_csv',
      exportCsv: 'table_editor_export_csv',
      addDisplay: 'table_editor_add_display',
    };
    for (const [name, key] of Object.entries(labels)) this.label(name, key);
    this.hint.textContent = translate('table_editor_keys');
    this.resizer.setAttribute('aria-label', translate('table_editor_resize'));
    this.resizer.title = translate('table_editor_resize');
  }

  open(block, { view = false } = {}) {
    if (this.importDialog && this.block !== block) this.importDialog.finish(false, false);
    if (this.editing) this.finishEdit(true);
    if (this.workspace !== block.workspace) {
      this.workspace?.removeChangeListener(this.onChange);
      this.workspace = block.workspace;
      this.workspace.addChangeListener(this.onChange);
    }
    const reopening = this.block === block && !this.container.hidden;
    if (this.block !== block) {
      this.panel = null;
      this.cancelColourPicker();
      this.closeCellPicker(false);
      this.closeDisplayMenu(false);
    }
    this.block = block;
    this.view = view;
    if (view) {
      this.closeColumnPanel(false);
      this.stopLive ??= observeTables((name) => this.liveChanged(name));
    } else {
      this.stopLive?.();
      this.stopLive = null;
    }
    if (!reopening) {
      this.active = { row: 0, column: 0 };
      this.anchor = null;
    }
    if (this.container.hidden) {
      window.visualViewport?.addEventListener('resize', this.onViewportChange);
      window.visualViewport?.addEventListener('scroll', this.onViewportChange);
      window.addEventListener('resize', this.onViewportChange);
    }
    this.container.hidden = false;
    this.stopStored ??= onTableDataStored(this.onStored);
    this.applySize();
    this.applyTranslations();
    this.render();
    if (!reopening) this.position();
    this.focusActive();
  }

  close({ restoreFocus = false } = {}) {
    this.drag?.cancel();
    if (this.editing) this.finishEdit(true);
    this.closeColumnPanel(false);
    this.importDialog?.finish(false, false);
    this.cancelColourPicker();
    this.closeCellPicker(false);
    this.closeDisplayMenu(false);
    const block = this.liveBlock();
    this.container.hidden = true;
    window.visualViewport?.removeEventListener('resize', this.onViewportChange);
    window.visualViewport?.removeEventListener('scroll', this.onViewportChange);
    window.removeEventListener('resize', this.onViewportChange);
    this.workspace?.removeChangeListener(this.onChange);
    this.stopStored?.();
    this.stopStored = null;
    this.stopLive?.();
    this.stopLive = null;
    cancelAnimationFrame(this.storedFrame);
    this.storedFrame = 0;
    this.workspace = null;
    this.block = null;
    this.layout = null;
    if (restoreFocus && block && !block.isDeadOrDying()) focusBlockButton(block);
  }

  workspaceChanged(event) {
    if (event.isUiEvent || !this.block) return;
    const block = this.liveBlock();
    if (!block || !this.workspace.getBlockById(block.id)) {
      this.close();
      return;
    }
    if (!this.editing) this.render();
    else if (this.editing.stamp !== this.dataStamp()) this.finishEdit(false);
  }

  liveChanged(name) {
    const table = this.tableName();
    if (name !== null && name?.toLowerCase() !== table.toLowerCase()) return;
    this.dataStored(this.liveBlock());
  }

  data() {
    const block = this.liveBlock();
    if (this.view) {
      const table = liveTable(tableKey(this.tableName(), block.id));
      return {
        columns: table ? [...table.columns] : null,
        specs: table?.specs ?? [],
        rows: table ? table.rows.map((row) => [...row]) : [],
      };
    }
    const columns = startColumns(block);
    return { columns, specs: startColumnSpecs(block), rows: startRows(block, columns) };
  }

  dataStored(block) {
    if (block !== this.liveBlock() || this.storedFrame) return;
    const redraw = () => {
      if (this.container.hidden || !this.liveBlock()) {
        this.storedFrame = 0;
      } else if (this.editing || this.drag || this.importDialog) {
        this.storedFrame = requestAnimationFrame(redraw);
      } else {
        this.storedFrame = 0;
        this.render();
      }
    };
    this.storedFrame = requestAnimationFrame(redraw);
  }

  render() {
    this.drag?.cancel();
    const hadFocus = this.grid.contains(document.activeElement);
    this.title.textContent = this.tableName();
    const { columns, specs, rows } = this.data();
    const previous = this.rows;
    this.columns = columns ?? [];
    this.specs = specs;
    this.rows = rows;
    this.sortKinds = new Map();
    this.sortOrders = new Map();
    const hasColumns = this.columns.length > 0;

    this.message.hidden = hasColumns;
    this.message.textContent = translate(
      columns ? 'table_editor_no_columns' : 'table_editor_not_made'
    );
    this.scroller.hidden = !hasColumns;
    this.hint.hidden = !hasColumns;

    const lastRow = this.rows.length - 1;
    this.active = {
      row: clamp(this.active.row, LETTER_ROW, lastRow),
      column: clamp(this.active.column, -1, Math.max(0, this.columns.length - 1)),
    };
    if (this.active.row === NAME_ROW && this.active.column < 0) this.active.column = 0;
    if (this.anchor) {
      const anchor = {
        row: clamp(this.anchor.row, LETTER_ROW, lastRow),
        column: clamp(this.anchor.column, -1, Math.max(0, this.columns.length - 1)),
      };
      const kind = selectionKind(anchor.row, anchor.column);
      const same = anchor.row === this.active.row && anchor.column === this.active.column;
      this.anchor =
        kind && !same && kind === selectionKind(this.active.row, this.active.column)
          ? anchor
          : null;
    }

    if (this.panel && JSON.stringify(this.specs[this.panel.column]) !== this.panel.signature) {
      this.panel = null;
    }
    const panelFocus = this.panel?.owns(document.activeElement) ? document.activeElement : null;
    this.remounting = true;
    this.grid.replaceChildren();
    if (hasColumns) this.buildGrid(previous);
    if (panelFocus?.isConnected) panelFocus.focus();
    this.remounting = false;
    this.updateButtons();
    if (hadFocus && !panelFocus) this.refocus();
  }

  refocus() {
    const cell = this.cellAt(this.active.row, this.active.column);
    if (cell) cell.focus({ preventScroll: true });
    else if (this.columns.length) this.grid.focus({ preventScroll: true });
    else this.focusActive();
  }

  gridCell(tag, role, row, column, text) {
    return h(
      tag,
      {
        role,
        tabindex: row === this.active.row && column === this.active.column ? '0' : '-1',
        'data-row': row,
        'data-column': column,
        'aria-colindex': column + 2,
      },
      text
    );
  }

  bodyRow(r) {
    return h(
      'tr',
      { role: 'row', 'aria-rowindex': r + this.headerRows() + 1 },
      this.gridCell('th', 'rowheader', r, -1, String(r + 1)),
      this.rows[r].map((value, c) =>
        this.decorate(this.gridCell('td', 'gridcell', r, c, ''), r, c, value)
      )
    );
  }

  spacer() {
    const filler = h('td', { colspan: this.columns.length + 1 });
    return [
      h(
        'tr',
        { class: 'table-editor-spacer', role: 'presentation', 'aria-hidden': 'true' },
        filler
      ),
      filler,
    ];
  }

  buildGrid(previous) {
    const columnCount = this.columns.length;
    const headerRows = this.headerRows();
    this.grid.setAttribute('aria-rowcount', String(this.rows.length + headerRows));
    this.grid.setAttribute('aria-colcount', String(columnCount + 1));
    const cell = (tag, role, row, column, text) => this.gridCell(tag, role, row, column, text);
    const corner = (label, text) =>
      h(
        'th',
        {
          role: 'columnheader',
          class: 'table-editor-corner',
          'aria-colindex': 1,
          'aria-label': label,
        },
        text
      );
    const selectAll = cell('th', 'columnheader', LETTER_ROW, -1, '');
    selectAll.classList.add('table-editor-corner');
    selectAll.setAttribute('aria-label', translate('table_editor_select_all'));
    selectAll.title = translate('table_editor_select_all');
    const letters = h(
      'tr',
      { role: 'row', 'aria-rowindex': 1, class: 'table-editor-letters' },
      selectAll,
      this.columns.map((_, c) =>
        cell('th', 'columnheader', LETTER_ROW, c, [columnLetter(c), this.sortMark()])
      )
    );
    const names = h(
      'tr',
      { role: 'row', 'aria-rowindex': 2, class: 'table-editor-names' },
      corner(translate('table_editor_row_header'), '0'),
      this.columns.map((name, c) => {
        if (this.panel?.column === c) {
          const element = cell('th', 'columnheader', NAME_ROW, c, [name, this.panel.nameInput]);
          element.classList.add('table-editor-editing', 'table-editor-cell-editing');
          return element;
        }
        const element = cell('th', 'columnheader', NAME_ROW, c, name);
        if (this.specs[c]?.type) {
          element.setAttribute('aria-description', typeLabel(this.specs[c]));
        }
        return element;
      })
    );
    const config =
      this.panel &&
      h(
        'tr',
        { role: 'row', 'aria-rowindex': 3, class: 'table-editor-config' },
        h('th', { role: 'rowheader', class: 'table-editor-corner', 'aria-colindex': 1 }),
        this.columns.map((_, c) =>
          c === this.panel.column
            ? h(
                'td',
                { role: 'gridcell', 'aria-colindex': c + 2, class: 'table-editor-config-cell' },
                this.panel.config
              )
            : h('td', { role: 'gridcell', 'aria-colindex': c + 2 })
        )
      );
    const head = config ? [letters, names, config] : [letters, names];
    this.cols = [h('col'), ...this.columns.map(() => h('col'))];
    const [topRow, topFiller] = this.spacer();
    const [bottomRow, bottomFiller] = this.spacer();
    this.fillers = { top: topFiller, bottom: bottomFiller };
    this.rowElements = new Map();
    this.shown = { start: 0, end: 0 };
    this.body = h('tbody', {}, topRow, bottomRow);
    this.grid.append(h('colgroup', {}, this.cols), h('thead', {}, head), this.body);
    if (this.columnWidths?.length === columnCount) this.applyColumnWidths();
    const fullHeight = this.rows.length * (this.rowHeight ?? ROW_HEIGHT);
    bottomFiller.style.height = `${Math.min(fullHeight, MAX_BODY_HEIGHT)}px`;
    this.syncRows();
    const layout = JSON.stringify([this.block?.id, this.view, this.columns, this.specs]);
    if (layout === this.layout) this.refitChangedColumns(previous);
    else this.fitColumns();
    this.layout = layout;
    this.showSelection();
  }

  columnLimits() {
    return this.columns.map((_, c) => columnWidth(this.specs[c]) * GRID_FONT);
  }

  refitChangedColumns(previous) {
    const changed = new Set();
    if ((previous?.length ?? 0) > this.rows.length) {
      this.columns.forEach((_, c) => changed.add(c));
    }
    for (const r of this.rowElements.keys()) {
      this.rows[r].forEach((value, c) => {
        if (previous?.[r]?.[c] !== value) changed.add(c);
      });
    }
    if (changed.size) this.fitColumns(changed);
    else this.applyColumnWidths();
  }

  fitColumns(only = null) {
    if (!this.columns.length || !this.cols) return;
    const limits = this.columnLimits();
    const fitting = (c) => !only || only.has(c);
    this.columnWidths = limits.map((_, c) => (fitting(c) ? MIN_COLUMN : this.columnWidths[c]));
    this.applyColumnWidths();
    const visible = this.visibleRows();
    this.columnWidths = limits.map((limit, c) => {
      if (!fitting(c)) return this.columnWidths[c];
      const cells = [this.cellAt(NAME_ROW, c), ...visible.map((row) => row.cells[c + 1])];
      const natural = Math.max(0, ...cells.map((cell) => cell?.scrollWidth ?? 0)) + 2;
      return clamp(natural, MIN_COLUMN, limit);
    });
    this.applyColumnWidths();
  }

  visibleRows() {
    if (!this.rowElements) return [];
    const { first, last } = this.scrollPlace();
    return span(first, last)
      .map((r) => this.rowElements.get(r))
      .filter(Boolean);
  }

  scrollPlace() {
    const height = this.rowHeight ?? ROW_HEIGHT;
    const count = this.rows.length;
    const full = count * height;
    const body = Math.min(full, MAX_BODY_HEIGHT);
    const shown = Math.min(this.scroller.clientHeight, window.innerHeight);
    const view = Math.max(height, shown - (this.grid.tHead?.offsetHeight ?? 0));
    const scale = full > body ? (body - view) / (full - view) : 1;
    const top = Math.max(0, this.scroller.scrollTop - this.grid.offsetTop);
    const virtual = top / scale;
    const first = clamp(Math.floor(virtual / height), 0, Math.max(0, count - 1));
    const last = clamp(Math.ceil((virtual + view) / height) - 1, first, Math.max(0, count - 1));
    return { height, count, body, view, scale, top, virtual, first, last };
  }

  syncRows({ force = false, measuring = true } = {}) {
    if (!this.rowElements || this.container.hidden) return;
    const place = this.scrollPlace();
    const { height, count, body, scale, top, virtual, first, last } = place;
    const low = clamp(Math.ceil((virtual - top) / height - 1e-6), 0, count);
    const high = clamp(Math.floor((body - top + virtual) / height + 1e-6), low, count);
    const { start: was, end: wasEnd } = this.shown;
    const covered = was <= Math.max(first, low) && wasEnd >= Math.min(last + 1, high);
    if (scale === 1 && covered && wasEnd > was && !force) return;
    let start = clamp(first - OVERSCAN, low, high);
    let end = clamp(last + 1 + OVERSCAN, start, high);
    for (const keep of [this.active.row, this.editing?.row]) {
      if (keep === undefined || keep < low || keep >= high) continue;
      if (keep < start && start - keep <= KEEP_ROWS) start = keep;
      if (keep >= end && keep - end < KEEP_ROWS) end = keep + 1;
    }
    const editingRow = this.editing?.row;
    if (editingRow >= 0 && (editingRow < start || editingRow >= end)) {
      this.finishEdit(true);
      return;
    }
    const focused = this.body.contains(document.activeElement);
    for (const [r, element] of this.rowElements) {
      if (r >= start && r < end) continue;
      element.remove();
      this.rowElements.delete(r);
    }
    const overlap = this.rowElements.size > 0;
    const keptStart = overlap ? Math.max(was, start) : end;
    const keptEnd = overlap ? Math.min(wasEnd, end) : end;
    const add = (r, before) => {
      const element = this.bodyRow(r);
      this.rowElements.set(r, element);
      before.before(element);
    };
    const ending = this.fillers.bottom.parentElement;
    const firstKept = this.rowElements.get(keptStart) ?? ending;
    for (let r = start; r < keptStart; r += 1) add(r, firstKept);
    for (let r = keptEnd; r < end; r += 1) add(r, ending);
    this.shown = { start, end };
    const above = top + start * height - virtual;
    this.fillers.top.style.height = `${above}px`;
    this.fillers.bottom.style.height = `${Math.max(0, body - above - (end - start) * height)}px`;
    const measured = this.rowElements.get(start)?.getBoundingClientRect().height;
    if (measuring && measured && Math.abs(measured - height) > 0.01) {
      this.rowHeight = measured;
      this.syncRows({ force: true, measuring: false });
      return;
    }
    if (focused && !this.body.contains(document.activeElement)) {
      this.grid.focus({ preventScroll: true });
    }
    const activeCell = this.cellAt(this.active.row, this.active.column);
    if (document.activeElement === this.grid) activeCell?.focus({ preventScroll: true });
    this.grid.setAttribute('tabindex', activeCell ? '-1' : '0');
    this.showSelection();
  }

  revealRow(row) {
    if (row < 0 || !this.rowElements || row >= this.rows.length) return;
    const { height, view, scale, virtual } = this.scrollPlace();
    const top = row * height;
    let next = virtual;
    if (top < virtual) next = top;
    else if (top + height > virtual + view) next = top + height - view;
    if (next !== virtual) this.scroller.scrollTop = next * scale + this.grid.offsetTop;
    this.syncRows();
  }

  applyColumnWidths() {
    const widths = [rowNumberWidth(this.rows.length) * GRID_FONT, ...this.columnWidths];
    this.cols.forEach((col, i) => {
      col.style.width = `${widths[i]}px`;
    });
    this.grid.style.width = `${widths.reduce((sum, width) => sum + width, 0)}px`;
  }

  redecorate(element, row, column, value) {
    element.classList.remove(
      'table-editor-invalid',
      'table-editor-emoji',
      'table-editor-colour',
      'table-editor-tally-cell',
      'table-editor-checkbox-cell'
    );
    for (const name of ['aria-invalid', 'aria-description', 'aria-label']) {
      element.removeAttribute(name);
    }
    element.style.removeProperty('background');
    element.style.removeProperty('color');
    this.decorate(element, row, column, value);
  }

  decorate(element, row, column, value) {
    const spec = this.specs[column];
    element.textContent = cellText(spec, value);
    element.dataset.type = spec?.type ?? '';
    const problem = typeProblem(this.tableName(), spec, value);
    if (problem) {
      element.classList.add('table-editor-invalid');
      element.setAttribute('aria-invalid', 'true');
      element.setAttribute('aria-description', problem);
      element.prepend(warningIcon());
      return element;
    }
    if (spec?.type === 'emoji' && value !== '') element.classList.add('table-editor-emoji');
    if (spec?.type === 'material' && value !== '') {
      element.prepend(
        h('img', {
          class: 'table-editor-material',
          src: `./textures/${value}.png`,
          alt: '',
          draggable: 'false',
        })
      );
    }
    const count = isTally(spec) ? tallyCount(value) : null;
    const room = COLUMN_WIDTHS.tally - CELL_EDGES / GRID_FONT;
    const tally = count !== null && tallyStrokes(count).width <= room ? count : null;
    if (tally !== null) {
      element.replaceChildren(tallySvg(tally));
      element.classList.add('table-editor-tally-cell');
      element.setAttribute('aria-label', String(tally));
    }
    if (isCheckbox(spec)) {
      element.replaceChildren(checkboxSvg(value === true));
      element.classList.add('table-editor-checkbox-cell');
      element.setAttribute('aria-label', this.checkboxLabel(row, column, value === true));
    }
    if (spec?.type === 'color' && value !== '') {
      const text = textColourOn(value);
      element.style.background = value;
      if (text) element.style.color = text;
      element.classList.add('table-editor-colour');
      element.setAttribute(
        'aria-label',
        translate('table_editor_color_label')
          .replace('%1', this.columns[column])
          .replace('%2', String(row + 1))
          .replace('%3', String(value))
      );
    }
    return element;
  }

  headerRows() {
    return HEADER_ROWS + (this.panel ? 1 : 0);
  }

  showProblem(text) {
    this.problem.hidden = !text;
    this.problem.replaceChildren(...(text ? [warningIcon(), h('span', {}, text)] : []));
  }

  showSelection() {
    for (const element of this.grid.querySelectorAll('[aria-selected]')) {
      element.removeAttribute('aria-selected');
      element.classList.remove('table-editor-selected');
    }
    const { row, column } = this.active;
    const { kind, top, bottom, left, right } = this.selection();
    const bodyRow = (r) => (r === NAME_ROW ? this.grid.tHead?.rows[1] : this.rowElements?.get(r));
    const { start, end } = this.shown ?? { start: 0, end: 0 };
    const shownRows = (from, to) => [
      ...(from <= NAME_ROW && to >= NAME_ROW ? [NAME_ROW] : []),
      ...span(Math.max(from, start, 0), Math.min(to, end - 1)),
    ];
    const selected =
      row === LETTER_ROW && column < 0
        ? this.grid.querySelectorAll('tbody td[data-row]')
        : column < 0
          ? shownRows(top, bottom).map(bodyRow)
          : row === LETTER_ROW
            ? span(left, right).flatMap((c) => [
                ...this.grid.querySelectorAll(`[data-column="${c}"]`),
              ])
            : kind === 'cells'
              ? shownRows(top, bottom).flatMap((r) =>
                  span(left, right).map((c) => bodyRow(r)?.cells[c + 1])
                )
              : [];
    for (const element of selected) {
      element?.setAttribute('aria-selected', 'true');
      element?.classList.add('table-editor-selected');
    }
    for (const letter of this.grid.tHead?.rows[0]?.cells ?? []) {
      letter.classList.toggle(
        'table-editor-active-column',
        letter.dataset.column === String(column)
      );
    }
    const cell = row >= 0 && column >= 0 ? this.cellAt(row, column) : null;
    this.showProblem(cell?.getAttribute('aria-description') ?? null);
    this.placeSelectHandle();
  }

  label(name, key) {
    this.buttons[name].setAttribute('aria-label', translate(key));
    this.buttons[name].title = translate(key);
  }

  updateButtons() {
    const hasColumns = this.columns.length > 0;
    const { row, column } = this.active;
    const importing = Boolean(this.importDialog);
    const disabled = {
      addRow: !hasColumns || importing,
      addColumn: importing,
      delete: !hasColumns || this.selection().bottom === NAME_ROW || importing,
      sort: !hasColumns || column < 0 || importing,
      importCsv: importing,
      exportCsv: !hasColumns || importing,
      addDisplay: !hasColumns || importing,
    };
    if (disabled.addDisplay) this.closeDisplayMenu(false);
    for (const [name, off] of Object.entries(disabled)) this.buttons[name].disabled = off;
    for (const name of ['addRow', 'addColumn', 'delete', 'sort', 'importCsv']) {
      this.buttons[name].hidden = this.view;
    }
    const sortLabel = column >= 0 ? this.sortLabel(column) : translate('table_editor_sort_column');
    this.buttons.sort.setAttribute('aria-label', sortLabel);
    this.buttons.sort.title = sortLabel;
    const many = this.anchor ? 's' : '';
    this.label(
      'delete',
      row === LETTER_ROW && column < 0
        ? 'table_editor_clear_all'
        : column < 0
          ? `table_editor_delete_row${many}`
          : row === LETTER_ROW
            ? `table_editor_delete_column${many}`
            : `table_editor_clear_cell${many}`
    );
  }

  nextSortOrder(column) {
    if (!this.sortOrders.has(column)) {
      const ascending = rowsInOrder(this.rows, column, this.specs[column], 'ASCENDING');
      this.sortOrders.set(column, ascending && this.rows.length > 1 ? 'DESCENDING' : 'ASCENDING');
    }
    return this.sortOrders.get(column);
  }

  sortOrderText(column, order) {
    if (!this.sortKinds.has(column)) {
      const cells = this.rows.map((row) => row[column]);
      this.sortKinds.set(column, sortKind(this.specs[column], cells));
    }
    return translate(`table_sort_${this.sortKinds.get(column)}_${order.toLowerCase()}`);
  }

  sortLabel(column) {
    return translate('table_editor_sort')
      .replace('%1', this.columns[column])
      .replace('%2', this.sortOrderText(column, this.nextSortOrder(column)));
  }

  sortMark() {
    if (this.view) return null;
    return h('span', { class: 'table-editor-sort', 'aria-hidden': 'true' }, icon(ICONS.sort));
  }

  sortColumn(column, { keepFocus = false } = {}) {
    if (this.view || this.importDialog || !this.specs[column]) return;
    if (this.editing) this.finishEdit(true);
    this.panel?.save();
    this.closeColumnPanel(false);
    const order = this.nextSortOrder(column);
    const text = this.sortOrderText(column, order);
    if (!sortStartRows(this.liveBlock(), column, order)) return;
    this.render();
    this.scroller.scrollTop = 0;
    this.setActive(this.active.row >= 0 && this.rows.length ? 0 : LETTER_ROW, column);
    if (keepFocus) this.buttons.sort.focus();
    this.announce(
      translate('table_editor_sorted').replace('%1', this.columns[column]).replace('%2', text)
    );
  }

  selection() {
    const { row, column } = this.active;
    const anchor = this.anchor ?? this.active;
    return {
      kind: this.anchor ? selectionKind(row, column) : null,
      top: Math.min(anchor.row, row),
      bottom: Math.max(anchor.row, row),
      left: Math.min(anchor.column, column),
      right: Math.max(anchor.column, column),
    };
  }

  extendTo(row, column, anchor = this.anchor ?? this.active) {
    const kind = selectionKind(anchor.row, anchor.column);
    if (!kind) return;
    const r =
      kind === 'columns'
        ? LETTER_ROW
        : clamp(row, kind === 'cells' ? NAME_ROW : 0, this.rows.length - 1);
    const c = kind === 'rows' ? -1 : clamp(column, 0, this.columns.length - 1);
    const from = this.anchor ?? this.active;
    const unchanged =
      r === this.active.row &&
      c === this.active.column &&
      anchor.row === from.row &&
      anchor.column === from.column;
    if (!unchanged) this.setActive(r, c, { anchor });
  }

  selectionCorner() {
    const { row, column } = this.active;
    if (row === LETTER_ROW && column < 0) return null;
    const { top, bottom, left, right } = this.selection();
    if (row === LETTER_ROW) {
      return { cell: this.cellAt(LETTER_ROW, right), fixed: { row, column: left } };
    }
    if (column < 0) return { cell: this.cellAt(bottom, -1), fixed: { row: top, column } };
    return { cell: this.cellAt(bottom, right), fixed: { row: top, column: left } };
  }

  placeSelectHandle() {
    const handle = this.selectHandle;
    const picking = this.pickerPopup || (this.colourConfirm && window.flockColorPicker?.isOpen);
    const corner =
      this.touch && !this.editing && !this.panel && !picking ? this.selectionCorner()?.cell : null;
    handle.hidden = !corner;
    if (!corner) return;
    const { scroller } = this;
    const box = scroller.getBoundingClientRect();
    const rect = corner.getBoundingClientRect();
    handle.style.left = `${rect.right - box.left - scroller.clientLeft + scroller.scrollLeft}px`;
    handle.style.top = `${rect.bottom - box.top - scroller.clientTop + scroller.scrollTop}px`;
  }

  onSelectHandleDown(event) {
    if (event.button !== 0 || this.drag) return;
    const corner = this.selectionCorner();
    if (!corner) return;
    event.preventDefault();
    event.stopPropagation();
    this.startSelect(event, { handle: this.selectHandle, anchor: corner.fixed });
  }

  cellAt(row, column) {
    return this.grid.querySelector(`[data-row="${row}"][data-column="${column}"]`);
  }

  focusActive() {
    this.revealRow(this.active.row);
    const cell = this.cellAt(this.active.row, this.active.column);
    if (cell) {
      cell.focus();
      cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      this.placeSelectHandle();
    } else {
      const fallback =
        this.view || this.buttons.addColumn.disabled ? this.buttons.close : this.buttons.addColumn;
      fallback.focus();
    }
  }

  setActive(row, column, { anchor = null } = {}) {
    this.cellAt(this.active.row, this.active.column)?.setAttribute('tabindex', '-1');
    this.active = { row, column: row === NAME_ROW ? Math.max(0, column) : column };
    const same = anchor?.row === this.active.row && anchor?.column === this.active.column;
    this.anchor = anchor && !same ? { ...anchor } : null;
    this.cellAt(this.active.row, this.active.column)?.setAttribute('tabindex', '0');
    this.showSelection();
    this.updateButtons();
    this.focusActive();
  }

  async exportCsv() {
    if (this.editing) this.finishEdit(true);
    const block = this.liveBlock();
    if (!block) return;
    const { columns, specs, rows } = this.data();
    if (!columns?.length) return;
    const blob = new Blob([BOM, tableToCsv(columns, rows, specs)], {
      type: 'text/csv',
    });
    const stillOpen = () => this.block === block && !this.container.hidden;
    try {
      const saved = await saveBlob(
        blob,
        csvFileName(this.tableName()),
        '.csv',
        translate('table_csv_file_description')
      );
      if (saved && stillOpen()) this.announce(translate('table_editor_csv_saved'));
    } catch (error) {
      console.error('Error saving CSV file:', error);
      if (stillOpen()) this.announce(translate('table_editor_csv_save_failed'));
    }
  }

  async pickCsvFile() {
    if ('showOpenFilePicker' in window) {
      try {
        const [handle] = await window.showOpenFilePicker({
          types: [
            {
              description: translate('table_csv_file_description'),
              accept: { 'text/csv': ['.csv'], 'text/plain': ['.txt'] },
            },
          ],
        });
        return await handle.getFile();
      } catch (error) {
        if (error?.name === 'AbortError') return null;
        throw error;
      }
    }
    return new Promise((resolve) => {
      const input = h('input', { type: 'file', accept: '.csv,.txt,text/csv,text/plain', hidden: true });
      const done = (file) => {
        input.remove();
        resolve(file);
      };
      input.addEventListener('change', () => done(input.files[0] ?? null));
      input.addEventListener('cancel', () => done(null));
      document.body.append(input);
      input.click();
    });
  }

  async importCsv() {
    if (this.editing) this.finishEdit(true);
    this.closeColumnPanel(false);
    const block = this.liveBlock();
    if (!block) return;
    const stillOpen = () => this.block === block && !this.container.hidden && !this.importDialog;
    try {
      const file = await this.pickCsvFile();
      if (!file || !stillOpen()) return;
      await this.readCsvFile(file);
    } catch (error) {
      console.error('Error opening CSV file:', error);
      if (stillOpen()) alert(translate('table_csv_read_failed'));
    }
  }

  async readCsvFile(file) {
    const block = this.liveBlock();
    const stillOpen = () => this.block === block && !this.container.hidden && !this.importDialog;
    try {
      const parsed = await parseCsvFile(file);
      if (stillOpen()) this.startImport(file.name, parsed);
    } catch (error) {
      if (!(error instanceof CsvImportError)) console.error('Error reading CSV file:', error);
      if (stillOpen()) alert(translate(error.key ?? 'table_csv_read_failed'));
    }
  }

  startImport(fileName, parsed, { group = null, onCancel = null, pasted = false } = {}) {
    const block = this.liveBlock();
    const snapshot = saveStartDataSnapshot(block);
    const owner = () => {
      const live = this.liveBlock();
      return live?.id === block.id ? live : null;
    };
    const defaultName = (i) => `${translate('table_editor_new_column')} ${i + 1}`;
    const quietly = (action) => {
      Blockly.Events.disable();
      try {
        action();
      } finally {
        Blockly.Events.enable();
      }
    };

    const header = h('input', { type: 'checkbox', id: 'tableEditorCsvHeader' });
    header.checked = guessHeader(parsed.lines, startColumns(block));
    const shape = () =>
      csvTable(parsed.lines, header.checked, defaultName, Infinity, startColumnSpecs(block));
    const notes = h('ul', { class: 'table-editor-import-notes' });
    const textButton = (key) =>
      h('button', { type: 'button', class: 'table-editor-text-button' }, translate(key));
    const okButton = textButton('table_editor_import_ok');
    const cancelButton = textButton('table_editor_import_cancel');
    const dialog = h(
      'dialog',
      { class: 'table-editor-import-dialog', 'aria-labelledby': 'tableEditorImportTitle' },
      h(
        'h3',
        { id: 'tableEditorImportTitle', class: 'table-editor-import-title' },
        pasted
          ? translate('table_editor_paste_title')
          : translate('table_editor_import_title').replace('%1', fileName)
      ),
      h(
        'label',
        { class: 'table-editor-import-header', for: 'tableEditorCsvHeader' },
        header,
        translate('table_editor_import_header')
      ),
      notes,
      h('div', { class: 'table-editor-import-actions' }, okButton, cancelButton)
    );

    const show = () => {
      const table = shape();
      const target = owner();
      if (!target) return;
      quietly(() => {
        restoreStartDataSnapshot(target, snapshot);
        replaceStartData(target, table.columns, table.rows, table.types, table.dated);
      });
      this.active = { row: 0, column: 0 };
      this.render();
      const messages = [
        parsed.moreColumns &&
          translate('table_editor_import_more_columns').replace('%1', String(CSV_LIMITS.columns)),
        parsed.longCells &&
          translate('table_editor_import_long_cells').replace('%1', String(CSV_LIMITS.cell)),
        parsed.unclosedQuote && translate('table_editor_import_unclosed_quote'),
      ].filter(Boolean);
      notes.replaceChildren(...messages.map((text) => h('li', {}, text)));
      notes.hidden = messages.length === 0;
    };

    const finish = (accept, restoreFocus = true) => {
      if (this.importDialog?.dialog !== dialog) return;
      this.importDialog = null;
      dialog.close();
      dialog.remove();
      releaseAutosave();
      const target = owner();
      if (!target) return;
      quietly(() => restoreStartDataSnapshot(target, snapshot));
      const table = accept ? shape() : null;
      const result =
        table &&
        inEventGroup(group, () => replaceStartData(target, table.columns, table.rows, table.types, table.dated));
      if (!result && onCancel) {
        if (restoreFocus) this.close();
        onCancel({ restoreFocus });
        return;
      }
      if (result) this.active = { row: 0, column: 0 };
      this.render();
      if (result) {
        if (restoreFocus) this.focusActive();
        this.announce(
          translate(pasted ? 'table_editor_pasted' : 'table_editor_imported')
            .replace('%1', String(result.rows.length))
            .replace('%2', String(result.columns.length))
        );
      } else if (restoreFocus) {
        if (pasted) this.focusActive();
        else this.buttons.importCsv.focus();
      }
    };

    header.addEventListener('change', show);
    okButton.addEventListener('click', () => finish(true));
    cancelButton.addEventListener('click', () => finish(false));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener('keydown', (event) => event.stopPropagation());

    const releaseAutosave = holdAutosave();
    this.importDialog = { dialog, finish };
    document.body.append(dialog);
    show();
    dialog.showModal();
    this.placeImportDialog(dialog);
    header.focus();
  }

  placeImportDialog(dialog) {
    const area = visibleArea();
    const rect = this.content.getBoundingClientRect();
    const width = dialog.offsetWidth;
    const height = dialog.offsetHeight;
    const left = rect.left + (rect.width - width) / 2;
    const top = rect.top + (rect.height - height) / 2;
    const right = area.left + area.width - width - MARGIN;
    const bottom = area.top + area.height - height - MARGIN;
    dialog.style.left = `${clamp(left, area.left + MARGIN, Math.max(area.left + MARGIN, right))}px`;
    dialog.style.top = `${clamp(top, area.top + MARGIN, Math.max(area.top + MARGIN, bottom))}px`;
  }

  announce(text) {
    this.status.textContent = '';
    requestAnimationFrame(() => {
      this.status.textContent = text;
    });
  }

  ownsClipboardEvent(event, area = this.grid) {
    if (this.importDialog || !area.contains(event.target)) return false;
    if (this.panel?.owns(event.target)) return false;
    const field = event.target.closest?.('input, textarea, select');
    return !field || field === this.editing?.input;
  }

  selectionText() {
    const { row, column } = this.active;
    if (!this.columns.length) return null;
    const pick = (indexes, rows, header) =>
      tableToText(
        indexes.map((c) => this.columns[c]),
        rows.map((cells) => indexes.map((c) => cells[c])),
        indexes.map((c) => this.specs[c]),
        { delimiter: '\t', header }
      );
    const { top, bottom, left, right } = this.selection();
    const all = span(0, this.columns.length - 1);
    if (row === LETTER_ROW && column < 0) return pick(all, this.rows, true);
    if (row === LETTER_ROW) return pick(span(left, right), this.rows, true);
    if (bottom === NAME_ROW) return pick(span(left, right), [], true).replace(/\r\n$/, '');
    const rows = this.rows.slice(Math.max(top, 0), bottom + 1);
    if (!rows.length) return null;
    if (column < 0) return pick(all, rows, false);
    const text = pick(span(left, right), rows, top === NAME_ROW);
    return this.anchor || text === '\r\n' ? text : text.replace(/\r\n$/, '');
  }

  onCopy(event, cut = false) {
    if (this.editing || !this.ownsClipboardEvent(event) || !event.clipboardData) return;
    const text = this.selectionText();
    if (text === null) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', text);
    if (cut && !this.view) this.deleteSelection();
    else this.announce(translate('table_editor_copied'));
  }

  onPaste(event) {
    if (this.view || !this.ownsClipboardEvent(event, this.container)) return;
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (this.editing && !/[\t\r\n]/.test(text.replace(/[\r\n]+$/, ''))) return;
    event.preventDefault();
    let parsed;
    try {
      parsed = parseClipboardText(text);
    } catch (error) {
      if (!(error instanceof CsvImportError)) throw error;
      alert(translate(error.key));
      return;
    }
    if (this.editing) this.finishEdit(false);
    this.pasteParsed(parsed);
  }

  pasteParsed(parsed) {
    const block = this.liveBlock();
    if (!block || !parsed.lines.length) return;
    const { row, column } = this.active;
    if (!this.columns.length || (row === LETTER_ROW && column < 0)) {
      this.closeColumnPanel(false);
      this.startImport('', parsed, { pasted: true });
      return;
    }
    const { kind, top, bottom, left, right } = this.selection();
    const startRow = Math.max(top, 0);
    const startColumn = Math.max(left, 0);
    let [head, ...lines] = top === NAME_ROW ? parsed.lines : [null, ...parsed.lines];
    const names = this.columns.slice(startColumn);
    if (!head && lines.length > 1 && isHeaderLine(lines[0], names, this.specs.slice(startColumn))) {
      lines = lines.slice(1);
    }
    if (kind === 'cells' && top >= 0 && lines.length === 1 && lines[0].length === 1) {
      const [[value]] = lines;
      lines = span(top, bottom).map(() => span(left, right).map(() => value));
    }
    const maxColumns = Math.max(this.columns.length, CSV_LIMITS.columns) - startColumn;
    const fit = (cells) => cells.slice(0, maxColumns);
    lines = lines.map(fit);
    head = head && fit(head);
    const table = csvTable(
      head ? [head, ...lines] : lines,
      !!head,
      () => '',
      Infinity,
      startColumnSpecs(block)
    );
    const result = pasteStartCells(block, startRow, startColumn, table.rows, {
      names: head
        ? table.columns.map((name, j) =>
            j >= names.length ||
            (table.types[j]?.unit && this.specs[startColumn + j]?.type === 'number')
              ? name
              : columnName(head[j])
          )
        : [],
      found: table.types,
      dated: table.dated,
    });
    if (!result) return;
    const anchor = this.anchor;
    this.render();
    if (selectionKind(row, column) === 'cells') {
      this.setActive(head ? NAME_ROW : startRow, startColumn, {
        anchor: { row: startRow + result.rows - 1, column: startColumn + result.columns - 1 },
      });
    } else {
      this.setActive(row, column, { anchor });
    }
    this.announce(
      translate('table_editor_pasted')
        .replace('%1', String(result.rows))
        .replace('%2', String(result.columns))
    );
  }

  onKeydown(event) {
    if (!event.altKey) event.stopPropagation();
    if (this.editing || this.panel?.owns(event.target)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close({ restoreFocus: true });
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      this.workspace?.undo(key === 'y' || event.shiftKey);
    }
  }

  onGridKeydown(event) {
    if (this.editing || this.panel) return;
    const { row, column } = this.active;
    const lastRow = this.rows.length - 1;
    const lastColumn = this.columns.length - 1;
    const mod = event.ctrlKey || event.metaKey;
    const moves = {
      ArrowUp: [row - 1, column],
      ArrowDown: [row + 1, column],
      ArrowLeft: [row, column - 1],
      ArrowRight: [row, column + 1],
      Home: mod ? [NAME_ROW, 0] : [row, 0],
      End: mod ? [lastRow, lastColumn] : [row, lastColumn],
      PageUp: [row - PAGE_ROWS, column],
      PageDown: [row + PAGE_ROWS, column],
    };
    if (Object.hasOwn(moves, event.key) && !event.altKey) {
      event.preventDefault();
      const [r, c] = moves[event.key];
      if (event.shiftKey) {
        this.extendTo(r, c);
        return;
      }
      let nextRow = clamp(r, LETTER_ROW, lastRow);
      if (nextRow === NAME_ROW && c < 0) nextRow = r < row || lastRow < 0 ? LETTER_ROW : 0;
      this.setActive(nextRow, clamp(c, nextRow === NAME_ROW ? 0 : -1, lastColumn));
      return;
    }
    if (mod && !event.altKey && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      this.setActive(LETTER_ROW, -1);
      return;
    }
    if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      this.startEdit();
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      this.deleteSelection();
      return;
    }
    if (column < 0 || row === LETTER_ROW) return;
    if (event.key.length === 1 && !mod && !event.altKey) {
      event.preventDefault();
      this.startEdit(event.key);
    }
  }

  onGridPointerDown(event) {
    if (event.button !== 0 || this.drag) return;
    const cell = event.target.closest?.('[data-row]');
    if (!cell || !this.grid.contains(cell)) return;
    if (this.editing?.input.contains(event.target)) return;
    if (this.panel?.owns(event.target)) return;
    event.preventDefault();
    this.sortPress = null;
    if (event.target.closest('.table-editor-sort') && !this.view) {
      this.sortPress = Number(cell.dataset.column);
      return;
    }
    this.touch = event.pointerType !== 'mouse';
    const row = Number(cell.dataset.row);
    const column = Number(cell.dataset.column);
    if (this.paintColour(row, column)) return;
    const again =
      !this.editing &&
      !this.anchor &&
      row === this.active.row &&
      column === this.active.column &&
      document.activeElement === cell;
    if (this.editing) this.finishEdit(true);
    this.pressed = null;
    const from = this.anchor ?? this.active;
    if (event.shiftKey && selectionKind(row, column) === selectionKind(from.row, from.column)) {
      this.extendTo(row, column);
      return;
    }
    this.setActive(row, column);
    const opens = this.opensOnClick(row, column);
    const mouse = event.pointerType === 'mouse';
    this.pressed = opens || (again && mouse) ? { row, column } : null;
    if (row === LETTER_ROW && column < 0) return;
    if (row === LETTER_ROW || column < 0) this.startDrag(event);
    else if (mouse) this.startSelect(event);
    else if (again && !opens) this.startEdit();
  }

  paintColour(row, column) {
    const picker = window.flockColorPicker;
    if (!picker?.isOpen || this.view) return false;
    if (row < 0 || column < 0 || this.specs[column]?.type !== 'color') return false;
    picker._colourFieldPointerDown = true;
    if (this.editing) this.finishEdit(true);
    this.pressed = null;
    const paint = () => setStartCell(this.liveBlock(), row, column, picker.currentColor);
    if (this.colourConfirm) this.colourConfirm.keepAcross(paint);
    else paint();
    this.render();
    this.setActive(row, column);
    return true;
  }

  startSelect(event, { handle = this.grid, anchor = { ...this.active } } = {}) {
    const { pointerId, clientX: startX, clientY: startY } = event;
    let x = startX;
    let y = startY;
    let frame = 0;
    const track = () => {
      const { scroller } = this;
      const box = scroller.getBoundingClientRect();
      const grid = this.grid.getBoundingClientRect();
      const innerTop = box.top + scroller.clientTop;
      const innerLeft = box.left + scroller.clientLeft;
      const rowHeader = this.body?.querySelector('th');
      const top = Math.max(innerTop, this.grid.tHead.rows[0].getBoundingClientRect().bottom);
      const left = Math.max(innerLeft, rowHeader?.getBoundingClientRect().right ?? grid.left);
      const bottom = Math.min(innerTop + scroller.clientHeight, grid.bottom);
      const right = Math.min(innerLeft + scroller.clientWidth, grid.right);
      const target = document
        .elementsFromPoint(clamp(x, left + 1, right - 1), clamp(y, top + 1, bottom - 1))
        .map((element) => element.closest?.('[data-row]'))
        .find((element) => element && this.grid.contains(element));
      if (!target) return;
      this.extendTo(Number(target.dataset.row), Number(target.dataset.column), anchor);
    };
    const scroll = () => {
      const scrolledRows = this.autoScroll('row', y);
      const scrolledColumns = this.autoScroll('column', x);
      if (scrolledRows || scrolledColumns) track();
      frame = requestAnimationFrame(scroll);
    };
    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      x = moveEvent.clientX;
      y = moveEvent.clientY;
      if (!frame && Math.hypot(x - startX, y - startY) >= 5) {
        this.pressed = null;
        frame = requestAnimationFrame(scroll);
      }
      if (frame) track();
    };
    const finish = () => {
      this.drag = null;
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    };
    const onEnd = (endEvent) => {
      if (endEvent.pointerId === pointerId) finish();
    };
    this.drag = { cancel: finish };
    handle.setPointerCapture(pointerId);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  }

  opensOnClick(row, column) {
    if (column < 0) return false;
    const type = this.specs[column]?.type;
    if (row === NAME_ROW) return true;
    if (row < 0) return false;
    if (type === 'color') return Boolean(window.flockColorPicker);
    return ['category', 'checkbox', 'material', 'emoji'].includes(type);
  }

  checkboxLabel(row, column, ticked) {
    return translate(ticked ? 'table_editor_checkbox_ticked' : 'table_editor_checkbox_unticked')
      .replace('%1', this.columns[column])
      .replace('%2', String(row + 1));
  }

  setCheckbox(row, column, key) {
    const toggle = key === undefined || key === ' ';
    const ticked = toggle ? this.rows[row][column] !== true : normaliseCheckbox(key);
    if (ticked === null) return;
    setStartCell(this.liveBlock(), row, column, String(ticked));
    this.render();
    this.setActive(row, column);
    this.announce(this.checkboxLabel(row, column, ticked));
  }

  onGridPointerUp(event) {
    const sortPress = this.sortPress;
    this.sortPress = null;
    if (sortPress != null && event.button === 0) {
      const cell = event.target.closest?.('.table-editor-sort')?.closest('[data-row]');
      if (cell && Number(cell.dataset.column) === sortPress) this.sortColumn(sortPress);
      return;
    }
    const pressed = this.pressed;
    this.pressed = null;
    if (!pressed || event.button !== 0) return;
    setTimeout(() => {
      if (this.editing || this.panel || this.container.hidden || this.anchor) return;
      if (pressed.row !== this.active.row || pressed.column !== this.active.column) return;
      this.startEdit();
    });
  }

  startEdit(initial) {
    if (this.view) return;
    const { row, column } = this.active;
    this.revealRow(row);
    const cell = this.cellAt(row, column);
    if (!cell || column < 0) return;
    if (this.anchor) {
      this.anchor = null;
      this.showSelection();
      this.updateButtons();
    }
    this.selectHandle.hidden = true;
    if (row < 0) {
      this.openColumnPanel(column, row === NAME_ROW ? initial : undefined);
      return;
    }
    const spec = this.specs[column];
    if (isCheckbox(spec)) {
      this.setCheckbox(row, column, initial);
      return;
    }
    if (spec?.type === 'color' && initial === undefined && window.flockColorPicker) {
      this.openColourPicker(row, column);
      return;
    }
    if (spec?.type === 'emoji' && initial === undefined) {
      this.openCellPicker(row, column, cell, createEmojiPicker);
      return;
    }
    if (spec?.type === 'material' && initial === undefined) {
      this.openMaterialPicker(row, column, cell);
      return;
    }
    const original = this.rows[row][column];
    const label = translate('table_editor_cell_label')
      .replace('%1', this.columns[column])
      .replace('%2', String(row + 1));
    if (spec?.type === 'category' && initial === undefined) {
      this.startCategoryEdit(cell, spec, original, label);
      return;
    }
    const picker = PICKERS[spec?.type];
    const input = h('input', {
      type: picker ? picker[0] : 'text',
      class: 'table-editor-input',
      'aria-label': label,
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const parts = [input];
    if (spec?.type === 'number' || spec?.type === 'money') input.inputMode = 'decimal';
    if (spec?.type === 'category' && spec.values.length) {
      const list = h(
        'datalist',
        { id: 'tableEditorValues' },
        spec.values.map((value) => h('option', { value }))
      );
      input.setAttribute('list', 'tableEditorValues');
      parts.push(list);
    }
    const numberEditText =
      (spec?.type === 'number' || !spec?.type) && typeof original === 'number'
        ? numberText({ format: spec?.format, unit: spec?.unit }, original)
        : null;
    if (picker) {
      input.value = picker[1](original) ?? '';
    } else {
      input.value = initial ?? numberEditText ?? String(original);
    }
    const shown = picker ? input.value : (numberEditText ?? String(original));
    cell.classList.add('table-editor-cell-editing');
    cell.append(...parts);
    this.editing = {
      row,
      column,
      input,
      shown,
      stored: String(original),
      typed: initial !== undefined,
      spec,
      stamp: this.dataStamp(),
      record: this.record(row),
    };
    input.addEventListener('input', () => {
      if (this.editing?.input === input) this.editing.typed = true;
    });
    input.addEventListener('keydown', (event) => this.onInputKeydown(event));
    input.addEventListener('blur', () => this.finishEdit(true));
    input.focus();
    if (initial === undefined && !picker) input.select();
  }

  startCategoryEdit(cell, spec, original, label) {
    const { row, column } = this.active;
    const current = String(original);
    const select = h('select', { class: 'table-editor-input', 'aria-label': label }, [
      ...spec.values.map((value) => h('option', { value }, value)),
      h('option', { value: '' }, ''),
      h('option', { value: ADD_VALUE }, translate('table_editor_add_value_option')),
    ]);
    select.value = current;
    if (select.value !== current) select.selectedIndex = -1;
    cell.classList.add('table-editor-cell-editing');
    cell.append(select);
    this.editing = {
      row,
      column,
      input: select,
      shown: current,
      spec,
      stamp: this.dataStamp(),
      record: this.record(row),
    };
    select.addEventListener('keydown', (event) => this.onInputKeydown(event));
    select.addEventListener('change', () => this.finishEdit(true, 'stay'));
    select.addEventListener('blur', () => this.finishEdit(false));
    select.focus();
    try {
      select.showPicker?.();
    } catch {
      return;
    }
  }

  openColumnPanel(column, initial) {
    const spec = this.specs[column];
    if (!spec) return;
    this.closeColumnPanel(false);
    const name = this.columns[column];
    const control = (tag, label, attributes = {}, children = []) =>
      h(
        tag,
        { class: 'table-editor-field-input', 'aria-label': label, title: label, ...attributes },
        children
      );

    const nameInput = control('input', translate('table_editor_column_name'), {
      type: 'text',
      maxlength: TABLE_COLUMN_NAME_MAX_LENGTH,
      class: 'table-editor-input',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    nameInput.value = initial ?? name;
    const typeSelect = control(
      'select',
      translate('table_editor_field_type'),
      {},
      BASE_TYPES.map((type) => h('option', { value: type }, baseTypeName(type)))
    );
    typeSelect.value = spec.type ? spec.type.toUpperCase() : '';
    typeSelect.querySelector('option[value="CATEGORY"]').disabled =
      spec.type !== 'category' &&
      distinctValues(this.rows.map((row) => row[column])).length > TABLE_CATEGORY_MAX_VALUES;
    const currencySelect = control(
      'select',
      translate('table_editor_field_currency'),
      {},
      currencyOptions().map(([label, code]) => h('option', { value: code }, label))
    );
    currencySelect.value = spec.currency ?? translate('table_default_currency');
    if (!currencySelect.value) currencySelect.selectedIndex = 0;
    const formatSelect = control(
      'select',
      translate('table_editor_field_format'),
      {},
      ['', ...NUMBER_FORMATS].map((format) =>
        h('option', { value: format }, translate(`table_number_format_${format || 'plain'}`))
      )
    );
    formatSelect.value = spec.format ?? '';
    const placesSelect = control(
      'select',
      translate('table_editor_field_places'),
      {},
      ['', ...DECIMAL_PLACES].map((places) =>
        h(
          'option',
          { value: places },
          translate(`table_number_places_${places === '' ? 'any' : places}`)
        )
      )
    );
    placesSelect.value = spec.places ?? '';
    const unitInput = control('input', translate('table_editor_field_unit'), {
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: String(UNIT_LENGTH),
      placeholder: translate('table_editor_unit_placeholder'),
    });
    unitInput.value = spec.unit ?? '';

    const valuesLabel = h(
      'span',
      { id: 'tableEditorValuesLabel', class: 'table-editor-values-label' },
      translate('table_editor_field_values')
    );
    const valueList = h('ul', {
      class: 'table-editor-values',
      'aria-labelledby': 'tableEditorValuesLabel',
    });
    const addButton = h(
      'button',
      { type: 'button', class: 'table-editor-text-button' },
      translate('table_editor_add_value')
    );

    const save = () => {
      const values = [];
      const renames = new Map();
      for (const input of valueList.querySelectorAll('input')) {
        const text = input.value.trim();
        if (text === '' || values.includes(text)) continue;
        values.push(text);
        if (input.original != null && input.original !== text) renames.set(input.original, text);
      }
      configureStartColumn(this.liveBlock(), column, {
        name: nameInput.value.trim() || this.columns[column],
        type: typeSelect.value.toLowerCase() || null,
        currency: currencySelect.value,
        format: formatSelect.value || undefined,
        places: placesSelect.value === '' ? undefined : Number(placesSelect.value),
        unit: unitInput.value.trim() || undefined,
        values,
        renames,
      });
      if (this.panel?.config === config) {
        this.panel.signature = JSON.stringify(startColumnSpecs(this.liveBlock())[column]);
      }
      for (const input of valueList.querySelectorAll('input')) {
        input.original = input.value.trim() || null;
      }
      if (!this.liveBlock()) return;
      this.render();
      nameInput.value = this.columns[column];
    };

    const addValue = (original, text, after = null) => {
      const input = h('input', {
        type: 'text',
        class: 'table-editor-field-input',
        autocomplete: 'off',
        'aria-label': translate('table_editor_value_label'),
      });
      input.value = text;
      input.original = original;
      const remove = h(
        'button',
        {
          type: 'button',
          class: 'table-editor-small-button',
          'aria-label': translate('table_editor_remove_value').replace('%1', text),
          title: translate('table_editor_remove_value').replace('%1', text),
        },
        icon(ICONS.close)
      );
      const item = h('li', {}, input, remove);
      remove.addEventListener('click', () => {
        const next = item.nextElementSibling ?? item.previousElementSibling;
        (next?.querySelector('input') ?? addButton).focus();
        item.remove();
        addButton.disabled = fullList();
        save();
      });
      input.addEventListener('change', save);
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        save();
        if (!fullList()) addValue(null, '', item).querySelector('input').focus();
      });
      if (after) after.after(item);
      else valueList.append(item);
      addButton.disabled = fullList();
      return item;
    };
    const fullList = () => valueList.children.length >= TABLE_CATEGORY_MAX_VALUES;
    addButton.addEventListener('click', () => addValue(null, '').querySelector('input').focus());
    if (spec.type === 'category') for (const value of spec.values) addValue(value, value);

    const valuesField = h(
      'div',
      { class: 'table-editor-values-field' },
      valuesLabel,
      valueList,
      addButton
    );
    const showFields = () => {
      currencySelect.hidden = typeSelect.value !== 'MONEY';
      formatSelect.hidden = typeSelect.value !== 'NUMBER';
      placesSelect.hidden = typeSelect.value !== 'NUMBER' || formatSelect.value === 'tally';
      unitInput.hidden = typeSelect.value !== 'NUMBER' || formatSelect.value !== '';
      valuesField.hidden = typeSelect.value !== 'CATEGORY';
      if (typeSelect.value === 'CATEGORY' && !valueList.children.length) {
        for (const value of distinctValues(this.rows.map((row) => row[column]))) {
          addValue(value, value);
        }
      }
    };
    typeSelect.addEventListener('change', () => {
      showFields();
      save();
    });
    currencySelect.addEventListener('change', save);
    formatSelect.addEventListener('change', () => {
      showFields();
      save();
    });
    placesSelect.addEventListener('change', save);
    unitInput.addEventListener('change', save);
    nameInput.addEventListener('change', save);

    const config = h(
      'div',
      { class: 'table-editor-header-editor' },
      typeSelect,
      currencySelect,
      formatSelect,
      placesSelect,
      unitInput,
      valuesField
    );
    const owns = (node) => node === nameInput || config.contains(node);
    const onKeydown = (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        nameInput.value = this.columns[column];
        this.closeColumnPanel();
      } else if (event.key === 'Enter' && event.target === nameInput) {
        event.preventDefault();
        save();
        this.closeColumnPanel(false);
        const target = this.nextCell(NAME_ROW, column, 'down');
        this.setActive(target.row, target.column);
      }
    };
    const onFocusOut = (event) => {
      if (this.remounting || owns(event.relatedTarget)) return;
      requestAnimationFrame(() => {
        if (this.panel?.config !== config || owns(document.activeElement)) return;
        save();
        this.closeColumnPanel(false);
      });
    };
    for (const part of [nameInput, config]) {
      part.addEventListener('keydown', onKeydown);
      part.addEventListener('focusout', onFocusOut);
    }
    showFields();
    this.panel = { column, nameInput, config, owns, save, signature: JSON.stringify(spec) };
    this.active = { row: NAME_ROW, column };
    this.render();
    nameInput.focus();
    if (initial === undefined) nameInput.select();
  }

  closeColumnPanel(restoreFocus = true) {
    if (!this.panel) return;
    this.panel = null;
    if (!this.liveBlock()) return;
    this.render();
    if (restoreFocus) this.focusActive();
  }

  cancelColourPicker() {
    const picker = window.flockColorPicker;
    const confirm = this.colourConfirm;
    this.colourConfirm = null;
    if (confirm && picker?.isOpen && picker._confirmOverride === confirm) picker.close();
  }

  openColourPicker(row, column) {
    const picker = window.flockColorPicker;
    const blockId = this.liveBlock()?.id;
    let stamp = this.dataStamp();
    let record = this.record(row);
    const current = this.rows[row][column];
    const rgb = current === '' ? null : colourRgb(String(current));
    const start = rgb
      ? `#${rgb.map((part) => part.toString(16).padStart(2, '0')).join('')}`
      : '#ffffff';
    const onEscape = (event) => {
      if (!picker.isOpen) {
        window.removeEventListener('keydown', onEscape, true);
        return;
      }
      if (event.key !== 'Escape') return;
      window.removeEventListener('keydown', onEscape, true);
      requestAnimationFrame(() => this.focusActive());
    };
    const onConfirm = (colour) => {
      window.removeEventListener('keydown', onEscape, true);
      if (this.colourConfirm !== onConfirm) return;
      this.colourConfirm = null;
      const block = this.liveBlock();
      if (!block || this.container.hidden || !unchanged()) return;
      setStartCell(block, row, column, colour);
      this.render();
      this.setActive(row, column);
    };
    const unchanged = () =>
      this.liveBlock()?.id === blockId &&
      this.dataStamp() === stamp &&
      this.sameRecord(row, record);
    onConfirm.keepAcross = (change) => {
      const fresh = unchanged();
      change();
      if (!fresh) return;
      stamp = this.dataStamp();
      record = this.record(row);
    };
    this.colourConfirm = onConfirm;
    window.addEventListener('keydown', onEscape, true);
    picker.open(start, {
      onConfirm,
      onClose: () => {
        if (!this.container.hidden) this.focusActive();
      },
    });
  }

  closeCellPicker(restoreFocus = true) {
    const popup = this.pickerPopup;
    if (!popup) return;
    this.pickerPopup = null;
    if (popup.close) {
      popup.close();
    } else {
      document.removeEventListener('pointerdown', popup.onOutside, true);
      popup.element.remove();
    }
    if (restoreFocus && !this.container.hidden) this.focusActive();
    this.placeSelectHandle();
  }

  toggleDisplayMenu() {
    if (this.displayMenu) this.closeDisplayMenu();
    else this.openDisplayMenu();
  }

  openDisplayMenu() {
    this.closeCellPicker(false);
    const trigger = this.buttons.addDisplay;
    const items = TABLE_DISPLAYS.map((display) => {
      const item = h(
        'button',
        { type: 'button', role: 'menuitem', tabindex: '-1', class: 'table-editor-menu-item' },
        icon(display.icon),
        h('span', {}, translate(display.label))
      );
      item.addEventListener('click', () => this.addDisplay(display.type));
      return item;
    });
    const element = h(
      'div',
      { class: 'table-editor-menu', role: 'menu', 'aria-label': translate('table_editor_add_display') },
      ...items
    );
    const move = (step) => {
      const at = items.indexOf(document.activeElement);
      items[(at + step + items.length) % items.length].focus();
    };
    element.addEventListener('keydown', (event) => {
      event.stopPropagation();
      const moves = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
      if (Object.hasOwn(moves, event.key)) {
        event.preventDefault();
        move(moves[event.key]);
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        items.at(event.key === 'Home' ? 0 : -1).focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.closeDisplayMenu();
      } else if (event.key === 'Tab') {
        this.closeDisplayMenu(false);
      }
    });
    const onOutside = (event) => {
      if (!element.contains(event.target) && !trigger.contains(event.target)) {
        this.closeDisplayMenu(false);
      }
    };
    this.displayMenu = { element, onOutside };
    trigger.setAttribute('aria-expanded', 'true');
    document.body.append(element);
    const area = visibleArea();
    const rect = trigger.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const below = rect.bottom + 4;
    const top = below + height <= area.top + area.height ? below : rect.top - height - 4;
    element.style.left = `${clamp(rect.left, area.left + MARGIN, area.left + area.width - width - MARGIN)}px`;
    element.style.top = `${clamp(top, area.top + MARGIN, area.top + area.height - height - MARGIN)}px`;
    document.addEventListener('pointerdown', onOutside, true);
    items[0].focus();
  }

  closeDisplayMenu(restoreFocus = true) {
    const menu = this.displayMenu;
    if (!menu) return;
    this.displayMenu = null;
    document.removeEventListener('pointerdown', menu.onOutside, true);
    menu.element.remove();
    this.buttons.addDisplay.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !this.container.hidden) this.buttons.addDisplay.focus();
  }

  addDisplay(type) {
    this.closeDisplayMenu();
    const block = addTableDisplay(this.liveBlock(), type);
    if (!block) return;
    requestAnimationFrame(() => {
      if (block.isDisposed()) return;
      block.workspace.scrollBoundsIntoView?.(block.getBoundingRectangleWithoutChildren());
    });
  }

  pickedCell(row, column) {
    const blockId = this.liveBlock()?.id;
    const stamp = this.dataStamp();
    const record = this.record(row);
    return (picked) => {
      const block = this.liveBlock();
      if (!block || this.container.hidden) return;
      if (block.id !== blockId || this.dataStamp() !== stamp) return;
      if (!this.sameRecord(row, record)) return;
      setStartCell(block, row, column, picked);
      this.render();
      this.setActive(row, column);
      this.focusActive();
    };
  }

  openMaterialPicker(row, column, cell) {
    this.closeCellPicker(false);
    const setCell = this.pickedCell(row, column);
    let popup = null;
    const dropdown = openMaterialPicker({
      anchor: cell,
      value: String(this.rows[row][column]),
      onPick: setCell,
      onClose: () => {
        if (this.pickerPopup === popup) this.pickerPopup = null;
        this.placeSelectHandle();
        setTimeout(() => {
          if (!this.container.hidden && !this.pickerPopup) this.focusActive();
        });
      },
    });
    if (!dropdown) return;
    popup = { close: () => dropdown.close() };
    this.pickerPopup = popup;
    this.placeSelectHandle();
  }

  openCellPicker(row, column, cell, createPicker) {
    this.closeCellPicker(false);
    const setCell = this.pickedCell(row, column);
    const picker = createPicker({
      value: String(this.rows[row][column]),
      onPick: (picked) => {
        this.closeCellPicker(false);
        setCell(picked);
      },
      onCancel: () => this.closeCellPicker(),
    });
    const element = h('div', { class: 'emoji-picker-popup' }, picker.element);
    const onOutside = (event) => {
      if (!element.contains(event.target)) this.closeCellPicker(false);
    };
    this.pickerPopup = { element, onOutside };
    this.placeSelectHandle();
    document.body.append(element);
    const area = visibleArea();
    const rect = cell.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const below = rect.bottom + 4;
    const top = below + height <= area.top + area.height ? below : rect.top - height - 4;
    element.style.left = `${clamp(rect.left, area.left + MARGIN, area.left + area.width - width - MARGIN)}px`;
    element.style.top = `${clamp(top, area.top + MARGIN, area.top + area.height - height - MARGIN)}px`;
    document.addEventListener('pointerdown', onOutside, true);
    picker.focus();
  }

  onInputKeydown(event) {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      this.finishEdit(true, 'down');
    } else if (event.key === 'Tab') {
      event.preventDefault();
      this.finishEdit(true, event.shiftKey ? 'previous' : 'next');
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.finishEdit(false, 'stay');
    }
  }

  rejectEdit(problem) {
    const { input } = this.editing;
    input.setAttribute('aria-invalid', 'true');
    this.showProblem(problem);
    this.announce(problem);
  }

  finishEdit(commit, move = null) {
    const editing = this.editing;
    if (!editing) return;
    const { row, column, input, shown, stored, typed, spec, record } = editing;
    if (input.tagName === 'SELECT' && input.selectedIndex === -1) commit = false;
    if (!this.sameRecord(row, record)) commit = false;
    if (commit && input.value === ADD_VALUE) {
      this.editing = null;
      input.remove();
      this.startEdit('');
      return;
    }
    const text = input.value;
    const changed = commit && (text !== shown || (typed && text !== stored));
    if (changed && move && row >= 0 && spec?.type !== 'category') {
      const problem = typeProblem(this.tableName(), spec, text);
      if (problem) {
        this.rejectEdit(problem);
        return;
      }
    }
    this.editing = null;
    if (changed) this.commitEdit(row, column, text);
    if (!this.liveBlock()) return;
    const target = move && this.nextCell(row, column, move);
    this.render();
    if (target) this.setActive(target.row, target.column);
  }

  commitEdit(row, column, text) {
    const block = this.liveBlock();
    const name = this.columns[column];
    const result = setStartCell(block, row, column, text);
    if (result?.added) {
      this.announce(
        translate('table_editor_value_added').replace('%1', result.added).replace('%2', name)
      );
    }
  }

  nextCell(row, column, move) {
    const lastRow = this.rows.length - 1;
    const lastColumn = this.columns.length - 1;
    if (move === 'down') return { row: Math.min(row + 1, lastRow), column };
    if (move === 'previous') {
      if (column > 0) return { row, column: column - 1 };
      return row > 0 ? { row: row - 1, column: lastColumn } : { row, column };
    }
    if (move === 'next') {
      if (column < lastColumn) return { row, column: column + 1 };
      if (row < 0) return { row, column };
      if (row < lastRow) return { row: row + 1, column: 0 };
      insertStartRow(this.liveBlock(), row + 1);
      this.announce(translate('table_editor_row_added').replace('%1', String(row + 2)));
      return { row: row + 1, column: 0 };
    }
    return { row, column };
  }

  addRow() {
    const index = Math.max(0, this.active.row + 1);
    insertStartRow(this.liveBlock(), index);
    this.render();
    this.setActive(index, this.active.column);
    this.announce(translate('table_editor_row_added').replace('%1', String(index + 1)));
  }

  deleteSelection() {
    if (this.view) return;
    const { row, column } = this.active;
    if (row === LETTER_ROW && column < 0) this.clearAll();
    else if (column < 0) this.deleteRow();
    else if (row === LETTER_ROW) this.deleteColumn();
    else if (this.selection().bottom >= 0) this.clearCell();
  }

  clearAll() {
    if (!clearStartCells(this.liveBlock())) return;
    this.render();
    this.setActive(LETTER_ROW, -1);
    this.announce(translate('table_editor_all_cleared'));
  }

  clearCell() {
    const { row, column } = this.active;
    const anchor = this.anchor;
    if (anchor) clearStartCells(this.liveBlock(), this.selection());
    else setStartCell(this.liveBlock(), row, column, '');
    this.render();
    this.setActive(row, column, { anchor });
    this.announce(translate(anchor ? 'table_editor_cells_cleared' : 'table_editor_cell_cleared'));
  }

  deleteRow() {
    const { row, column } = this.active;
    if (row < 0) return;
    const { top, bottom } = this.selection();
    deleteStartRow(this.liveBlock(), top, bottom - top + 1);
    this.render();
    this.setActive(Math.min(top, this.rows.length - 1), column);
    this.announce(
      top === bottom
        ? translate('table_editor_row_deleted').replace('%1', String(top + 1))
        : translate('table_editor_rows_deleted')
            .replace('%1', String(top + 1))
            .replace('%2', String(bottom + 1))
    );
  }

  addColumn() {
    this.closeColumnPanel(false);
    const index = this.columns.length ? this.active.column + 1 : 0;
    const name = insertStartColumn(this.liveBlock(), index);
    if (name === null) return;
    this.render();
    this.setActive(NAME_ROW, index);
    this.announce(translate('table_editor_column_added').replace('%1', name));
    this.startEdit();
  }

  deleteColumn() {
    this.closeColumnPanel(false);
    const { row } = this.active;
    const { left, right } = this.selection();
    const name = deleteStartColumn(this.liveBlock(), left, right - left + 1);
    if (name === null) return;
    this.render();
    this.setActive(row, Math.max(0, left - 1));
    const key = left === right ? 'table_editor_column_deleted' : 'table_editor_columns_deleted';
    this.announce(translate(key).replace('%1', name));
  }

  moveRow(from, to) {
    if (!moveStartRow(this.liveBlock(), from, to)) return;
    this.render();
    this.setActive(to, -1);
    this.announce(translate('table_editor_row_moved').replace('%1', String(to + 1)));
  }

  moveColumn(from, to) {
    this.closeColumnPanel(false);
    const name = moveStartColumn(this.liveBlock(), from, to);
    if (name === null) return;
    this.render();
    this.setActive(LETTER_ROW, to);
    this.announce(translate('table_editor_column_moved').replace('%1', name));
  }

  startDrag(event) {
    if (this.view) return;
    const handle = this.grid;
    const axis = this.active.column < 0 ? 'row' : 'column';
    const from = axis === 'row' ? this.active.row : this.active.column;
    const record = axis === 'row' ? this.record(from) : null;
    const { pointerId, clientX: startX, clientY: startY } = event;
    let dragging = false;
    let position = 0;
    let gap = null;
    let frame = 0;
    const items = () =>
      axis === 'row'
        ? [...this.rowElements].sort(([a], [b]) => a - b)
        : [...this.grid.querySelectorAll(`[data-row="${LETTER_ROW}"]:not([data-column="-1"])`)].map(
            (element, index) => [index, element]
          );
    const clearMarks = () => {
      for (const marked of this.grid.querySelectorAll('[data-drop]')) {
        marked.removeAttribute('data-drop');
      }
    };
    const mark = (index, side) => {
      const targets =
        axis === 'row'
          ? [this.rowElements.get(index)]
          : this.grid.querySelectorAll(`[data-column="${index}"]`);
      for (const target of targets) target?.setAttribute('data-drop', `${axis}-${side}`);
    };
    const update = () => {
      const list = items();
      let next = list.length ? list[list.length - 1][0] + 1 : 0;
      for (const [index, item] of list) {
        const rect = item.getBoundingClientRect();
        const middle = axis === 'row' ? rect.top + rect.height / 2 : rect.left + rect.width / 2;
        if (position < middle) {
          next = index;
          break;
        }
      }
      gap = next === from || next === from + 1 ? null : next;
      clearMarks();
      if (gap === null) return;
      const marked = list.some(([index]) => index === gap);
      if (marked) mark(gap, 'before');
      else mark(gap - 1, 'after');
    };
    const scroll = () => {
      if (this.autoScroll(axis, position)) update();
      frame = requestAnimationFrame(scroll);
    };
    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 5) return;
        dragging = true;
        this.pressed = null;
        this.grid.classList.add('table-editor-dragging');
        frame = requestAnimationFrame(scroll);
      }
      position = axis === 'row' ? moveEvent.clientY : moveEvent.clientX;
      update();
    };
    const finish = (drop) => {
      this.drag = null;
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      this.grid.classList.remove('table-editor-dragging');
      clearMarks();
      if (!dragging || !drop || gap === null) return;
      if (axis === 'row' && !this.sameRecord(from, record)) return;
      const to = gap > from ? gap - 1 : gap;
      if (axis === 'row') this.moveRow(from, to);
      else this.moveColumn(from, to);
    };
    const onUp = (upEvent) => {
      if (upEvent.pointerId === pointerId) finish(true);
    };
    const onCancel = (cancelEvent) => {
      if (cancelEvent.pointerId === pointerId) finish(false);
    };
    this.drag = { cancel: () => finish(false) };
    handle.setPointerCapture(pointerId);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
  }

  autoScroll(axis, position) {
    const rect = this.scroller.getBoundingClientRect();
    const [start, end] = axis === 'row' ? [rect.top, rect.bottom] : [rect.left, rect.right];
    const step = position < start + 24 ? -12 : position > end - 24 ? 12 : 0;
    if (!step) return false;
    const property = axis === 'row' ? 'scrollTop' : 'scrollLeft';
    const before = this.scroller[property];
    this.scroller[property] += step;
    return this.scroller[property] !== before;
  }

  position() {
    const rect = this.liveBlock()?.getSvgRoot?.()?.getBoundingClientRect();
    this.container.style.left = `${rect ? rect.left : MARGIN}px`;
    this.container.style.top = `${rect ? rect.bottom + 8 : MARGIN}px`;
    this.fitToViewport();
  }

  fitToViewport() {
    if (this.container.hidden) return;
    const area = visibleArea();
    const content = this.content;
    content.style.maxHeight = `${Math.max(MIN_HEIGHT, area.height - 2 * MARGIN)}px`;
    content.style.maxWidth = `${Math.max(MIN_WIDTH, area.width - 2 * MARGIN)}px`;
    const left = parseInt(this.container.style.left, 10) || 0;
    const top = parseInt(this.container.style.top, 10) || 0;
    const right = area.left + area.width - content.offsetWidth - MARGIN;
    const bottom = area.top + area.height - content.offsetHeight - MARGIN;
    this.container.style.left = `${clamp(left, area.left + MARGIN, Math.max(area.left + MARGIN, right))}px`;
    this.container.style.top = `${clamp(top, area.top + MARGIN, Math.max(area.top + MARGIN, bottom))}px`;
    const target = this.editing?.input ?? this.cellAt(this.active.row, this.active.column);
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  resizeTo(width, height) {
    const area = visibleArea();
    const left = parseInt(this.container.style.left, 10) || 0;
    const top = parseInt(this.container.style.top, 10) || 0;
    const maxWidth = Math.max(MIN_WIDTH, area.left + area.width - left - MARGIN);
    const maxHeight = Math.max(MIN_HEIGHT, area.top + area.height - top - MARGIN);
    this.size = {
      width: clamp(Math.round(width), MIN_WIDTH, maxWidth),
      height: clamp(Math.round(height), MIN_HEIGHT, maxHeight),
    };
    this.applySize();
    if (!this.container.hidden) this.fitColumns();
  }

  applySize() {
    if (!this.size) return;
    this.container.classList.add('table-editor-sized');
    this.content.style.width = `${this.size.width}px`;
    this.content.style.height = `${this.size.height}px`;
  }

  setupResizer() {
    let start = null;
    this.resizer.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.resizer.setPointerCapture(event.pointerId);
      start = {
        x: event.clientX,
        y: event.clientY,
        width: this.content.offsetWidth,
        height: this.content.offsetHeight,
      };
    });
    this.resizer.addEventListener('pointermove', (event) => {
      if (!start) return;
      event.preventDefault();
      this.resizeTo(start.width + event.clientX - start.x, start.height + event.clientY - start.y);
    });
    const end = () => {
      start = null;
    };
    this.resizer.addEventListener('pointerup', end);
    this.resizer.addEventListener('pointercancel', end);
    this.resizer.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? RESIZE_STEP * 4 : RESIZE_STEP;
      const change = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }[event.key];
      if (!change) return;
      event.preventDefault();
      this.resizeTo(this.content.offsetWidth + change[0], this.content.offsetHeight + change[1]);
    });
  }

  setupDragHandle() {
    let start = null;
    this.handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.handle.setPointerCapture(event.pointerId);
      start = {
        x: event.clientX,
        y: event.clientY,
        left: parseInt(this.container.style.left, 10) || 0,
        top: parseInt(this.container.style.top, 10) || 0,
      };
    });
    this.handle.addEventListener('pointermove', (event) => {
      if (!start) return;
      event.preventDefault();
      const width = this.container.firstElementChild.offsetWidth;
      const left = clamp(start.left + event.clientX - start.x, 0, window.innerWidth - width);
      const top = clamp(start.top + event.clientY - start.y, 0, window.innerHeight - 24);
      this.container.style.left = `${Math.max(0, left)}px`;
      this.container.style.top = `${Math.max(0, top)}px`;
    });
    const end = () => {
      start = null;
    };
    this.handle.addEventListener('pointerup', end);
    this.handle.addEventListener('pointercancel', end);
  }
}

function inEventGroup(group, action) {
  if (!group) return action();
  const outer = Blockly.Events.getGroup();
  Blockly.Events.setGroup(group);
  try {
    return action();
  } finally {
    Blockly.Events.setGroup(outer || false);
  }
}

export async function parseCsvFile(file) {
  if (!/\.(csv|txt)$/i.test(file.name)) throw new CsvImportError('table_csv_wrong_type');
  if (file.size > CSV_LIMITS.bytes) throw new CsvImportError('table_csv_too_large');
  const parsed = parseCsv(decodeCsv(await file.arrayBuffer()));
  if (!parsed.lines.length) throw new CsvImportError('table_csv_empty');
  return parsed;
}

let editor = null;

export function openTableEditor(block) {
  editor ??= new TableEditor();
  editor.open(block);
}

export function closeTableEditor() {
  editor?.close();
}

export function openTableView(block) {
  editor ??= new TableEditor();
  editor.open(block, { view: true });
}

export function openTableImport(block, fileName, parsed, options) {
  openTableEditor(block);
  editor.startImport(fileName, parsed, options);
}
