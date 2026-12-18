import { expect } from 'chai';
import * as Blockly from 'blockly';
import { compileFlockProject } from './utils/flockCompilerTestUtils.js';
import { defineTableBlocks } from '../blocks/tables.js';
import { PIE_COUNT_ROWS, PIE_DEFAULT_COLOURS, PIE_PALETTE } from '../api/piegeometry.js';
import { PICTOGRAM_NONE } from '../api/pictogramgeometry.js';
import { clusterParts, createLabel, disposeLabel } from '../api/dataLabels.js';
import {
  blockTable,
  columnTypeFor,
  insertStartColumn,
  renameStartColumn,
  setStartCell,
  setStartColumnType,
  startColumns,
  startData,
  startRows,
} from '../blocks/tableData.js';
import { installTableLiveSync } from '../ui/tableLiveSync.js';
import { liveTable, resetTables, tableKey } from '../api/tables.js';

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

export function runChartsTests(flock) {
  describe('Pie charts @charts', function () {
    this.timeout(20000);
    let made;

    const settle = () => new Promise((resolve) => setTimeout(resolve, 250));
    const labels = (mesh) => mesh.getChildMeshes(false).filter((child) => child.metadata?.pieLabel);
    const twin = (mesh) => document.querySelector(`[data-flock-twin="pie:${mesh.uniqueId}"]`);
    const firstColour = (mesh) => {
      const data = mesh.getVerticesData(flock.BABYLON.VertexBuffer.ColorKind);
      return [data[0], data[1], data[2]].map((v) => Math.round(v * 255));
    };
    const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const pie = (options) => {
      const name = flock.createPieChart(`pie${made.length}`, {
        table: 'Votes',
        labels: 'Pet',
        sizes: 'Count',
        ...options,
      });
      const mesh = flock.scene.getMeshByName(name);
      made.push(mesh);
      return mesh;
    };

    beforeEach(function () {
      made = [];
      flock.tables = new Map();
      flock.createTable('Votes', ['Pet', 'Count', 'Colour'], [], { Colour: { type: 'color' } });
      flock.addTableRow('Votes', ['Cat', 3, '#ff0000']);
      flock.addTableRow('Votes', ['Dog', 1, '#0000ff']);
    });

    afterEach(function () {
      for (const mesh of made) if (!mesh.isDisposed()) flock.disposeMesh(mesh);
    });

    it('builds one mesh with a label for each slice', function () {
      const mesh = pie();
      expect(flock.isPieChart(mesh)).to.equal(true);
      expect(labels(mesh)).to.have.length(2);
      expect(firstColour(mesh)).to.deep.equal(rgb(PIE_PALETTE[0]));
    });

    it('stands on its base at the given position', function () {
      const mesh = pie({ radius: 1, position: [0, 0, 0] });
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo();
      const box = mesh.getBoundingInfo().boundingBox;
      expect(box.minimumWorld.y).to.be.closeTo(0, 1e-6);
      expect(box.maximumWorld.y).to.be.closeTo(2, 1e-6);
    });

    it('colours slices from a colour column', function () {
      const mesh = pie({ colours: 'Colour' });
      expect(firstColour(mesh)).to.deep.equal([255, 0, 0]);
    });

    it('keeps label textures small for long slice names but reads the full name out', function () {
      const name = 'W'.repeat(1000);
      flock.addTableRow('Votes', [name, 2, '#00ff00']);
      const mesh = pie();
      const widths = labels(mesh).map((plane) => plane.material.diffuseTexture.getSize().width);
      expect(Math.max(...widths)).to.be.below(1024);
      const cells = [...twin(mesh).querySelectorAll('tbody td')].map((td) => td.textContent);
      expect(cells).to.include(name);
    });

    it('splits text into the same characters as the browser when it cannot do it itself', function () {
      const samples = ['a👩‍🚀b', '👨‍👩‍👧‍👦', '🇬🇧🇫🇷', '👍🏽', '1️⃣', 'é', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '❤️x', '🧑🏽‍🚀'];
      const browser = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      for (const sample of samples) {
        const parts = (found) => Array.from(found, ({ segment }) => segment);
        expect(parts(clusterParts(sample)), sample).to.deep.equal(parts(browser.segment(sample)));
      }
      const long = `${'a'.repeat(29)}👩‍🚀 and more`;
      const kept = clusterParts(long).slice(0, 30);
      expect(kept.map(({ segment }) => segment).join('')).to.equal(`${'a'.repeat(29)}👩‍🚀`);
    });

    it('keeps a label texture within the size phones allow, whatever the text', function () {
      const label = createLabel('longLabel', { text: 'W'.repeat(5000) });
      try {
        expect(label.texture.getSize().width).to.be.at.most(2048);
        expect(label.layout.text.endsWith('…')).to.equal(true);
      } finally {
        disposeLabel(label);
      }
    });

    it('lists label, size and percent in the screen reader table', function () {
      const mesh = pie();
      const rows = [...twin(mesh).querySelectorAll('tbody tr')].map((row) =>
        [...row.querySelectorAll('td')].map((cell) => cell.textContent)
      );
      expect(rows).to.deep.equal([
        ['Cat', '3', '75%'],
        ['Dog', '1', '25%'],
      ]);
    });

    it('names checkbox slices ticked and not ticked', function () {
      flock.createTable(
        'Votes',
        ['Pet', 'Done'],
        [
          ['Cat', true],
          ['Dog', false],
          ['Owl', 'yes'],
        ],
        { Done: { type: 'checkbox' } }
      );
      const mesh = pie({ labels: 'Done', sizes: PIE_COUNT_ROWS });
      const rows = [...twin(mesh).querySelectorAll('tbody tr')].map((row) =>
        [...row.querySelectorAll('td')].map((cell) => cell.textContent)
      );
      expect(rows).to.deep.equal([
        ['ticked', '2', '67%'],
        ['not ticked', '1', '33%'],
      ]);
      expect(labels(mesh)).to.have.length(2);
    });

    it('follows the table when rows change', async function () {
      const mesh = pie({ sizes: PIE_COUNT_ROWS });
      flock.addTableRow('Votes', ['Fish', 2, '#00ff00']);
      await settle();
      expect(labels(mesh)).to.have.length(3);
    });

    it('keeps colours set by code when the table changes', async function () {
      const mesh = pie();
      flock.changeColorMesh(mesh, ['#00ff00', '#0000ff']);
      expect(firstColour(mesh)).to.deep.equal([0, 255, 0]);
      flock.addTableRow('Votes', ['Fish', 2, '#ffffff']);
      await settle();
      expect(labels(mesh)).to.have.length(3);
      expect(firstColour(mesh)).to.deep.equal([0, 255, 0]);
      expect(labels(mesh).every((label) => label.material?.diffuseTexture)).to.equal(true);
    });

    it('reads colour lists written as text', function () {
      const mesh = pie();
      flock.changeColorMesh(mesh, "['#00ff00', '#0000ff']");
      expect(firstColour(mesh)).to.deep.equal([0, 255, 0]);
    });

    it('clears an earlier tint when slice colours are set', function () {
      const mesh = pie();
      mesh.material.diffuseColor = flock.BABYLON.Color3.Red();
      flock.changeColorMesh(mesh, '#00ff00');
      expect(mesh.material.diffuseColor.asArray()).to.deep.equal([1, 1, 1]);
    });

    it('keeps following the live table after the shape is rebuilt', async function () {
      const mesh = pie();
      expect(labels(mesh)).to.have.length(2);
      flock.setPieChartShape(mesh, { radius: 3 });
      flock.addTableRow('Votes', ['Fish', 2, '#00ff00']);
      await settle();
      expect(labels(mesh)).to.have.length(3);
    });

    it('hides when switched to a missing table and shows when switched back', function () {
      const mesh = pie();
      flock.setPieChartShape(mesh, { table: 'Missing' });
      expect(flock._isShown(mesh)).to.equal(false);
      flock.setPieChartShape(mesh, { table: 'Votes' });
      expect(flock._isShown(mesh)).to.equal(true);
    });

    it('shows an empty disc with no labels when nothing can be drawn', function () {
      const mesh = pie({ labels: 'Missing' });
      expect(labels(mesh)).to.have.length(0);
      expect(mesh.getTotalVertices()).to.be.greaterThan(0);
    });

    it('draws labels pixel for pixel on screen and hides them when the chart is far away', async function () {
      const camera = flock.scene.activeCamera;
      if (!camera) this.skip();
      const nextFrames = () =>
        new Promise((resolve) => {
          let left = 10;
          const observer = flock.scene.onAfterRenderObservable.add(() => {
            if (--left > 0) return;
            flock.scene.onAfterRenderObservable.remove(observer);
            resolve();
          });
          setTimeout(resolve, 1000);
        });
      const mesh = pie();
      mesh.rotationQuaternion = flock.BABYLON.Quaternion.RotationAxis(
        flock.BABYLON.Axis.Y,
        Math.PI / 3
      );
      const { Matrix, Vector3 } = flock.BABYLON;
      const engine = flock.scene.getEngine();
      const forward = camera.getForwardRay().direction;
      const onScreen = (label) => {
        const viewport = camera.viewport.toGlobal(
          engine.getRenderWidth(),
          engine.getRenderHeight()
        );
        const transform = camera.getTransformationMatrix();
        const corners = label
          .getBoundingInfo()
          .boundingBox.vectorsWorld.map((v) =>
            Vector3.Project(v, Matrix.IdentityReadOnly, transform, viewport)
          );
        const span = (axis) =>
          Math.max(...corners.map((c) => c[axis])) - Math.min(...corners.map((c) => c[axis]));
        return { width: span('x'), height: span('y') };
      };
      const placeAt = async (distance) => {
        mesh.position.copyFrom(camera.globalPosition.add(forward.scale(distance)));
        mesh.computeWorldMatrix(true);
        await nextFrames();
      };
      for (const distance of [5, 15, 35]) {
        await placeAt(distance);
        for (const label of labels(mesh)) {
          label.computeWorldMatrix(true);
          const texture = label.material.diffuseTexture.getSize();
          const { width, height } = onScreen(label);
          expect(label.isVisible).to.equal(true);
          expect(width).to.be.closeTo(texture.width, 0.5);
          expect(height).to.be.closeTo(texture.height, 0.5);
        }
      }
      await placeAt(60);
      expect(labels(mesh).every((label) => !label.isVisible)).to.equal(true);
    });

    it('brings a slice’s label in front when the slice is clicked', async function () {
      const camera = flock.scene.activeCamera;
      if (!camera) this.skip();
      const { Matrix, PickingInfo, Vector3 } = flock.BABYLON;
      const engine = flock.scene.getEngine();
      const project = (point) =>
        Vector3.Project(
          point,
          Matrix.IdentityReadOnly,
          camera.getTransformationMatrix(),
          camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight())
        );
      const screenHeight = (label) => {
        const ys = label
          .getBoundingInfo()
          .boundingBox.vectorsWorld.map((corner) => project(corner).y);
        return Math.max(...ys) - Math.min(...ys);
      };
      const mesh = pie();
      const forward = camera.getForwardRay().direction;
      mesh.position.copyFrom(camera.globalPosition.add(forward.scale(8)));
      await settle();
      const dog = labels(mesh).find((label) => label.name.endsWith('_label1'));
      const cat = labels(mesh).find((label) => label.name.endsWith('_label0'));
      const distance = (label) =>
        Vector3.Distance(camera.globalPosition, label.getAbsolutePosition());
      const before = {
        dog: distance(dog),
        cat: distance(cat),
        spot: project(dog.getAbsolutePosition()),
      };
      const pick = new PickingInfo();
      pick.hit = true;
      pick.pickedMesh = mesh;
      pick.faceId = mesh.getIndices().length / 3 - 1;
      flock.scene.simulatePointerUp(pick);
      await settle();
      expect(distance(dog)).to.be.below(before.dog * 0.99);
      expect(distance(cat)).to.be.closeTo(before.cat, 1e-3);
      const spot = project(dog.getAbsolutePosition());
      expect(spot.x).to.be.closeTo(before.spot.x, 0.05);
      expect(spot.y).to.be.closeTo(before.spot.y, 0.05);
      dog.computeWorldMatrix(true);
      expect(screenHeight(dog)).to.be.closeTo(dog.material.diffuseTexture.getSize().height, 0.1);
    });

    it('keeps its labels when a value is set to what it already is', async function () {
      const mesh = pie();
      const before = labels(mesh);
      flock.setTableValue('Votes', 1, 'Count', 3);
      await settle();
      expect(labels(mesh)).to.deep.equal(before);
      expect(before.every((label) => !label.isDisposed())).to.equal(true);
    });

    it('sizes new labels correctly before the next frame', async function () {
      const camera = flock.scene.activeCamera;
      if (!camera) this.skip();
      const mesh = pie({ position: [6, 1, 4] });
      await settle();
      const view = new flock.BABYLON.Vector3();
      const onScreen = () =>
        labels(mesh).map((label) => {
          label.computeWorldMatrix(true);
          flock.BABYLON.Vector3.TransformCoordinatesToRef(
            label.getAbsolutePosition(),
            camera.getViewMatrix(),
            view
          );
          return label.scaling.y / view.z;
        });
      const settled = onScreen();
      flock.addTableRow('Votes', ['Fish', 2, '#00ff00']);
      flock.setPieChartShape(mesh, {});
      flock.setPieChartShape(mesh, { radius: 2.0001 });
      const fresh = onScreen();
      fresh.forEach((size) => expect(size / settled[0]).to.be.closeTo(1, 0.02));
    });

    describe('memory', function () {
      const counts = () => ({
        meshes: flock.scene.meshes.length,
        nodes: flock.scene.transformNodes.length,
        materials: flock.scene.materials.length,
        textures: flock.scene.textures.length,
        geometries: flock.scene.geometries.length,
      });

      it('frees label materials and textures when the data changes', async function () {
        const mesh = pie();
        const before = counts();
        for (let i = 0; i < 30; i++) {
          flock.setPieChartShape(mesh, { radius: 2 + (i % 3) });
        }
        expect(counts()).to.deep.equal(before);
      });

      for (const [how, dispose] of [
        ['disposeMesh', (mesh) => flock.disposeMesh(mesh)],
        ['mesh.dispose', (mesh) => mesh.dispose()],
      ]) {
        it(`frees everything after ${how}`, function () {
          const before = counts();
          const mesh = pie();
          flock.changeColorMesh(mesh, ['#00ff00', '#0000ff']);
          dispose(mesh);
          expect(counts()).to.deep.equal(before);
        });
      }
    });

    it('removes its labels and screen reader table when disposed', function () {
      const mesh = pie();
      const id = `pie:${mesh.uniqueId}`;
      const parts = labels(mesh);
      flock.disposeMesh(mesh);
      expect(parts.every((label) => label.isDisposed())).to.equal(true);
      expect(document.querySelector(`[data-flock-twin="${id}"]`)).to.equal(null);
    });

    describe('grid edits', function () {
      let grid;
      const rows = () => liveTable(grid).rows;
      const columns = ['Pet', 'Count', 'Colour'];

      const withGrid = async (test) => {
        if (!Blockly.Blocks.table_create) defineTableBlocks();
        flock.tables = new Map();
        const workspace = new Blockly.Workspace();
        const stop = installTableLiveSync(workspace);
        try {
          const creator = Blockly.serialization.blocks.append(
            {
              type: 'table_create',
              fields: { VAR: { name: 'Votes', type: 'Table' } },
              extraState: {
                columns,
                rows: [
                  ['Cat', 3, '#ff0000'],
                  ['Dog', 1, '#0000ff'],
                ],
              },
            },
            workspace
          );
          grid = tableKey('Votes', creator.id);
          await settle();
          workspace.clearUndo();
          await test(workspace, creator);
        } finally {
          stop();
          workspace.dispose();
        }
      };
      const twinCells = (mesh) =>
        [...twin(mesh).querySelectorAll('tbody td')].map((td) => td.textContent);

      it('updates a pie when a cell is edited in the grid', async function () {
        await withGrid(async (workspace, creator) => {
          const mesh = pie({ table: grid });
          setStartCell(creator, 1, 0, 'Fish');
          await settle();
          expect(rows()[1][0]).to.equal('Fish');
          expect(twinCells(mesh)).to.include('Fish');
        });
      });

      it('restores the live table and pie when a grid edit is undone and redone', async function () {
        await withGrid(async (workspace, creator) => {
          const mesh = pie({ table: grid });
          setStartCell(creator, 1, 0, 'Fish');
          await settle();
          workspace.undo(false);
          await settle();
          expect(startData(creator).rows[1][0]).to.equal('Dog');
          expect(rows()[1][0]).to.equal('Dog');
          expect(twinCells(mesh)).to.include('Dog');
          workspace.undo(true);
          await settle();
          expect(rows()[1][0]).to.equal('Fish');
          expect(twinCells(mesh)).to.include('Fish');
        });
      });

      it('applies the last of several queued edits to the same cell', async function () {
        await withGrid(async (workspace, creator) => {
          setStartCell(creator, 1, 0, 'Fo');
          setStartCell(creator, 1, 0, 'Fox');
          await settle();
          expect(rows()[1][0]).to.equal('Fox');
        });
      });

      it('stores rows added by code in the block without an undo step', async function () {
        await withGrid(async (workspace, creator) => {
          flock.addTableRow(grid, ['Fish', 2, '#00ff00']);
          await settle();
          expect(startData(creator).rows).to.deep.equal([
            ['Cat', 3, '#ff0000'],
            ['Dog', 1, '#0000ff'],
            ['Fish', 2, '#00ff00'],
          ]);
          expect(workspace.getUndoStack()).to.have.length(0);
          expect(startRows(creator)).to.have.length(3);
        });
      });

      it('stores values set and columns added by code', async function () {
        await withGrid(async (workspace, creator) => {
          flock.setTableValue(grid, 1, 'Count', 7);
          flock.addTableColumn(grid, 'Note', ['purrs', 'barks']);
          await settle();
          const data = startData(creator);
          expect(data.columns).to.deep.equal(['Pet', 'Count', 'Colour', 'Note']);
          expect(data.rows[0]).to.deep.equal(['Cat', 7, '#ff0000', 'purrs']);
        });
      });

      it('stores the type of a column added by code, so the next run keeps it', async function () {
        await withGrid(async (workspace, creator) => {
          const percent = { type: 'number', format: 'percent' };
          flock.addTableColumn(grid, 'Share', [75, 25], percent);
          await settle();
          expect(columnTypeFor(creator, 'Share')).to.deep.equal({ name: 'Share', ...percent });
          resetTables();
          await settle();
          const share = () => liveTable(grid).specs.at(-1);
          expect(share()).to.deep.equal({ name: 'Share', ...percent });
          expect(columnTypeFor(creator, 'Share')).to.deep.equal({ name: 'Share', ...percent });
          flock.addTableColumn(grid, 'Share', undefined, percent);
          expect(share()).to.deep.equal({ name: 'Share', ...percent });
        });
      });

      it('drops the stored type of a column deleted by code', async function () {
        await withGrid(async (workspace, creator) => {
          setStartColumnType(creator, 2, 'color');
          await settle();
          expect(Object.keys(startData(creator).types)).to.include('Colour');
          flock.deleteTableColumn(grid, 'Colour');
          await settle();
          expect(startColumns(creator)).to.not.include('Colour');
          expect(Object.keys(startData(creator).types)).to.not.include('Colour');
        });
      });

      it('keeps stored data when the tables are reset for a new run', async function () {
        await withGrid(async (workspace, creator) => {
          flock.addTableRow(grid, ['Fish', 2, '#00ff00']);
          await settle();
          resetTables();
          await settle();
          expect(rows()).to.have.length(3);
          expect(startData(creator).rows).to.have.length(3);
        });
      });

      it('makes the live table when a table block is added', async function () {
        flock.tables = new Map();
        await withGrid(async () => {
          expect(rows()).to.deep.equal([
            ['Cat', 3, '#ff0000'],
            ['Dog', 1, '#0000ff'],
          ]);
        });
      });

      it('removes the table and hides its views when the block is deleted, until undo', async function () {
        await withGrid(async (workspace, creator) => {
          const mesh = pie({ table: grid });
          const board = flock.scene.getMeshByName(
            flock.createBoard('votesBoard', { table: grid, position: [0, 0, 0] })
          );
          made.push(board);
          creator.dispose();
          await settle();
          expect(liveTable(grid)).to.equal(null);
          expect(flock._isShown(mesh)).to.equal(false);
          expect(flock._isShown(board)).to.equal(false);
          workspace.undo(false);
          await settle();
          expect(rows()).to.have.length(2);
          expect(flock._isShown(mesh)).to.equal(true);
          expect(flock._isShown(board)).to.equal(true);
        });
      });

      it('makes a missing table again on the next workspace change', async function () {
        await withGrid(async (workspace, creator) => {
          flock.tables = new Map();
          creator.moveBy(10, 0);
          await settle();
          expect(rows()).to.have.length(2);
        });
      });

      it('makes saved tables before any code runs', async function () {
        await withGrid(async () => {
          resetTables();
          expect(rows()).to.have.length(2);
        });
      });

      it('copies a table without saving the copy, and removes it with its block', async function () {
        await withGrid(async (workspace, creator) => {
          const copy = Blockly.serialization.blocks.append(
            {
              type: 'table_from',
              fields: { VAR: { name: 'Prepared', type: 'Table' }, SOURCE: { name: 'Votes' } },
            },
            workspace
          );
          await settle();
          const prepared = flock.copyTable('Prepared', grid, tableKey('Prepared', copy.id));
          flock.addTableRow(prepared, ['Fish', 2, '#00ff00']);
          await settle();
          expect(liveTable(prepared).rows).to.have.length(3);
          expect(rows()).to.have.length(2);
          expect(startData(creator).rows).to.have.length(2);
          copy.dispose();
          await settle();
          expect(liveTable(prepared)).to.equal(null);
          expect(rows()).to.have.length(2);
        });
      });

      it('removes the table when the block is disabled', async function () {
        await withGrid(async (workspace, creator) => {
          creator.setDisabledReason(true, 'test');
          await settle();
          expect(liveTable(grid)).to.equal(null);
          expect(startData(creator).rows).to.have.length(2);
        });
      });

      it('moves the table and its views when the variable is renamed', async function () {
        await withGrid(async (workspace, creator) => {
          const mesh = pie({ table: grid });
          workspace.renameVariableById(creator.getFieldValue('VAR'), 'Pets');
          await settle();
          const renamed = tableKey('Pets', creator.id);
          expect(liveTable(renamed).rows).to.have.length(2);
          expect(liveTable(renamed).name).to.equal('Pets');
          expect(flock._isShown(mesh)).to.equal(true);
          flock.addTableRow(renamed, ['Fish', 2, '#00ff00']);
          await settle();
          expect(labels(mesh)).to.have.length(3);
        });
      });

      it('changes the live table when a column is added or renamed in the grid', async function () {
        await withGrid(async (workspace, creator) => {
          insertStartColumn(creator, 3);
          renameStartColumn(creator, 0, 'Animal');
          await settle();
          const table = liveTable(grid);
          expect(table.columns).to.deep.equal(['Animal', 'Count', 'Colour', 'Column 4']);
          expect(table.rows[0]).to.deep.equal(['Cat', 3, '#ff0000', '']);
        });
      });

      it('keeps columns added by code in the block', async function () {
        await withGrid(async (workspace, creator) => {
          flock.addTableColumn(grid, 'Note', ['purrs', 'barks']);
          await settle();
          expect(startColumns(creator)).to.deep.equal(['Pet', 'Count', 'Colour', 'Note']);
          flock.tables = new Map();
          creator.moveBy(10, 0);
          await settle();
          expect(rows()[1]).to.deep.equal(['Dog', 1, '#0000ff', 'barks']);
        });
      });

      it('keeps the old key working after the variable is renamed', async function () {
        await withGrid(async (workspace, creator) => {
          const key = tableKey('Votes', creator.id);
          workspace.renameVariableById(creator.getFieldValue('VAR'), 'Pets');
          await settle();
          flock.addTableRow(key, ['Fish', 2, '#00ff00']);
          expect(liveTable(key)).to.equal(blockTable(creator));
          expect(liveTable(tableKey('Pets', creator.id)).rows).to.have.length(3);
        });
      });

      it('keeps a prepared copy when its variable is renamed', async function () {
        await withGrid(async (workspace) => {
          const copy = Blockly.serialization.blocks.append(
            {
              type: 'table_from',
              fields: { VAR: { name: 'Prepared', type: 'Table' }, SOURCE: { name: 'Votes' } },
            },
            workspace
          );
          await settle();
          const prepared = flock.copyTable('Prepared', grid, tableKey('Prepared', copy.id));
          flock.addTableRow(prepared, ['Fish', 2, '#00ff00']);
          workspace.renameVariableById(copy.getFieldValue('VAR'), 'Ready');
          await settle();
          const ready = liveTable(tableKey('Ready', copy.id));
          expect(ready.rows).to.have.length(3);
          expect(ready.name).to.equal('Ready');
          expect(liveTable(prepared)).to.equal(ready);
        });
      });

      it('shares one table between the block and the running project', async function () {
        await withGrid(async (workspace, creator) => {
          expect(liveTable(grid)).to.equal(blockTable(creator));
        });
      });

      it('drops the grid undo steps for a table when code changes it', async function () {
        await withGrid(async (workspace, creator) => {
          setStartCell(creator, 1, 0, 'Fish');
          await settle();
          expect(workspace.getUndoStack()).to.not.have.length(0);
          flock.addTableRow(grid, ['Cow', 2, '#00ff00']);
          await settle();
          expect(workspace.getUndoStack()).to.have.length(0);
          workspace.undo(false);
          await settle();
          expect(rows().map((row) => row[0])).to.deep.equal(['Cat', 'Fish', 'Cow']);
        });
      });

      it('drops the whole undo step a grid edit was part of when code changes the table', async function () {
        await withGrid(async (workspace, creator) => {
          Blockly.Events.setGroup(true);
          setStartCell(creator, 1, 0, 'Fish');
          creator.moveBy(5, 0);
          Blockly.Events.setGroup(false);
          await settle();
          flock.addTableRow(grid, ['Cow', 2, '#00ff00']);
          await settle();
          expect(workspace.getUndoStack()).to.have.length(0);
        });
      });

      it('finds the table when a block that ran before a rename runs again', async function () {
        await withGrid(async (workspace, creator) => {
          const key = tableKey('Votes', creator.id);
          workspace.renameVariableById(creator.getFieldValue('VAR'), 'Pets');
          await settle();
          const reported = [];
          const report = flock.reportBlockError;
          flock.reportBlockError = (error) => reported.push(error.key);
          try {
            expect(flock.useTable('Votes', key)).to.equal(tableKey('Pets', creator.id));
          } finally {
            flock.reportBlockError = report;
          }
          expect(reported).to.deep.equal([]);
          expect(liveTable(tableKey('Pets', creator.id))).to.equal(blockTable(creator));
        });
      });

      it('keeps the changed data when the table block runs again', async function () {
        await withGrid(async (workspace, creator) => {
          flock.addTableRow(grid, ['Fish', 2, '#00ff00']);
          const key = tableKey('Votes', creator.id);
          expect(flock.useTable('Votes', key)).to.equal(key);
          expect(rows()).to.have.length(3);
        });
      });

      it('keeps views on the table they were made with when the variable switches', async function () {
        await withGrid(async (workspace, creator) => {
          const other = Blockly.serialization.blocks.append(
            {
              type: 'table_create',
              fields: { VAR: { name: 'Votes', type: 'Table' } },
              extraState: { columns, rows: [['Owl', 5, '#ffffff']] },
            },
            workspace
          );
          await settle();
          const first = pie({ table: grid });
          const switched = flock.useTable('Votes', tableKey('Votes', other.id));
          const second = pie({ table: switched });
          await settle();
          expect(labels(first)).to.have.length(2);
          expect(labels(second)).to.have.length(1);
          flock.addTableRow(switched, ['Bat', 1, '#000000']);
          await settle();
          expect(labels(first)).to.have.length(2);
          expect(labels(second)).to.have.length(2);
          expect(startData(creator).rows).to.have.length(2);
        });
      });
    });

    describe('block', function () {
      before(function () {
        if (!Blockly.Blocks.create_pie_chart) defineTableBlocks();
      });

      it('generates a pie chart for the table and columns in the block', function () {
        const code = compileFlockProject(
          project({
            type: 'create_pie_chart',
            fields: {
              ID_VAR: { name: 'pie' },
              TABLE: { name: 'Votes' },
              LABELS: 'Pet',
              SIZES: PIE_COUNT_ROWS,
              COLOURS: 'Colour',
            },
            inputs: {
              RADIUS: number(3),
              THICKNESS: number(0.5),
              X: number(1),
              Y: number(2),
              Z: number(3),
            },
          })
        );
        expect(code).to.match(
          /pie = createPieChart\("pie__[^"]+", \{ table: Votes, labels: "Pet", sizes: "__count_rows__", colours: "Colour", radius: 3, thickness: 0\.5, position: \[1, 2, 3\]/
        );
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });
    });
  });

  describe('Pictograms @charts', function () {
    this.timeout(20000);
    let made;

    const settle = () => new Promise((resolve) => setTimeout(resolve, 250));
    const labels = (mesh) =>
      mesh
        .getChildMeshes(false)
        .filter((child) => child.metadata?.pictogramLabel && /_label\d+$/.test(child.name));
    const numbers = (mesh) =>
      mesh
        .getChildMeshes(false)
        .filter((child) => child.metadata?.pictogramLabel && /_number\d+$/.test(child.name));
    const twinRows = (mesh) =>
      [...document.querySelectorAll(`[data-flock-twin="pictogram:${mesh.uniqueId}"] tbody tr`)].map(
        (row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent)
      );
    const emojiTexts = (mesh) =>
      mesh.material.subMaterials.map((m) => m.metadata?.textParams?.text).filter(Boolean);
    const width = (mesh) => {
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo();
      const box = mesh.getBoundingInfo().boundingBox;
      return box.maximumWorld.x - box.minimumWorld.x;
    };
    const pictogram = (options) => {
      const name = flock.createPictogram(`pictogram${made.length}`, {
        table: 'Travel',
        labels: 'Way',
        sizes: 'Children',
        emoji: 'Icon',
        colours: PICTOGRAM_NONE,
        ...options,
      });
      const mesh = flock.scene.getMeshByName(name);
      made.push(mesh);
      return mesh;
    };

    beforeEach(function () {
      made = [];
      flock.tables = new Map();
      flock.createTable('Travel', ['Way', 'Icon', 'Children'], [], { Icon: { type: 'emoji' } });
      flock.addTableRow('Travel', ['Walk', '\u{1F6B6}', 3]);
      flock.addTableRow('Travel', ['Bus', '\u{1F68C}', 1.5]);
    });

    afterEach(function () {
      for (const mesh of made) if (!mesh.isDisposed()) flock.disposeMesh(mesh);
    });

    it('builds one mesh with a label and an emoji for each row', function () {
      const mesh = pictogram();
      expect(flock.isPictogram(mesh)).to.equal(true);
      expect(flock.isPieChart(mesh)).to.equal(false);
      expect(labels(mesh)).to.have.length(2);
      expect(numbers(mesh)).to.have.length(3);
      expect(emojiTexts(mesh)).to.deep.equal(['\u{1F6B6}', '\u{1F68C}']);
      expect(twinRows(mesh)).to.deep.equal([
        ['Walk', '3'],
        ['Bus', '1.5'],
      ]);
    });

    it('stands on its base centred on the given position', function () {
      const mesh = pictogram({ position: [0, 0, 0] });
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo();
      const box = mesh.getBoundingInfo().boundingBox;
      expect(box.minimumWorld.y).to.be.closeTo(0, 1e-6);
      expect(box.minimumWorld.x + box.maximumWorld.x).to.be.closeTo(0, 1e-6);
    });

    it('grows when the table changes', async function () {
      const mesh = pictogram();
      const before = width(mesh);
      flock.addTableRow('Travel', ['Walk', '\u{1F6B6}', 4]);
      flock.addTableRow('Travel', ['Car', '\u{1F697}', 1]);
      await settle();
      expect(width(mesh)).to.be.greaterThan(before);
      expect(labels(mesh)).to.have.length(3);
      expect(numbers(mesh)).to.have.length(7);
    });

    it('shows a scale along the top of rows, or up the edge of a stack', function () {
      const row = pictogram({ position: [0, 0, 0] });
      row.computeWorldMatrix(true);
      row.refreshBoundingInfo();
      const top = row.getBoundingInfo().boundingBox.maximum.y;
      const across = numbers(row).map((plane) => plane.parent.position);
      expect(across).to.have.length(3);
      expect(across.every((at) => at.y > top)).to.equal(true);
      expect(across[2].x).to.be.greaterThan(across[0].x);

      const stack = pictogram({ layout: 'STACK', position: [0, 0, 0] });
      stack.computeWorldMatrix(true);
      stack.refreshBoundingInfo();
      const left = stack.getBoundingInfo().boundingBox.minimum.x;
      const scale = numbers(stack).map((plane) => plane.parent.position);
      expect(scale).to.have.length(3);
      expect(scale.every((at) => at.x < left)).to.equal(true);
      expect(scale[2].y).to.be.greaterThan(scale[0].y);
      expect(numbers(stack).every((plane) => plane.rotation.z === 0)).to.equal(true);
      expect(labels(stack).every((plane) => plane.rotation.z > 0)).to.equal(true);
    });

    it('adds a key when each icon is not worth one', function () {
      const key = (mesh) => mesh.getChildMeshes(false).filter((child) => /_key$/.test(child.name));
      expect(key(pictogram())).to.have.length(0);
      const mesh = pictogram({ each: 2 });
      expect(key(mesh)).to.have.length(1);
      const white = mesh.material.subMaterials.at(-1);
      expect((white.diffuseColor ?? white.albedoColor).toHexString().toLowerCase()).to.equal(
        '#ffffff'
      );
    });

    it('leaves the numbers out when asked', function () {
      const mesh = pictogram({ numbers: false });
      expect(labels(mesh)).to.have.length(2);
      expect(numbers(mesh)).to.have.length(0);
    });

    it('puts emoji on white icons when no colour is chosen', function () {
      const mesh = pictogram();
      const bodies = mesh.material.subMaterials.filter((m) => !m.metadata?.textParams);
      expect(bodies).to.have.length(2);
      for (const m of bodies) {
        expect((m.diffuseColor ?? m.albedoColor).toHexString().toLowerCase()).to.equal('#ffffff');
      }
    });

    it('stacks icons upwards with the labels below the columns', function () {
      const mesh = pictogram({ layout: 'STACK', position: [0, 0, 0] });
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo();
      const box = mesh.getBoundingInfo().boundingBox;
      expect(box.maximumWorld.y - box.minimumWorld.y).to.be.closeTo(3.4, 1e-6);
      expect(box.minimumWorld.x + box.maximumWorld.x).to.be.closeTo(0, 1e-6);
      const heights = labels(mesh).map((label) => label.parent.position.y);
      expect(Math.max(...heights)).to.be.lessThan(0);
    });

    it('paints cubes or discs from colours with no emoji', function () {
      for (const shape of ['cube', 'disc']) {
        const mesh = pictogram({ emoji: PICTOGRAM_NONE, colours: PIE_DEFAULT_COLOURS, shape });
        expect(emojiTexts(mesh)).to.deep.equal([]);
        const colours = mesh.material.subMaterials.map((m) =>
          (m.diffuseColor ?? m.albedoColor).toHexString().toLowerCase()
        );
        expect(colours).to.deep.equal(PIE_PALETTE.slice(0, 2));
      }
    });

    it('keeps colours set by code when the table changes', async function () {
      const mesh = pictogram();
      flock.changeColorMesh(mesh, '#00ff00');
      const green = () =>
        mesh.material.subMaterials.filter(
          (m) => (m.diffuseColor ?? m.albedoColor)?.toHexString().toLowerCase() === '#00ff00'
        ).length;
      expect(green()).to.equal(2);
      flock.addTableRow('Travel', ['Car', '\u{1F697}', 1]);
      await settle();
      expect(green()).to.equal(3);
      expect(emojiTexts(mesh)).to.have.length(3);
    });

    it('frees its emoji materials when disposed', function () {
      const mesh = pictogram();
      const emoji = mesh.material.subMaterials.filter((m) => m.metadata?.textParams);
      flock.disposeMesh(mesh);
      expect(emoji.every((m) => !flock.scene.materials.includes(m))).to.equal(true);
    });

    it('generates a pictogram for the table and columns in the block', function () {
      if (!Blockly.Blocks.create_pictogram) defineTableBlocks();
      const code = compileFlockProject(
        project({
          type: 'create_pictogram',
          fields: {
            ID_VAR: { name: 'pictogram' },
            TABLE: { name: 'Travel' },
            LABELS: 'Way',
            SIZES: 'Children',
            SHAPE: 'disc',
            LAYOUT: 'STACK',
            NUMBERS: 'FALSE',
            EMOJI: 'Icon',
            COLOURS: PICTOGRAM_NONE,
            MATERIAL: PICTOGRAM_NONE,
          },
          inputs: { EACH: number(2), SIZE: number(1.5), X: number(1), Y: number(2), Z: number(3) },
        })
      );
      expect(code).to.match(
        /pictogram = createPictogram\("pictogram__[^"]+", \{ table: Travel, labels: "Way", sizes: "Children", each: 2, shape: "disc", layout: "STACK", numbers: false, emoji: "Icon", colours: "__none__", material: "__none__", size: 1\.5, position: \[1, 2, 3\]/
      );
      expect(() => flock.prepareUserCode(code)).not.to.throw();
    });
  });
}
