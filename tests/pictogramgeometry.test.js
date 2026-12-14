import { expect } from 'chai';
import { PIE_COUNT_ROWS, PIE_DEFAULT_COLOURS, PIE_PALETTE } from '../api/piegeometry.js';
import {
  iconCounts,
  iconValue,
  MAX_ROW_ICONS,
  PICTOGRAM_NONE,
  pictogramColumnDefaults,
  pictogramGeometry,
  pictogramLayout,
  pictogramRows,
} from '../api/pictogramgeometry.js';

const travel = {
  columns: ['Way', 'Icon', 'Children', 'Colour', 'Look'],
  rows: [
    ['Walk', '\u{1F6B6}', 3, '#ff0000', 'wood'],
    ['Car', '\u{1F697}', '2', 'blue', 'not a material'],
    ['Walk', '\u{1F68C}', 2, '#00ff00', ''],
    ['', '\u{1F6B2}', 4, '#000000', ''],
    ['Bike', 'not an emoji', 0, '#111111', ''],
    ['Bus', 'x', 1.5, 'not a colour', ''],
  ],
};

const totalIcons = (layout, row) =>
  layout.icons.filter((icon) => icon.row === row).reduce((sum, icon) => sum + icon.fraction, 0);

export function runPictogramGeometryTests() {
  describe('api/pictogramgeometry @pictogramgeometry', function () {
    it('picks an emoji column and no colour when the table has one', function () {
      const defaults = pictogramColumnDefaults([
        { name: 'Way' },
        { name: 'Icon', type: 'emoji' },
        { name: 'Children', type: 'number' },
      ]);
      expect(defaults).to.deep.equal({
        LABELS: 'Way',
        SIZES: 'Children',
        EMOJI: 'Icon',
        COLOURS: PICTOGRAM_NONE,
        MATERIAL: PICTOGRAM_NONE,
      });
    });

    it('uses default colours and counts rows without an emoji or number column', function () {
      const defaults = pictogramColumnDefaults([{ name: 'Pet', type: 'text' }]);
      expect(defaults.EMOJI).to.equal(PICTOGRAM_NONE);
      expect(defaults.COLOURS).to.equal(PIE_DEFAULT_COLOURS);
      expect(defaults.SIZES).to.equal(PIE_COUNT_ROWS);
    });

    it('adds repeated labels and keeps the first row look', function () {
      const rows = pictogramRows(travel, {
        labels: 'Way',
        sizes: 'Children',
        emoji: 'Icon',
        colours: 'Colour',
        material: 'Look',
      });
      expect(rows.map((row) => [row.label, row.value])).to.deep.equal([
        ['Walk', 5],
        ['Car', 2],
        ['Bus', 1.5],
      ]);
      expect(rows[0].emoji).to.equal('\u{1F6B6}');
      expect(rows[0].colour).to.equal('#ff0000');
      expect(rows[0].material).to.equal('wood.png');
      expect(rows[1].material).to.equal(null);
      expect(rows[2].emoji).to.equal(null);
      expect(rows[2].colour).to.equal(PIE_PALETTE[2]);
    });

    it('leaves colour empty for none and uses the palette for default', function () {
      const none = pictogramRows(travel, {
        labels: 'Way',
        sizes: 'Children',
        colours: PICTOGRAM_NONE,
      });
      expect(none.every((row) => row.colour === null)).to.equal(true);
      const palette = pictogramRows(travel, { labels: 'Way', sizes: PIE_COUNT_ROWS });
      expect(palette.map((row) => row.colour)).to.deep.equal(PIE_PALETTE.slice(0, 4));
      expect(palette.map((row) => row.value)).to.deep.equal([2, 1, 1, 1]);
    });

    it('returns no rows for a missing column', function () {
      expect(pictogramRows(travel, { labels: 'Nope', sizes: 'Children' })).to.deep.equal([]);
      expect(pictogramRows(travel, { labels: 'Way', sizes: 'Nope' })).to.deep.equal([]);
    });

    it('cuts the last icon at the exact fraction', function () {
      expect(iconCounts(3, 1)).to.deep.equal([1, 1, 1]);
      expect(iconCounts(2.5, 1)).to.deep.equal([1, 1, 0.5]);
      const third = iconCounts(7, 2);
      expect(third.slice(0, 3)).to.deep.equal([1, 1, 1]);
      expect(third[3]).to.be.closeTo(0.5, 1e-9);
      expect(iconCounts(0.3, 1)[0]).to.be.closeTo(0.3, 1e-9);
      expect(iconCounts(0.3 * 3, 0.3)).to.deep.equal([1, 1, 1]);
    });

    it('keeps the asked icon value unless a row would be too long', function () {
      expect(iconValue([{ value: 12 }], 2)).to.equal(2);
      expect(iconValue([{ value: 12 }], 0)).to.equal(1);
      expect(iconValue([{ value: 12 }], 'x')).to.equal(1);
      const big = iconValue([{ value: 1000 }], 1);
      expect(1000 / big).to.be.at.most(MAX_ROW_ICONS);
      expect(big).to.equal(20);
    });

    it('lays rows top to bottom with icons left to right', function () {
      const rows = [
        { label: 'A', value: 2 },
        { label: 'B', value: 1.5 },
      ];
      const layout = pictogramLayout(rows, { each: 1, size: 2 });
      expect(layout.labels[0].y).to.be.greaterThan(layout.labels[1].y);
      expect(layout.labels.every((label) => label.side === 'left')).to.equal(true);
      expect(totalIcons(layout, 0)).to.equal(2);
      expect(totalIcons(layout, 1)).to.equal(1.5);
      const firstRow = layout.icons.filter((icon) => icon.row === 0);
      expect(firstRow[1].left).to.be.greaterThan(firstRow[0].left + 2);
      expect(layout.numbers).to.deep.equal([
        { x: firstRow[0].left + 1, y: 4.6, side: 'above', fit: 'width', room: 2.4, value: 1 },
        { x: firstRow[1].left + 1, y: 4.6, side: 'above', fit: 'width', room: 2.4, value: 2 },
      ]);
      expect(layout.key).to.equal(null);
      expect(pictogramLayout(rows, { numbers: false }).numbers).to.deep.equal([]);
    });

    it('adds a key icon above the chart when an icon is not worth one', function () {
      const rows = [
        { label: 'A', value: 4 },
        { label: 'B', value: 3 },
      ];
      for (const layout of ['ROW', 'STACK']) {
        const made = pictogramLayout(rows, { each: 2, size: 1, layout });
        const keyIcons = made.icons.filter((icon) => icon.row === 2);
        expect(keyIcons).to.have.length(1);
        const highest = Math.max(
          ...made.icons.filter((icon) => icon.row < 2).map((icon) => icon.bottom + 1)
        );
        expect(keyIcons[0].bottom).to.be.greaterThan(highest);
        expect(made.key).to.include({ side: 'right', value: 2 });
        expect(made.key.x).to.be.closeTo(keyIcons[0].left + 1, 1e-9);
        const geometry = pictogramGeometry(made, { bodies: [true, true] });
        expect(geometry.groups.map((group) => group.row)).to.deep.equal([0, 1, 2]);
      }
    });

    it('stacks columns left to right with labels below each column', function () {
      const rows = [
        { label: 'A', value: 2 },
        { label: 'B', value: 1.5 },
      ];
      const layout = pictogramLayout(rows, { each: 1, size: 1, layout: 'STACK' });
      const column = (r) => layout.icons.filter((icon) => icon.row === r);
      expect(column(0).map((icon) => icon.bottom)).to.deep.equal([0, 1.2]);
      expect(column(1)[1]).to.include({ fraction: 0.5, cut: 'y' });
      expect(column(1)[0].left).to.be.greaterThan(column(0)[0].left);
      expect(layout.labels.map((label) => [label.side, label.y])).to.deep.equal([
        ['below', 0],
        ['below', 0],
      ]);
      expect(layout.labels[0].x + layout.labels[1].x).to.be.closeTo(0, 1e-9);
      expect(layout.numbers).to.deep.equal([
        { x: layout.start, y: 0.5, side: 'left', room: 1.2, value: 1 },
        { x: layout.start, y: 1.7, side: 'left', room: 1.2, value: 2 },
      ]);
      for (const shape of ['cube', 'disc']) {
        const geometry = pictogramGeometry(layout, {
          shape,
          size: 1,
          bodies: [true, true],
          decals: [true, true],
        });
        const ys = geometry.positions.filter((_, i) => i % 3 === 1);
        expect(Math.max(...ys)).to.be.closeTo(2.2, 1e-9);
        expect(Math.min(...ys)).to.be.closeTo(0, 1e-9);
      }
    });

    it('groups body and emoji parts by row and cuts part icons', function () {
      const layout = pictogramLayout([{ value: 1.5 }, { value: 1 }], { each: 1, size: 1 });
      for (const shape of ['cube', 'disc']) {
        const geometry = pictogramGeometry(layout, {
          shape,
          size: 1,
          bodies: [true, false],
          decals: [true, true],
        });
        expect(geometry.groups.map((group) => [group.row, group.part])).to.deep.equal([
          [0, 'body'],
          [0, 'decal'],
          [1, 'decal'],
        ]);
        expect(geometry.uvs.length / 2).to.equal(geometry.positions.length / 3);
        expect(geometry.rowIndex.length).to.equal(geometry.positions.length / 3);
        const xs = geometry.positions.filter((_, i) => i % 3 === 0);
        expect(Math.max(...xs)).to.be.closeTo(1.7 / 2, 1e-9);
        expect(Math.min(...xs)).to.be.closeTo(-1.7 / 2, 1e-9);
        const total = geometry.groups.reduce((sum, group) => sum + group.count, 0);
        expect(total).to.equal(geometry.indices.length);
      }
    });

    it('faces every triangle away from its normal side consistently', function () {
      const layout = pictogramLayout([{ value: 1 }], { each: 1, size: 1 });
      const geometry = pictogramGeometry(layout, {
        shape: 'cube',
        size: 1,
        bodies: [true],
        decals: [false],
      });
      const p = (i) => geometry.positions.slice(i * 3, i * 3 + 3);
      const n = (i) => geometry.normals.slice(i * 3, i * 3 + 3);
      for (let t = 0; t < geometry.indices.length; t += 3) {
        const [a, b, c] = geometry.indices.slice(t, t + 3);
        const [ax, ay, az] = p(a);
        const [bx, by, bz] = p(b);
        const [cx, cy, cz] = p(c);
        const u = [bx - ax, by - ay, bz - az];
        const v = [cx - ax, cy - ay, cz - az];
        const cross = [
          u[1] * v[2] - u[2] * v[1],
          u[2] * v[0] - u[0] * v[2],
          u[0] * v[1] - u[1] * v[0],
        ];
        const dot = cross[0] * n(a)[0] + cross[1] * n(a)[1] + cross[2] * n(a)[2];
        expect(dot).to.be.lessThan(0);
      }
    });
  });
}
