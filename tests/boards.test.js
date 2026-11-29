import { expect } from 'chai';
import * as Blockly from 'blockly';
import { compileFlockProject } from './utils/flockCompilerTestUtils.js';
import { defineTableBlocks } from '../blocks/tables.js';
import { BOARD_DEPTH, MAX_BOARD_ROWS } from '../api/boards.js';
import { boardLayout, fitColumns } from '../ui/boardRender.js';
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
    });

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
    });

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
      const tally = fitColumns(ctx, layout, ['A', 'B'], [['1', '20']], [[null, 20]]);
      expect(tally.widths[1]).to.be.above(plain.widths[1]);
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
      flock.setTableValue('Scores', 1, 'Points', 9);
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
      expect(code).to.match(/createBoard\("board__[^"]+", \{ table: "Inventory"/);
      expect(code).to.include(
        `createTable("Inventory", ['Icon', 'Item', 'Count'], [["🌲","Logs",0]`
      );
      expect(code).to.match(/onIntersect\(player, log,/);
      expect(code).to.match(/onTrigger\(hut_site, \{\s+trigger: "OnPickTrigger"/);
      expect(() => flock.prepareUserCode(code)).not.to.throw();
      expect(EXAMPLES.map((ex) => ex.i18nKey)).to.include('hut_builder');
    });

    it('runs the tally counting example with a tally board', async function () {
      const res = await fetch('/examples/tally_counting.flock');
      const code = compileFlockProject(await res.json());
      expect(code).to.match(/createBoard\("board__[^"]+", \{ table: "My count"/);
      expect(code).to.include('"format":"tally"');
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
          /scoreboard = createBoard\("scoreboard__[^"]+", \{ table: "Scores", color: "#1f2937", width: 5, height: 2, rows: 6, position: \[1, 2, 3\]/
        );
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });
    });
  });
}
