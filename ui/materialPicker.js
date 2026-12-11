import * as Blockly from 'blockly';
import { FieldGridDropdown } from '@blockly/field-grid-dropdown';
import { materialChoices, normaliseMaterial } from '../api/tables.js';

const COLUMNS = 4;
const STYLE = 'materials_blocks';
const ABOVE_CLASS = 'flock-dropdown-above-overlays';

const options = () =>
  materialChoices().map((name) => [
    { src: `./textures/${name}.png`, width: 50, height: 50, alt: name },
    name,
  ]);

// The material block's texture dropdown, opened under a table cell instead
// of a block field. Blockly needs a block while it opens the dropdown, so the
// field lends it the main workspace only for that moment.
class CellGridDropdown extends FieldGridDropdown {
  constructor(value, anchor, workspace, onClosed) {
    super(options, undefined, { columns: COLUMNS });
    this.setValue(value);
    this.anchor = anchor;
    this.workspace = workspace;
    this.onClosed = onClosed;
    this.opening = false;
    this.picked = null;
  }

  setValue(value, fireChangeEvent) {
    if (this.onClosed) this.picked = value;
    super.setValue(value, fireChangeEvent);
  }

  getSourceBlock() {
    return this.opening ? { workspace: this.workspace, RTL: this.workspace.RTL } : null;
  }

  getScaledBBox() {
    const rect = this.anchor.getBoundingClientRect();
    const { scrollX, scrollY } = window;
    return new Blockly.utils.Rect(
      rect.top + scrollY,
      rect.bottom + scrollY,
      rect.left + scrollX,
      rect.right + scrollX
    );
  }

  getColours() {
    try {
      const style = this.workspace.getRenderer().getConstants().getBlockStyle(STYLE);
      return { primary: style.colourPrimary, border: style.colourTertiary };
    } catch {
      return null;
    }
  }

  open() {
    this.opening = true;
    try {
      this.showEditor_();
    } finally {
      this.opening = false;
    }
    const dropdown = Blockly.DropDownDiv.getContentDiv().parentElement;
    dropdown?.classList.add(ABOVE_CLASS);
    Blockly.DropDownDiv.setBoundsElement(document.body);
    Blockly.DropDownDiv.repositionForWindowResize();
  }

  // The grid picks by hiding the dropdown and then setting the value, so the
  // pick is read once that has happened; closing without a pick leaves it
  // null. There is no field on a block to update, so FieldDropdown's own
  // clean-up is skipped.
  dropdownDispose_() {
    this.grid = null;
    Blockly.DropDownDiv.getContentDiv().parentElement?.classList.remove(ABOVE_CLASS);
    setTimeout(() => this.onClosed?.(this.picked));
  }
}

export function openMaterialPicker({ anchor, value = '', onPick, onClose }) {
  const workspace = window.mainWorkspace ?? Blockly.getMainWorkspace();
  if (!workspace) return null;
  const current = normaliseMaterial(value);
  const start = current ?? materialChoices()[0];
  const field = new CellGridDropdown(start, anchor, workspace, (picked) => {
    if (picked !== null && picked !== current) onPick?.(picked);
    onClose?.();
  });
  field.open();
  return {
    close() {
      Blockly.DropDownDiv.hideIfOwner(field, true);
    },
  };
}
