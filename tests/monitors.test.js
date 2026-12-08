import { expect } from 'chai';
import { compileFlockProject } from './utils/flockCompilerTestUtils.js';
import { monitorId, monitorText } from '../api/monitors.js';

const project = (block) => ({
  blocks: {
    languageVersion: 0,
    blocks: [{ type: 'start', inputs: { DO: { block } } }],
  },
  variables: [{ name: 'score', id: 'v_score' }],
});

export function runMonitorsTests(flock) {
  describe('Variable monitors @monitors', function () {
    const names = ['score', 'lives'];
    const frame = () => flock.scene.onBeforeRenderObservable.notifyObservers(flock.scene);
    const control = (name, part = '') =>
      flock.scene.UITexture?.getControlByName(`${monitorId(name)}${part}`);
    const valueText = (name) => control(name, ':value').text;
    const twin = (name) => document.querySelector(`[data-flock-twin="${monitorId(name)}"]`);

    afterEach(function () {
      for (const name of names) control(name)?.dispose();
    });

    describe('monitorText', function () {
      it('formats values for display', function () {
        expect(monitorText(3.14159)).to.equal('3.14');
        expect(monitorText(2)).to.equal('2');
        expect(monitorText(-0.001)).to.equal('0');
        expect(monitorText('hi')).to.equal('hi');
        expect(monitorText(true)).to.equal('true');
        expect(monitorText(NaN)).to.equal('NaN');
        expect(monitorText('x'.repeat(500))).to.have.length(200);
        for (const value of [undefined, null, {}, [1, 2], () => 1]) {
          expect(monitorText(value)).to.equal('');
        }
      });
    });

    it('shows the variable name and value', function () {
      flock.showVariable({ name: 'score', getValue: () => 12 });
      expect(control('score').isVisible).to.equal(true);
      expect(control('score', ':label').text).to.equal('score');
      expect(valueText('score')).to.equal('12');
      expect(twin('score').textContent).to.equal('score: 12');
    });

    it('uses a label when one is given', function () {
      flock.showVariable({ name: 'score', label: 'Points', getValue: () => 1 });
      expect(control('score', ':label').text).to.equal('Points');
      flock.showVariable({ name: 'score', label: '', getValue: () => 1 });
      expect(control('score', ':label').text).to.equal('score');
    });

    it('follows the variable without announcing every change', function () {
      let score = 1;
      flock.showVariable({ name: 'score', getValue: () => score });
      score = 5;
      frame();
      expect(valueText('score')).to.equal('5');
      expect(twin('score').textContent).to.equal('score: 5');
      expect(twin('score').hasAttribute('aria-live')).to.equal(false);
    });

    it('shows blank for a getter that throws, then recovers', function () {
      let fail = true;
      flock.showVariable({
        name: 'score',
        getValue: () => {
          if (fail) throw new Error('not declared');
          return 7;
        },
      });
      expect(valueText('score')).to.equal('');
      fail = false;
      frame();
      expect(valueText('score')).to.equal('7');
    });

    it('never calls valueOf on an object value', function () {
      let called = false;
      const value = {
        valueOf() {
          called = true;
          return 9;
        },
      };
      flock.showVariable({ name: 'score', getValue: () => value });
      frame();
      expect(valueText('score')).to.equal('');
      expect(called).to.equal(false);
    });

    it('updates the same monitor when shown again', function () {
      flock.showVariable({ name: 'score', getValue: () => 1 });
      const first = control('score');
      flock.showVariable({ name: 'score', getValue: () => 2, x: 50 });
      expect(control('score')).to.equal(first);
      expect(valueText('score')).to.equal('2');
      const named = flock.scene.UITexture.rootContainer.children.filter(
        (child) => child.name === monitorId('score')
      );
      expect(named).to.have.length(1);
    });

    it('hides and shows again', function () {
      flock.showVariable({ name: 'score', getValue: () => 1 });
      flock.hideVariable('score');
      expect(control('score').isVisible).to.equal(false);
      expect(twin('score').hidden).to.equal(true);
      flock.showVariable({ name: 'score', getValue: () => 1 });
      expect(control('score').isVisible).to.equal(true);
      expect(twin('score').hidden).to.equal(false);
    });

    it('ignores hiding a variable that was never shown', function () {
      expect(() => flock.hideVariable('lives')).to.not.throw();
    });

    it('shows only the value in the large style', function () {
      flock.showVariable({ name: 'score', style: 'LARGE', getValue: () => 3 });
      expect(control('score', ':label').isVisible).to.equal(false);
      expect(valueText('score')).to.equal('3');
    });

    it('picks a readable value colour', function () {
      flock.showVariable({ name: 'score', color: '#000080', getValue: () => 1 });
      expect(control('score', ':value').color).to.equal('#ffffff');
      flock.showVariable({ name: 'lives', color: '#ffff00', getValue: () => 1 });
      expect(control('lives', ':value').color).to.equal('#1a1a1a');
    });

    it('picks a readable value colour for a named colour', function () {
      flock.showVariable({ name: 'score', color: 'yellow', getValue: () => 1 });
      expect(control('score', ':value').color).to.equal('#1a1a1a');
    });

    it('uses the default colour for text that is not a colour', function () {
      flock.showVariable({ name: 'score', color: 'not a colour', getValue: () => 1 });
      expect(control('score', ':pill').background).to.equal('#d998b9');
    });

    it('stops following and removes its twin when disposed', function () {
      let calls = 0;
      flock.showVariable({
        name: 'score',
        getValue: () => {
          calls++;
          return 1;
        },
      });
      frame();
      expect(calls).to.be.above(0);
      control('score').dispose();
      calls = 0;
      frame();
      expect(calls).to.equal(0);
      expect(twin('score')).to.equal(null);
    });

    it('keeps an editor preview when the run shows the same variable', function () {
      flock.showVariable({ name: 'score', blockKey: 'b1', editorPreview: true, getValue: () => 1 });
      const preview = control('score');
      expect(preview.metadata.editorPreview).to.equal(true);
      flock.showVariable({ name: 'score', blockKey: 'b1', getValue: () => 2 });
      expect(control('score')).to.equal(preview);
      expect(preview.isDisposed).to.not.equal(true);
      expect(preview.metadata.editorPreview).to.equal(false);
      expect(valueText('score')).to.equal('2');
    });

    it('restyles from block edits with blank label and colour falling back', function () {
      flock.showVariable({ name: 'score', label: 'Points', color: '#000080', getValue: () => 1 });
      flock._restyleUIControl(control('score'), { label: '', color: '', x: 120 });
      expect(control('score', ':label').text).to.equal('score');
      expect(control('score', ':pill').background).to.equal('#d998b9');
      expect(control('score').left).to.equal('120px');
    });

    describe('block', function () {
      const showBlock = (mode) => ({
        type: 'show_variable',
        fields: { MODE: mode, VAR: { id: 'v_score' }, STYLE: 'NORMAL' },
      });

      it('generates a show call with a getter that passes the code check', function () {
        const code = compileFlockProject(project(showBlock('SHOW')));
        expect(code).to.include('showVariable({');
        expect(code).to.include('name: "score"');
        expect(code).to.match(/getValue: \(\) => score/);
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });

      it('generates a hide call', function () {
        const code = compileFlockProject(project(showBlock('HIDE')));
        expect(code).to.include('hideVariable("score");');
        expect(code).not.to.include('showVariable');
        expect(() => flock.prepareUserCode(code)).not.to.throw();
      });
    });
  });
}
