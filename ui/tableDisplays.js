import * as Blockly from 'blockly';
import { tableFlyoutBlocks } from '../toolbox.js';
import { tableColumnInfo } from '../blocks/tables.js';

const STEP_X = 6;
const STEPPED_TYPES = new Set(['create_pie_chart', 'create_pictogram']);

export const TABLE_DISPLAYS = [
  {
    type: 'create_board',
    label: 'table_display_board',
    icon: [
      ['rect', { x: 3, y: 4, width: 18, height: 15, rx: 2 }],
      ['path', { d: 'M7 9h10M7 14h6' }],
    ],
  },
  {
    type: 'create_pie_chart',
    label: 'table_display_pie_chart',
    icon: [
      ['circle', { cx: 12, cy: 12, r: 9 }],
      ['path', { d: 'M12 3v9l6.4 6.4' }],
    ],
  },
  {
    type: 'create_pictogram',
    label: 'table_display_pictogram',
    icon: [
      ['circle', { cx: 6, cy: 8, r: 2.2 }],
      ['circle', { cx: 12, cy: 8, r: 2.2 }],
      ['circle', { cx: 18, cy: 8, r: 2.2 }],
      ['circle', { cx: 6, cy: 16, r: 2.2 }],
      ['circle', { cx: 12, cy: 16, r: 2.2 }],
    ],
  },
  {
    type: 'create_table_copies',
    label: 'table_display_collection',
    icon: [
      ['rect', { x: 3.5, y: 13, width: 7, height: 7, rx: 1 }],
      ['rect', { x: 13.5, y: 13, width: 7, height: 7, rx: 1 }],
      ['rect', { x: 8.5, y: 4, width: 7, height: 7, rx: 1 }],
    ],
  },
];

const tableOf = (block) => block?.getField('TABLE')?.getText()?.toLowerCase();

const isDisplay = (block) => TABLE_DISPLAYS.some((display) => display.type === block?.type);

function insertionPoint(tableBlock, table) {
  let last = tableBlock;
  for (let next = last.getNextBlock(); isDisplay(next) && tableOf(next) === table; ) {
    last = next;
    next = next.getNextBlock();
  }
  return last;
}

function displayState(workspace, table, type) {
  const { columns, specs } = tableColumnInfo(workspace, table);
  const item = tableFlyoutBlocks(
    table,
    table,
    columns[0],
    columns.map((name) => specs.get(name))
  ).find((each) => each.type === type);
  if (!item) return null;
  const { kind, keyword, ...state } = item;
  if (STEPPED_TYPES.has(type) && state.inputs?.X) {
    const placed = workspace.getAllBlocks(false).filter((block) => STEPPED_TYPES.has(block.type));
    state.inputs = {
      ...state.inputs,
      X: { shadow: { type: 'math_number', fields: { NUM: placed.length * STEP_X } } },
    };
  }
  return state;
}

export function addTableDisplay(tableBlock, type) {
  const workspace = tableBlock?.workspace;
  const table = tableBlock?.getField('VAR')?.getText();
  if (!workspace || !table || tableBlock.isDeadOrDying()) return null;
  const state = displayState(workspace, table, type);
  if (!state) return null;
  const ownsGroup = !Blockly.Events.getGroup();
  if (ownsGroup) Blockly.Events.setGroup(true);
  try {
    const block = Blockly.serialization.blocks.append(state, workspace, { recordUndo: true });
    insertionPoint(tableBlock, table.toLowerCase()).nextConnection.connect(block.previousConnection);
    return block;
  } finally {
    if (ownsGroup) Blockly.Events.setGroup(false);
  }
}
