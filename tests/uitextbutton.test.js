import { expect } from 'chai';

// Test suite for UI controls
export function runUITests(flock) {
  describe('UIText, UIButton, UIInput, and UISlider function tests', function () {
    // Set up the scene before each test
    beforeEach(async function () {
      flock.scene ??= {};
      flock.GUI ??= {};
      flock.scene.UITexture ??= flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI('UI');
      flock.scene.UITexture.controls ??= [];
      flock.abortController ??= new AbortController();
    });

    afterEach(function () {
      if (flock.scene.UITexture && flock.scene.UITexture.controls) {
        flock.scene.UITexture.controls.forEach((control) => control.dispose());
        flock.scene.UITexture.controls = [];
      }
    });

    describe('say colour tests', function () {
      let boxId;

      beforeEach(function () {
        boxId = flock.createBox('sayColourBox', { width: 1, height: 1, depth: 1 });
      });

      afterEach(function () {
        const mesh = flock.scene.getMeshByName(boxId);
        if (mesh) flock.disposeMesh(mesh);
      });

      it('uses white for say text that is not a colour', async function () {
        await flock.say(boxId, {
          text: 'Hello',
          textColor: 'red } body { x: y }',
          blockKey: 'sayColourKey',
        });
        const [bg] = flock._sayBubblesForBlock('sayColourKey');
        expect(bg.children[0].color).to.equal('#ffffff');
      });

      it('uses white when restyled with text that is not a colour', async function () {
        await flock.say(boxId, { text: 'Hello', textColor: 'red', blockKey: 'sayColourKey' });
        const [bg] = flock._sayBubblesForBlock('sayColourKey');
        expect(bg.children[0].color).to.equal('red');
        flock._restyleSayBubble(bg, { textColor: 'not a colour' });
        expect(bg.children[0].color).to.equal('#ffffff');
      });
    });

    // UIText Tests
    describe('UIText function tests', function () {
      it('should create a new text block with the correct properties', function () {
        const textId = flock.UIText({
          text: 'Hello, World!',
          x: 100,
          y: 100,
          fontSize: 24,
          color: 'red',
          duration: 0,
          id: 'myText',
        });
        const textBlock = flock.scene.UITexture.getControlByName(textId);
        const bg = flock.scene.UITexture.getControlByName(`${textId}_bg`);

        expect(textBlock).to.exist;
        expect(textBlock.text).to.equal('Hello, World!');
        expect(textBlock.color).to.equal('red');
        expect(textBlock.fontSize).to.equal(`${24 * flock.displayScale}px`);
        expect(textBlock.isVisible).to.be.true;

        expect(bg).to.exist;
        expect(bg.left).to.equal('100px');
        expect(bg.top).to.equal('100px');
        // Defaults to an opaque white background.
        expect(bg.background).to.equal('rgba(255, 255, 255, 1)');
      });

      it('should apply a custom background color and alpha', function () {
        const textId = flock.UIText({
          text: 'Hello, World!',
          x: 100,
          y: 100,
          duration: 0,
          backgroundColor: '#0000ff',
          alpha: 0.5,
          id: 'myText',
        });
        const bg = flock.scene.UITexture.getControlByName(`${textId}_bg`);

        expect(bg.background).to.equal('rgba(0, 0, 255, 0.5)');
      });

      it('should reuse and update an existing text block', function () {
        flock.UIText({
          text: 'Hello, World!',
          x: 100,
          y: 100,
          fontSize: 24,
          color: 'red',
          duration: 0,
          id: 'myText',
        });

        flock.UIText({
          text: 'Updated Text!',
          x: 200,
          y: 200,
          fontSize: 30,
          color: 'blue',
          duration: 0,
          id: 'myText',
        });
        const textBlock = flock.scene.UITexture.getControlByName('myText');
        const bg = flock.scene.UITexture.getControlByName('myText_bg');

        expect(textBlock.text).to.equal('Updated Text!');
        expect(textBlock.color).to.equal('blue');
        expect(textBlock.fontSize).to.equal(`${30 * flock.displayScale}px`);
        expect(bg.left).to.equal('200px');
        expect(bg.top).to.equal('200px');
        expect(textBlock.isVisible).to.be.true;
      });

      describe('alignment', function () {
        const place = (options) => {
          flock.UIText({ text: 'aligned', duration: 0, id: 'alignText', ...options });
          return flock.scene.UITexture.getControlByName('alignText_bg');
        };

        it('anchors negative offsets to the right and bottom by default', function () {
          const bg = place({ x: -10, y: -20 });
          expect(bg.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_RIGHT);
          expect(bg.verticalAlignment).to.equal(flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM);
          expect(bg.left).to.equal('-10px');
          expect(bg.top).to.equal('-20px');
        });

        it('offsets from the centre when centred', function () {
          const bg = place({ x: -15, y: 25, hAlign: 'CENTER', vAlign: 'CENTER' });
          expect(bg.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER);
          expect(bg.verticalAlignment).to.equal(flock.GUI.Control.VERTICAL_ALIGNMENT_CENTER);
          expect(bg.left).to.equal('-15px');
          expect(bg.top).to.equal('25px');
        });

        it('measures right and bottom offsets inwards from that edge', function () {
          const bg = place({ x: 10, y: 20, hAlign: 'RIGHT', vAlign: 'BOTTOM' });
          expect(bg.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_RIGHT);
          expect(bg.verticalAlignment).to.equal(flock.GUI.Control.VERTICAL_ALIGNMENT_BOTTOM);
          expect(bg.left).to.equal('-10px');
          expect(bg.top).to.equal('-20px');
        });

        it('keeps the alignment when restyled', function () {
          const bg = place({ x: 0, y: 60, hAlign: 'CENTER', vAlign: 'TOP' });
          flock._restyleUIControl(bg, { text: 'changed' });
          expect(bg.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER);
          expect(bg.verticalAlignment).to.equal(flock.GUI.Control.VERTICAL_ALIGNMENT_TOP);
          expect(bg.top).to.equal('60px');
        });
      });

      it('should dispose the text block after the specified duration @slow', function (done) {
        this.timeout(5000);

        flock.UIText({
          text: 'Hello, World!',
          x: 100,
          y: 100,
          duration: 2,
          id: 'myText',
        });

        setTimeout(() => {
          const textBlock = flock.scene.UITexture.getControlByName('myText');
          // The control should be disposed (null) after the duration expires.
          expect(textBlock).to.be.null;
          done();
        }, 2500);
      });

      it('should hide and then show a text block', function () {
        flock.UIText({
          text: 'Hello, World!',
          x: 100,
          y: 100,
          duration: 0, // No duration, so it persists
          id: 'myText',
        });

        // Hide the control
        flock.hide('myText');
        let textBlock = flock.scene.UITexture.getControlByName('myText');
        expect(textBlock.isVisible).to.be.false;

        // Show the control again
        flock.show('myText');
        textBlock = flock.scene.UITexture.getControlByName('myText');
        expect(textBlock.isVisible).to.be.true;
      });

      it('should handle frequent updates without errors', function () {
        this.timeout(10000);

        const textId = 'stressTestText';
        const iterations = 100;
        let lastText = '';
        let lastX = 0;
        let lastY = 0;
        let lastFontSize = 0;
        let lastColor = '';

        for (let i = 0; i < iterations; i++) {
          const newText = `Update ${i + 1}`;
          const newX = Math.floor(Math.random() * 800);
          const newY = Math.floor(Math.random() * 600);
          const newFontSize = 10 + Math.floor(Math.random() * 20);
          const newColor = ['red', 'blue', 'green', 'yellow'][Math.floor(Math.random() * 4)];

          flock.UIText({
            text: newText,
            x: newX,
            y: newY,
            fontSize: newFontSize,
            color: newColor,
            duration: 0,
            id: textId,
          });

          lastText = newText;
          lastX = newX;
          lastY = newY;
          lastFontSize = newFontSize;
          lastColor = newColor;
        }

        const textBlock = flock.scene.UITexture.getControlByName(textId);
        const bg = flock.scene.UITexture.getControlByName(`${textId}_bg`);

        expect(textBlock).to.exist;
        expect(textBlock.text).to.equal(lastText);
        expect(textBlock.color).to.equal(lastColor);
        expect(textBlock.fontSize).to.equal(`${lastFontSize * flock.displayScale}px`);
        expect(bg.left).to.equal(`${lastX}px`);
        expect(bg.top).to.equal(`${lastY}px`);
        expect(textBlock.isVisible).to.be.true;
      });
    });

    // UIButton Tests
    describe('UIButton function tests', function () {
      it('should create a new button with the correct properties', function () {
        const buttonId = flock.UIButton({
          text: 'Click Me',
          x: 100,
          y: 100,
          width: 'MEDIUM',
          textSize: 20,
          textColor: 'black',
          backgroundColor: 'yellow',
          buttonId: 'myButton',
        });
        const button = flock.scene.UITexture.getControlByName(buttonId);

        expect(button).to.exist;
        expect(button.name).to.equal('myButton');
        // MEDIUM size (150x50) scaled by displayScale
        expect(button.width).to.equal(`${Math.round(150 * flock.displayScale)}px`);
        expect(button.height).to.equal(`${Math.round(50 * flock.displayScale)}px`);
        expect(button.color).to.equal('black');
        expect(button.background).to.equal('yellow');
        expect(button.left).to.equal('100px');
        expect(button.top).to.equal('100px');
        expect(button.isVisible).to.be.true;
      });

      it('uses the default colours for text that is not a colour', function () {
        const buttonId = flock.UIButton({
          text: 'Click Me',
          x: 100,
          y: 100,
          width: 'MEDIUM',
          textColor: 'not a colour',
          backgroundColor: 'red } body { x: y }',
          buttonId: 'myButton',
        });
        const button = flock.scene.UITexture.getControlByName(buttonId);

        expect(button.color).to.equal('white');
        expect(button.background).to.equal('blue');
      });

      it('should hide the button using the hide function', function () {
        flock.UIButton({
          text: 'Click Me',
          x: 100,
          y: 100,
          width: 'MEDIUM',
          textSize: 20,
          textColor: 'black',
          backgroundColor: 'yellow',
          buttonId: 'myButton',
        });

        flock.hide('myButton');

        const button = flock.scene.UITexture.getControlByName('myButton');
        expect(button.isVisible).to.be.false;
      });

      it('should show the button again using the show function', function () {
        flock.UIButton({
          text: 'Click Me',
          x: 100,
          y: 100,
          width: 'MEDIUM',
          textSize: 20,
          textColor: 'black',
          backgroundColor: 'yellow',
          buttonId: 'myButton',
        });

        flock.hide('myButton');
        flock.show('myButton');

        const button = flock.scene.UITexture.getControlByName('myButton');
        expect(button.isVisible).to.be.true;
      });
    });

    // UISlider Tests
    describe('UISlider function tests', function () {
      it('should create a slider with the correct min, max, and value', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({
            id: 'mySlider',
            min: 0,
            max: 100,
            value: 50,
            x: 100,
            y: 100,
          })
        );

        expect(slider).to.exist;
        expect(slider.minimum).to.equal(0);
        expect(slider.maximum).to.equal(100);
        expect(slider.value).to.equal(50);
      });

      it('should restyle min, max and value from block edits', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({ id: 'mySlider', min: 0, max: 100, value: 50, x: 100, y: 100 })
        );

        flock._restyleUIControl(slider, { min: 10, max: 20, value: 15 });

        expect(slider.minimum).to.equal(10);
        expect(slider.maximum).to.equal(20);
        expect(slider.value).to.equal(15);
      });

      it('should keep the value in range when the block narrows min or max', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({ id: 'mySlider', min: 0, max: 100, value: 80, x: 100, y: 100 })
        );

        flock._restyleUIControl(slider, { max: 50, value: 80 });
        expect(slider.value).to.equal(50);

        flock._restyleUIControl(slider, { min: 60, max: 100, value: 80 });
        expect(slider.value).to.equal(60);
      });

      it('should keep a dragged value when restyled with the same block value', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({ id: 'mySlider', min: 0, max: 100, value: 50, x: 100, y: 100 })
        );
        slider.value = 80;

        flock._restyleUIControl(slider, { value: 50, textColor: '#ff0000' });
        flock._restyleUIControl(slider, {});

        expect(slider.value).to.equal(80);
        expect(slider.color).to.equal('#ff0000');
      });

      describe('following its variable', function () {
        const makeSlider = (getValue, onChange) =>
          flock.scene.UITexture.getControlByName(
            flock.UISlider({
              id: 'boundSlider',
              min: 0,
              max: 100,
              value: 50,
              x: 100,
              y: 100,
              getValue,
              onChange,
            })
          );
        const frame = () => flock.scene.onBeforeRenderObservable.notifyObservers(flock.scene);

        it('should move the thumb when the variable changes', function () {
          let level = 50;
          const slider = makeSlider(() => level);
          level = 30;
          frame();
          expect(slider.value).to.equal(30);
          level = '75';
          frame();
          expect(slider.value).to.equal(75);
        });

        it('should not write back when code moves the thumb', function () {
          let level = 50;
          const writes = [];
          const slider = makeSlider(
            () => level,
            (v) => writes.push(v)
          );
          level = 33.333;
          frame();
          expect(slider.value).to.be.closeTo(33.333, 1e-9);
          expect(writes).to.deep.equal([]);
        });

        it('should stop the thumb at the end without changing the variable', function () {
          let level = 50;
          const writes = [];
          const slider = makeSlider(
            () => level,
            (v) => writes.push(v)
          );
          level = 150;
          frame();
          frame();
          expect(slider.value).to.equal(100);
          expect(level).to.equal(150);
          expect(writes).to.deep.equal([]);
        });

        it('should still report drags', function () {
          const writes = [];
          const slider = makeSlider(
            () => 50,
            (v) => writes.push(v)
          );
          slider.value = 20;
          expect(writes).to.deep.equal([20]);
        });

        it('should ignore values that are not numbers', function () {
          let level = 40;
          const slider = makeSlider(() => level);
          frame();
          for (const value of ['hello', '', undefined, null, true, NaN, { valueOf: () => 10 }]) {
            level = value;
            frame();
            expect(slider.value).to.equal(40);
          }
        });

        it('should ignore a getter that throws', function () {
          let fail = false;
          let level = 50;
          const slider = makeSlider(() => {
            if (fail) throw new Error('not declared');
            return level;
          });
          fail = true;
          expect(frame).to.not.throw();
          fail = false;
          level = 10;
          frame();
          expect(slider.value).to.equal(10);
        });

        it('should stop following when disposed or replaced', function () {
          let calls = 0;
          const count = () => {
            calls++;
            return 50;
          };
          makeSlider(count);
          makeSlider(count);
          frame();
          expect(calls).to.equal(1);
          flock.scene.UITexture.getControlByName('boundSlider').dispose();
          frame();
          expect(calls).to.equal(1);
        });
      });

      it('should use MEDIUM dimensions by default', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({
            id: 'mySlider',
            min: 0,
            max: 10,
            value: 5,
            x: 100,
            y: 100,
          })
        );

        // MEDIUM size (200x30) scaled by displayScale
        expect(slider.width).to.equal(`${Math.round(200 * flock.displayScale)}px`);
        expect(slider.height).to.equal(`${Math.round(30 * flock.displayScale)}px`);
      });

      it('should use SMALL dimensions when specified', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({
            id: 'mySlider',
            min: 0,
            max: 10,
            value: 5,
            x: 100,
            y: 100,
            size: 'SMALL',
          })
        );

        // SMALL size (100x20) scaled by displayScale
        expect(slider.width).to.equal(`${Math.round(100 * flock.displayScale)}px`);
        expect(slider.height).to.equal(`${Math.round(20 * flock.displayScale)}px`);
      });

      it('should apply the specified colors', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({
            id: 'mySlider',
            min: 0,
            max: 10,
            value: 5,
            x: 100,
            y: 100,
            textColor: 'blue',
            backgroundColor: 'lightgray',
          })
        );

        expect(slider.color).to.equal('blue');
        expect(slider.background).to.equal('lightgray');
      });

      it('should use right alignment for negative x', function () {
        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({
            id: 'mySlider',
            min: 0,
            max: 10,
            value: 5,
            x: -100,
            y: 100,
          })
        );

        expect(slider.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_RIGHT);
      });

      it('should reuse and update an existing slider', function () {
        flock.UISlider({
          id: 'mySlider',
          min: 0,
          max: 10,
          value: 5,
          x: 100,
          y: 100,
        });

        const slider = flock.scene.UITexture.getControlByName(
          flock.UISlider({
            id: 'mySlider',
            min: 0,
            max: 20,
            value: 15,
            x: 100,
            y: 100,
          })
        );

        expect(slider.minimum).to.equal(0);
        expect(slider.maximum).to.equal(20);
        expect(slider.value).to.equal(15);
        // Only one slider with this id should exist
        expect(flock.scene.UITexture.getControlByName('mySlider')).to.equal(slider);
      });

      it('should return the slider id', function () {
        expect(flock.UISlider({ id: 'mySlider', min: 0, max: 10, value: 5, x: 0, y: 0 })).to.equal(
          'mySlider'
        );
      });

      it('should call onChange with only the new value', function () {
        const calls = [];
        const id = flock.UISlider({
          id: 'mySlider',
          min: 0,
          max: 10,
          value: 5,
          x: 0,
          y: 0,
          onChange: (...args) => calls.push(args),
        });

        flock.scene.UITexture.getControlByName(id).value = 7;

        expect(calls).to.deep.equal([[7]]);
      });
    });

    // UIInput Tests
    describe('UIInput function tests', function () {
      it('should create an input and submit button in START mode', async function () {
        const inputId = await flock.UIInput({
          text: 'Enter name',
          x: 100,
          y: 100,
          id: 'myInput',
          mode: 'START',
        });

        const input = flock.scene.UITexture.getControlByName(inputId);
        const button = flock.scene.UITexture.getControlByName(`submit_${inputId}`);

        expect(input).to.exist;
        expect(button).to.exist;
      });

      it('should set the placeholder text on the input', async function () {
        await flock.UIInput({
          text: 'Enter name',
          x: 100,
          y: 100,
          id: 'myInput',
          mode: 'START',
        });

        const input = flock.scene.UITexture.getControlByName('myInput');
        expect(input.placeholderText).to.equal('Enter name');
      });

      it('centres the input and submit button as one unit', async function () {
        await flock.UIInput({
          text: 'Enter name',
          x: 0,
          y: 0,
          id: 'myInput',
          mode: 'START',
          hAlign: 'CENTER',
          vAlign: 'CENTER',
        });
        const input = flock.scene.UITexture.getControlByName('myInput');
        const button = flock.scene.UITexture.getControlByName('submit_myInput');
        const px = (value) => parseFloat(value);
        const pairLeft = px(input.left) - px(input.width) / 2;
        const pairRight = px(button.left) + px(button.width) / 2;
        expect(input.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER);
        expect(button.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_CENTER);
        expect(pairLeft + pairRight).to.be.closeTo(0, 0.5);
      });

      it('keeps the submit button on the right edge for a negative x', async function () {
        await flock.UIInput({ text: 'Enter name', x: -10, y: 0, id: 'myInput', mode: 'START' });
        const input = flock.scene.UITexture.getControlByName('myInput');
        const button = flock.scene.UITexture.getControlByName('submit_myInput');
        expect(button.horizontalAlignment).to.equal(flock.GUI.Control.HORIZONTAL_ALIGNMENT_RIGHT);
        expect(button.left).to.equal('-10px');
        expect(parseFloat(input.left)).to.be.below(-10 - parseFloat(button.width));
      });

      it('should apply colors and font size to the input', async function () {
        await flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
          fontSize: 18,
          textColor: 'red',
          backgroundColor: 'lightyellow',
          mode: 'START',
        });

        const input = flock.scene.UITexture.getControlByName('myInput');
        expect(input.color).to.equal('red');
        expect(input.background).to.equal('lightyellow');
        expect(input.fontSize).to.equal(`${Math.round(18 * flock.displayScale)}px`);
      });

      it('copies valid colours to the screen reader input', async function () {
        await flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
          textColor: 'red',
          backgroundColor: 'lightyellow',
          mode: 'START',
        });

        const twin = document.querySelector('input[data-flock-twin="myInput"]');
        expect(twin.style.color).to.equal('red');
        expect(twin.style.background).to.include('lightyellow');
      });

      it('uses the default colours for text that is not a colour', async function () {
        await flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
          textColor: 'not a colour',
          backgroundColor: 'blue; width: 100vw',
          mode: 'START',
        });

        const input = flock.scene.UITexture.getControlByName('myInput');
        expect(input.color).to.equal('black');
        expect(input.background).to.equal('white');
      });

      it('reads hex without a hash and the first colour of a list', async function () {
        await flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
          textColor: 'ff0000',
          backgroundColor: ['#00ff00', '#0000ff'],
          mode: 'START',
        });

        const input = flock.scene.UITexture.getControlByName('myInput');
        expect(input.color).to.equal('#ff0000');
        expect(input.background).to.equal('#00ff00');
      });

      it('keeps colour text from adding page styles', async function () {
        await flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
          textColor: 'red } body { outline: 3px dotted red } x {',
          backgroundColor: 'blue; width: 100vw',
          mode: 'START',
        });

        const twin = document.querySelector('input[data-flock-twin="myInput"]');
        expect(getComputedStyle(document.body).outlineStyle).to.not.equal('dotted');
        expect(twin.style.width).to.not.equal('100vw');
      });

      it('should use MEDIUM dimensions by default', async function () {
        await flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
          mode: 'START',
        });

        const input = flock.scene.UITexture.getControlByName('myInput');
        // MEDIUM size (300x50) scaled by displayScale
        expect(input.width).to.equal(`${Math.round(300 * flock.displayScale)}px`);
        expect(input.height).to.equal(`${Math.round(50 * flock.displayScale)}px`);
      });

      it('should position the submit button to the right of the input', async function () {
        await flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
          mode: 'START',
        });

        const button = flock.scene.UITexture.getControlByName('submit_myInput');
        // x (100) + scaled MEDIUM input width (300) + scaled spacing (10), each
        // scaled by displayScale and rounded to match the UIInput layout maths.
        const scaledInputWidth = Math.round(300 * flock.displayScale);
        const scaledSpacing = Math.round(10 * flock.displayScale);
        expect(button.left).to.equal(`${100 + scaledInputWidth + scaledSpacing}px`);
        expect(button.top).to.equal('100px');
      });

      it('should resolve with the input text when submit button is clicked', async function () {
        const promise = flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
        });

        const input = flock.scene.UITexture.getControlByName('myInput');
        const button = flock.scene.UITexture.getControlByName('submit_myInput');

        input.text = 'hello';
        button.onPointerUpObservable.notifyObservers(null);

        const result = await promise;
        expect(result).to.equal('hello');
      });

      it('should resolve with the input text when Enter is pressed', async function () {
        const promise = flock.UIInput({
          text: 'placeholder',
          x: 100,
          y: 100,
          id: 'myInput',
        });

        const input = flock.scene.UITexture.getControlByName('myInput');

        input.text = 'world';
        input.onKeyboardEventProcessedObservable.notifyObservers({
          type: 'keydown',
          key: 'Enter',
        });

        const result = await promise;
        expect(result).to.equal('world');
      });
    });
  });
}
