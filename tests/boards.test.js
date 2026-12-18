import { expect } from 'chai';
import * as Blockly from 'blockly';
import { compileFlockProject } from './utils/flockCompilerTestUtils.js';
import { defineTableBlocks } from '../blocks/tables.js';
import { BOARD_DEPTH, MAX_BOARD_ROWS, SCREEN_BOARD_FONT, screenBoardRect } from '../api/boards.js';
import { boardHeightForFont, boardLayout, cellMark, fitColumns } from '../ui/boardRender.js';
import { MAX_TALLY, tallyCount, tallyStrokes } from '../ui/tallyMarks.js';
import { EXAMPLES } from '../main/examples.js';

const number = (NUM) => ({ shadow: { type: 'math_number', fields: { NUM } } });

const project = (...stack) => ({
  blocks: {
    languageVersion: 0,
    blocks: [
      {
        type: 'start',
        inputs: {
          DO: { block: stack.reduceRight((next, b) => ({ ...b, next: { block: next } })) },
        },
      },
    ],
  },
});

export function runBoardsTests(flock) {
  describe('Boards @boards', function () {
    this.timeout(20000);
    let made;
    let reported;
    let originalReport;

    const twin = (mesh) => document.querySelector(`[data-flock-twin="board:${mesh.uniqueId}"]`);
    const twinRows = (mesh) =>
      [...twin(mesh).querySelectorAll('tbody tr')].map((row) =>
        [...row.querySelectorAll('td')].map((cell) => cell.textContent)
      );
    const settle = () => new Promise((resolve) => setTimeout(resolve, 250));
    const board = (options) => {
      const name = flock.createBoard(`board${made.length}`, { table: 'Scores', ...options });
      const mesh = flock.scene.getMeshByName(name);
      made.push(mesh);
      return mesh;
    };

    beforeEach(function () {
      made = [];
      flock.tables = new Map();
      reported = [];
      originalReport = flock.reportBlockError;
      flock.reportBlockError = (problem) => reported.push(problem);
      flock.createTable('Scores', ['Name', 'Points', 'Colour'], [], {
        Colour: { type: 'color' },
      });
      flock.addTableRow('Scores', ['Ada', 12, '#ff0000']);
      flock.addTableRow('Scores', ['Ben', 7, '#00ff00']);
      flock.addTableRow('Scores', ['Cy', 3, '#0000ff']);
    });

    afterEach(function () {
      flock.reportBlockError = originalReport;
      for (const mesh of made) if (!mesh.isDisposed()) flock.disposeMesh(mesh);
      for (const name of screens) flock.scene.UITexture?.getControlByName(name)?.dispose();
      screens = [];
    });

    let screens = [];
    const screenBoard = (options) => {
      const name = flock.createBoard(`screen${screens.length}`, {
        table: 'Scores',
        placement: 'screen',
        ...options,
      });
      screens.push(name);
      return flock.scene.UITexture.getControlByName(name);
    };
    const screenTwin = (control) =>
      document.querySelector(`[data-flock-twin="board:${control.name}"]`);

    it('fits the caption, column names, rows and a footer line in the height', function () {
      const layout = boardLayout({ width: 1024, height: 768, maxRows: 10 });
      expect(layout.padding * 2 + layout.lineHeight * 13).to.be.closeTo(768, 0.001);
      expect(layout.fontSize).to.be.below(layout.lineHeight);
    });

    it('makes text smaller before cutting it short', function () {
      const ctx = document.createElement('canvas').getContext('2d');
      const layout = boardLayout({ width: 400, height: 300, maxRows: 5 });
      const fitted = fitColumns(ctx, layout, ['Name', 'Note'], [['Ada', 'x'.repeat(30)]]);
      expect(fitted.fontSize).to.be.below(layout.fontSize);
      expect(fitted.fontSize).to.be.at.least(Math.floor(layout.fontSize * 0.6));
      const total = fitted.widths.reduce((sum, w) => sum + w, 0);
      expect(total).to.be.closeTo(layout.innerWidth, 0.001);
      const roomy = fitColumns(ctx, layout, ['A'], [['b']]);
      expect(roomy.fontSize).to.equal(layout.fontSize);
      const even = fitColumns(ctx, layout, ['Tree', 'Height', 'C'], [['Redwood', '90 m', '']]);
      expect(even.widths[0]).to.be.closeTo(even.widths[1], 0.001);
      expect(even.widths[1]).to.be.closeTo(even.widths[2], 0.001);
      const long = fitColumns(ctx, layout, ['A', 'B', 'C'], [['x'.repeat(25), '1', '2']]);
      expect(long.widths[0]).to.be.above(long.widths[1]);
      expect(long.widths[1]).to.be.closeTo(long.widths[2], 0.001);    });

    it('draws tallies in gates of five and leaves other numbers as digits', function () {
      expect(tallyStrokes(0).lines).to.have.length(0);
      expect(tallyStrokes(4).lines).to.have.length(4);
      expect(tallyStrokes(5).lines).to.have.length(5);
      expect(tallyStrokes(7).lines).to.have.length(7);
      expect(tallyStrokes(10).width).to.be.above(tallyStrokes(5).width);
      expect(
        [' ', true, 2.5, -1, 1e20, MAX_TALLY + 1, '3', MAX_TALLY].map(tallyCount)
      ).to.deep.equal([null, null, null, null, null, null, 3, MAX_TALLY]);
      const ctx = document.createElement('canvas').getContext('2d');
      const layout = boardLayout({ width: 400, height: 300, maxRows: 5 });
      const plain = fitColumns(ctx, layout, ['A', 'B'], [['1', '1']]);
      const marks = [[null, cellMark({ type: 'number', format: 'tally' }, MAX_TALLY)]];
      const tally = fitColumns(ctx, layout, ['A', 'B'], [['1', String(MAX_TALLY)]], marks);
      expect(tally.widths[1]).to.be.above(plain.widths[1]);
      const checkbox = { type: 'checkbox' };
      expect(cellMark(checkbox, true)).to.include({ width: 1, align: 'center' });
      expect(cellMark(checkbox, false)).to.include({ width: 1, align: 'center' });
      expect(cellMark(checkbox, 'maybe')).to.equal(null);
      expect(cellMark({ type: 'color' }, '#ff0000')).to.include({ swatch: true });
      expect(cellMark({ type: 'color' }, '')).to.equal(null);
    });

    it('sizes a fixed board so its text matches the on-screen controls', function () {
      for (const rows of [1, 5, 10, 30]) {
        for (const font of [16, 20, 31]) {
          const height = boardHeightForFont(font, rows);
          expect(boardLayout({ width: height, height, maxRows: rows }).fontSize).to.equal(font);
        }
      }
      const space = { width: 4000, height: 4000 };
      const pixels = screenBoardRect({ width: 4, height: 3, rows: 10 }, 1, space);
      expect(pixels.width / pixels.height).to.be.closeTo(4 / 3, 0.01);
      expect(boardLayout({ ...pixels, maxRows: 10 }).fontSize).to.equal(SCREEN_BOARD_FONT);
      const fewer = screenBoardRect({ width: 4, height: 3, rows: 3 }, 1, space);
      expect(boardLayout({ ...fewer, maxRows: 3 }).fontSize).to.equal(SCREEN_BOARD_FONT);
      expect(fewer.height).to.be.below(pixels.height);
      const doubled = screenBoardRect({ width: 4, height: 3, rows: 10 }, 2, space);
      expect(boardLayout({ ...doubled, maxRows: 10 }).fontSize).to.equal(SCREEN_BOARD_FONT * 2);
    });

    it('uses a set text size and shows only the rows that fit', function () {
      const auto = boardLayout({ width: 1024, height: 768, maxRows: 10 });
      expect(auto.rows).to.equal(10);
      const small = boardLayout({ width: 1024, height: 768, maxRows: 10, fontSize: 12 });
      expect(small).to.include({ fontSize: 12, rows: 10 });
      const big = { width: 1024, height: 768, maxRows: 10, fontSize: 60 };
      const hiding = boardLayout({ ...big, dataRows: 20 });
      expect(hiding.fontSize).to.equal(60);
      expect(hiding.rows).to.be.above(0).and.below(10);
      expect(hiding.padding * 2 + hiding.lineHeight * (hiding.rows + 3)).to.be.at.most(768);
      expect(boardLayout({ ...big, dataRows: hiding.rows + 1 }).rows).to.equal(hiding.rows + 1);
      const full = boardLayout({
        width: 1024,
        height: 768,
        maxRows: 30,
        fontSize: 24,
        dataRows: 40,
      });
      expect(full.padding * 2 + full.lineHeight * (full.rows + 3)).to.be.closeTo(768, 1);
      expect(boardLayout({ width: 100, height: 100, maxRows: 10, fontSize: 200 }).rows).to.equal(0);
      const space = { width: 4000, height: 4000 };
      const sized = screenBoardRect({ width: 4, height: 3, rows: 10, size: 30 }, 1, space);
      expect(boardLayout({ ...sized, maxRows: 10 }).fontSize).to.equal(30);
    });

    it('shows fewer rows on a world board with big text', function () {
      expect(twinRows(board({ rows: 3, size: 4 }))).to.have.length(3);
      const big = board({ rows: 3, size: 14 });
      expect(twinRows(big)).to.have.length(1);
      expect(twin(big).querySelector('tfoot').textContent).to.equal('and 2 more rows');
      flock.setBoardShape(big, { size: 0 });
      expect(twinRows(big)).to.have.length(3);
    });

    it('fills a world board with set text size with every row that fits', function () {
      expect(twinRows(board({ rows: 1, size: 4 }))).to.have.length(3);
      expect(twinRows(board({ rows: 1 }))).to.have.length(1);
    });

    it('shrinks a fixed board to the room left beside its offset', function () {
      const board = { width: 4, height: 3, rows: 10 };
      const space = { width: 300, height: 1000 };
      for (const [hAlign, x] of [
        ['RIGHT', 20],
        ['RIGHT', 80],
        ['LEFT', 80],
        ['LEFT', -80],
        ['CENTER', 60],
      ]) {
        const rect = screenBoardRect(board, 1, space, { x, y: 20, hAlign, vAlign: 'TOP' });
        expect(rect.left, `${hAlign} ${x}`).to.be.at.least(0);
        expect(rect.left + rect.width, `${hAlign} ${x}`).to.be.at.most(space.width);
        expect(rect.width / rect.height).to.be.closeTo(4 / 3, 0.01);
      }
      const right = screenBoardRect(board, 1, space, { x: 80, y: 20, hAlign: 'RIGHT' });
      expect(right.left + right.width).to.equal(space.width - 80);
      const roomy = { width: 4000, height: 4000 };
      expect(screenBoardRect(board, 1, roomy, { x: 80, y: 20, hAlign: 'RIGHT' })).to.include({
        width: screenBoardRect(board, 1, roomy).width,
        left: 4000 - 80 - screenBoardRect(board, 1, roomy).width,
        top: 20,
      });
    });

    it('keeps a wide fixed board inside the screen when drawn', async function () {
      const control = screenBoard({ width: 60, height: 3, x: 80, y: 20 });
      await new Promise((resolve) => flock.scene.onAfterRenderObservable.addOnce(resolve));
      await new Promise((resolve) => flock.scene.onAfterRenderObservable.addOnce(resolve));
      const space = flock.scene.UITexture.getSize();
      const measure = control._currentMeasure;
      const expected = screenBoardRect(
        { width: 60, height: 3, rows: 10 },
        flock.displayScale,
        space,
        control.metadata.layout
      );
      expect(measure.width).to.be.below(space.width);
      expect(measure.left).to.be.at.least(0);
      expect(measure.left + measure.width).to.be.closeTo(space.width - 80, 1);
      expect(measure.left).to.be.closeTo(expected.left, 1);
      expect(measure.top).to.be.closeTo(expected.top, 1);
    });

    it('uses the default background for text that is not a colour', function () {
      expect(screenBoard({ color: 'not a colour' }).board.background).to.equal('#1f2937');
    });

    it('puts a fixed board in the screen UI, top right by default', function () {
      const control = screenBoard();
      expect(control.metadata.uiKind).to.equal('board');
      expect(control.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_RIGHT);
      expect(control.verticalAlignment).to.equal(flock.GUI.Control.VERTICAL_ALIGNMENT_TOP);
      const pixels = screenBoardRect(
        { width: 4, height: 3, rows: 10 },
        flock.displayScale,
        flock.scene.UITexture.getSize(),
        control.metadata.layout
      );
      expect(control.widthInPixels).to.equal(pixels.width);
      expect(control.heightInPixels).to.equal(pixels.height);
      expect(control.boardCanvas.width).to.equal(pixels.width);
      expect(flock.scene.getMeshByName(control.name)).to.equal(null);
      expect(reported).to.deep.equal([]);
    });

    it('gives a fixed board the same screen reader table and live updates', async function () {
      const control = screenBoard({ rows: 2 });
      const rowsOf = () =>
        [...screenTwin(control).querySelectorAll('tbody tr')].map((row) =>
          [...row.querySelectorAll('td')].map((cell) => cell.textContent)
        );
      expect(rowsOf()).to.deep.equal([
        ['Ada', '12', '#ff0000'],
        ['Ben', '7', '#00ff00'],
      ]);
      flock.setTableValue('Scores', 1, 'Points', 20);
      await settle();
      expect(rowsOf()[0]).to.deep.equal(['Ada', '20', '#ff0000']);
    });

    it('hides, shows and removes a fixed board by name', function () {
      const control = screenBoard();
      const id = `board:${control.name}`;
      flock.hide(control.name);
      expect(screenTwin(control).hidden).to.equal(true);
      flock.show(control.name);
      expect(screenTwin(control).hidden).to.equal(false);
      flock.dispose(control.name);
      expect(document.querySelector(`[data-flock-twin="${id}"]`)).to.equal(null);
    });

    it('moves and restyles a fixed board like other screen controls', function () {
      const control = screenBoard();
      flock._restyleUIControl(control, { x: 0, y: 40, hAlign: 'LEFT', rows: 4 });
      expect(control.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_LEFT);
      expect(control.top).to.equal('40px');
      expect(control.board.rows).to.equal(4);
      expect(control.metadata.layout.table).to.equal('Scores');
    });

    it('makes a thin board with an unpickable face that shows the table', function () {
      const mesh = board({ width: 4, height: 3 });
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo();
      const size = mesh.getBoundingInfo().boundingBox.extendSize.scale(2);
      expect(size.x).to.be.closeTo(4, 0.001);
      expect(size.y).to.be.closeTo(3, 0.001);
      expect(size.z).to.be.closeTo(BOARD_DEPTH, 0.001);
      const [face] = mesh.getChildMeshes();
      expect(face.isPickable).to.equal(false);
      expect(face.position.z).to.be.below(-BOARD_DEPTH / 2);
      expect(face.material.emissiveTexture).to.exist;
      expect(mesh.metadata.board).to.deep.equal({ table: 'Scores' });
      expect(reported).to.deep.equal([]);
    });

    it('gives screen readers a table with the rows the board shows', function () {
      const mesh = board({ rows: 2 });
      const table = twin(mesh);
      expect(table.querySelector('caption').textContent).to.equal('Scores');
      expect([...table.querySelectorAll('th')].map((th) => th.textContent)).to.deep.equal([
        'Name',
        'Points',
        'Colour',
      ]);
      expect(twinRows(mesh)).to.deep.equal([
        ['Ada', '12', '#ff0000'],
        ['Ben', '7', '#00ff00'],
      ]);
      expect(table.querySelector('tfoot').textContent).to.equal('and 1 more row');
    });

    it('follows changes to the table', async function () {
      const mesh = board();
      flock.setTableValue('Scores', 2, 'Points', 9);
      flock.addTableRow('Scores', ['Dee', 1, '']);
      await settle();
      expect(twinRows(mesh).map((row) => row.slice(0, 2))).to.deep.equal([
        ['Ada', '12'],
        ['Ben', '9'],
        ['Cy', '3'],
        ['Dee', '1'],
      ]);
    });

    it('waits for a table that is made later', async function () {
      const mesh = board({ table: 'Later' });
      expect(twin(mesh).querySelector('tfoot').textContent).to.equal('No data yet');
      flock.createTable('Later', ['A'], [['x']]);
      await settle();
      expect(twinRows(mesh)).to.deep.equal([['x']]);
    });

    it('reshapes a board live without stretching its text', function () {
      const mesh = board({ width: 4, height: 3, rows: 3 });
      const [face] = mesh.getChildMeshes();
      const before = { ...face.material.emissiveTexture.getSize() };
      flock.setBoardShape(mesh, { width: 8, height: 3, rows: 1, color: '#7b1fa2' });
      expect(face.scaling.x).to.be.closeTo(2, 0.001);
      expect(face.scaling.y).to.be.closeTo(1, 0.001);
      const after = face.material.emissiveTexture.getSize();
      expect(after.width).to.be.above(before.width);
      expect(twinRows(mesh)).to.have.length(1);
      flock.changeColor(mesh.name, { color: '#00ff00' });
      expect(face.material.emissiveTexture).to.exist;
    });

    it('keeps the row count between 1 and the most a board shows', function () {
      flock.deleteAllTableRows('Scores');
      for (let i = 0; i < MAX_BOARD_ROWS + 5; i++) flock.addTableRow('Scores', [`P${i}`, i, '']);
      expect(twinRows(board({ rows: 100 }))).to.have.length(MAX_BOARD_ROWS);
      expect(twinRows(board({ rows: 0 }))).to.have.length(1);
    });

    it('leaves the tab order when hidden and goes away when disposed', function () {
      const mesh = board();
      const id = `board:${mesh.uniqueId}`;
      mesh.setEnabled(false);
      expect(twin(mesh).hidden).to.equal(true);
      mesh.setEnabled(true);
      expect(twin(mesh).hidden).to.equal(false);
      flock.disposeMesh(mesh);
      expect(document.querySelector(`[data-flock-twin="${id}"]`)).to.equal(null);
    });

    it('runs the hut builder example with a board on its table', async function () {
      const res = await fetch('/examples/hut_builder.flock');
      const code = compileFlockProject(await res.json());
      expect(code).to.match(/createBoard\("board__[^"]+", \{ table: Inventory/);
      expect(code).to.match(/Inventory = useTable\("Inventory", "Inventory__[^"]{20}"\);/);
      expect(code).to.match(/onIntersect\(player, log,/);
      expect(code).to.match(/onTrigger\(hut_site, \{\s+trigger: "OnPickTrigger"/);
      expect(() => flock.prepareUserCode(code)).not.to.throw();
      expect(EXAMPLES.map((ex) => ex.i18nKey)).to.include('hut_builder');
    });

    it('runs the tally counting example with a tally board', async function () {
      const res = await fetch('/examples/tally_counting.flock');
      const json = await res.json();
      const code = compileFlockProject(json);
      expect(code).to.match(/createBoard\("board__[^"]+", \{ table: \w+/);
      expect(code).to.match(/useTable\("My count", "My count__[^"]{20}"\);/);
      expect(JSON.stringify(json)).to.include('"format":"tally"');
      expect(() => flock.prepareUserCode(code)).not.to.throw();
      expect(EXAMPLES.map((ex) => ex.i18nKey)).to.include('tally_counting');
    });

    describe('block', function () {
      before(function () {
        if (!Blockly.Blocks.create_board) defineTableBlocks();
      });

      it('generates a board for the table named in the block', function () {
        const code = compileFlockProject(
          project({
            type: 'create_board',
            fields: { ID_VAR: { name: 'scoreboard' }, TABLE: { name: 'Scores' } },
            inputs: {
              COLOR: { shadow: { type: 'colour', fields: { COLOR: '#1f2937' } } },
              WIDTH: number(5),
              HEIGHT: number(2),
              ROWS: number(6),
              X: number(1),
              Y: number(2),
              Z: number(3),
            },
          })
        );
        expect(code).to.match(
          /scoreboard = createBoard\("scoreboard__[^"]+", \{ table: Scores, color: "#1f2937", width: 5, height: 2, rows: 6, size: 0, position: \[1, 2, 3\]/
        );
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('generates a fixed board when the block is set to the screen', function () {
        const code = compileFlockProject(
          project({
            type: 'create_board',
            fields: {
              ID_VAR: { name: 'scoreboard' },
              TABLE: { name: 'Scores' },
              PLACEMENT: 'SCREEN',
              H_ALIGN: 'LEFT',
              V_ALIGN: 'BOTTOM',
            },
            inputs: {
              WIDTH: number(5),
              ROWS: number(6),
              SIZE: number(8),
              X: number(1),
              SCREEN_X: number(30),
              SCREEN_Y: number(-10),
            },
          })
        );
        expect(code).to.match(
          /scoreboard = createBoard\("scoreboard__[^"]+", \{ table: Scores, color: "#1f2937", width: 5, height: 3, rows: 6, size: 8, placement: "screen", x: 30, y: -10, hAlign: "LEFT", vAlign: "BOTTOM", blockKey: "[^"]+" \}\);/
        );
        expect(code).not.to.include('position');
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('shows screen inputs instead of world ones when fixed', function () {
        const workspace = new Blockly.Workspace();
        try {
          const block = workspace.newBlock('create_board');
          const visible = (names) => names.map((name) => block.getInput(name).isVisible());
          const world = ['X', 'Y', 'Z'];
          const screen = ['SCREEN_X', 'SCREEN_Y', 'ALIGN'];
          expect(visible(world)).to.deep.equal([true, true, true]);
          expect(visible(screen)).to.deep.equal([false, false, false]);
          expect(block.getFieldValue('H_ALIGN')).to.equal('RIGHT');
          block.setOptionsOpen(true);
          block.setFieldValue('SCREEN', 'PLACEMENT');
          expect(visible(world)).to.deep.equal([false, false, false]);
          expect(visible(screen)).to.deep.equal([true, true, true]);
          expect(visible(['ROTATE_TOGGLE', 'DO_TOGGLE', 'PLACEMENT_ROW'])).to.deep.equal([
            false,
            false,
            true,
          ]);
          block.setFieldValue('WORLD', 'PLACEMENT');
          expect(visible(['ROTATE_TOGGLE', 'X', 'SCREEN_X'])).to.deep.equal([true, true, false]);
        } finally {
          workspace.dispose();
        }
      });
    });
  });
}
