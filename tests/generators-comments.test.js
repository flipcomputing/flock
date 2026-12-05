import { expect } from 'chai';
import * as Blockly from 'blockly';
import { javascriptGenerator } from 'blockly/javascript';
import { defineGenerators } from '../generators/generators.js';
import { defineTextBlocks } from '../blocks/text.js';
import { generateWorkspaceCode } from '../blocks/sectionContainment.js';
import { isProjectLoading, setProjectLoading } from '../main/projectLoading.js';

export function runCommentGeneratorTests() {
  describe('generators/generators-comments @commentgenerators', function () {
    let workspace;
    let savedLoadingCode;

    before(function () {
      if (!Blockly.Blocks['comment']) defineTextBlocks();
      if (!javascriptGenerator.forBlock['comment']) defineGenerators();
    });

    beforeEach(function () {
      savedLoadingCode = isProjectLoading();
      setProjectLoading(true);
      workspace = new Blockly.Workspace();
    });

    afterEach(function () {
      workspace.dispose();
      setProjectLoading(savedLoadingCode);
    });

    const run = (blocks, workspaceComments, variables) => {
      Blockly.serialization.workspaces.load(
        {
          blocks: { languageVersion: 0, blocks },
          ...(workspaceComments && { workspaceComments }),
          ...(variables && { variables }),
        },
        workspace
      );
      const code = generateWorkspaceCode(workspace, javascriptGenerator);
      const ran = [];
      new Function('INJECTED', code)(() => ran.push('INJECTED'));
      return { code, ran };
    };

    const breaks = [
      ['a carriage return', '\r'],
      ['a line separator', String.fromCharCode(0x2028)],
      ['a paragraph separator', String.fromCharCode(0x2029)],
      ['a CRLF', '\r\n'],
      ['a newline', '\n'],
    ];

    for (const [label, sep] of breaks) {
      describe(`with ${label}`, function () {
        it('should leave an attached block comment out of the code', function () {
          const { code, ran } = run([
            { type: 'math_number', fields: { NUM: 1 }, icons: { comment: { text: `hi${sep}INJECTED()` } } },
          ]);
          expect(ran).to.deep.equal([]);
          expect(code).to.not.include('INJECTED');
          expect(code).to.not.include('hi');
        });

        it('should leave a comment on a nested block out of the code', function () {
          const { code, ran } = run([
            {
              type: 'math_arithmetic',
              fields: { OP: 'ADD' },
              inputs: {
                A: {
                  block: {
                    type: 'math_number',
                    fields: { NUM: 1 },
                    icons: { comment: { text: `hi${sep}INJECTED()` } },
                  },
                },
                B: { block: { type: 'math_number', fields: { NUM: 2 } } },
              },
            },
          ]);
          expect(ran).to.deep.equal([]);
          expect(code).to.not.include('INJECTED');
        });

        it('should leave workspace comments out of the code', function () {
          const { code, ran } = run(
            [{ type: 'math_number', fields: { NUM: 1 } }],
            [{ id: 'note', x: 0, y: 0, text: `hi${sep}INJECTED()` }]
          );
          expect(workspace.getTopComments()).to.have.length(1);
          expect(ran).to.deep.equal([]);
          expect(code).to.not.include('INJECTED');
        });

        it('should generate nothing for a comment block', function () {
          const { code, ran } = run([
            {
              type: 'comment',
              inputs: {
                COMMENT: { block: { type: 'text_multiline', fields: { TEXT: `hi${sep}INJECTED()` } } },
              },
            },
          ]);
          expect(ran).to.deep.equal([]);
          expect(code).to.not.include('INJECTED');
        });
      });
    }

    it('should generate nothing for a comment block holding a non-text block', function () {
      const { code, ran } = run([
        {
          type: 'comment',
          inputs: {
            COMMENT: {
              block: {
                type: 'text_join',
                extraState: { itemCount: 1 },
                inputs: { ADD0: { block: { type: 'text', fields: { TEXT: 'INJECTED' } } } },
              },
            },
          },
        },
      ]);
      expect(ran).to.deep.equal([]);
      expect(code).to.not.include('INJECTED');
    });

    it('should still generate the blocks after a commented block', function () {
      const { code } = run([
        {
          type: 'comment',
          inputs: { COMMENT: { block: { type: 'text_multiline', fields: { TEXT: 'note' } } } },
          next: {
            block: {
              type: 'variables_set',
              icons: { comment: { text: 'note' } },
              fields: { VAR: { id: 'v1' } },
              inputs: { VALUE: { block: { type: 'math_number', fields: { NUM: 42 } } } },
            },
          },
        },
      ], undefined, [{ name: 'total', id: 'v1' }]);
      expect(code).to.include('total = 42');
      expect(code).to.not.include('note');
    });
  });
}
