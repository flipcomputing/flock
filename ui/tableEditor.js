import * as Blockly from 'blockly';
import { translate } from '../main/translation.js';
import { h, svgIcon } from './dom.js';
import {
  liveTable,
  normaliseDate,
  normaliseDateTime,
  normaliseTime,
  observeTables,
  typedCell,
} from '../api/tables.js';
import { formatDateTime, formatTime } from '../blocks/fieldTimes.js';
import { contrastRatio } from '../blocks/colourcontrast.js';
import { createEmojiPicker } from './emojiPicker.js';
import { saveBlob } from '../main/saveFile.js';
import { holdAutosave } from '../main/autosaveHold.js';
import {
  BOM,
  CSV_LIMITS,
  CsvImportError,
  csvFileName,
  csvTable,
  decodeCsv,
  guessHeader,
  parseCsv,
  tableToCsv,
} from '../main/tableCsv.js';
import {
  clearStartCells,
  deleteStartColumn,
  deleteStartRow,
  insertStartColumn,
  insertStartRow,
  moveStartColumn,
  moveStartRow,
  replaceStartData,
  restoreStartDataSnapshot,
  saveStartDataSnapshot,
  setStartCell,
  configureStartColumn,
  currencyOptions,
  formatMoney,
  distinctValues,
  startColumnSpecs,
  startColumns,
  startRows,
  typeProblem,
} from '../blocks/tableData.js';

const PAGE_ROWS = 10;
const MARGIN = 10;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 320;
const RESIZE_STEP = 20;
const HEADER_ROWS = 2;
const LIVE_INTERVAL = 250;
const LIVE_ANNOUNCE_INTERVAL = 2000;
const EDIT_BUTTONS = ['addRow', 'addColumn', 'delete', 'importCsv'];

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
  close: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
};

const BASE_TYPES = [
  '',
  'TEXT',
  'NUMBER',
  'MONEY',
  'DATE',
  'TIME',
  'DATETIME',
  'CATEGORY',
  'COLOR',
  'EMOJI',
];

const PICKERS = {
  date: ['date', normaliseDate],
  time: ['time', normaliseTime],
  datetime: ['datetime-local', (value) => normaliseDateTime(value)?.replace(' ', 'T')],
};

const baseTypeName = (value) => translate(`table_column_type_${value.toLowerCase() || 'any'}`);

const ADD_VALUE = '\u0000add';
const LETTER_ROW = -2;
const NAME_ROW = -1;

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

function typeLabel(spec) {
  if (spec?.type !== 'money') return baseTypeName(spec?.type ?? '');
  const symbol = currencyOptions().find(([, code]) => code === spec.currency)?.[0];
  return translate('table_column_type_money_in').replace('%1', symbol ?? spec.currency);
}

let colourProbe;

function colourRgb(css) {
  colourProbe ??= document.createElement('canvas').getContext('2d');
  colourProbe.fillStyle = '#000000';
  colourProbe.fillStyle = css;
  const resolved = colourProbe.fillStyle;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(resolved);
  if (hex) return hex.slice(1).map((part) => parseInt(part, 16));
  const rgba = /^rgba\((\d+), (\d+), (\d+), [\d.]+\)$/.exec(resolved);
  return rgba ? rgba.slice(1).map(Number) : null;
}

function textColourOn(css) {
  const rgb = colourRgb(css);
  if (!rgb) return null;
  return contrastRatio(rgb, [0, 0, 0]) >= contrastRatio(rgb, [255, 255, 255])
    ? '#000000'
    : '#ffffff';
}

function displayText(spec, value) {
  if (value === '' || !typedCell(spec, value).ok) return String(value);
  try {
    if (spec?.type === 'money') {
      return formatMoney(value, spec.currency);
    }
    if (spec?.type === 'time') return formatTime(value);
    if (spec?.type === 'datetime') return formatDateTime(value);
  } catch {
    return String(value);
  }
  return String(value);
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
    this.editing = null;
    this.panel = null;
    this.size = null;
    this.view = 'start';
    this.viewChosen = false;
    this.liveTimer = null;
    this.lastLiveAnnounce = 0;
    this.stopObserving = null;
    this.onChange = (event) => this.workspaceChanged(event);
    this.onViewportChange = () => this.fitToViewport();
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
    return block ? JSON.stringify([startColumnSpecs(block), startRows(block)]) : '';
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
    this.liveNote = h('p', { class: 'table-editor-message', hidden: true });
    const viewButton = (view) => {
      const element = h('button', { type: 'button', class: 'table-editor-text-button' });
      element.addEventListener('click', () => {
        this.viewChosen = true;
        this.setView(view);
      });
      return element;
    };
    this.viewButtons = { start: viewButton('start'), now: viewButton('now') };
    this.views = h(
      'div',
      { class: 'table-editor-views', role: 'group' },
      this.viewButtons.start,
      this.viewButtons.now
    );
    this.problem = h('p', { class: 'table-editor-problem', hidden: true });
    this.status = h('div', { class: 'sr-only', 'aria-live': 'polite' });
    this.grid = h('table', {
      class: 'table-editor-grid',
      role: 'grid',
      'aria-labelledby': 'tableEditorTitle',
      'aria-describedby': 'tableEditorHint',
    });
    this.scroller = h('div', { class: 'table-editor-scroll' }, this.grid);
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
            this.views,
            button('close', () => this.close({ restoreFocus: true }))
          ),
          (this.toolbar = h(
            'div',
            { class: 'table-editor-toolbar' },
            button('addRow', () => this.addRow()),
            button('addColumn', () => this.addColumn()),
            button('delete', () => this.deleteSelection()),
            button('importCsv', () => this.importCsv()),
            button('exportCsv', () => this.exportCsv())
          )),
          this.message,
          this.liveNote,
          this.scroller,
          this.problem,
          this.hint,
          this.status
        ),
        this.resizer
      )
    );
    this.content = this.container.firstElementChild;
    document.body.append(this.container);

    this.container.addEventListener('keydown', (event) => this.onKeydown(event));
    this.grid.addEventListener('keydown', (event) => this.onGridKeydown(event));
    this.grid.addEventListener('pointerdown', (event) => this.onGridPointerDown(event));
    this.grid.addEventListener('pointerup', (event) => this.onGridPointerUp(event));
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
    };
    for (const [name, key] of Object.entries(labels)) this.label(name, key);
    this.hint.textContent = translate(
      this.view === 'now' ? 'table_editor_keys_now' : 'table_editor_keys'
    );
    this.views.setAttribute('aria-label', translate('table_editor_view'));
    this.viewButtons.start.textContent = translate('table_editor_view_start');
    this.viewButtons.now.textContent = translate('table_editor_view_now');
    for (const [view, element] of Object.entries(this.viewButtons)) {
      element.setAttribute('aria-pressed', String(this.view === view));
    }
    this.resizer.setAttribute('aria-label', translate('table_editor_resize'));
    this.resizer.title = translate('table_editor_resize');
  }

  open(block) {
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
      this.closeEmojiPicker(false);
    }
    this.block = block;
    if (!reopening) {
      this.active = { row: 0, column: 0 };
      this.view = 'start';
      this.viewChosen = false;
    }
    this.stopObserving ??= observeTables((name) => this.tableChanged(name));
    if (this.container.hidden) {
      window.visualViewport?.addEventListener('resize', this.onViewportChange);
      window.visualViewport?.addEventListener('scroll', this.onViewportChange);
      window.addEventListener('resize', this.onViewportChange);
    }
    this.container.hidden = false;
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
    this.closeEmojiPicker(false);
    const block = this.liveBlock();
    this.container.hidden = true;
    window.visualViewport?.removeEventListener('resize', this.onViewportChange);
    window.visualViewport?.removeEventListener('scroll', this.onViewportChange);
    window.removeEventListener('resize', this.onViewportChange);
    this.stopObserving?.();
    this.stopObserving = null;
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    this.workspace?.removeChangeListener(this.onChange);
    this.workspace = null;
    this.block = null;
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

  setView(view) {
    if (view === this.view) return;
    if (this.editing) this.finishEdit(true);
    this.closeColumnPanel(false);
    this.cancelColourPicker();
    this.closeEmojiPicker(false);
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    this.view = view;
    this.applyTranslations();
    this.render();
    this.viewButtons[view].focus();
  }

  busy() {
    return Boolean(
      this.editing ||
        this.panel ||
        this.importDialog ||
        this.colourConfirm ||
        this.emojiPopup ||
        this.drag
    );
  }

  liveDiffersFromStart() {
    const block = this.liveBlock();
    const table = liveTable(this.tableName());
    if (!block || !table) return false;
    const columns = startColumns(block);
    if (columns === null) return true;
    const rows = startRows(block, columns);
    if (rows.length !== table.rows.length) return true;
    const linked = new Set(table.formulas.map(({ column }) => column));
    const added = table.columns.some((column) => !columns.includes(column) && !linked.has(column));
    if (added) return true;
    return columns.some((column, c) => {
      const index = table.columns.indexOf(column);
      if (index === -1) return true;
      return rows.some((row, r) => String(row[c]) !== String(table.rows[r][index]));
    });
  }

  showLiveWhenChanged() {
    if (this.view !== 'start' || this.viewChosen || this.busy()) return;
    if (!this.liveDiffersFromStart()) return;
    const hadFocus = this.container.contains(document.activeElement);
    const inGrid = this.grid.contains(document.activeElement);
    this.view = 'now';
    this.applyTranslations();
    this.render();
    if (hadFocus && !inGrid && !this.container.contains(document.activeElement)) {
      this.viewButtons.now.focus();
    }
    this.announce(translate('table_editor_showing_now'));
  }

  tableChanged(name) {
    if (this.container.hidden) return;
    if (name === null) this.viewChosen = false;
    else if (name !== this.tableName()) return;
    if (this.view === 'start') {
      if (name !== null) this.showLiveWhenChanged();
      return;
    }
    if (this.liveTimer) return;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      this.refreshLive();
    }, LIVE_INTERVAL);
  }

  refreshLive() {
    if (this.view !== 'now' || this.container.hidden || !this.liveBlock()) return;
    const table = liveTable(this.tableName());
    const sameShape =
      table &&
      table.rows.length === this.rows.length &&
      JSON.stringify([table.columns, table.specs]) === JSON.stringify([this.columns, this.specs]);
    if (!sameShape) {
      this.render();
      return;
    }
    const focused = document.activeElement;
    let spoken = null;
    table.rows.forEach((values, r) =>
      values.forEach((value, c) => {
        if (Object.is(this.rows[r][c], value)) return;
        this.rows[r][c] = value;
        const cell = this.cellAt(r, c);
        if (!cell) return;
        this.redecorate(cell, r, c, value);
        cell.classList.remove('table-editor-changed');
        void cell.offsetWidth;
        cell.classList.add('table-editor-changed');
        if (cell === focused) spoken = cell.getAttribute('aria-label') ?? cell.textContent;
      })
    );
    this.showSelection();
    const now = Date.now();
    if (spoken !== null && now - this.lastLiveAnnounce >= LIVE_ANNOUNCE_INTERVAL) {
      this.lastLiveAnnounce = now;
      this.announce(spoken);
    }
  }

  liveData() {
    const table = liveTable(this.tableName());
    return {
      table,
      columns: table ? [...table.columns] : [],
      specs: table ? table.specs.map((spec) => ({ ...spec })) : [],
      rows: table ? table.rows.map((row) => [...row]) : [],
    };
  }

  render() {
    this.drag?.cancel();
    const block = this.liveBlock();
    const hadFocus = this.grid.contains(document.activeElement);
    const live = this.view === 'now';
    this.title.textContent = this.tableName();
    let made = true;
    if (live) {
      const data = this.liveData();
      made = Boolean(data.table);
      this.columns = data.columns;
      this.specs = data.specs;
      this.rows = data.rows;
    } else {
      this.columns = startColumns(block);
      this.specs = startColumnSpecs(block) ?? [];
      this.rows = this.columns !== null ? startRows(block, this.columns) : [];
    }
    const editable = this.columns !== null;
    const hasColumns = editable && this.columns.length > 0;

    this.message.hidden = hasColumns;
    this.message.textContent = translate(
      live
        ? made
          ? 'table_editor_live_no_columns'
          : 'table_editor_live_not_made'
        : editable
          ? 'table_editor_no_columns'
          : 'table_editor_computed_columns'
    );
    this.liveNote.hidden = !live || !hasColumns;
    this.liveNote.textContent = translate('table_editor_live_note').replace(
      '%1',
      this.rows.length === 1
        ? translate('table_editor_row_count_one')
        : translate('table_editor_row_count').replace('%1', String(this.rows.length))
    );
    this.scroller.hidden = !hasColumns;
    this.hint.hidden = !hasColumns;

    const lastRow = this.rows.length - 1;
    this.active = {
      row: clamp(this.active.row, LETTER_ROW, lastRow),
      column: clamp(this.active.column, -1, Math.max(0, (this.columns?.length ?? 0) - 1)),
    };
    if (this.active.row === NAME_ROW && this.active.column < 0) this.active.column = 0;

    if (this.panel && JSON.stringify(this.specs[this.panel.column]) !== this.panel.signature) {
      this.panel = null;
    }
    const panelFocus = this.panel?.owns(document.activeElement) ? document.activeElement : null;
    this.remounting = true;
    this.grid.replaceChildren();
    if (hasColumns) this.buildGrid();
    if (panelFocus?.isConnected) panelFocus.focus();
    this.remounting = false;
    this.updateButtons();
    if (hadFocus && !panelFocus) this.focusActive();
  }

  buildGrid() {
    const columnCount = this.columns.length;
    const headerRows = this.headerRows();
    this.grid.setAttribute('aria-rowcount', String(this.rows.length + headerRows));
    this.grid.setAttribute('aria-colcount', String(columnCount + 1));
    const cell = (tag, role, row, column, text) =>
      h(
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
    const corner = (label) =>
      h('th', {
        role: 'columnheader',
        class: 'table-editor-corner',
        'aria-colindex': 1,
        'aria-label': label,
      });
    const selectAll = cell('th', 'columnheader', LETTER_ROW, -1, '');
    selectAll.classList.add('table-editor-corner');
    selectAll.setAttribute('aria-label', translate('table_editor_select_all'));
    selectAll.title = translate('table_editor_select_all');
    const letters = h(
      'tr',
      { role: 'row', 'aria-rowindex': 1, class: 'table-editor-letters' },
      selectAll,
      this.columns.map((_, c) => cell('th', 'columnheader', LETTER_ROW, c, columnLetter(c)))
    );
    const names = h(
      'tr',
      { role: 'row', 'aria-rowindex': 2, class: 'table-editor-names' },
      corner(translate('table_editor_row_header')),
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
    const body = this.rows.map((values, r) =>
      h(
        'tr',
        { role: 'row', 'aria-rowindex': r + headerRows + 1 },
        cell('th', 'rowheader', r, -1, String(r)),
        values.map((value, c) => this.decorate(cell('td', 'gridcell', r, c, ''), r, c, value))
      )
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
    this.grid.append(h('thead', {}, head), h('tbody', {}, body));
    this.showSelection();
  }

  redecorate(element, row, column, value) {
    element.classList.remove('table-editor-invalid', 'table-editor-emoji', 'table-editor-colour');
    for (const name of ['aria-invalid', 'aria-description', 'aria-label']) {
      element.removeAttribute(name);
    }
    element.style.removeProperty('background');
    element.style.removeProperty('color');
    this.decorate(element, row, column, value);
  }

  decorate(element, row, column, value) {
    const spec = this.specs[column];
    element.textContent = displayText(spec, value);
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
    if (spec?.type === 'color' && value !== '') {
      const text = textColourOn(value);
      element.style.background = value;
      if (text) element.style.color = text;
      element.classList.add('table-editor-colour');
      element.setAttribute(
        'aria-label',
        translate('table_editor_color_label')
          .replace('%1', this.columns[column])
          .replace('%2', String(row))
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
    const selected =
      row === LETTER_ROW && column < 0
        ? this.grid.querySelectorAll('tbody td[data-row]')
        : column < 0
          ? [this.grid.querySelector(`tbody tr[aria-rowindex="${row + this.headerRows() + 1}"]`)]
          : row === LETTER_ROW
            ? this.grid.querySelectorAll(`[data-column="${column}"]`)
            : [];
    for (const element of selected) {
      element?.setAttribute('aria-selected', 'true');
      element?.classList.add('table-editor-selected');
    }
    const cell = row >= 0 && column >= 0 ? this.cellAt(row, column) : null;
    this.showProblem(cell?.getAttribute('aria-description') ?? null);
  }

  label(name, key) {
    this.buttons[name].setAttribute('aria-label', translate(key));
    this.buttons[name].title = translate(key);
  }

  updateButtons() {
    const editable = this.columns !== null;
    const columnCount = this.columns?.length ?? 0;
    const hasColumns = editable && columnCount > 0;
    const { row, column } = this.active;
    const importing = Boolean(this.importDialog);
    const disabled = {
      addRow: !hasColumns || importing,
      addColumn: !editable || importing,
      delete: !hasColumns || row === NAME_ROW || importing,
      importCsv: !editable || importing,
      exportCsv: !hasColumns || importing,
    };
    for (const [name, off] of Object.entries(disabled)) this.buttons[name].disabled = off;
    for (const name of EDIT_BUTTONS) this.buttons[name].hidden = this.view === 'now';
    this.label(
      'delete',
      row === LETTER_ROW && column < 0
        ? 'table_editor_clear_all'
        : column < 0
          ? 'table_editor_delete_row'
          : row < 0
            ? 'table_editor_delete_column'
            : 'table_editor_clear_cell'
    );
  }

  cellAt(row, column) {
    return this.grid.querySelector(`[data-row="${row}"][data-column="${column}"]`);
  }

  focusActive() {
    const cell = this.cellAt(this.active.row, this.active.column);
    if (cell) {
      cell.focus();
      cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else {
      const fallback =
        this.view === 'now'
          ? this.viewButtons.now
          : this.buttons.addColumn.disabled
            ? this.buttons.close
            : this.buttons.addColumn;
      fallback.focus();
    }
  }

  setActive(row, column) {
    this.cellAt(this.active.row, this.active.column)?.setAttribute('tabindex', '-1');
    this.active = { row, column: row === NAME_ROW ? Math.max(0, column) : column };
    this.cellAt(this.active.row, this.active.column)?.setAttribute('tabindex', '0');
    this.showSelection();
    this.updateButtons();
    this.focusActive();
  }

  async exportCsv() {
    if (this.editing) this.finishEdit(true);
    const block = this.liveBlock();
    if (!block) return;
    const { columns, rows } =
      this.view === 'now' ? this.liveData() : { columns: startColumns(block), rows: null };
    if (!columns?.length) return;
    const blob = new Blob([BOM, tableToCsv(columns, rows ?? startRows(block, columns))], {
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
    if (!block || startColumns(block) === null) return;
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

  startImport(fileName, parsed, { group = null, onCancel = null } = {}) {
    this.setView('start');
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
    header.checked = guessHeader(parsed.lines, startColumns(block) ?? []);
    const shape = () => csvTable(parsed.lines, header.checked, defaultName);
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
        translate('table_editor_import_title').replace('%1', fileName)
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
        replaceStartData(target, table.columns, table.rows);
      });
      this.active = { row: 0, column: 0 };
      this.render();
      const messages = [
        (parsed.moreRows || table.moreRows) &&
          translate('table_editor_import_more_rows').replace('%1', String(CSV_LIMITS.rows)),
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
        table && inEventGroup(group, () => replaceStartData(target, table.columns, table.rows));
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
          translate('table_editor_imported')
            .replace('%1', String(result.rows.length))
            .replace('%2', String(result.columns.length))
        );
      } else if (restoreFocus) {
        this.buttons.importCsv.focus();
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
    if (Object.hasOwn(moves, event.key) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const [r, c] = moves[event.key];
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
    if (this.view === 'now') return;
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
    const row = Number(cell.dataset.row);
    const column = Number(cell.dataset.column);
    const again =
      !this.editing &&
      row === this.active.row &&
      column === this.active.column &&
      document.activeElement === cell;
    if (this.editing) this.finishEdit(true);
    this.setActive(row, column);
    if (this.view === 'now') return;
    this.pressed = this.opensOnClick(row, column) ? { row, column } : null;
    if (row === LETTER_ROW && column < 0) return;
    if (row === LETTER_ROW || column < 0) this.startDrag(event);
    else if (again && !this.opensOnClick(row, column)) this.startEdit();
  }

  opensOnClick(row, column) {
    if (column < 0) return false;
    return row === NAME_ROW || (row >= 0 && this.specs[column]?.type === 'category');
  }

  onGridPointerUp(event) {
    const pressed = this.pressed;
    this.pressed = null;
    if (!pressed || event.button !== 0 || this.drag) return;
    setTimeout(() => {
      if (this.editing || this.panel || this.container.hidden) return;
      if (pressed.row !== this.active.row || pressed.column !== this.active.column) return;
      this.startEdit();
    });
  }

  startEdit(initial) {
    if (this.view === 'now') return;
    const { row, column } = this.active;
    const cell = this.cellAt(row, column);
    if (!cell || !this.columns || column < 0) return;
    if (row < 0) {
      this.openColumnPanel(column, row === NAME_ROW ? initial : undefined);
      return;
    }
    const spec = this.specs[column];
    if (spec?.type === 'color' && initial === undefined && window.flockColorPicker) {
      this.openColourPicker(row, column);
      return;
    }
    if (spec?.type === 'emoji' && initial === undefined) {
      this.openEmojiPicker(row, column, cell);
      return;
    }
    const original = this.rows[row][column];
    const label = translate('table_editor_cell_label')
      .replace('%1', this.columns[column])
      .replace('%2', String(row));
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
    if (picker) {
      input.value = picker[1](original) ?? '';
    } else {
      input.value = initial ?? String(original);
    }
    const shown = picker ? input.value : String(original);
    cell.classList.add('table-editor-cell-editing');
    cell.append(...parts);
    this.editing = { row, column, input, shown, spec, stamp: this.dataStamp() };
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
    this.editing = { row, column, input: select, shown: current, spec, stamp: this.dataStamp() };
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
    const currencySelect = control(
      'select',
      translate('table_editor_field_currency'),
      {},
      currencyOptions().map(([label, code]) => h('option', { value: code }, label))
    );
    currencySelect.value = spec.currency ?? translate('table_default_currency');
    if (!currencySelect.value) currencySelect.selectedIndex = 0;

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
        values,
        renames,
      });
      if (this.panel?.config === config) {
        this.panel.signature = JSON.stringify(startColumnSpecs(this.liveBlock())?.[column]);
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
        save();
      });
      input.addEventListener('change', save);
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        save();
        addValue(null, '', item).querySelector('input').focus();
      });
      if (after) after.after(item);
      else valueList.append(item);
      return item;
    };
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
    nameInput.addEventListener('change', save);

    const config = h(
      'div',
      { class: 'table-editor-header-editor' },
      typeSelect,
      currencySelect,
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
    this.panel = { column, nameInput, config, owns, signature: JSON.stringify(spec) };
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
    const stamp = this.dataStamp();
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
      if (!block || this.container.hidden) return;
      if (block.id !== blockId || this.dataStamp() !== stamp) return;
      setStartCell(block, row, column, colour);
      this.render();
      this.setActive(row, column);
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

  closeEmojiPicker(restoreFocus = true) {
    const popup = this.emojiPopup;
    if (!popup) return;
    this.emojiPopup = null;
    document.removeEventListener('pointerdown', popup.onOutside, true);
    popup.element.remove();
    if (restoreFocus && !this.container.hidden) this.focusActive();
  }

  openEmojiPicker(row, column, cell) {
    this.closeEmojiPicker(false);
    const blockId = this.liveBlock()?.id;
    const stamp = this.dataStamp();
    const picker = createEmojiPicker({
      value: String(this.rows[row][column]),
      onPick: (emoji) => {
        this.closeEmojiPicker(false);
        const block = this.liveBlock();
        if (!block || this.container.hidden) return;
        if (block.id !== blockId || this.dataStamp() !== stamp) return;
        setStartCell(block, row, column, emoji);
        this.render();
        this.setActive(row, column);
        this.focusActive();
      },
      onCancel: () => this.closeEmojiPicker(),
    });
    const element = h('div', { class: 'emoji-picker-popup' }, picker.element);
    const onOutside = (event) => {
      if (!element.contains(event.target)) this.closeEmojiPicker(false);
    };
    this.emojiPopup = { element, onOutside };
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
    const { row, column, input, shown, spec } = editing;
    if (input.tagName === 'SELECT' && input.selectedIndex === -1) commit = false;
    if (commit && input.value === ADD_VALUE) {
      this.editing = null;
      input.remove();
      this.startEdit('');
      return;
    }
    const text = input.value;
    const changed = commit && text !== shown;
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
      this.announce(translate('table_editor_row_added').replace('%1', String(row + 1)));
      return { row: row + 1, column: 0 };
    }
    return { row, column };
  }

  addRow() {
    const index = Math.max(0, this.active.row + 1);
    insertStartRow(this.liveBlock(), index);
    this.render();
    this.setActive(index, this.active.column);
    this.announce(translate('table_editor_row_added').replace('%1', String(index)));
  }

  deleteSelection() {
    const { row, column } = this.active;
    if (row === LETTER_ROW && column < 0) this.clearAll();
    else if (column < 0) this.deleteRow();
    else if (row === LETTER_ROW) this.deleteColumn();
    else if (row >= 0) this.clearCell();
  }

  clearAll() {
    if (!clearStartCells(this.liveBlock())) return;
    this.render();
    this.setActive(LETTER_ROW, -1);
    this.announce(translate('table_editor_all_cleared'));
  }

  clearCell() {
    const { row, column } = this.active;
    setStartCell(this.liveBlock(), row, column, '');
    this.render();
    this.setActive(row, column);
    this.announce(translate('table_editor_cell_cleared'));
  }

  deleteRow() {
    const { row, column } = this.active;
    if (row < 0) return;
    deleteStartRow(this.liveBlock(), row);
    this.render();
    this.setActive(Math.min(row, this.rows.length - 1), column);
    this.announce(translate('table_editor_row_deleted').replace('%1', String(row)));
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
    const { row, column } = this.active;
    const name = deleteStartColumn(this.liveBlock(), column);
    if (name === null) return;
    this.render();
    this.setActive(row, Math.max(0, column - 1));
    this.announce(translate('table_editor_column_deleted').replace('%1', name));
  }

  moveRow(from, to) {
    if (!moveStartRow(this.liveBlock(), from, to)) return;
    this.render();
    this.setActive(to, -1);
    this.announce(translate('table_editor_row_moved').replace('%1', String(to)));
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
    const handle = this.cellAt(this.active.row, this.active.column);
    const axis = this.active.column < 0 ? 'row' : 'column';
    const from = axis === 'row' ? this.active.row : this.active.column;
    const { pointerId, clientX: startX, clientY: startY } = event;
    let dragging = false;
    let position = 0;
    let gap = null;
    let frame = 0;
    const items = () =>
      axis === 'row'
        ? [...this.grid.querySelectorAll('tbody tr')]
        : [...this.grid.querySelectorAll(`[data-row="${LETTER_ROW}"]:not([data-column="-1"])`)];
    const clearMarks = () => {
      for (const marked of this.grid.querySelectorAll('[data-drop]')) {
        marked.removeAttribute('data-drop');
      }
    };
    const mark = (index, side) => {
      const targets =
        axis === 'row' ? [items()[index]] : this.grid.querySelectorAll(`[data-column="${index}"]`);
      for (const target of targets) target?.setAttribute('data-drop', `${axis}-${side}`);
    };
    const update = () => {
      const list = items();
      let next = list.length;
      for (const [index, item] of list.entries()) {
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
      if (gap < list.length) mark(gap, 'before');
      else mark(list.length - 1, 'after');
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

export function openTableImport(block, fileName, parsed, options) {
  openTableEditor(block);
  editor.startImport(fileName, parsed, options);
}
