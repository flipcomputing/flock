import { expect } from 'chai';
import {
  bandColour,
  insertIndexAt,
  rayToSegment,
  colourAt,
  lineError,
  linePath,
  linePointList,
  lineShape,
  tableLine,
  widthAt,
} from '../api/linegeometry.js';

const zigzag = [
  [0, 0, 0],
  [1, 1, 0],
  [2, 0, 0],
];
const red = [1, 0, 0];
const blue = [0, 0, 1];

export function runLineGeometryTests() {
  describe('api/linegeometry @linegeometry', function () {
    describe('linePointList and lineError', function () {
      it('reads arrays and x, y, z objects', function () {
        expect(linePointList([[1, 2, 3], { x: 4, y: 5, z: 6 }])).to.deep.equal([
          [1, 2, 3],
          [4, 5, 6],
        ]);
      });

      it('rejects points that are not numbers', function () {
        expect(linePointList([[1, 'a', 3]])).to.equal(null);
        expect(
          lineError([
            [1, 'a', 3],
            [0, 0, 0],
          ])
        ).to.be.a('string');
        expect(lineError('nope')).to.be.a('string');
      });

      it('needs at least two points', function () {
        expect(lineError([[0, 0, 0]])).to.be.a('string');
        expect(lineError(zigzag)).to.equal(null);
      });
    });

    describe('tableLine', function () {
      it('reads x and y columns, with z as 0 when missing', function () {
        const line = tableLine({
          columns: ['X', 'y'],
          rows: [
            [1, 2],
            [3, 4],
          ],
        });
        expect(line.points).to.deep.equal([
          [1, 2, 0],
          [3, 4, 0],
        ]);
        expect(line.colours).to.equal(null);
      });

      it('matches columns by name and reads colours', function () {
        const line = tableLine({
          columns: ['time', 'colour', 'z', 'y', 'x'],
          rows: [[0, '#ff0000', 3, 2, 1]],
        });
        expect(line.points).to.deep.equal([[1, 2, 3]]);
        expect(line.colours).to.deep.equal(['#ff0000']);
      });

      it('gives nothing without x and y columns', function () {
        expect(tableLine({ columns: ['x', 'z'], rows: [] })).to.equal(null);
        expect(tableLine(null)).to.equal(null);
      });
    });

    describe('linePath', function () {
      it('keeps straight points as they are', function () {
        const path = linePath(zigzag);
        expect(path.points).to.deep.equal(zigzag);
        expect(path.source).to.deep.equal([0, 1, 2]);
        expect(path.segments).to.equal(2);
      });

      it('joins a closed line back to its first point', function () {
        const path = linePath(zigzag, { closed: true });
        expect(path.points[path.points.length - 1]).to.deep.equal(zigzag[0]);
        expect(path.segments).to.equal(3);
      });

      it('curves through every original point', function () {
        const path = linePath(zigzag, { curved: true });
        expect(path.points.length).to.be.greaterThan(zigzag.length);
        zigzag.forEach((point, i) => {
          const index = path.source.indexOf(i);
          path.points[index].forEach((v, axis) => expect(v).to.be.closeTo(point[axis], 1e-9));
        });
      });

      it('drops repeated points', function () {
        const path = linePath([
          [0, 0, 0],
          [0, 0, 0],
          [1, 0, 0],
        ]);
        expect(path.points).to.deep.equal([
          [0, 0, 0],
          [1, 0, 0],
        ]);
      });
    });

    describe('widthAt', function () {
      it('uses one width everywhere', function () {
        expect(widthAt([0.2], 1.3, 2)).to.equal(0.2);
      });

      it('blends a list from start to end', function () {
        expect(widthAt([0.4, 0], 0, 2)).to.equal(0.4);
        expect(widthAt([0.4, 0], 1, 2)).to.be.closeTo(0.2, 1e-9);
        expect(widthAt([0.4, 0], 2, 2)).to.equal(0);
      });

      it('puts one width per point exactly on the points', function () {
        expect(widthAt([1, 5, 2], 1, 2)).to.equal(5);
      });

      it('wraps one width per point round a closed line', function () {
        expect(widthAt([1, 2, 3], 3, 3, true)).to.equal(1);
        expect(widthAt([1, 2, 3], 2.5, 3, true)).to.be.closeTo(2, 1e-9);
      });
    });

    describe('colours', function () {
      it('blends smoothly from the first colour to the last', function () {
        expect(colourAt(['#ff0000', '#0000ff'], 0, 2)).to.deep.equal(red);
        expect(colourAt(['#ff0000', '#0000ff'], 2, 2)).to.deep.equal(blue);
        expect(colourAt(['#ff0000', '#0000ff'], 1, 2)).to.deep.equal([0.5, 0, 0.5]);
      });

      it('gives each segment its own colour when there is one per segment', function () {
        const colours = ['#ff0000', '#00ff00', '#0000ff'];
        expect(bandColour(colours, 1, 3, 'bands')).to.deep.equal([0, 1, 0]);
      });

      it('spreads a short list in blocks for bands', function () {
        const colours = ['#ff0000', '#0000ff'];
        const bands = [0, 1, 2, 3].map((s) => bandColour(colours, s, 4, 'bands'));
        expect(bands).to.deep.equal([red, red, blue, blue]);
      });

      it('goes round the list again for repeat', function () {
        const colours = ['#ff0000', '#0000ff'];
        const bands = [0, 1, 2, 3].map((s) => bandColour(colours, s, 4, 'repeat'));
        expect(bands).to.deep.equal([red, blue, red, blue]);
      });
    });

    describe('clicking on a line', function () {
      it('finds where a ray passes a segment', function () {
        const hit = rayToSegment([1, 5, -10], [0, 0, 1], [0, 5, 0], [4, 5, 0]);
        expect(hit.t).to.be.closeTo(0.25, 1e-9);
        expect(hit.distance).to.be.closeTo(0, 1e-9);
        hit.point.forEach((v, i) => expect(v).to.be.closeTo([1, 5, 0][i], 1e-9));
      });

      it('measures how far a ray misses a segment', function () {
        const hit = rayToSegment([2, 1, -10], [0, 0, 1], [0, 0, 0], [4, 0, 0]);
        expect(hit.distance).to.be.closeTo(1, 1e-9);
      });

      it('stops at the ends of a segment', function () {
        const hit = rayToSegment([9, 0, -10], [0, 0, 1], [0, 0, 0], [4, 0, 0]);
        expect(hit.t).to.equal(1);
        expect(hit.distance).to.be.closeTo(5, 1e-9);
      });

      it('puts a new point after the start of the segment that was clicked', function () {
        expect(insertIndexAt(0.4, 2)).to.equal(1);
        expect(insertIndexAt(1.7, 2)).to.equal(2);
        expect(insertIndexAt(2, 2)).to.equal(2);
      });
    });

    describe('lineShape', function () {
      it('leaves one colour to the material', function () {
        expect(lineShape(zigzag, { colours: ['#ff0000'] }).colour).to.equal(null);
      });

      it('makes a table along the line for smooth colours', function () {
        const shape = lineShape(zigzag, { colours: ['#ff0000', '#0000ff'] });
        expect(shape.colour.type).to.equal('line');
        expect(shape.colour.table[0][0]).to.be.greaterThan(0.9);
        expect(shape.colour.table[shape.colour.table.length - 1][2]).to.be.greaterThan(0.9);
      });

      it('makes one colour per point for bands', function () {
        const shape = lineShape(zigzag, {
          colours: ['#ff0000', '#0000ff'],
          colourSpread: 'bands',
        });
        expect(shape.colour.type).to.equal('segment');
        expect(shape.colour.table.slice(0, 2)).to.deep.equal([red, blue]);
      });

      it('ends in an arrow at the last point', function () {
        const shape = lineShape(
          [
            [0, 0, 0],
            [10, 0, 0],
          ],
          { widths: [0.1], ends: 'end' }
        );
        expect(shape.points[shape.points.length - 1]).to.deep.equal([10, 0, 0]);
        expect(shape.widths[shape.widths.length - 1]).to.equal(0);
        expect(shape.widths[shape.widths.length - 2]).to.be.closeTo(0.3, 1e-9);
        expect(shape.points[shape.points.length - 3][0]).to.be.closeTo(9.7, 1e-9);
      });

      it('can start and end in arrows', function () {
        const shape = lineShape(
          [
            [0, 0, 0],
            [10, 0, 0],
          ],
          { ends: 'both' }
        );
        expect(shape.points[0]).to.deep.equal([0, 0, 0]);
        expect(shape.widths[0]).to.equal(0);
        expect(shape.widths[shape.widths.length - 1]).to.equal(0);
      });

      it('draws nothing for points all in one place', function () {
        const shape = lineShape(
          [
            [1, 2, 3],
            [1, 2, 3],
          ],
          { colours: ['#ff0000', '#0000ff'], ends: 'both', style: 'dashed' }
        );
        expect(shape.points.length).to.equal(2);
        expect(shape.widths).to.deep.equal([0, 0]);
        expect(shape.colour).to.equal(null);
      });

      it('has no arrows on a closed line', function () {
        const shape = lineShape(zigzag, { ends: 'both', closed: true });
        expect(shape.widths.every((w) => w > 0)).to.equal(true);
      });

      it('keeps arrows shorter than half of a short line', function () {
        const shape = lineShape(
          [
            [0, 0, 0],
            [0.1, 0, 0],
          ],
          { widths: [1], ends: 'end' }
        );
        expect(shape.points[shape.points.length - 3][0]).to.be.greaterThan(0.05);
      });

      it('spaces dots closer than dashes', function () {
        const long = [
          [0, 0, 0],
          [6, 0, 0],
        ];
        expect(lineShape(long, { style: 'solid' }).dash).to.equal(null);
        expect(lineShape(long, { style: 'dashed', widths: [0.1] }).dash.count).to.equal(10);
        expect(lineShape(long, { style: 'dotted', widths: [0.1] }).dash.count).to.equal(30);
      });
    });
  });
}
