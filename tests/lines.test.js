import { expect } from 'chai';

const zigzag = [
  [0, 0, 0],
  [1, 1, 0],
  [2, 0, 0],
];

export function runLinesTests(flock) {
  describe('Lines API @lines', function () {
    const createdIds = [];
    const tables = [];

    const line = (id, options = {}) => {
      const name = flock.createLine(id, { points: zigzag, ...options });
      createdIds.push(name);
      return flock.scene.getMeshByName(name);
    };

    afterEach(function () {
      createdIds.forEach((id) => {
        try {
          flock.dispose(id);
        } catch (e) {
          console.warn(`Failed to dispose ${id}:`, e);
        }
      });
      createdIds.length = 0;
      tables.forEach((name) => flock.tables?.delete(name));
      tables.length = 0;
    });

    describe('createLine', function () {
      it('makes a greased line with no physics body', function () {
        const mesh = line('testLineBasic');
        expect(mesh).to.be.instanceOf(flock.BABYLON.GreasedLineMesh);
        expect(mesh.metadata.shapeType).to.equal('Line');
        expect(mesh.metadata.line.points).to.deep.equal(zigzag);
        expect(mesh.physics).to.not.exist;
      });

      it('draws one colour with the material, unlit', function () {
        const mesh = line('testLineColour', { color: '#ff0000' });
        expect(mesh.material.disableLighting).to.equal(true);
        expect(mesh.material.emissiveColor.toHexString()).to.equal('#FF0000');
        expect(mesh.greasedLineMaterial.useColors).to.equal(false);
      });

      it('draws a list of colours from a colour table', function () {
        const mesh = line('testLineColours', { color: ['#ff0000', '#0000ff'] });
        expect(mesh.greasedLineMaterial.useColors).to.equal(true);
        expect(mesh.material.emissiveColor.toHexString()).to.equal('#FFFFFF');
      });

      it('gives each point its width', function () {
        const mesh = line('testLineWidths', { width: [0.4, 0.2, 0] });
        expect(mesh.widths.slice(0, 2)).to.deep.equal([0.4, 0.4]);
        expect(mesh.widths.slice(-2)).to.deep.equal([0, 0]);
      });

      it('dashes a dashed line', function () {
        const mesh = line('testLineDashed', { style: 'dashed' });
        expect(mesh.greasedLineMaterial.useDash).to.equal(true);
      });

      it('uses the default line when the points are broken', function () {
        const mesh = line('testLineBroken', { points: [[0, 'x', 0]] });
        expect(mesh.metadata.line.points.length).to.equal(3);
      });

      it('reads points and colours from a table', function () {
        flock.createTable(
          'testLinePoints',
          ['x', 'y', 'colour'],
          [
            [0, 0, '#ff0000'],
            [1, 2, '#00ff00'],
            [2, 0, '#0000ff'],
          ]
        );
        tables.push('testLinePoints');
        const mesh = line('testLineTable', { points: 'testLinePoints' });
        expect(mesh.metadata.line.points).to.deep.equal([
          [0, 0, 0],
          [1, 2, 0],
          [2, 0, 0],
        ]);
        expect(mesh.metadata.line.colours).to.deep.equal(['#ff0000', '#00ff00', '#0000ff']);
      });
    });

    describe('addLinePoint', function () {
      it('adds a point given in world space', async function () {
        const mesh = line('testLineAdd', { position: [5, 0, 0] });
        const before = mesh.getAbsolutePosition().clone();
        await flock.addLinePoint(mesh.name, flock.createVector3(10, 3, 0));
        const points = mesh.metadata.line.points;
        expect(points.length).to.equal(4);
        const last = points[points.length - 1];
        expect(last[0] + before.x).to.be.closeTo(10, 1e-6);
        expect(last[1] + before.y).to.be.closeTo(3, 1e-6);
      });

      it('keeps the newest 1000 points', async function () {
        const mesh = line('testLineCap');
        for (let i = 0; i < 1000; i++) {
          await flock.addLinePoint(mesh.name, [i, 0, 0]);
        }
        expect(mesh.metadata.line.points.length).to.equal(1000);
        expect(mesh.metadata.line.points[999][0]).to.be.closeTo(999 - mesh.position.x, 1e-6);
      });
    });

    describe('materials on lines', function () {
      it('recolours without losing the line material', async function () {
        const mesh = line('testLineRecolour');
        await flock.changeColor(mesh.name, { color: '#00ff00' });
        expect(mesh.greasedLineMaterial).to.exist;
        expect(mesh.material.emissiveColor.toHexString()).to.equal('#00FF00');
      });

      it('sets alpha on the line material', async function () {
        const mesh = line('testLineAlpha');
        await flock.setAlpha(mesh.name, { value: 0.5 });
        expect(mesh.greasedLineMaterial).to.exist;
        expect(mesh.material.alpha).to.equal(0.5);
      });

      it('leaves the line as it is for a material', async function () {
        const mesh = line('testLineMaterial');
        const material = mesh.material;
        await flock.setMaterialInternal(mesh.name, [
          { materialName: 'none.png', color: '#00ff00' },
        ]);
        expect(mesh.material).to.equal(material);
      });

      it('recolours a clone on its own', async function () {
        const mesh = line('testLineCloneSource', { color: '#ff0000' });
        const cloneName = flock.cloneMesh({
          sourceMeshName: mesh.name,
          cloneId: 'testLineClone__1',
          cloneName: 'testLineClone',
        });
        const clone = await flock.whenModelReady(cloneName);
        createdIds.push(clone.name);
        await flock.changeColor(clone.name, { color: '#0000ff' });
        expect(clone.greasedLineMaterial).to.exist;
        expect(clone.material.emissiveColor.toHexString()).to.equal('#0000FF');
        expect(mesh.material.emissiveColor.toHexString()).to.equal('#FF0000');
      });
    });

    describe('lines inside other objects', function () {
      const parentedLine = async (id) => {
        const box = flock.createBox(`${id}Box`, { position: [0, 0, 0] });
        createdIds.push(box);
        const mesh = line(`${id}Line`, { color: '#ff0000' });
        await flock.setParent(box, mesh.name);
        return { box, mesh };
      };

      it('recolours a line inside a recoloured object', async function () {
        const { box, mesh } = await parentedLine('testLineChild');
        await flock.changeColor(box, { color: '#00ff00' });
        expect(mesh.greasedLineMaterial).to.exist;
        expect(mesh.material.emissiveColor.toHexString()).to.equal('#00FF00');
      });

      it('recolours a line inside an object given a colour list', async function () {
        const { box, mesh } = await parentedLine('testLineChildList');
        await flock.changeColor(box, { color: ['#00ff00', '#0000ff'] });
        expect(mesh.greasedLineMaterial).to.exist;
      });

      it('keeps the line material when its parent gets a material', async function () {
        const { box, mesh } = await parentedLine('testLineChildMaterial');
        const material = mesh.material;
        await flock.changeMaterial(box, 'none.png', '#00ff00');
        expect(mesh.material).to.equal(material);
      });
    });

    describe('adding points', function () {
      it('keeps an animated colour', async function () {
        const mesh = line('testLineKeepColour', { color: '#ff0000' });
        mesh.material.emissiveColor = flock.BABYLON.Color3.Blue();
        await flock.addLinePoint(mesh.name, [3, 0, 0]);
        expect(mesh.material.emissiveColor.toHexString()).to.equal('#0000FF');
      });

      it('gives a clone its own material before adding a point', async function () {
        const mesh = line('testLineClonePoints', { style: 'dashed' });
        const cloneName = flock.cloneMesh({
          sourceMeshName: mesh.name,
          cloneId: 'testLineClonePointsCopy__1',
          cloneName: 'testLineClonePointsCopy',
        });
        const clone = await flock.whenModelReady(cloneName);
        createdIds.push(clone.name);
        const dashes = mesh.greasedLineMaterial.dashCount;
        await flock.addLinePoint(clone.name, [20, 0, 0]);
        expect(clone.material).to.not.equal(mesh.material);
        expect(mesh.greasedLineMaterial.dashCount).to.equal(dashes);
      });

      it('keeps table colours with their points when there are too many', function () {
        const rows = Array.from({ length: 1002 }, (_, i) => [i, 0, i % 2 ? '#0000ff' : '#ff0000']);
        flock.createTable('testLineLongTable', ['x', 'y', 'colour'], rows);
        tables.push('testLineLongTable');
        const mesh = line('testLineLong', { points: 'testLineLongTable' });
        const { points, colours } = mesh.metadata.line;
        expect(points.length).to.equal(1000);
        expect(colours.length).to.equal(1000);
        expect(points[0][0]).to.equal(2);
        expect(colours[0]).to.equal('#ff0000');
        expect(colours[999]).to.equal('#0000ff');
      });
    });

    describe('clean up', function () {
      const kinds = [
        'grl_previousAndSide',
        'grl_nextAndCounters',
        'grl_widths',
        'grl_colorPointers',
      ];
      const buffers = (mesh) => kinds.map((kind) => mesh.getVertexBuffer(kind).getWrapperBuffer());
      const released = (buffer) => buffer.getBuffer() === null;

      it('releases the old buffers when a point is added', async function () {
        const mesh = line('testLineBuffers');
        const before = buffers(mesh);
        await flock.addLinePoint(mesh.name, [3, 0, 0]);
        expect(before.every(released)).to.equal(true);
        expect(buffers(mesh).some(released)).to.equal(false);
      });

      it('gives a copy its own buffers, kept when the original goes', async function () {
        const mesh = line('testLineCopySource');
        const cloneName = flock.cloneMesh({
          sourceMeshName: mesh.name,
          cloneId: 'testLineCopy__1',
          cloneName: 'testLineCopy',
        });
        const clone = await flock.whenModelReady(cloneName);
        createdIds.push(clone.name);
        expect(clone.geometry).to.not.equal(mesh.geometry);
        flock.dispose(mesh.name);
        expect(buffers(clone).some(released)).to.equal(false);
      });

      it('keeps shared buffers while a linked copy remains', async function () {
        const mesh = line('testLineLinkedSource');
        const cloneName = flock.cloneMesh({
          sourceMeshName: mesh.name,
          cloneId: 'testLineLinked__1',
          cloneName: 'testLineLinked',
          mode: 'linked',
        });
        const clone = await flock.whenModelReady(cloneName);
        createdIds.push(clone.name);
        const shared = buffers(mesh);
        flock.dispose(mesh.name);
        expect(shared.some(released)).to.equal(false);
        flock.dispose(clone.name);
        await new Promise((resolve) => setTimeout(resolve));
        expect(shared.every(released)).to.equal(true);
      });

      it('releases its buffers and material when disposed', function () {
        const mesh = line('testLineDisposed', { color: ['#ff0000', '#0000ff'] });
        const current = buffers(mesh);
        const material = mesh.material;
        const colours = mesh.greasedLineMaterial.colorsTexture;
        flock.dispose(mesh.name);
        expect(current.every(released)).to.equal(true);
        expect(flock.scene.materials).to.not.include(material);
        expect(flock.scene.textures).to.not.include(colours);
      });
    });

    describe('drawn', function () {
      it('animates how much of the line is drawn', async function () {
        const mesh = line('testLineDrawn');
        await flock.animateProperty(mesh.name, {
          property: 'drawn',
          targetValue: 40,
          duration: 0.05,
        });
        expect(mesh.greasedLineMaterial.visibility).to.be.closeTo(0.4, 1e-6);
      });

      it('animates drawn with keyframes', async function () {
        const mesh = line('testLineDrawnKeys');
        await flock.animateKeyFrames(mesh.name, {
          property: 'drawn',
          keyframes: [
            { value: 0, duration: 0.05 },
            { value: 100, duration: 0.05 },
          ],
        });
        expect(mesh.greasedLineMaterial.visibility).to.be.closeTo(1, 1e-6);
      });

      it('ignores drawn on other objects', async function () {
        const id = flock.createBox('testLineDrawnBox', { position: [0, 0, 0] });
        createdIds.push(id);
        await flock.animateProperty(id, { property: 'drawn', targetValue: 50, duration: 0.05 });
        expect(flock.scene.getMeshByName(id).greasedLineMaterial).to.not.exist;
      });
    });
  });
}
