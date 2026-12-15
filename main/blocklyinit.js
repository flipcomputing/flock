import * as Blockly from 'blockly';
import { WorkspaceSearch } from '@blockly/plugin-workspace-search';
import { ScrollOptions } from '@blockly/plugin-scroll-options';
import * as BlockDynamicConnection from '@blockly/block-dynamic-connection';
import { initializeTheme } from './themes.js';
import { translate } from './translation.js';
import { focusRememberedWorkspaceNode } from './workspaceFocus.js';
import { setBlockHintsSuppressed } from '../ui/blockHint.js';
import {
  matchBlockDefinitions,
  indexesFieldValues,
  PROCEDURE_SEARCH_BLOCKS,
  procedureDefDefaultFields,
} from './blocksearch.js';
import {
  options,
  defineBlocks,
  handleBlockDelete,
  CustomZelosRenderer,
  applyInputAriaLabels,
  queueDisclosureSync,
} from '../blocks/blocks';
import { defineBaseBlocks } from '../blocks/base';
import { defineShapeBlocks } from '../blocks/shapes';
import { definePrefabBlocks, prefabFlyoutItems } from '../blocks/prefabs';
import { defineSceneBlocks } from '../blocks/scene.js';
import { defineModelBlocks } from '../blocks/models.js';
import { defineEffectsBlocks } from '../blocks/effects.js';
import { defineCameraBlocks } from '../blocks/camera.js';
import { defineXRBlocks } from '../blocks/xr.js';
import { defineEventsBlocks } from '../blocks/events.js';
import { definePhysicsBlocks } from '../blocks/physics.js';
import { defineConnectBlocks } from '../blocks/connect.js';
import { defineModifyBlocks } from '../blocks/modify.js';
import { defineTransformBlocks } from '../blocks/transform.js';
import {
  defineControlBlocks,
  separateClashingPills,
  separateNestedLoopVariables,
} from '../blocks/control.js';
import { defineSectionBlock } from '../blocks/section.js';
import { defineConditionBlocks } from '../blocks/condition.js';
import { defineAnimateBlocks } from '../blocks/animate.js';
import { defineSoundBlocks } from '../blocks/sound.js';
import { defineMaterialsBlocks } from '../blocks/materials.js';
import { defineColourBlocks } from '../blocks/colour.js';
import { installContrastWarnings } from '../blocks/colourcontrast.js';
import { installAnimationWarnings } from '../blocks/animationWarnings.js';
import { defineSensingBlocks } from '../blocks/sensing.js';
import { defineTextBlocks } from '../blocks/text.js';
import { defineVariableMonitorBlocks } from '../blocks/variableMonitor.js';
import { showVariableShadows } from '../blocks/monitorOptions.js';
import {
  defineTableBlocks,
  installTableColumnRenames,
  installTableColumnWarnings,
  installTableValueWarnings,
  tableColumnInfo,
} from '../blocks/tables.js';
import { installTableLiveSync } from '../ui/tableLiveSync.js';
import { defineUnknownBlock } from '../blocks/unknownBlock.js';
import {
  localVariableIds,
  refusesLoopHeaderDrop,
  unavailableVariableUses,
} from '../blocks/variableScope.js';
import { handleRecentObjectEvent } from '../blocks/variableNames.js';
import { localVariableBlock, tableFlyoutBlocks } from '../toolbox.js';
import { defineGenerators } from '../generators/generators.js';
import { patchWarningIconSize } from './customWarningIcon.js';
import { initContextMenus, duplicateAndAttach } from '../ui/contextmenu.js';
import { initListReorder } from '../ui/listReorder.js';
import {
  applyBlockLockState,
  stripLockState,
  isBlockLocked,
  setBlockLocked,
} from '../ui/blocklyutil.js';
import { installDropdownTypeahead } from './dropdownTypeahead.js';
import { svgIcon } from '../ui/dom.js';

// Priority 0 — below the 'blocks' serializer's 20, so blocks exist before locks are re-applied.
if (!Blockly.serialization.registry.getClass?.('flockLock')) {
  Blockly.serialization.registry.register('flockLock', {
    priority: 0,
    save(ws) {
      const ids = ws
        .getAllBlocks(false)
        .filter((b) => b.locked && !b.isShadow())
        .map((b) => b.id);
      return ids.length ? ids : undefined;
    },
    load(state, ws) {
      // Apply per block rather than re-cascading from a root: the tree may have gained
      // blocks since locking (e.g. a duplicate), and those must not be swept into the lock.
      for (const id of state || []) {
        const b = ws.getBlockById(id);
        if (b) applyBlockLockState(b, true);
      }
    },
    clear() {},
  });
}

// Blockly v13 moved variable methods off the workspace onto VariableMap/Variables.
// @blockly/block-plus-minus still calls them as workspace methods, so shim them back.
{
  const proto = Blockly.Workspace.prototype;
  if (!proto.getVariableUsesById)
    proto.getVariableUsesById = function (id) {
      return Blockly.Variables.getVariableUsesById(this, id);
    };
  if (!proto.getVariable)
    proto.getVariable = function (name, opt_type) {
      return this.getVariableMap().getVariable(name, opt_type);
    };
  if (!proto.getVariableById)
    proto.getVariableById = function (id) {
      return this.getVariableMap().getVariableById(id);
    };
  if (!proto.createVariable)
    proto.createVariable = function (name, opt_type, opt_id) {
      return this.getVariableMap().createVariable(name, opt_type, opt_id);
    };
  if (!proto.renameVariableById)
    proto.renameVariableById = function (id, newName) {
      const model = this.getVariableMap().getVariableById(id);
      if (model) this.getVariableMap().renameVariable(model, newName);
    };
  if (!proto.deleteVariableById)
    proto.deleteVariableById = function (id) {
      const model = this.getVariableMap().getVariableById(id);
      if (model) this.getVariableMap().deleteVariable(model);
    };
}

// Blocks may carry an `ariaLabels` map (keyed by input name) in their jsonInit definition to
// override or suppress per-input labels; jsonInit itself ignores the key.
//
// They may also carry an `inputHints` map (input name -> tooltip), stashed here for
// applyInputHint (blocks/blocks.js) to apply to that slot's occupant.
{
  const originalJsonInit = Blockly.Block.prototype.jsonInit;
  Blockly.Block.prototype.jsonInit = function (json) {
    originalJsonInit.call(this, json);
    applyInputAriaLabels(this, json && json.ariaLabels);
    if (json && json.inputHints) this.inputHints = json.inputHints;
  };
}

{
  const proto = Blockly.Gesture.prototype;
  for (const name of ['handleUp', 'cancel']) {
    const original = proto[name];
    proto[name] = function (...args) {
      try {
        return original.apply(this, args);
      } catch (error) {
        this.dispose();
        throw error;
      }
    };
  }
}

// Prefix a simple reporter's field with its parent slot label ("x, number: 0") in
// recomputeAriaContext, NOT computeAriaLabel — the parent would then say the slot twice.
{
  // Which label, and whether to set one at all, is decided in applyInputAriaLabels.
  const parentSlotLabel = (field) => {
    const block = field.getSourceBlock?.();
    if (!block || !block.isSimpleReporter?.() || block.getFullBlockField?.() !== field) {
      return null;
    }
    const conn =
      block.outputConnection?.targetConnection ?? block.previousConnection?.targetConnection;
    return conn?.getParentInput?.()?.getAriaLabelText?.() ?? null;
  };
  // Wrap every prototype owning recomputeAriaContext: Field, FieldInput (base of
  // FieldTextInput/FieldNumber, not exported — hence the prototype-chain hop), FieldDropdown
  // (→ FieldVariable), FieldCheckbox. They chain to super, hence the re-entrancy guard below.
  const textInputProto = Blockly.FieldTextInput?.prototype;
  const candidateProtos = [
    Blockly.Field?.prototype,
    textInputProto && Object.getPrototypeOf(textInputProto), // FieldInput
    textInputProto,
    Blockly.FieldDropdown?.prototype,
    Blockly.FieldCheckbox?.prototype,
  ];
  const ariaProtos = [
    ...new Set(candidateProtos.filter((p) => p && Object.hasOwn(p, 'recomputeAriaContext'))),
  ];
  for (const proto of ariaProtos) {
    const original = proto.recomputeAriaContext;
    proto.recomputeAriaContext = function () {
      if (this._ariaSlotInProgress) return original.call(this);
      this._ariaSlotInProgress = true;
      try {
        const inTree = original.call(this);
        const slot = parentSlotLabel(this);
        if (inTree && slot) {
          const el = this.getFocusableElement?.();
          const current = el?.getAttribute?.('aria-label');
          const prefix = `${slot}, `;
          // v13.1.0 may already have applied this prefix natively — guard against
          // doubling it ("hair, hair, color: Red").
          if (el && current && !current.startsWith(prefix)) {
            el.setAttribute('aria-label', `${prefix}${current}`);
          }
        }
        return inTree;
      } finally {
        this._ariaSlotInProgress = false;
      }
    };
  }
}

installDropdownTypeahead();

let workspace = null;
export { workspace };

export function installWorkspaceJumpDebug(workspace) {
  if (!workspace || workspace.__jumpDebugInstalled) return;
  workspace.__jumpDebugInstalled = true;

  let lastFieldEdit = null;
  workspace.addChangeListener((event) => {
    if (event?.type === Blockly.Events.BLOCK_CHANGE && event?.element === 'field') {
      lastFieldEdit = {
        timestamp: performance.now(),
      };
    }
  });

  // The Mod+. keyword-block shortcut (main/blockhandling.js, blocks/blocks.js)
  // usually places its block where it's already visible (viewport center, the
  // connection the cursor was on, or wherever the placeholder it replaces
  // was) and calls this synchronously, so the focus that follows doesn't
  // normally need to scroll. A change-listener can't stand in for this:
  // Blockly fires BLOCK_CREATE on a deferred setTimeout(0), which is too late
  // — the focus-driven scroll it needs to suppress can happen first.
  //
  // "Usually", not always — a chosen block can be much bigger than the
  // placeholder it replaces and end up genuinely off-screen, so the block is
  // recorded too: the scroll override below only suppresses the jump when
  // this block turns out to already be fully in view.
  let lastKeywordBlockCreated = null;
  workspace.markKeywordBlockCreated = function (block) {
    lastKeywordBlockCreated = {
      timestamp: performance.now(),
      block: block ?? null,
    };
  };

  function isBlockFullyVisible(ws, block) {
    if (!block || block.isDisposed?.()) return true;
    const rect = block.getBoundingRectangle?.();
    if (!rect) return true;
    const view = ws.getMetricsManager().getViewMetrics(true);
    return (
      rect.left >= view.left &&
      rect.top >= view.top &&
      rect.right <= view.left + view.width &&
      rect.bottom <= view.top + view.height
    );
  }

  // Also treat a direct tap on the canvas as a field interaction, so the jump is
  // suppressed on the tap that opens a field editor, not just after it closes.
  let lastCanvasPointerDown = null;
  const parentSvg = workspace.getParentSvg?.();
  if (parentSvg) {
    parentSvg.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target.closest?.('.blocklyFlyout, .blocklyToolboxDiv')) return;
        lastCanvasPointerDown = { timestamp: performance.now() };
      },
      true
    );
  }

  const workspaceScroll = workspace.scroll?.bind(workspace);
  if (workspaceScroll) {
    workspace.scroll = function (...args) {
      const beforeX = this.scrollX;
      const requestedX = args[0];
      const msSinceFieldEdit = lastFieldEdit
        ? Math.round(performance.now() - lastFieldEdit.timestamp)
        : null;
      const msSinceCanvasPointerDown = lastCanvasPointerDown
        ? Math.round(performance.now() - lastCanvasPointerDown.timestamp)
        : null;
      const msSinceKeywordBlockCreated = lastKeywordBlockCreated
        ? Math.round(performance.now() - lastKeywordBlockCreated.timestamp)
        : null;
      const largeHorizontalJump =
        typeof requestedX === 'number' && Math.abs(requestedX - beforeX) > 100;
      const recentFieldInteraction =
        (typeof msSinceFieldEdit === 'number' && msSinceFieldEdit < 1500) ||
        (typeof msSinceCanvasPointerDown === 'number' && msSinceCanvasPointerDown < 800);
      const recentKeywordBlockCreation =
        typeof msSinceKeywordBlockCreated === 'number' && msSinceKeywordBlockCreated < 1500;
      // Confirm this scroll is actually chasing the block we created, not
      // some other off-screen block the user focused in the meantime (e.g. by
      // navigating away within the window) — otherwise that block's own
      // legitimate scroll-into-view would be swallowed too.
      const focusIsTrackedBlock =
        recentKeywordBlockCreation &&
        lastKeywordBlockCreated.block != null &&
        Blockly.getFocusManager?.()?.getFocusedNode?.() === lastKeywordBlockCreated.block;
      const mightSuppress = focusIsTrackedBlock || (recentFieldInteraction && largeHorizontalJump);
      if (!mightSuppress) return workspaceScroll(...args);

      const fromFocusScroll = (new Error().stack?.split('\n').slice(1, 7) ?? []).some(
        (line) => line.includes('scrollBoundsIntoView') || line.includes('onNodeFocus')
      );

      if (fromFocusScroll && focusIsTrackedBlock && isBlockFullyVisible(this, lastKeywordBlockCreated.block)) {
        // The block is already fully in view (viewport center, the
        // connection/selection the shortcut used, or wherever the block it
        // replaced was), so the focus that follows it shouldn't scroll on
        // either axis. But if it genuinely doesn't fit — a chosen block much
        // larger than the placeholder it replaced, say — fall through and let
        // the scroll bring it into view as normal.
        // Used up: a later scroll in this same window is for something else.
        lastKeywordBlockCreated = null;
        return;
      }

      if (fromFocusScroll && recentFieldInteraction && largeHorizontalJump) {
        // Keep X pinned (suppress the unwanted jump) but still apply Y —
        // scrollBoundsIntoView bundles both into one call, and a wanted
        // vertical correction shouldn't be dropped along with the horizontal one.
        const requestedY = args[1];
        return workspaceScroll(beforeX, typeof requestedY === 'number' ? requestedY : this.scrollY);
      }

      return workspaceScroll(...args);
    };
  }
}

export function initializeBlocks() {
  defineBaseBlocks();
  defineBlocks();
  defineSceneBlocks();
  defineModelBlocks();
  defineShapeBlocks();
  definePrefabBlocks();
  defineEffectsBlocks();
  defineCameraBlocks();
  defineXRBlocks();
  defineEventsBlocks();
  definePhysicsBlocks();
  defineConnectBlocks();
  defineModifyBlocks();
  defineTransformBlocks();
  defineControlBlocks();
  defineSectionBlock();
  defineConditionBlocks();
  defineAnimateBlocks();
  defineSoundBlocks();
  defineMaterialsBlocks();
  defineColourBlocks();
  defineSensingBlocks();
  defineTextBlocks();
  defineVariableMonitorBlocks();
  defineTableBlocks();
  defineUnknownBlock();
  defineGenerators();
}

Blockly.utils.colour.setHsvSaturation(0.3); // 0 (inclusive) to 1 (exclusive), defaulting to 0.45
Blockly.utils.colour.setHsvValue(0.85); // 0 (inclusive) to 1 (exclusive), defaulting to 0.65

const MODE = { IF: 'IF', ELSEIF: 'ELSEIF', ELSE: 'ELSE' };

function installLoopHeaderDropCheck(workspace) {
  const checker = workspace.connectionChecker;
  const doDragChecks = checker.doDragChecks.bind(checker);
  checker.doDragChecks = (a, b, distance) =>
    doDragChecks(a, b, distance) && !refusesLoopHeaderDrop(a, b);
}

export function initializeIfClauseConnectionChecker(workspace) {
  const connectionChecker = workspace.connectionChecker;

  // Store the original doTypeChecks method
  const originalDoTypeChecks = connectionChecker.doTypeChecks.bind(connectionChecker);

  function isRealBlock(block) {
    return !!block && !(typeof block.isInsertionMarker === 'function' && block.isInsertionMarker());
  }

  function realTargetBlock(connection) {
    const t = connection?.targetBlock?.();
    return isRealBlock(t) ? t : null;
  }

  function realNext(block) {
    return realTargetBlock(block?.nextConnection);
  }

  function realPrev(block) {
    return realTargetBlock(block?.previousConnection);
  }

  // Helper function to get all blocks in a stack (excluding insertion markers)
  function getAllBlocksInStack(block) {
    const blocks = [block];
    let current = block;

    while (current?.nextConnection) {
      const next = realNext(current);
      if (!next) break;
      blocks.push(next);
      current = next;
    }

    return blocks;
  }

  // Helper function to check if a block or its descendants contain if_clause blocks
  function hasIfClauseInStack(block) {
    const stack = getAllBlocksInStack(block);
    // Check if any block after the first one is an if_clause
    for (let i = 1; i < stack.length; i++) {
      if (stack[i].type === 'if_clause') {
        return true;
      }
    }
    return false;
  }

  // Helper function to check if a connection is a statement input (like DO)
  function isStatementInputConnection(connection) {
    const block = connection.getSourceBlock();
    for (let i = 0; i < block.inputList.length; i++) {
      const input = block.inputList[i];
      if (
        input.type === Blockly.inputs.inputTypes.VALUE ||
        input.type === Blockly.inputs.inputTypes.DUMMY
      ) {
        continue;
      }
      if (input.connection === connection) {
        return true;
      }
    }
    return false;
  }

  // Override the doTypeChecks method
  connectionChecker.doTypeChecks = function (a, b) {
    // First do the standard type checking
    if (!originalDoTypeChecks(a, b)) {
      return false;
    }

    // Get the blocks involved
    const blockA = a.getSourceBlock();
    const blockB = b.getSourceBlock();

    // A block with check=null on its own connection (e.g. a toggled 'forever')
    // wildcard-matches everything, so a check-type mismatch alone can't stop it
    // from connecting to the section's otherwise-never-connected DO input.
    const isSectionDo = (block, connection) =>
      block.type === 'section' && block.getInput?.('DO')?.connection === connection;
    if (isSectionDo(blockA, a) || isSectionDo(blockB, b)) {
      return false;
    }

    // Check if either block is an if_clause
    const aIsIfClause = blockA.type === 'if_clause';
    const bIsIfClause = blockB.type === 'if_clause';

    if (!aIsIfClause && !bIsIfClause) {
      return true; // Neither is if_clause, allow
    }

    // Determine the type of connection
    let movingBlock, targetBlock, targetConnection;

    if (a.type === Blockly.PREVIOUS_STATEMENT && b.type === Blockly.NEXT_STATEMENT) {
      movingBlock = blockA;
      targetBlock = blockB;
      targetConnection = b;
    } else if (a.type === Blockly.NEXT_STATEMENT && b.type === Blockly.PREVIOUS_STATEMENT) {
      movingBlock = blockB;
      targetBlock = blockA;
      targetConnection = a;
    } else {
      return true; // Not a statement connection
    }

    // Check if target connection is a statement input (like DO)
    const isTargetStatementInput = isStatementInputConnection(targetConnection);

    if (isTargetStatementInput) {
      // This is connecting into a statement input (like DO)
      // ELSEIF and ELSE cannot go inside DO blocks
      if (movingBlock.type === 'if_clause') {
        const movingMode = movingBlock.getFieldValue('MODE');
        if (movingMode === MODE.ELSEIF || movingMode === MODE.ELSE) {
          return false;
        }
      }
      // Everything else (including IF) is allowed in statement inputs
      return true;
    }

    // This is a chain connection (previous connecting to next)
    const connectingToNext = targetConnection === targetBlock.nextConnection;
    const movingIsIfClause = movingBlock.type === 'if_clause';
    const targetIsIfClause = targetBlock.type === 'if_clause';

    // If moving block is if_clause, validate its rules
    if (movingIsIfClause) {
      const movingMode = movingBlock.getFieldValue('MODE');
      const movingHasIfClauseBelow = hasIfClauseInStack(movingBlock);

      // IF blocks can connect anywhere (they start a new chain)
      if (movingMode === MODE.IF) {
        return true;
      }

      // Where a rule checks isDragging(), it rejects only mid-drag (visual feedback) and lets
      // validateIfClausePositions disable the block in-place instead; other rules reject outright.
      if (connectingToNext) {
        // Moving block is connecting AFTER target

        if (targetIsIfClause) {
          const targetMode = targetBlock.getFieldValue('MODE');

          // Rule 1: nothing can connect after ELSE.
          if (targetMode === MODE.ELSE) {
            if (workspace.isDragging()) return false;
          }

          // Rule 2: ELSE cannot connect if it has if_clause blocks after it
          if (movingMode === MODE.ELSE && movingHasIfClauseBelow) {
            return false;
          }

          // Rule 3: ELSE cannot be inserted mid-chain.
          const targetHasNext = realNext(targetBlock);
          if (targetHasNext && targetHasNext.type === 'if_clause' && movingMode === MODE.ELSE) {
            if (workspace.isDragging()) return false;
          }
        } else {
          // Target is NOT if_clause: ELSEIF/ELSE need an if_clause predecessor.
          if (movingMode === MODE.ELSEIF || movingMode === MODE.ELSE) {
            if (workspace.isDragging()) return false;
          }
        }
      } else {
        // Moving block is connecting BEFORE target

        if (targetIsIfClause) {
          // Rule 1: ELSE cannot connect if it has if_clause blocks after it
          if (movingMode === MODE.ELSE && movingHasIfClauseBelow) {
            return false;
          }

          // Rule 2: Cannot insert if target is part of a chain after ELSE
          let current = targetBlock;
          while (current && current.type === 'if_clause') {
            const prev = realPrev(current);
            if (!prev || prev.type !== 'if_clause') break;

            const prevMode = prev.getFieldValue('MODE');
            if (prevMode === MODE.ELSE) {
              return false;
            }
            current = prev;
          }
        } else {
          // Target is NOT if_clause
          // ELSEIF and ELSE cannot connect before non-if_clause blocks
          if (movingMode === MODE.ELSEIF || movingMode === MODE.ELSE) {
            return false;
          }
        }
      }
    }

    // If target is if_clause but moving block is not, additional checks
    if (targetIsIfClause && !movingIsIfClause) {
      const targetMode = targetBlock.getFieldValue('MODE');

      if (connectingToNext) {
        // Non-if_clause connecting after if_clause
        // Only allow if target is at the end of chain (no if_clause blocks after)
        const targetHasNext = realNext(targetBlock);

        if (targetHasNext && targetHasNext.type === 'if_clause') {
          // Target has if_clause blocks after it, cannot insert non-if_clause
          return false;
        }

        // Otherwise it's fine - connecting at the end of the chain
        return true;
      } else {
        // Non-if_clause may only go before IF, which can start a new chain.
        if (targetMode === MODE.ELSEIF || targetMode === MODE.ELSE) {
          return false;
        }
      }
    }

    return true;
  };

  // Disable reason used to mark if_clause blocks that are structurally
  // connected but in an invalid position (e.g. ELSEIF after a regular block).
  const INVALID_IF_CLAUSE_REASON = 'INVALID_IF_CLAUSE_POSITION';

  // Events disabled so the derived enable/disable state never enters the undo stack.
  function validateIfClausePositions() {
    Blockly.Events.disable();
    try {
      for (const block of workspace.getBlocksByType('if_clause', false)) {

        const mode = block.getFieldValue('MODE');

        // IF blocks can start a chain anywhere — always positionally valid.
        if (mode === MODE.IF) {
          block.setDisabledReason(false, INVALID_IF_CLAUSE_REASON);
          continue;
        }

        // ELSEIF / ELSE: valid only when the immediately preceding connected
        // block is an if_clause whose mode is IF or ELSEIF (not ELSE).
        const prevBlock = realPrev(block);

        if (!prevBlock) {
          // Orphaned — disableOrphans handles the disabled state; clear ours.
          block.setDisabledReason(false, INVALID_IF_CLAUSE_REASON);
          continue;
        }

        const validPrev =
          prevBlock.type === 'if_clause' && prevBlock.getFieldValue('MODE') !== MODE.ELSE;

        block.setDisabledReason(!validPrev, INVALID_IF_CLAUSE_REASON);
      }
    } finally {
      Blockly.Events.enable();
    }
  }

  // Re-validate on structural change so invalid clauses disable and valid ones re-enable.
  workspace.addChangeListener(function (event) {
    if (
      !event.isUiEvent &&
      (event.type === Blockly.Events.BLOCK_MOVE ||
        event.type === Blockly.Events.BLOCK_CREATE ||
        event.type === Blockly.Events.BLOCK_DELETE ||
        (event.type === Blockly.Events.BLOCK_CHANGE &&
          event.element === 'field' &&
          event.name === 'MODE'))
    ) {
      validateIfClausePositions();
    }
  });

  // Run once on initialisation to catch any blocks already in invalid positions.
  validateIfClausePositions();
}

export function nextFreeVariableName(ws, base) {
  const names = ws
    .getVariableMap()
    .getAllVariables()
    .map((model) => model.name.toLowerCase());
  let suffix = 1;
  while (names.includes(`${base}${suffix}`.toLowerCase())) suffix++;
  return `${base}${suffix}`;
}

export function tableFlyoutItems(ws) {
  const fresh = nextFreeVariableName(ws, 'table');
  const newest = ws.getBlocksByType('table_create', false).at(-1)?.getField('VAR')?.getText();
  const table = newest || fresh;
  const { columns, specs } = tableColumnInfo(ws, table);
  return tableFlyoutBlocks(
    table,
    fresh,
    columns[0],
    columns.map((name) => specs.get(name))
  );
}

export function variableFlyoutItems(ws) {
  const local = localVariableIds(ws);
  const variables = ws
    .getVariableMap()
    .getVariablesOfType('')
    .filter((variable) => !local.has(variable.getId()));
  const items = [
    ...Blockly.Variables.flyoutCategory(ws).filter((item) => item.kind !== 'block'),
    ...Blockly.Variables.jsonFlyoutCategoryBlocks(ws, variables, true),
  ];

  const freshVar = { name: nextFreeVariableName(ws, 'variable') };
  const declarations = [
    {
      kind: 'block',
      type: 'variables_set',
      fields: { VAR: freshVar },
      inputs: { VALUE: { shadow: { type: 'math_number', fields: { NUM: 0 } } } },
    },
    { ...localVariableBlock, fields: { VAR: freshVar } },
  ];

  // Blockly leaves the set block's socket empty; fill it with a number, and
  // follow it with a copy holding text, so both kinds are one drag away.
  const setItem = items.find((item) => item.kind === 'block' && item.type === 'variables_set');
  if (!setItem) return [...items, ...declarations];

  const changeItem = items.find((item) => item.kind === 'block' && item.type === 'math_change');
  if (changeItem) {
    items.splice(items.indexOf(changeItem) + 1, 0, {
      kind: 'block',
      type: 'show_variable',
      fields: { ...changeItem.fields },
      inputs: showVariableShadows,
    });
  }

  const withValue = (shadow) => ({
    ...setItem,
    fields: { ...setItem.fields },
    inputs: { ...setItem.inputs, VALUE: { shadow } },
  });

  items.splice(
    items.indexOf(setItem),
    1,
    ...declarations,
    withValue({ type: 'math_number', fields: { NUM: 0 } }),
    withValue({ type: 'text', fields: { TEXT: '' } })
  );

  return items;
}

export function installVariableScopeWarnings(workspace) {
  const VARIABLE_SCOPE_WARNING = 'variable-scope';
  const variableWarnings = new WeakMap();

  function warnUnavailableVariables() {
    const uses = unavailableVariableUses(workspace);
    const variableMap = workspace.getVariableMap();
    for (const block of workspace.getAllBlocks(false)) {
      const names = (uses.get(block) ?? [])
        .map((id) => variableMap.getVariableById(id)?.name)
        .filter(Boolean);
      const text = names.length
        ? translate('variable_unavailable_warning').replace('%1', names.join("', '"))
        : null;
      if ((variableWarnings.get(block) ?? null) === text) continue;
      variableWarnings.set(block, text);
      block.setWarningText(text, VARIABLE_SCOPE_WARNING);
    }
  }

  const isVariableFieldChange = (event) =>
    event.element === 'mutation' ||
    (event.element === 'field' &&
      workspace.getBlockById(event.blockId)?.getField(event.name) instanceof
        Blockly.FieldVariable);

  workspace.addChangeListener(function (event) {
    if (event.isUiEvent && event.type !== Blockly.Events.FINISHED_LOADING) return;
    if (
      event.type === Blockly.Events.BLOCK_MOVE ||
      event.type === Blockly.Events.BLOCK_CREATE ||
      event.type === Blockly.Events.BLOCK_DELETE ||
      event.type === Blockly.Events.VAR_RENAME ||
      event.type === Blockly.Events.FINISHED_LOADING ||
      (event.type === Blockly.Events.BLOCK_CHANGE && isVariableFieldChange(event))
    ) {
      warnUnavailableVariables();
    }
  });

  warnUnavailableVariables();
}

export function initializeWorkspace() {
  // Set Blockly color configuration
  Blockly.utils.colour.setHsvSaturation(0.3);
  Blockly.utils.colour.setHsvValue(0.85);

  workspace.registerToolboxCategoryCallback('VARIABLE', variableFlyoutItems);
  workspace.registerToolboxCategoryCallback('TABLE', tableFlyoutItems);

  workspace.registerToolboxCategoryCallback('PROCEDURE', function (ws) {
    const items = Blockly.Procedures.flyoutCategory(ws);
    const nextName = (base) => nextFreeVariableName(ws, base);

    const prefabs = prefabFlyoutItems(ws, nextName);
    const definitionIndex = items.findIndex((item) => item.type === 'procedures_defreturn');
    items.splice(definitionIndex + 1, 0, prefabs.definition);

    return [...items, ...prefabs.callers].flatMap((item) => {
      if (item.kind !== 'block' || item.type !== 'procedures_callreturn') return [item];
      const { kind: _kind, ...caller } = item;
      return [
        item,
        {
          kind: 'block',
          type: 'variables_set',
          fields: { VAR: { name: nextName(item.extraState?.name ?? 'result') } },
          inputs: { VALUE: { block: caller } },
        },
      ];
    });
  });

  workspace.registerToolboxCategoryCallback('LIST', function (ws) {
    const xmlList = [];
    const variableMap = ws.getVariableMap();
    const getNextListName = () => {
      const vars = variableMap.getAllVariables();
      let maxSuffix = 0;
      vars.forEach((model) => {
        const match = model.name.match(/^list(\d+)$/);
        if (match) {
          maxSuffix = Math.max(maxSuffix, parseInt(match[1], 10));
        }
      });
      return `list${maxSuffix + 1}`;
    };

    const createSetListBlock = (valueBuilder) => {
      const block = document.createElement('block');
      block.setAttribute('type', 'variables_set');

      const field = document.createElement('field');
      field.setAttribute('name', 'VAR');
      field.setAttribute('variabletype', '');
      field.textContent = getNextListName();
      block.appendChild(field);

      const value = document.createElement('value');
      value.setAttribute('name', 'VALUE');
      value.appendChild(valueBuilder());
      block.appendChild(value);

      return block;
    };

    const createListShadow = (shadowType, values) => {
      const shadow = document.createElement('shadow');
      shadow.setAttribute('type', 'lists_create_with');
      shadow.setAttribute('inline', 'true');

      const mutation = document.createElement('mutation');
      mutation.setAttribute('items', String(values.length));
      shadow.appendChild(mutation);

      values.forEach((value, index) => {
        const valueNode = document.createElement('value');
        valueNode.setAttribute('name', `ADD${index}`);
        const childShadow = document.createElement('shadow');
        childShadow.setAttribute('type', shadowType);
        const field = document.createElement('field');
        field.setAttribute(
          'name',
          shadowType === 'math_number' ? 'NUM' : shadowType === 'colour' ? 'COLOR' : 'TEXT'
        );
        field.textContent = String(value);
        childShadow.appendChild(field);
        valueNode.appendChild(childShadow);
        shadow.appendChild(valueNode);
      });

      return shadow;
    };

    xmlList.push(
      createSetListBlock(() => {
        const shadow = document.createElement('shadow');
        shadow.setAttribute('type', 'lists_create_empty');
        return shadow;
      })
    );
    xmlList.push(createSetListBlock(() => createListShadow('math_number', [1, 2])));
    xmlList.push(createSetListBlock(() => createListShadow('text', ['', ''])));
    xmlList.push(createSetListBlock(() => createListShadow('colour', ['#ff0000', '#0000ff'])));

    const addItemBlock = document.createElement('block');
    addItemBlock.setAttribute('type', 'lists_add_item');

    const toValue = document.createElement('value');
    toValue.setAttribute('name', 'TO');
    const toShadow = document.createElement('shadow');
    toShadow.setAttribute('type', 'text');
    const toField = document.createElement('field');
    toField.setAttribute('name', 'TEXT');
    toField.textContent = '';
    toShadow.appendChild(toField);
    toValue.appendChild(toShadow);
    addItemBlock.appendChild(toValue);

    xmlList.push(addItemBlock);

    const deleteItemBlock = document.createElement('block');
    deleteItemBlock.setAttribute('type', 'lists_delete_nth');

    const indexValue = document.createElement('value');
    indexValue.setAttribute('name', 'INDEX');
    const indexShadow = document.createElement('shadow');
    indexShadow.setAttribute('type', 'math_number');
    const indexField = document.createElement('field');
    indexField.setAttribute('name', 'NUM');
    indexField.textContent = '1';
    indexShadow.appendChild(indexField);
    indexValue.appendChild(indexShadow);
    deleteItemBlock.appendChild(indexValue);

    xmlList.push(deleteItemBlock);

    [
      'lists_create_empty',
      'lists_create_with',
      'all_with_tag',
      'all_clones_of',
      'lists_repeat',
      'lists_length',
      'lists_isEmpty',
      'lists_indexOf',
      'lists_getIndex',
      'lists_setIndex',
      'lists_getSublist',
      'lists_split',
      'lists_sort',
      'lists_shuffle',
    ].forEach((type) => {
      const block = document.createElement('block');
      block.setAttribute('type', type);
      if (type === 'lists_create_with') {
        block.setAttribute('inline', 'true');
      }
      xmlList.push(block);
    });

    return xmlList;
  });

  // Add change listeners
  workspace.addChangeListener(BlockDynamicConnection.finalizeConnections);
  workspace.addChangeListener(handleRecentObjectEvent);
  workspace.addChangeListener(separateNestedLoopVariables);
  workspace.addChangeListener(separateClashingPills);
  workspace.addChangeListener(handleBlockDelete);
  workspace.addChangeListener(queueDisclosureSync);

  // Initialize workspace search
  const workspaceSearch = new WorkspaceSearch(workspace);
  const originalWorkspaceSearchKeydown = workspaceSearch.onWorkspaceKeyDown?.bind(workspaceSearch);
  if (originalWorkspaceSearchKeydown) {
    workspaceSearch.onWorkspaceKeyDown = (e) => {
      const activeElement = document.activeElement;
      const inToolboxContext = !!activeElement?.closest?.(
        '.blocklyToolboxDiv, .blocklyToolbox, .blocklyFlyout'
      );
      if ((e.ctrlKey || e.metaKey) && e.key === 'f' && inToolboxContext) {
        return;
      }
      originalWorkspaceSearchKeydown(e);
    };
  }
  workspaceSearch.init();
  workspaceSearch.setSearchPlaceholder(translate('workspace_search_placeholder'));
  // @blockly/plugin-workspace-search's createTextInput() only sets a
  // placeholder, never an accessible name.
  workspaceSearch.inputElement?.setAttribute(
    'aria-label',
    translate('workspace_search_placeholder')
  );
  window.flockWorkspaceSearch = workspaceSearch;

  // Comment textareas (block-comment bubbles and standalone workspace
  // comments both render a <textarea class="blocklyCommentText">) only ever
  // get a placeholder from Blockly core, never an accessible name, and are
  // created on demand whenever a comment is opened/added.
  const labelCommentTextarea = (el) => {
    if (el.tagName === 'TEXTAREA' && el.classList.contains('blocklyCommentText')) {
      el.setAttribute('aria-label', translate('comment_text_label'));
    }
  };
  const refreshCommentTextareaLabels = () =>
    workspace
      .getInjectionDiv()
      .querySelectorAll('textarea.blocklyCommentText')
      .forEach(labelCommentTextarea);
  refreshCommentTextareaLabels();
  // Re-applies comment_text_label to textareas already mounted when the
  // language changes; new ones are covered by the MutationObserver below.
  window.flockRefreshCommentTextareaLabels = refreshCommentTextareaLabels;
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        labelCommentTextarea(node);
        node.querySelectorAll?.('textarea.blocklyCommentText').forEach(labelCommentTextarea);
      }
    }
  }).observe(workspace.getInjectionDiv(), { childList: true, subtree: true });

  // Shared label map populated by buildSearchIndex (overrideSearchPlugin)
  workspace.flockBlockLabelMap ??= new Map();

  // @blockly/toolbox-search's createDom_() wipes the category row's label
  // span via replaceChildren(), leaving the treeitem's aria-labelledby
  // pointing at an id that no longer exists, and never gives the <input>
  // itself an accessible name (placeholder alone doesn't count).
  const fixSearchCategoryAria = (input) => {
    const label = translate('toolbox_search_placeholder');
    const treeItem = input.closest('[role="treeitem"]');
    if (treeItem?.getAttribute('aria-labelledby') === 'toolbox-search-input.label') {
      treeItem.removeAttribute('aria-labelledby');
      treeItem.setAttribute('aria-label', label);
    }
    input.setAttribute('aria-label', label);
  };

  // Toolbox search input: placeholder + accessible name, reapplied whenever
  // the toolbox rebuilds (theme change, language change, etc.)
  requestAnimationFrame(() => {
    const getSearchCategory = () =>
      workspace
        ?.getToolbox?.()
        ?.getToolboxItems?.()
        ?.find((item) => item.getId?.() === 'toolbox-search-input');

    const attachSearchSelectBehavior = (input) => {
      if (input.__flockSearchSelectInstalled) return;
      input.__flockSearchSelectInstalled = true;
      // Re-clicking the active search row lets Blockly's toolbox handler
      // swallow the pointer event, collapsing native text selection.
      input.addEventListener('pointerdown', (e) => {
        if (workspace.getToolbox?.()?.getSelectedItem?.() === getSearchCategory()) {
          e.stopPropagation();
        }
        input.__flockHadFocusOnPointerDown = document.activeElement === input;
        input.__flockPointerMoved = false;
      });
      input.addEventListener('pointermove', (e) => {
        if (input.__flockHadFocusOnPointerDown === false && e.buttons !== 0) {
          input.__flockPointerMoved = true;
        }
      });
      // First click in selects all for easy replace; the mouseup default
      // would otherwise collapse it to the click point.
      input.addEventListener('mouseup', (e) => {
        if (
          input.__flockHadFocusOnPointerDown === false &&
          input.__flockPointerMoved === false &&
          document.activeElement === input &&
          input.value
        ) {
          e.preventDefault();
          input.select?.();
        }
        input.__flockHadFocusOnPointerDown = null;
        input.__flockPointerMoved = null;
      });
      // Keyboard entry (Ctrl+F etc.) selects all for easy replace.
      // Mouse entry is covered by mouseup above so dblclick word-select keeps working.
      input.addEventListener('focus', (e) => {
        if (e.relatedTarget instanceof Element && input.contains(e.relatedTarget)) return;
        if (input.__flockHadFocusOnPointerDown === false) return;
        if (input.value) requestAnimationFrame(() => input.select?.());
      });
    };

    let searchInput = document.querySelector(".blocklyToolbox input[type='search']");
    if (!searchInput) return;
    searchInput.placeholder = translate('toolbox_search_placeholder');
    fixSearchCategoryAria(searchInput);
    attachSearchSelectBehavior(searchInput);

    const toolboxEl = document.querySelector('.blocklyToolbox');
    if (toolboxEl) {
      new MutationObserver(() => {
        if (searchInput.isConnected) return;
        const newInput = document.querySelector(".blocklyToolbox input[type='search']");
        if (!newInput) return;
        newInput.placeholder = translate('toolbox_search_placeholder');
        fixSearchCategoryAria(newInput);
        attachSearchSelectBehavior(newInput);
        searchInput = newInput;
      }).observe(toolboxEl, { childList: true, subtree: true });
    }
  });

  // Fade non-matching blocks during search
  const blocklyDiv = document.getElementById('blocklyDiv');
  const originalClose = workspaceSearch.close.bind(workspaceSearch);

  const wsMobileBar = document.createElement('div');
  wsMobileBar.className = 'ws-search-mobile-bar';

  const wsMobileInput = document.createElement('input');
  wsMobileInput.type = 'text';
  wsMobileInput.className = 'ws-search-mobile-input';
  wsMobileInput.setAttribute('autocomplete', 'one-time-code');

  const wsMobileCount = document.createElement('span');
  wsMobileCount.className = 'ws-search-mobile-count';
  wsMobileCount.setAttribute('aria-live', 'polite');

  const wsMobilePrev = document.createElement('button');
  wsMobilePrev.type = 'button';
  wsMobilePrev.className = 'ws-search-mobile-btn';
  wsMobilePrev.textContent = '▲';

  const wsMobileNext = document.createElement('button');
  wsMobileNext.type = 'button';
  wsMobileNext.className = 'ws-search-mobile-btn';
  wsMobileNext.textContent = '▼';

  const wsMobileClose = document.createElement('button');
  wsMobileClose.type = 'button';
  wsMobileClose.className = 'ws-search-mobile-btn ws-search-mobile-close flock-close-icon';

  wsMobileBar.append(wsMobileInput, wsMobileCount, wsMobilePrev, wsMobileNext, wsMobileClose);

  const refreshWsMobileSearchLabels = () => {
    const searchLabel = translate('workspace_search_placeholder');
    wsMobileInput.placeholder = searchLabel;
    wsMobileInput.setAttribute('aria-label', searchLabel);
    wsMobilePrev.setAttribute('aria-label', translate('shortcut_select_previous_result'));
    wsMobileNext.setAttribute('aria-label', translate('shortcut_select_next_result'));
    wsMobileClose.setAttribute('aria-label', translate('close'));
  };
  refreshWsMobileSearchLabels();
  window.flockRefreshMobileWorkspaceSearchLabels = refreshWsMobileSearchLabels;

  const updateWsMobileCount = () => {
    const total = workspaceSearch.blocks?.length ?? 0;
    const idx = workspaceSearch.currentBlockIndex ?? -1;
    wsMobileCount.textContent = wsMobileInput.value.trim()
      ? total === 0
        ? '0'
        : `${idx + 1}/${total}`
      : '';
  };

  const originalSetCurrentBlock = workspaceSearch.setCurrentBlock?.bind(workspaceSearch);
  if (originalSetCurrentBlock) {
    workspaceSearch.setCurrentBlock = function (index) {
      originalSetCurrentBlock(index);
      if (wsMobileBar.isConnected) updateWsMobileCount();
    };
  }

  const originalSearchAndHighlight = workspaceSearch.searchAndHighlight.bind(workspaceSearch);
  workspaceSearch.searchAndHighlight = function (text, preserve) {
    originalSearchAndHighlight(text, preserve);
    if (wsMobileBar.isConnected) updateWsMobileCount();
  };

  wsMobileInput.addEventListener('input', () => {
    workspaceSearch.searchAndHighlight(
      wsMobileInput.value.trim(),
      workspaceSearch.preserveSelected
    );
  });
  // Up/Down step through matches without leaving the search box; the plugin only binds Enter
  const wsSearchArrowKeys = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation();
    if (!workspaceSearch.blocks?.length) return;
    if (e.key === 'ArrowDown') workspaceSearch.next();
    else workspaceSearch.previous();
  };

  workspaceSearch.inputElement?.addEventListener('keydown', wsSearchArrowKeys);

  wsMobileInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.shiftKey ? workspaceSearch.previous() : workspaceSearch.next();
    } else {
      wsSearchArrowKeys(e);
    }
  });
  wsMobileBar.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    workspaceSearch.close();
  });
  wsMobilePrev.addEventListener('mousedown', (e) => e.preventDefault());
  wsMobilePrev.addEventListener('click', () => workspaceSearch.previous());
  wsMobileNext.addEventListener('mousedown', (e) => e.preventDefault());
  wsMobileNext.addEventListener('click', () => workspaceSearch.next());
  wsMobileClose.addEventListener('mousedown', (e) => e.preventDefault());
  wsMobileClose.addEventListener('click', () => workspaceSearch.close());

  const searchFocusManager = Blockly.getFocusManager();
  const takeSearchFocus = () => {
    if (!workspaceSearch.returnEphemeralFocus && !searchFocusManager.ephemeralFocusTaken()) {
      workspaceSearch.returnEphemeralFocus = searchFocusManager.takeEphemeralFocus(wsMobileInput);
    }
  };
  const releaseSearchFocus = () => {
    if (!workspaceSearch.returnEphemeralFocus) return;
    const returnFocus = workspaceSearch.returnEphemeralFocus;
    workspaceSearch.returnEphemeralFocus = null;
    returnFocus();
  };
  const originalTakeEphemeralFocus = searchFocusManager.takeEphemeralFocus.bind(searchFocusManager);
  searchFocusManager.takeEphemeralFocus = function (element) {
    if (element !== wsMobileInput) releaseSearchFocus();
    return originalTakeEphemeralFocus(element);
  };
  wsMobileInput.addEventListener('focus', () => {
    if (wsMobileBar.isConnected) takeSearchFocus();
  });

  workspaceSearch.open = function () {
    setBlockHintsSuppressed(true);
    document.body.appendChild(wsMobileBar);
    wsMobileInput.value = workspaceSearch.searchText || '';
    takeSearchFocus();
    if (wsMobileInput.value) {
      workspaceSearch.searchAndHighlight(wsMobileInput.value, workspaceSearch.preserveSelected);
    }
    updateWsMobileCount();
    wsMobileInput.focus();
    blocklyDiv?.classList.add('blockly-search-active');
  };
  workspaceSearch.close = function () {
    const currentResult = workspaceSearch.blocks?.[workspaceSearch.currentBlockIndex];
    if (wsMobileBar.isConnected) {
      wsMobileInput.value = '';
      wsMobileBar.remove();
    }
    releaseSearchFocus();
    originalClose();
    blocklyDiv?.classList.remove('blockly-search-active');
    if (currentResult && !currentResult.isDisposed()) currentResult.select();
    setBlockHintsSuppressed(false);
  };

  // Override highlight methods to work at block-group level so the plugin's
  // injected fill: #000 rule never applies to matched block paths.
  workspaceSearch.highlightSearchGroup = function (blocks = workspaceSearch.blocks) {
    const matchTopIds = new Set();
    blocks.forEach((block) => {
      block.getSvgRoot()?.classList.add('ws-search-match');
      let top = block;
      while (top.getSurroundParent()) top = top.getSurroundParent();
      matchTopIds.add(top.id);
    });
    workspace.getTopBlocks(false).forEach((block) => {
      if (!matchTopIds.has(block.id)) {
        block.getSvgRoot()?.classList.add('ws-search-fade');
      }
    });
  };
  workspaceSearch.unhighlightSearchGroup = function (blocks = workspaceSearch.blocks) {
    blocks.forEach((block) => block.getSvgRoot()?.classList.remove('ws-search-match'));
    workspace.getTopBlocks(false).forEach((block) => {
      block.getSvgRoot()?.classList.remove('ws-search-fade');
    });
  };
  workspaceSearch.greyNonMatchingBlocks = function () {};
  workspaceSearch.ungreyNonMatchingBlocks = function () {};
  // The current match is just the selected block, so Blockly renders it correctly for every block shape
  workspaceSearch.highlightCurrentSelection = function (block) {
    block.select?.();
  };
  workspaceSearch.unhighlightCurrentSelection = function (block) {
    block.unselect?.();
  };

  // Selecting a matched block makes it the current result, so search and selection stay in step
  workspace.addChangeListener((event) => {
    if (event.type !== Blockly.Events.SELECTED || !event.newElementId) return;
    if (!blocklyDiv?.classList.contains('blockly-search-active')) return;
    const index = workspaceSearch.blocks?.findIndex((b) => b.id === event.newElementId) ?? -1;
    if (index >= 0 && index !== workspaceSearch.currentBlockIndex) {
      workspaceSearch.setCurrentBlock(index);
    }
  });

  // Override the workspace centering for workspace search as it jumps all over the place by default!
  const originalCenter = workspace.centerOnBlock.bind(workspace);

  workspace.centerOnBlock = function (blockId) {
    if (blocklyDiv?.classList.contains('blockly-search-active')) {
      const block = this.getBlockById(blockId);
      if (block) {
        const scale = this.scale;
        const blockXY = block.getRelativeToSurfaceXY();
        let yOffset = 0;

        const searchTerm = wsMobileInput.value.toLowerCase();
        if (searchTerm) {
          for (const input of block.inputList) {
            const match = input.fieldRow.some((f) =>
              f.getText().toLowerCase().includes(searchTerm)
            );
            if (match) {
              const fieldGui = input.fieldRow[0]?.getSvgRoot();
              if (fieldGui && fieldGui.getBBox) {
                yOffset = fieldGui.getBBox().y;
              }
              break;
            }
          }
        }

        const workspaceMetrics = this.getMetrics();
        const currentBlockX = blockXY.x * scale + this.scrollX;
        const currentBlockY = blockXY.y * scale + this.scrollY;

        const blockHW = block.getHeightWidth();
        const blockWidth = blockHW.width * scale;

        const viewportWidth = workspaceMetrics.viewWidth;
        const viewportHeight = workspaceMetrics.viewHeight;
        const searchBarHeight = 50;
        const leftMargin = 10;
        const buffer = 5;

        // Horizontal: move X only if the left edge is hidden; ignore row X offset for stability.
        let finalScrollX = this.scrollX;
        const isHorizontallyVisible =
          currentBlockX >= leftMargin - buffer && currentBlockX + blockWidth <= viewportWidth;

        if (!isHorizontallyVisible) {
          finalScrollX = -blockXY.x * scale + leftMargin;
        }

        // Vertical: strict check for the specific row (y + yOffset).
        const currentRowY = currentBlockY + yOffset * scale;
        const isRowVisible =
          currentRowY >= searchBarHeight + buffer &&
          currentRowY + 20 * scale <= viewportHeight - buffer;

        let finalScrollY = this.scrollY;
        if (!isRowVisible) {
          finalScrollY = -(blockXY.y + yOffset) * scale + 50;
        }

        if (finalScrollX === this.scrollX && finalScrollY === this.scrollY) {
          return;
        }

        this.scroll(finalScrollX, finalScrollY);
        return;
      }
    }

    originalCenter(blockId);
  };

  // Set up auto value behavior
  setupAutoValueBehavior(workspace);

  return workspace;
}

// Skip the block stop on a shadow value block with its own field (the " " in print_text):
// editing that field is all a shadow offers. A real block plugged in keeps its stop.
function installShadowNavigationPatch(ws) {
  const nav = ws.getNavigator?.();
  if (!nav) return;

  // First field in a block that a keyboard user can interact with.
  const getPrimaryEditableField = (block) => {
    for (const input of block.inputList) {
      for (const field of input.fieldRow) {
        if (
          field.canBeFocused?.() &&
          field.isVisible?.() &&
          (field.isClickable?.() || field.isCurrentlyEditable?.()) &&
          field.getParentInput?.()?.isVisible?.()
        ) {
          return field;
        }
      }
    }
    return null;
  };

  // Simple reporters are excluded: Blockly already makes their full-block field
  // non-navigable, so redirecting to it would break navigation.
  const isSkippableShadow = (node) =>
    typeof node?.isShadow === 'function' &&
    node.isShadow() &&
    !!node.outputConnection &&
    !(typeof node.isSimpleReporter === 'function' && node.isSimpleReporter());

  // A real value block with its own field stop (simple reporters excluded, as above).
  const isValueBlockWithOwnField = (node) =>
    !!node?.outputConnection &&
    !node.isShadow?.() &&
    !(typeof node.isSimpleReporter === 'function' && node.isSimpleReporter()) &&
    getPrimaryEditableField(node) != null;

  const skipBlock = (node) =>
    isSkippableShadow(node) ? (getPrimaryEditableField(node) ?? node) : node;

  // getFocusedNode() resolves a full-block field back to its block, so recover the field
  // that actually owns focus from document.activeElement.
  const getFocusedFieldOf = (owns) => {
    const el = document.activeElement;
    if (!el?.id) return null;
    const sep = el.id.indexOf('_field_');
    if (sep === -1) return null;
    const block = ws.getBlockById(el.id.substring(0, sep));
    if (!owns(block)) return null;
    for (const input of block.inputList) {
      for (const field of input.fieldRow) {
        if (field.getFocusableElement?.()?.id === el.id) return field;
      }
    }
    return null;
  };

  const getFocusedShadowField = () => getFocusedFieldOf(isSkippableShadow);

  const origIn = nav.getInNode.bind(nav);
  const origOut = nav.getOutNode.bind(nav);
  const origNext = nav.getNextNode.bind(nav);
  const origPrev = nav.getPreviousNode.bind(nav);

  // Right-arrow: land on the field, not the redundant shadow stop. From such a field,
  // pass the field explicitly so traversal bubbles to the next inline sibling.
  nav.getInNode = function (node) {
    const field = getFocusedShadowField();
    return skipBlock(field ? origIn(field) : origIn(node));
  };

  // Left-arrow: from a skipped shadow's field, go to its parent, skipping the shadow.
  nav.getOutNode = function (node) {
    const field = getFocusedShadowField();
    if (field) return skipBlock(origOut(field.getSourceBlock()));
    return origOut(node);
  };

  // Down-arrow: navigate as if standing on the skipped shadow itself.
  nav.getNextNode = function (node) {
    const field = getFocusedShadowField();
    if (field) return skipBlock(origNext(field.getSourceBlock()));
    return skipBlock(origNext(node));
  };

  // Up-arrow: same idea.
  nav.getPreviousNode = function (node) {
    const field = getFocusedShadowField();
    if (field) return skipBlock(origPrev(field.getSourceBlock()));
    return skipBlock(origPrev(node));
  };

  // Built-in DISCONNECT (X), DUPLICATE (D) and DELETE check the focused node is a Block,
  // which fails on a value block's own field — re-register the same keys for that case.
  const shortcutRegistry = Blockly.ShortcutRegistry.registry;

  // A field editor holding ephemeral focus leaves scope.focusedNode pointing at the
  // field, so shortcuts resolving their own target would otherwise fire on letters
  // typed into an open dropdown. Blockly's own destructive shortcuts guard the same way.
  const fieldEditorOpen = () => Blockly.getFocusManager().ephemeralFocusTaken();

  const focusedFieldBlock = () => {
    const field = getFocusedFieldOf((b) => isSkippableShadow(b) || isValueBlockWithOwnField(b));
    return field ? field.getSourceBlock() : null;
  };

  // Registers a shortcut that fires only while a value block's own field is focused.
  // canRun(workspace, block) → extra conditions beyond the common workspace checks.
  // run(workspace, event, block) → performs the action, returns true on success.
  const registerFocusedFieldShortcut = (name, keyCode, canRun, run, modifiers) => {
    shortcutRegistry.register({
      name,
      allowCollision: true,
      keyCodes: [shortcutRegistry.createSerializedKey(keyCode, modifiers)],
      preconditionFn: (workspace) => {
        const block = focusedFieldBlock();
        return (
          !!block && !workspace.isDragging() && !workspace.isReadOnly() && canRun(workspace, block)
        );
      },
      callback: (workspace, event) => {
        const block = focusedFieldBlock();
        return !!block && run(workspace, event, block);
      },
    });
  };

  registerFocusedFieldShortcut(
    'disconnect_from_focused_field',
    Blockly.utils.KeyCodes.X,
    (_ws, block) => !block.isShadow?.(),
    (_ws, event, block) => {
      block.unplug(!(event instanceof KeyboardEvent && event.shiftKey));
      return true;
    }
  );

  // Strips lock state so a copy of a locked block is editable. Returns true to stop
  // dispatch — a falsy return lets another D-bound shortcut paste a second time.
  const duplicateViaClipboard = (ws, block) => {
    const copyData = block?.toCopyData?.();
    if (!copyData) return false;
    if (copyData.blockState) stripLockState(copyData.blockState);
    Blockly.clipboard.paste(copyData, ws);
    return true;
  };

  registerFocusedFieldShortcut(
    'duplicate_from_focused_field',
    Blockly.utils.KeyCodes.D,
    (ws, block) => !ws.isFlyout && !block.isShadow?.() && !!block.isDuplicatable?.(),
    (ws, _event, block) => duplicateViaClipboard(ws, block)
  );

  // Override Blockly's native block "duplicate" (D, fires when the block itself
  // is focused) so its copy is also lock-stripped. Returns true to stop dispatch.
  {
    const builtinDuplicate = shortcutRegistry.getRegistry?.()?.['duplicate'];
    if (builtinDuplicate) {
      shortcutRegistry.register(
        {
          name: 'duplicate',
          preconditionFn: (ws, scope) => {
            const node = scope?.focusedNode;
            return (
              !!node &&
              typeof node.toCopyData === 'function' &&
              !node.isShadow?.() &&
              !!node.isDuplicatable?.() &&
              !ws.isDragging?.() &&
              !ws.isReadOnly?.()
            );
          },
          callback: (ws, _event, _shortcut, scope) => duplicateViaClipboard(ws, scope?.focusedNode),
        },
        /* allowOverrides= */ true
      );
    }
  }

  const canDuplicate = (ws, block) =>
    !!block &&
    typeof block.toCopyData === 'function' &&
    !ws.isFlyout &&
    !block.isShadow?.() &&
    !!block.isDuplicatable?.() &&
    !ws.isDragging?.() &&
    !ws.isReadOnly?.();

  shortcutRegistry.register({
    name: 'duplicate_attached',
    keyCodes: [
      shortcutRegistry.createSerializedKey(Blockly.utils.KeyCodes.D, [Blockly.utils.KeyCodes.SHIFT]),
    ],
    preconditionFn: (ws, scope) => canDuplicate(ws, scope?.focusedNode),
    callback: (_ws, _event, _shortcut, scope) => duplicateAndAttach(scope?.focusedNode),
  });

  registerFocusedFieldShortcut(
    'duplicate_attached_from_focused_field',
    Blockly.utils.KeyCodes.D,
    canDuplicate,
    (_ws, _event, block) => duplicateAndAttach(block),
    [Blockly.utils.KeyCodes.SHIFT]
  );

  // Delete key is safe to bind here — Del doesn't conflict with text editing
  // (users use Backspace for that). Backspace is intentionally excluded.
  registerFocusedFieldShortcut(
    'delete_from_focused_field',
    Blockly.utils.KeyCodes.DELETE,
    (_ws, block) => !block.isShadow?.() && !!block.isDeletable?.(),
    (_ws, event, block) => {
      event.preventDefault();
      block.checkAndDelete();
      return true;
    }
  );

  // No built-in shortcut exists for this, so it resolves its own target.
  {
    const enableTargetBlock = (scope) => {
      const node = scope?.focusedNode;
      if (node) {
        if (typeof node.hasDisabledReason === 'function') return node;
        if (typeof node.getSourceBlock === 'function') {
          const block = node.getSourceBlock();
          if (block) return block;
        }
      }
      return focusedFieldBlock();
    };
    const enableEditable = (ws, block) =>
      !!block &&
      !fieldEditorOpen() &&
      !ws.isDragging?.() &&
      !ws.isReadOnly?.() &&
      !block.isShadow?.() &&
      !isBlockLocked(block);

    shortcutRegistry.register({
      name: 'toggle_block_enabled',
      keyCodes: [shortcutRegistry.createSerializedKey(Blockly.utils.KeyCodes.E)],
      preconditionFn: (ws, scope) => enableEditable(ws, enableTargetBlock(scope)),
      callback: (ws, event, _shortcut, scope) => {
        const block = enableTargetBlock(scope);
        if (!enableEditable(ws, block)) return false;
        event?.preventDefault?.();
        Blockly.Events.setGroup(true);
        block.setDisabledReason(!block.hasDisabledReason('MANUALLY_DISABLED'), 'MANUALLY_DISABLED');
        Blockly.Events.setGroup(false);
        return true;
      },
    });

    const lockEditable = (ws, block) =>
      !!block && !fieldEditorOpen() && !ws.isDragging?.() && !ws.isReadOnly?.() && !block.isShadow?.();

    shortcutRegistry.register({
      name: 'toggle_block_locked',
      keyCodes: [shortcutRegistry.createSerializedKey(Blockly.utils.KeyCodes.L)],
      preconditionFn: (ws, scope) => lockEditable(ws, enableTargetBlock(scope)),
      callback: (ws, event, _shortcut, scope) => {
        const block = enableTargetBlock(scope);
        if (!lockEditable(ws, block)) return false;
        event?.preventDefault?.();
        Blockly.Events.setGroup(true);
        setBlockLocked(block, !isBlockLocked(block));
        Blockly.Events.setGroup(false);
        window.flockBlockToolbar?.refresh?.(block);
        return true;
      },
    });

    const collapseEditable = (ws, block) =>
      !!block &&
      !fieldEditorOpen() &&
      !ws.isDragging?.() &&
      !ws.isReadOnly?.() &&
      !block.isShadow?.() &&
      !!ws.options?.collapse;

    if (shortcutRegistry.getRegistry?.()?.['cleanup']) {
      shortcutRegistry.unregister('cleanup');
    }

    shortcutRegistry.register({
      name: 'toggle_block_collapsed',
      keyCodes: [shortcutRegistry.createSerializedKey(Blockly.utils.KeyCodes.C)],
      preconditionFn: (ws, scope) => collapseEditable(ws, enableTargetBlock(scope)),
      callback: (ws, event, _shortcut, scope) => {
        const block = enableTargetBlock(scope);
        if (!collapseEditable(ws, block)) return false;
        event?.preventDefault?.();
        Blockly.Events.setGroup(true);
        // Sections fold via their own sectionCollapsed_ flag, not Blockly's
        // native collapsed_/isCollapsed() (see setCollapsed override in
        // section.js), so isCollapsed() alone can't tell whether one is
        // folded.
        const isFolded = block.type === 'section' ? !!block.sectionCollapsed_ : block.isCollapsed();
        block.setCollapsed(!isFolded);
        Blockly.Events.setGroup(false);
        window.flockBlockToolbar?.refresh?.(block);
        return true;
      },
    });
  }

  // The block a field, connection or nested block sits on — one hop straight to the
  // block that owns it, not the sibling-by-sibling walk ArrowLeft's getOutNode does
  // (which passes through every other input on the way, e.g. FROM/TO before BY on a
  // controls_for). A shadow's field skips the shadow itself, matching the rest of this file.
  const containingBlockOf = (node) => {
    if (!node) return null;
    if (typeof node.getCommentText === 'function') {
      // Node is itself a block: its immediate container is whatever it's plugged into.
      return typeof node.getParent === 'function' ? node.getParent() : null;
    }
    if (typeof node.getSourceBlock !== 'function') return null;
    const owner = node.getSourceBlock();
    if (!owner) return null;
    if (owner.isShadow?.() && typeof owner.getParent === 'function') {
      return owner.getParent() ?? owner;
    }
    return owner;
  };

  // Whether hideChaff below actually has anything to do — a hover-triggered tooltip or
  // an open context menu. If so it takes priority over stepping out: Escape's job of
  // dismissing those must not be swallowed just because focus also happens to be
  // nested in a block.
  const hasVisibleChaff = () => !!(Blockly.Tooltip?.isVisible?.() || Blockly.ContextMenu?.getMenu?.());

  // Escape only hides chaff (flyouts/tooltips), so it's a no-op whenever focus sits
  // anywhere below the top of a block's own tree — a field, an empty input connection,
  // or a real (non-shadow) block plugged into another block's input — and nothing is
  // open to hide. Give Escape a direct step out to that containing block, falling back
  // to the original hideChaff when there's a tooltip/context menu to dismiss instead, or
  // nowhere to go (e.g. a top-level block). An open field editor is untouched: Blockly's
  // own Escape there already cancels the edit and refocuses the block — this only
  // covers what's left once that's already happened, or never opened in the first place.
  {
    const builtinEscape = shortcutRegistry.getRegistry?.()?.['escape'];
    if (builtinEscape) {
      shortcutRegistry.register(
        {
          name: 'escape',
          preconditionFn: builtinEscape.preconditionFn,
          callback: (ws2, event, shortcut, scope) => {
            const node = scope?.focusedNode;
            if (node && !fieldEditorOpen() && !hasVisibleChaff()) {
              const block = containingBlockOf(node);
              if (block && block !== node) {
                event?.preventDefault?.();
                Blockly.keyboardNavigationController?.setIsActive?.(true);
                Blockly.getFocusManager().focusNode(block);
                return true;
              }
            }
            return builtinEscape.callback(ws2, event, shortcut, scope);
          },
        },
        /* allowOverrides= */ true
      );
    }
  }
}

export function createBlocklyWorkspace() {
  // Register the custom renderer
  Blockly.registry.register(
    Blockly.registry.Type.RENDERER,
    'custom_zelos_renderer',
    CustomZelosRenderer
  );

  patchWarningIconSize();

  // Manually create a navigation-deferring toolbox
  class NavigationDeferringToolbox extends Blockly.Toolbox {
    #keyboardActive = false;
    #onKeyDown = () => {
      this.#keyboardActive = true;
    };
    #onPointerDown = () => {
      this.#keyboardActive = false;
    };

    onKeyDown_() {
      return false; // Defer to keyboard navigation plugin
    }

    init(workspace) {
      super.init(workspace);
      // Track whether the last user interaction was keyboard or pointer so
      // selectItem_ can limit accordion auto-collapse to keyboard navigation.
      document.addEventListener('keydown', this.#onKeyDown, true);
      document.addEventListener('pointerdown', this.#onPointerDown, true);
    }

    dispose() {
      document.removeEventListener('keydown', this.#onKeyDown, true);
      document.removeEventListener('pointerdown', this.#onPointerDown, true);
      super.dispose();
    }

    selectItem_(oldItem, newItem) {
      super.selectItem_(oldItem, newItem);
      if (newItem && this.#keyboardActive) {
        this.collapseUnrelatedCategories_(newItem);
      }
    }

    // Accordion behaviour: keep only the selected item and its ancestors expanded.
    collapseUnrelatedCategories_(selectedItem) {
      if (!selectedItem) return;
      const keepOpen = new Set();
      const visited = new Set();
      let current = selectedItem;
      while (current && !visited.has(current)) {
        visited.add(current);
        keepOpen.add(current);
        current = current.getParent?.() ?? null;
      }
      for (const candidate of this.getToolboxItems()) {
        if (keepOpen.has(candidate)) continue;
        if (
          typeof candidate.isExpanded !== 'function' ||
          typeof candidate.setExpanded !== 'function'
        ) {
          continue;
        }
        if (candidate.isExpanded()) {
          candidate.setExpanded(false);
        }
      }
    }
  }

  // Register it before inject
  Blockly.registry.unregister(Blockly.registry.Type.TOOLBOX, Blockly.registry.DEFAULT);
  Blockly.registry.register(
    Blockly.registry.Type.TOOLBOX,
    Blockly.registry.DEFAULT,
    NavigationDeferringToolbox
  );

  workspace = Blockly.inject('blocklyDiv', options);
  new ScrollOptions(workspace).init({
    edgeScrollOptions: {
      oversizeBlockThreshold: 0,
      fastBlockSpeed: 0.6,
      fastMouseSpeed: 0.7,
    },
  });

  // Blockly insets the workspace "selection ring" (the keyboard-focus outline
  // shown while the empty workspace is the active node) by 5px so its stroke
  // sits inside the SVG viewport. We surface only that ring (see
  // style/blockly.css), and want it flush to the canvas edge like a border,
  // so force its inset to 0 — matching the always-flush focus ring.
  const originalResizeWorkspaceRing = workspace.resizeWorkspaceRing;
  if (typeof originalResizeWorkspaceRing === 'function') {
    workspace.resizeWorkspaceRing = function (ring, inset) {
      return originalResizeWorkspaceRing.call(
        this,
        ring,
        ring === this.workspaceSelectionRing ? 0 : inset
      );
    };
    workspace.resize();
  }

  // Stop trashcan flyout from covering the whole workspace on small
  // screens when it has wide blocks in it
  const trashcan = workspace.trashcan;
  const trashcanFlyout = trashcan?.flyout;

  // Use Flock's custom trash can artwork while preserving Blockly's
  // existing trash behaviour, positioning and lid animation.
  const trashIcon = workspace
      .getInjectionDiv()
      ?.querySelector(".blocklyTrash");

  if (trashIcon) {
      const svgNamespace = "http://www.w3.org/2000/svg";

      // Keep Blockly's original hit area, positioning and behaviour,
      // but hide its sprite-based artwork.
      const originalTrashBody = trashIcon.querySelector(":scope > image");
      const trashLidGroup = trashIcon.querySelector(".blocklyTrashLid");
      const originalTrashLid = trashLidGroup?.querySelector("image");

      if (originalTrashBody) {
          originalTrashBody.style.display = "none";
      }

      if (originalTrashLid) {
          originalTrashLid.style.display = "none";
      }

      // Invisible 47 x 60 hit area matching Blockly's original trash target.
      const trashHitArea = document.createElementNS(svgNamespace, "rect");
      trashHitArea.setAttribute("x", "0");
      trashHitArea.setAttribute("y", "0");
      trashHitArea.setAttribute("width", "47");
      trashHitArea.setAttribute("height", "60");
      trashHitArea.classList.add("flockTrashHitArea");

      // Insert it behind all other trash artwork.
      trashIcon.insertBefore(trashHitArea, trashIcon.firstChild);

      // Empty bin body.
      const customTrashBody = document.createElementNS(svgNamespace, "path");
      customTrashBody.setAttribute(
          "d",
          "M36.965,11.956c.022.112.035.226.035.344v37.899c0,.993-.808,1.801-1.801,1.801H6.801c-.993,0-1.801-.808-1.801-1.801V12.301c0-.118.013-.232.035-.344h-2c-.01.115-.035.226-.035.344v37.899c0,2.099,1.702,3.801,3.801,3.801h28.399c2.099,0,3.801-1.702,3.801-3.801V12.301c0-.118-.024-.229-.035-.344h-2Z"
      );
      customTrashBody.classList.add("flockTrashArtwork");

      // Shapes shown when Blockly marks the trash as full.
      const trashContents = document.createElementNS(svgNamespace, "g");
      trashContents.classList.add("flockTrashContents");

      const trashContentPaths = [
          "M8.226,39.333l.757-.08c.302-.032.604.066.83.268l.716.64c.227.203.528.3.831.268l2.216-.233c.266-.028.513-.154.691-.354l.85-.953c.178-.2.425-.326.691-.354l7.902-.833c.591-.062,1.122.367,1.184.958l.799,7.581c.062.591-.367,1.121-.958,1.184l-7.391.779c-.228.024-.443.12-.612.275l-1.355,1.234c-.17.154-.384.251-.612.275l-2.633.277c-.255.027-.511-.038-.722-.183l-1.137-.781c-.211-.145-.467-.21-.722-.183l-.289.03c-.591.062-1.121-.364-1.183-.955l-.809-7.678c-.062-.592.367-1.118.959-1.181Z",
          "M18.812,24.223l.755.101c.301.04.571.206.744.457l.544.791c.172.25.443.416.744.457l2.209.296c.266.036.535-.029.755-.181l1.051-.726c.22-.152.49-.217.755-.181l7.875,1.056c.589.079,1.003.621.924,1.211l-1.014,7.555c-.079.589-.621,1.003-1.211.924l-7.366-.988c-.227-.03-.458.012-.66.122l-1.608.879c-.201.11-.432.153-.66.122l-2.624-.352c-.254-.034-.488-.158-.659-.348l-.921-1.027c-.171-.191-.405-.314-.659-.348l-.288-.039c-.589-.079-1.004-.618-.925-1.207l1.027-7.652c.079-.59.621-1,1.21-.921Z",
          "M8.106,13.149l.759-.058c.303-.023.602.083.822.292l.697.66c.221.209.52.315.823.292l2.222-.17c.267-.02.517-.14.701-.335l.877-.929c.184-.195.434-.314.701-.335l7.923-.607c.593-.045,1.111.398,1.156.991l.582,7.601c.045.593-.398,1.111-.991,1.156l-7.411.568c-.229.018-.446.108-.62.257l-1.39,1.195c-.174.149-.391.24-.62.257l-2.64.202c-.256.02-.51-.053-.717-.204l-1.114-.813c-.207-.151-.461-.223-.717-.204l-.29.022c-.593.045-1.11-.395-1.156-.988l-.59-7.698c-.045-.593.399-1.108.992-1.153Z",
      ];

      trashContentPaths.forEach((pathData) => {
          const blockPath = document.createElementNS(svgNamespace, "path");
          blockPath.setAttribute("d", pathData);
          blockPath.classList.add("flockTrashArtwork");
          trashContents.appendChild(blockPath);
      });

      if (trashLidGroup) {
          // Body first, contents on top, then Blockly's animated lid group.
          trashIcon.insertBefore(customTrashBody, trashLidGroup);
          trashIcon.insertBefore(trashContents, trashLidGroup);

          const lidSvg = trashLidGroup.querySelector("svg");

          if (lidSvg) {
              const customTrashLid = document.createElementNS(
                  svgNamespace,
                  "path"
              );

              customTrashLid.setAttribute(
                  "d",
                  "M0,3v6h42V3h-10.5l-3-3h-15l-3,3H0Z"
              );
              customTrashLid.setAttribute("transform", "translate(0 32)");
              customTrashLid.classList.add("flockTrashArtwork");

              lidSvg.appendChild(customTrashLid);
          }
      } else {
          trashIcon.appendChild(customTrashBody);
          trashIcon.appendChild(trashContents);
      }
  }

  if (trashcan && trashcanFlyout) {
    const TRASHCAN_FLYOUT_LEFT_GAP = 48;
    trashcanFlyout.getWidth = function () {
      if (!this.isVisible()) return this.width_;
      const viewWidth = this.targetWorkspace.getMetricsManager().getViewMetrics().width;
      const gap = Math.min(TRASHCAN_FLYOUT_LEFT_GAP, Math.max(0, viewWidth * 0.25));
      return Math.min(this.width_, viewWidth - gap);
    };

    // Lift the trashcan icon into an overlay SVG while the flyout is open — the
    // higher z-index flyout would otherwise hide it.
    const injectionDiv = workspace.getInjectionDiv();
    // Trashcan doesn't implement IFocusableNode (no getFocusableElement), so
    // find its icon the same way main/input.js's tab order does.
    const trashIcon = injectionDiv?.querySelector('g.blocklyTrash') ?? null;
    const iconHome = trashIcon?.parentNode;
    if (injectionDiv && trashIcon && iconHome) {
      const iconOverlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      iconOverlay.setAttribute('class', 'blocklyTrashcanIconOverlay');
      Object.assign(iconOverlay.style, {
        position: 'absolute',
        top: '0',
        left: '0',
        width: '100%',
        height: '100%',
        overflow: 'visible',
        pointerEvents: 'none',
        zIndex: '21',
      });
      injectionDiv.appendChild(iconOverlay);

      // pointer-events is inherited, so the overlay's `none` would disable the icon too.
      trashIcon.style.pointerEvents = 'auto';

      // Clicking the lifted icon closes the flyout. The icon's own pointerup
      // still calls openFlyout(), so swallow that one reopen for a moment.
      let suppressOpenUntil = 0;
      const originalOpenFlyout = trashcan.openFlyout.bind(trashcan);
      trashcan.openFlyout = function () {
        if (Date.now() < suppressOpenUntil) return;
        originalOpenFlyout();
      };
      // TRASHCAN_OPEN fires before the deferred render, so hook show() instead — it is the
      // call that builds the blocks, and getTopBlocks() is populated right after it.
      const originalFlyoutShow = trashcanFlyout.show.bind(trashcanFlyout);
      trashcanFlyout.show = function (contents) {
        originalFlyoutShow(contents);
        const fw = trashcanFlyout.getWorkspace?.();
        const first = fw?.getTopBlocks?.(false)?.[0];
        if (fw && first) {
          Blockly.getFocusManager().focusTree(fw);
          fw.getCursor?.()?.setCurNode?.(first);
        }
      };
      const returnFocusToWorkspace = () => {
        if (!focusRememberedWorkspaceNode()) {
          Blockly.getFocusManager?.()?.focusTree?.(workspace);
        }
      };
      trashIcon.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        e.preventDefault();
        e.stopPropagation();
        if (trashcan.contentsIsOpen()) {
          trashcan.closeFlyout();
          returnFocusToWorkspace();
        } else if (trashcan.hasContents()) {
          trashcan.openFlyout();
        }
      });

      // Blockly's Escape (hideChaff) is gated on a non-read-only workspace, so it
      // never fires while focus is inside the read-only trash flyout. Capture it
      // before the flyout's own key handling swallows the event.
      document.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Escape' || !trashcan.contentsIsOpen()) return;
          const target = e.target instanceof Element ? e.target : document.activeElement;
          if (!injectionDiv.contains(target)) return;
          e.preventDefault();
          e.stopPropagation();
          trashcan.closeFlyout();
          returnFocusToWorkspace();
        },
        true
      );

      workspace.addChangeListener((e) => {
        // Dragging a block out of the trash restores it (BLOCK_CREATE); close the
        // flyout so it doesn't linger over the workspace.
        if (e.type === Blockly.Events.BLOCK_CREATE) {
          if (trashcan.contentsIsOpen()) trashcan.closeFlyout();
          return;
        }
        if (e.type !== Blockly.Events.TRASHCAN_OPEN) return;
        if (e.isOpen) {
          if (trashIcon.parentNode !== iconOverlay) iconOverlay.appendChild(trashIcon);
        } else if (trashIcon.parentNode !== iconHome) {
          iconHome.appendChild(trashIcon);
        }
      });
    }
  }

  if (navigator.maxTouchPoints > 0 && window.innerWidth < 768) {
    // Make it harder to accidentally drag blocks on mobile.
    Blockly.config.dragRadius = 20;
    Blockly.config.flyoutDragRadius = 20;

    const blocklyDiv = document.getElementById('blocklyDiv');

    // "selected" here tracks our two-step tap helper only. The workspace half
    // uses Blockly's own selection model; flyout blocks are recreated whenever
    // the flyout reopens, so their highlight is tracked on the SVG root alone.
    let selectedBlock = null;
    let flyoutSelected = null;

    // While a drop that starts over an *unselected* flyout block is in flight,
    // the pointer is scroll-only (handed to Blockly's flyout gesture above).
    // This candidate records where it started so the pointerup handler can
    // tell a genuine tap (which highlights the block) from a scroll (which
    // does not). Flagged as a drag once the pointer moves past the flyout
    // drag radius. Bound to one pointer: extra touches are ignored while it
    // is active, and only its own release settles it.
    let flyoutTapCandidate = null;
    const flyoutTapRadius = Blockly.config.flyoutDragRadius;

    // The workspace has two flyouts (toolbox and trashcan). Resolve the one
    // that owns the touched block so scroll gestures and hover cleanup
    // target the right workspace.
    const getOwningFlyout = (blockRoot) => {
      const flyoutEl = blockRoot?.closest('.blocklyFlyout');
      if (!flyoutEl) return null;
      return (
        [workspace.getFlyout(), trashcanFlyout].find(
          (f) => f?.getWorkspace?.().getParentSvg?.() === flyoutEl
        ) ?? null
      );
    };

    // Drop the flyout half of the tap helper by removing the highlight class we
    // managed; the flyout's own focus state is left untouched.
    const clearFlyoutSelection = () => {
      if (flyoutSelected?.isConnected) {
        flyoutSelected.querySelector(':scope > .blocklyPath')?.classList.remove('blocklyActiveFocus');
      }
      flyoutSelected = null;
      workspace.flyoutTapSelectedId = null;
    };

    // Drop Blockly's own hover selection from flyout blocks. While a touch
    // moves, Blockly highlights each block under the pointer, even when the
    // gesture becomes a scroll — and the highlight sticks after release.
    // A scroll must leave nothing behind; a tap leaves only our blue.
    const removeFlyoutHover = (blockRoot) => {
      const blockId = blockRoot?.getAttribute('data-id');
      if (!blockId) return;
      const owned =
        getOwningFlyout(blockRoot)?.getWorkspace?.().getBlockById(blockId) ?? null;
      if (owned) {
        owned.removeSelect();
        return;
      }
      for (const flyout of [workspace.getFlyout(), trashcanFlyout]) {
        const block = flyout?.getWorkspace?.().getBlockById(blockId);
        if (block) {
          block.removeSelect();
          return;
        }
      }
    };
    const clearFlyoutHoverSelection = () => {
      for (const root of blocklyDiv.querySelectorAll(
        '.blocklyFlyout .blocklyDraggable.blocklySelected'
      )) {
        removeFlyoutHover(root);
      }
    };

    const getTapUnit = (block) => {
      let unit = block;
      while (unit?.isShadow() || unit?.outputConnection?.isConnected()) {
        const parent = unit.getParent();
        if (!parent) break;
        unit = parent;
      }
      return unit;
    };
    const getSelectedTapUnit = () => {
      const focusManager = Blockly.getFocusManager();
      const node = focusManager.getFocusedNode();
      if (!node) return null;
      if (node.id && workspace.getBlockById(node.id) === node) {
        const selected =
          node.getSvgRoot().classList.contains('blocklySelected') ||
          focusManager.ephemeralFocusTaken();
        return selected ? getTapUnit(node) : null;
      }
      const source = node.getSourceBlock?.();
      return source && workspace.getBlockById(source.id) === source ? getTapUnit(source) : null;
    };

    blocklyDiv.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType !== 'touch') return;
        // One tap at a time: a second finger must not steal the candidate.
        if (flyoutTapCandidate && e.pointerId !== flyoutTapCandidate.pointerId) return;
        const blockRoot = e.target.closest('.blocklyDraggable');
        const inFlyout = blockRoot?.closest('.blocklyFlyout') != null;
        const tapUnit =
          blockRoot && !inFlyout
            ? getTapUnit(workspace.getBlockById(blockRoot.getAttribute('data-id')))
            : null;
        // Workspace selection is Blockly's own; the flyout's is the block whose
        // SVG root we last focused, kept so the second tap or a drag passes
        // through to Blockly.
        const alreadySelected = inFlyout
          ? flyoutSelected === blockRoot
          : tapUnit
            ? tapUnit === getSelectedTapUnit() ||
              tapUnit.getSvgRoot().classList.contains('blocklySelected')
            : blockRoot?.classList.contains('blocklySelected');
        if (blockRoot && !alreadySelected) {
          // A first touch over an unselected block never performs the real
          // action; a second tap or a drag after selection does. A touch that
          // merely starts on the block is not a selection either — flyout
          // blocks are recreated whenever the flyout reopens, so they are
          // tracked here (see flyoutTapCandidate below). The workspace half
          // keeps selecting on the first tap; the flyout half defers it so a
          // drop-start scrolls the flyout instead.
          const blockId = blockRoot.getAttribute('data-id');
          if (!blockId) return;
          if (inFlyout) {
            // Drop-start on a flyout block is a scroll, same as dropping on
            // the flyout background: hand the pointer to Blockly's flyout
            // gesture, which scrolls once the drop exceeds the drag radius.
            // The blue highlight is applied only when the interaction settles
            // as a genuine tap (see the pointerup handler below).
            const gesture = workspace.getGesture(e);
            const flyout = getOwningFlyout(blockRoot) ?? workspace.getFlyout();
            if (gesture && flyout) {
              e.stopPropagation();
              gesture.handleFlyoutStart(e, flyout);
            }
            flyoutTapCandidate = {
              blockRoot,
              blockId,
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              asDrag: false,
            };
            return;
          }
          if (window.flockColorPicker?.isOpen) return;
          // Workspace selection is Blockly's own: tap selects now, a second
          // tap or a drag performs the real action.
          e.stopPropagation();
          e.preventDefault();
          const target = tapUnit ?? workspace.getCommentById(blockId);
          if (target) {
            clearFlyoutSelection();
            selectedBlock?.unselect();
            workspace.scrollBoundsIntoView = () => {};
            Blockly.getFocusManager().focusNode(target);
            Blockly.renderManagement.finishQueuedRenders().then(() => {
              delete workspace.scrollBoundsIntoView;
            });
            selectedBlock = target;
          }
        } else if (!blockRoot) {
          selectedBlock?.unselect();
          selectedBlock = null;
          clearFlyoutSelection();
        }
      },
      true
    );

    // Settle a drop that started over an unselected flyout block. Past the
    // drag radius it is a scroll, so the candidate is flagged and nothing is
    // highlighted. Otherwise it was a tap, applied here at pointerup.
    document.addEventListener(
      'pointermove',
      (e) => {
        const candidate = flyoutTapCandidate;
        if (!candidate || e.pointerType !== 'touch') return;
        if (e.pointerId !== candidate.pointerId) return;
        const dx = e.clientX - candidate.startX;
        const dy = e.clientY - candidate.startY;
        if (Math.hypot(dx, dy) > flyoutTapRadius) candidate.asDrag = true;
      },
      true
    );
    // Blockly highlights each flyout block under a moving pointer, including
    // the first millimetres of a scroll. Strip that hover selection back off
    // — this listener runs on bubble, after the block's own move listener
    // re-adds it each move, and before paint, so a scroll never flashes the
    // start block. Scoped to the undecided candidate so real block drags
    // (second tap, workspace) are untouched.
    document.addEventListener(
      'pointermove',
      (e) => {
        const candidate = flyoutTapCandidate;
        if (!candidate || e.pointerType !== 'touch') return;
        if (e.pointerId !== candidate.pointerId) return;
        const blockRoot = e.target?.closest?.('.blocklyDraggable');
        if (!blockRoot || !blockRoot.classList.contains('blocklySelected')) return;
        if (blockRoot.closest('.blocklyFlyout') == null) return;
        removeFlyoutHover(blockRoot);
      },
      false
    );
    document.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerType !== 'touch') return;
        clearFlyoutHoverSelection();
        const candidate = flyoutTapCandidate;
        if (!candidate || e.pointerId !== candidate.pointerId) return;
        flyoutTapCandidate = null;
        if (candidate.asDrag) return;
        const blockRoot = candidate.blockRoot;
        if (!blockRoot?.isConnected || !blockRoot.closest('.blocklyFlyout')) return;
        // Highlight the block with the same blue a focused block gets. The
        // class is applied directly — not via Blockly's focus manager —
        // because driving the focus machinery here moves DOM focus, whose
        // focusin/focusout guard promptly hands the highlight to a different
        // block. Blockly's own flyout bookkeeping still strips the class
        // after some taps, so the observer below re-asserts it.
        clearFlyoutSelection();
        selectedBlock?.unselect();
        selectedBlock = null;
        flyoutSelected = blockRoot;
        workspace.flyoutTapSelectedId = candidate.blockId;
        blockRoot.querySelector(':scope > .blocklyPath')?.classList.add('blocklyActiveFocus');
      },
      true
    );
    document.addEventListener(
      'pointercancel',
      (e) => {
        if (e.pointerType !== 'touch') return;
        clearFlyoutHoverSelection();
        if (flyoutTapCandidate?.pointerId === e.pointerId) flyoutTapCandidate = null;
      },
      true
    );

    // The flyout's own focus bookkeeping strips `blocklyActiveFocus` from the
    // tapped block a moment after some taps. Watch the flyout svgs and put the
    // class back; adding it triggers one more mutation that is then a no-op.
    for (const flyoutSvg of blocklyDiv.querySelectorAll('.blocklyFlyout')) {
      new MutationObserver(() => {
        if (workspace.isDragging?.()) return;
        if (!flyoutSelected?.isConnected || !flyoutSelected.closest('.blocklyFlyout')) return;
        const path = flyoutSelected.querySelector(':scope > .blocklyPath');
        if (path && !path.classList.contains('blocklyActiveFocus')) {
          path.classList.add('blocklyActiveFocus');
        }
      }).observe(flyoutSvg, { subtree: true, attributes: true, attributeFilter: ['class'] });
    }

    workspace.addChangeListener((e) => {
      if (e.type === Blockly.Events.BLOCK_DRAG && !e.isStart) {
        setTimeout(() => {
          Blockly.common.getSelected()?.unselect();
          selectedBlock = null;
          clearFlyoutSelection();
        }, 0);
      }
    });
  }

  installWorkspaceJumpDebug(workspace);

  workspace.addChangeListener((event) => {
    if (event.type !== Blockly.Events.CLICK || event.targetType !== 'block') return;
    const picker = window.flockColorPicker;
    if (!picker?.isOpen) return;
    const block = workspace.getBlockById(event.blockId);
    if (block?.type !== 'colour_from_string') return;
    block.setFieldValue(picker.currentColor.replace(/^#/, ''), 'COLOR');
  });

  let activeXyzBlock = null;

  workspace.addChangeListener((event) => {
    if (event.type !== Blockly.Events.SELECTED) return;

    if (!event.newElementId) {
      const widgetDiv = document.querySelector('.blocklyWidgetDiv');
      if (widgetDiv?.childElementCount > 0) return;
      activeXyzBlock?.getSvgRoot()?.removeAttribute('data-xyz-active');
      activeXyzBlock = null;
      return;
    }

    let block = workspace.getBlockById(event.newElementId);
    while (block && !block.inputList?.some((i) => ['X', 'Y', 'Z'].includes(i.name))) {
      block = block.getParent?.() ?? null;
    }

    if (block !== activeXyzBlock) {
      activeXyzBlock?.getSvgRoot()?.removeAttribute('data-xyz-active');
      activeXyzBlock = block ?? null;
      activeXyzBlock?.getSvgRoot()?.setAttribute('data-xyz-active', '');
    }
  });

  // Initialize keyboard navigation.

  const toolbox = workspace.getToolbox();
  toolbox.onKeyDown_ = function () {
    return false;
  };

  (function wireToolboxKeyboardOverrides() {
    if (!toolbox) return;
    const host = workspace.getInjectionDiv?.() || document;
    const toolboxDiv = toolbox.HtmlDiv || document.querySelector('.blocklyToolboxDiv');
    if (!toolboxDiv) return;
    let categoryTypePrefix = '';
    const TOOLBOX_OR_FLYOUT_SELECTOR = '.blocklyToolboxDiv, .blocklyToolbox, .blocklyFlyout';

    const resetCategoryTypePrefix = () => {
      categoryTypePrefix = '';
    };
    const stopEvent = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    const isInToolboxOrFlyout = (element) => !!element?.closest?.(TOOLBOX_OR_FLYOUT_SELECTOR);
    const isEditableTarget = (target) =>
      !!(
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      );

    const isToolboxContext = (element) =>
      !!element?.closest?.('.blocklyToolboxDiv, .blocklyToolbox');
    const isFlyoutContext = (element) =>
      !!element?.closest?.('.blocklyFlyout, .blocklyFlyoutEntry');

    const normalizeLabel = (label) =>
      (label || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .trim();

    const getMatchableCategories = () =>
      (toolbox.getToolboxItems?.() || []).filter((item) => {
        const def = item.getToolboxItemDef?.() || item.toolboxItemDef || item.toolboxItemDef_;
        const kind = (def?.kind || '').toLowerCase();
        return kind === 'category';
      });

    const getParentCategory = (item) =>
      item?.getParent?.() || item?.parentToolboxItem_ || item?.parentItem_ || item?.parent_;

    const expandCategoryBranch = (item) => {
      const seen = new Set();
      let current = item;
      while (current && !seen.has(current)) {
        seen.add(current);
        if (typeof current.setExpanded === 'function') {
          current.setExpanded(true);
        }
        current = getParentCategory(current);
      }
    };

    const applyPrefixMatch = (prefix) => {
      if (!prefix) return false;
      const normalizedPrefix = normalizeLabel(prefix);
      if (!normalizedPrefix) return false;

      const match = getMatchableCategories().find((item) => {
        const label = item.getName?.() || item.getToolboxItemDef?.()?.name || '';
        return normalizeLabel(label).startsWith(normalizedPrefix);
      });
      if (!match) return false;

      const focusManager = Blockly.getFocusManager?.();
      const currentlySelected = toolbox.getSelectedItem?.();
      if (currentlySelected === match) {
        focusManager?.focusTree?.(toolbox);
        focusManager?.focusNode?.(match);
        return true;
      }

      expandCategoryBranch(match);
      toolbox.setSelectedItem?.(match);
      const selectedItem = toolbox.getSelectedItem?.();
      if (selectedItem !== match) return false;

      focusManager?.focusTree?.(toolbox);
      const isSelectable =
        typeof selectedItem.isSelectable === 'function' ? selectedItem.isSelectable() : true;
      if (isSelectable) {
        focusManager?.focusNode?.(selectedItem);
      } else {
        toolboxDiv.focus();
      }
      const selectedClickTarget = selectedItem.getClickTarget?.() || selectedItem.getDiv?.();
      selectedClickTarget?.scrollIntoView?.({
        block: 'nearest',
        inline: 'nearest',
      });
      if (focusManager?.getFocusedTree?.() !== toolbox) {
        focusManager?.focusTree?.(toolbox);
      }
      if (isSelectable && focusManager?.getFocusedNode?.() !== selectedItem) {
        const clickTarget = selectedItem.getClickTarget?.() || selectedItem.getDiv?.();
        clickTarget?.focus?.();
        focusManager?.focusTree?.(toolbox);
        focusManager?.focusNode?.(selectedItem);
      }

      return true;
    };

    // Ctrl+F should focus the toolbox search when focus is in the toolbox
    const getSearchToolboxItem = () =>
      (toolbox.getToolboxItems?.() || []).find((item) => {
        const def = item.getToolboxItemDef?.() || item.toolboxItemDef || item.toolboxItemDef_;
        const kind = (def?.kind || '').toLowerCase();
        return (
          kind === 'search' ||
          item.SEARCH_INPUT_ID === 'toolbox-search-input' ||
          item.searchField?.id === 'toolbox-search-input'
        );
      });

    const focusToolboxSearch = () => {
      const focusExistingInput = (searchItem) => {
        const searchInput =
          searchItem?.searchField instanceof HTMLInputElement
            ? searchItem.searchField
            : toolbox.HtmlDiv?.querySelector?.("input#toolbox-search-input, input[type='search']");

        if (!(searchInput instanceof HTMLInputElement)) return null;

        searchInput.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        searchInput.focus();
        searchInput.select?.();
        return searchInput;
      };

      const searchItem = getSearchToolboxItem();
      if (!searchItem) return false;

      resetCategoryTypePrefix();
      toolbox.setSelectedItem?.(searchItem);
      const triggerMatchBlocks = (searchInput) => {
        if (!searchInput) return;
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchItem.matchBlocks?.();
      };

      const focusedInput = focusExistingInput(searchItem);
      if (focusedInput) {
        triggerMatchBlocks(focusedInput);
        setTimeout(() => {
          triggerMatchBlocks(focusExistingInput(searchItem));
        }, 0);
        return true;
      }

      setTimeout(() => {
        triggerMatchBlocks(focusExistingInput(searchItem));
      }, 0);
      return true;
    };

    host.addEventListener(
      'keydown',
      (e) => {
        const isFindShortcut = (e.ctrlKey || e.metaKey) && e.key?.toLowerCase() === 'f';
        if (!isFindShortcut) return;

        const activeElement = document.activeElement;
        const targetElement = e.target instanceof Element ? e.target : null;
        const inToolboxContext =
          isInToolboxOrFlyout(targetElement) || isInToolboxOrFlyout(activeElement);
        if (!inToolboxContext) return;

        stopEvent(e);
        focusToolboxSearch();
      },
      true
    );

    host.addEventListener(
      'focusin',
      (e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;

        if (target.matches?.("input[type='search'], input#toolbox-search-input")) {
          resetCategoryTypePrefix();
          return;
        }

        if (isFlyoutContext(target)) {
          resetCategoryTypePrefix();
          return;
        }

        if (!isToolboxContext(target)) {
          resetCategoryTypePrefix();
        }
      },
      true
    );

    host.addEventListener(
      'focusout',
      (e) => {
        const next = e.relatedTarget instanceof Element ? e.relatedTarget : null;
        if (!next || !isToolboxContext(next)) {
          resetCategoryTypePrefix();
        }
      },
      true
    );

    toolboxDiv.addEventListener(
      'click',
      () => {
        resetCategoryTypePrefix();
      },
      true
    );

    toolboxDiv.addEventListener(
      'keydown',
      (e) => {
        if (typeof e.key !== 'string') return;
        const target = e.target;

        const isFindShortcut = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f';
        if (isFindShortcut) {
          const targetElement = target instanceof Element ? target : null;
          const activeElement = document.activeElement;
          const inToolboxContext =
            isInToolboxOrFlyout(targetElement) || isInToolboxOrFlyout(activeElement);

          if (inToolboxContext) {
            stopEvent(e);
            focusToolboxSearch();
            return;
          }
        }

        if (isEditableTarget(target)) {
          return;
        }

        if (e.key === 'Escape') {
          resetCategoryTypePrefix();
          return;
        }

        if (
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight'
        ) {
          resetCategoryTypePrefix();
        }

        if (e.key === 'Backspace') {
          if (!categoryTypePrefix) return;
          categoryTypePrefix = categoryTypePrefix.slice(0, -1);
          if (!categoryTypePrefix) return;
          if (applyPrefixMatch(categoryTypePrefix)) {
            stopEvent(e);
          }
          return;
        }

        const isPrintableKey =
          e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey;
        if (isPrintableKey) {
          stopEvent(e);

          const nextPrefix = `${categoryTypePrefix}${e.key}`;
          if (applyPrefixMatch(nextPrefix)) {
            categoryTypePrefix = nextPrefix;
          } else if (applyPrefixMatch(e.key)) {
            categoryTypePrefix = e.key;
          }
          if (!isInToolboxOrFlyout(document.activeElement)) {
            toolboxDiv.focus();
            Blockly.getFocusManager?.()?.focusTree?.(toolbox);
          }
          return;
        }

        const flyout = toolbox.getFlyout?.();
        const flyoutVisible = !!flyout && !!flyout.isVisible?.();

        if (e.key === 'ArrowRight' && flyoutVisible) {
          resetCategoryTypePrefix();
          stopEvent(e);
          const flyoutWorkspace = flyout.getWorkspace?.();
          if (flyoutWorkspace) {
            const focusManager = Blockly.getFocusManager();
            focusManager.focusTree(flyoutWorkspace);
            if (focusManager.getFocusedNode() === flyoutWorkspace) {
              const first = flyoutWorkspace.getNavigator?.()?.getFirstNode?.();
              if (first) focusManager.focusNode(first);
            }
          }
          return;
        }

        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          resetCategoryTypePrefix();
          const selectedItem = toolbox.getSelectedItem?.();
          if (selectedItem && typeof selectedItem.toggleExpanded === 'function') {
            stopEvent(e);
            selectedItem.toggleExpanded();
          }
        }
      },
      true
    );
  })();

  initializeIfClauseConnectionChecker(workspace);
  installLoopHeaderDropCheck(workspace);
  installVariableScopeWarnings(workspace);
  window.flockRefreshContrastWarnings = installContrastWarnings(workspace);
  window.flockRefreshAnimationWarnings = installAnimationWarnings(workspace);
  installTableColumnRenames(workspace);
  installTableColumnWarnings(workspace);
  installTableValueWarnings(workspace);
  installTableLiveSync(workspace);

  (function wireToolboxSearchArrowDown() {
    const host = workspace.getInjectionDiv?.() || document;
    if (!host) {
      return;
    }

    host.addEventListener(
      'keydown',
      (e) => {
        const t = e.target;
        if (!t || t.tagName !== 'INPUT') return;
        if (t.type !== 'search') return;

        if (e.key === 'Enter') {
          const flyout = toolbox.getFlyout?.();
          const flyoutVisible = !!flyout && !!flyout.isVisible?.();
          const flyoutWorkspace = flyout?.getWorkspace?.();
          const firstResult = flyoutWorkspace?.getTopBlocks?.(false)?.[0];

          if (flyoutVisible && firstResult) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            Blockly.getFocusManager().focusTree(flyoutWorkspace);
            flyoutWorkspace.getCursor?.()?.setCurNode?.(firstResult);
          }
          return;
        }

        if (e.key !== 'ArrowDown') return;

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        const toolboxDiv =
          document.querySelector('.blocklyToolbox') ||
          host.querySelector('.blocklyToolbox') ||
          t.closest('.blocklyToolbox');

        if (toolboxDiv) {
          t.blur();
          toolboxDiv.focus();

          setTimeout(() => {
            const arrowEvent = new KeyboardEvent('keydown', {
              key: 'ArrowDown',
              keyCode: 40,
              code: 'ArrowDown',
              bubbles: true,
              cancelable: true,
            });
            toolboxDiv.dispatchEvent(arrowEvent);
          }, 10);
        }
      },
      true
    );
  })();

  (function simpleNoBumpTranslate() {
    const ws = Blockly.getMainWorkspace();
    const original = ws.translate.bind(ws);
    ws.translate = function (requestedX, newY) {
      const tb = this.getToolbox?.();
      const fo = this.getFlyout?.();
      const mm = this.getMetricsManager?.();
      const tbW =
        (tb && tb.getWidth?.()) ??
        (mm && mm.getAbsoluteMetrics ? mm.getAbsoluteMetrics().left : 0) ??
        0;
      let x = requestedX;
      if (fo && fo.isVisible?.()) {
        const foW = fo.getWidth?.() || 0;
        // Ignore stale flyout widths - a real flyout will be wider than a collapsed/empty one
        if (foW > 50) {
          const EPS = 1;
          if (x >= tbW + foW - EPS) {
            x -= foW;
          } else if (x - this.scrollX >= foW - EPS) {
            x -= foW;
          }
        }
      }
      return original(x, newY);
    };
  })();

  initContextMenus(workspace);
  initListReorder(workspace);

  // ---- Touch-friendly confirm dialog ----
  if (navigator.maxTouchPoints > 0) {
    Blockly.dialog.setConfirm((message, callback) => {
      const overlay = document.createElement('div');
      overlay.className = 'fc-confirm-overlay';

      const dialog = document.createElement('div');
      dialog.className = 'fc-confirm-dialog';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-modal', 'true');

      const msg = document.createElement('p');
      msg.className = 'fc-confirm-message';
      msg.textContent = message;

      const btnRow = document.createElement('div');
      btnRow.className = 'fc-confirm-buttons';

      // Icons: Font Awesome Free 6.7.2 by @fontawesome - https://fontawesome.com
      // License: https://fontawesome.com/license/free  Copyright 2025 Fonticons, Inc.
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'fc-confirm-btn fc-confirm-btn--cancel';
      cancelBtn.setAttribute('aria-label', translate('cancel') || 'Cancel');
      cancelBtn.append(
        svgIcon({ viewBox: '0 0 384 512', width: '24', height: '24', fill: 'currentColor' }, [['path', { d: 'M342.6 150.6c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L192 210.7 86.6 105.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3L146.7 256 41.4 361.4c-12.5 12.5-12.5 32.8 0 45.3s32.8 12.5 45.3 0L192 301.3 297.4 406.6c12.5 12.5 32.8 12.5 45.3 0s12.5-32.8 0-45.3L237.3 256 342.6 150.6z' }]])
      );

      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'fc-confirm-btn fc-confirm-btn--ok';
      okBtn.setAttribute('aria-label', Blockly.Msg['DIALOG_OK'] || 'OK');
      okBtn.append(
        svgIcon({ viewBox: '0 0 448 512', width: '24', height: '24', fill: 'currentColor' }, [['path', { d: 'M438.6 105.4c12.5 12.5 12.5 32.8 0 45.3l-256 256c-12.5 12.5-32.8 12.5-45.3 0l-128-128c-12.5-12.5-12.5-32.8 0-45.3s32.8-12.5 45.3 0L160 338.7 393.4 105.4c12.5-12.5 32.8-12.5 45.3 0z' }]])
      );

      const close = (result) => {
        overlay.remove();
        callback(result);
      };

      cancelBtn.addEventListener('pointerdown', () => close(false));
      okBtn.addEventListener('pointerdown', () => close(true));
      overlay.addEventListener('pointerdown', (e) => {
        if (e.target === overlay) close(false);
      });

      btnRow.append(cancelBtn, okBtn);
      dialog.append(msg, btnRow);
      overlay.append(dialog);
      document.body.appendChild(overlay);
    });
  }

  initializeTheme();

  // Register comment options for workspace comments
  Blockly.ContextMenuItems.registerCommentOptions();

  installShadowNavigationPatch(workspace);

  window.mainWorkspace = workspace;

  return workspace;
}

export function getWorkspace() {
  return workspace;
}

// Blockly records no events for shadow blocks, so undo and redo cannot bring
// back a shadow that a list's + filled in or its - removed. This records the
// shadow's state, id included, and places it again in the given direction.
class ListSlotShadowEvent extends Blockly.Events.BlockBase {
  constructor(block, slot, state, placeWhenForward) {
    super(block);
    this.type = 'flock_list_slot_shadow';
    this.slot = slot;
    this.state = state;
    this.placeWhenForward = placeWhenForward;
  }

  run(forward) {
    if (forward !== this.placeWhenForward) return;
    const block = Blockly.Workspace.getById(this.workspaceId)?.getBlockById(this.blockId);
    const connection = block?.getInput(this.slot)?.connection;
    if (!connection || connection.targetBlock()) return;
    placeShadow(connection, this.state);
  }
}

function placeShadow(connection, state) {
  Blockly.Events.disable();
  try {
    connection.setShadowState(state);
  } finally {
    Blockly.Events.enable();
  }
}

function recordListSlotRemoval() {
  const definition = Blockly.Blocks['lists_create_with'];
  if (!definition || definition.flockSlotRemovalRecorded) return;
  const init = definition.init;
  definition.init = function () {
    init.call(this);
    const removePart = this.removePart_;
    if (!removePart) return;
    this.removePart_ = function () {
      const slot = 'ADD' + (this.itemCount_ - 1);
      const shadow = this.getInputTargetBlock(slot);
      if (shadow?.isShadow() && Blockly.Events.isEnabled() && Blockly.Events.getRecordUndo()) {
        const state = Blockly.serialization.blocks.save(shadow, { addNextBlocks: false });
        Blockly.Events.fire(new ListSlotShadowEvent(this, slot, state, false));
      }
      removePart.call(this);
    };
  };
  definition.flockSlotRemovalRecorded = true;
}

// Mutation event values are the block's saveExtraState as JSON, e.g. {"itemCount":3}.
function listItemCount(extraState) {
  try {
    return JSON.parse(extraState || '{}').itemCount ?? 0;
  } catch {
    return 0;
  }
}

export function setupAutoValueBehavior(workspace) {
  recordListSlotRemoval();

  workspace.addChangeListener((event) => {
    if (
      event.type !== Blockly.Events.BLOCK_CHANGE ||
      event.element !== 'mutation' ||
      !event.recordUndo
    ) {
      return;
    }
    const block = workspace.getBlockById(event.blockId);
    if (block?.type !== 'lists_create_with') return;
    if (listItemCount(event.newValue) !== listItemCount(event.oldValue) + 1) return;

    let inputCount = 0;
    while (block.getInput('ADD' + inputCount)) inputCount++;
    if (inputCount < 2) return;

    const slot = 'ADD' + (inputCount - 1);
    const source = block.getInputTargetBlock('ADD' + (inputCount - 2));
    const lastConnection = block.getInput(slot).connection;
    if (!source || lastConnection.targetConnection) return;

    const state = Blockly.serialization.blocks.save(source, {
      addNextBlocks: false,
      saveIds: false,
    });

    const previousGroup = Blockly.Events.getGroup();
    Blockly.Events.setGroup(event.group || previousGroup);
    try {
      if (source.isShadow()) {
        state.id = Blockly.utils.idGenerator.genUid();
        placeShadow(lastConnection, state);
        Blockly.Events.fire(new ListSlotShadowEvent(block, slot, state, true));
      } else {
        const copy = Blockly.serialization.blocks.append(state, workspace, { recordUndo: true });
        lastConnection.connect(copy.outputConnection);
      }
    } finally {
      Blockly.Events.setGroup(previousGroup);
    }
  });
}

export function overrideSearchPlugin(workspace) {
  function getBlocksFromToolbox(workspace) {
    const toolboxBlocks = [];
    const seenTypes = new Set();

    function collectBlocks(schema, categoryName = '') {
      if (!schema) {
        return;
      }

      if ('contents' in schema) {
        const currentCategory = schema.name || categoryName;
        if (currentCategory === 'Snippets') {
          return;
        }

        schema.contents?.forEach((item) => {
          collectBlocks(item, currentCategory);
        });
        return;
      }

      if (schema.kind?.toLowerCase() === 'block' && schema.type && !seenTypes.has(schema.type)) {
        seenTypes.add(schema.type);
        toolboxBlocks.push({
          type: schema.type,
          text: schema.type,
          full: schema,
          keyword: schema.keyword,
        });
      }
    }

    workspace.options.languageTree?.contents?.forEach((item) => {
      collectBlocks(item);
    });

    // The Functions category is a dynamic `custom: 'PROCEDURE'` flyout with no
    // static entries, so the walk above finds nothing for it. Add the
    // definition blocks explicitly so they stay searchable; callers are added
    // per procedure at match time (procedureBlockDefinitions in blocksearch.js).
    for (const procedureBlock of PROCEDURE_SEARCH_BLOCKS) {
      if (!seenTypes.has(procedureBlock.type)) {
        seenTypes.add(procedureBlock.type);
        toolboxBlocks.push({
          type: procedureBlock.type,
          text: procedureBlock.type,
          full: procedureBlock,
          keyword: procedureBlock.keyword,
        });
      }
    }

    return toolboxBlocks;
  }

  const SearchCategory = Blockly.registry.getClass(Blockly.registry.Type.TOOLBOX_ITEM, 'search');

  if (!SearchCategory) {
    console.error('Search category not found in registry!');
    return;
  }

  SearchCategory.prototype.initBlockSearcher = function () {
    // Deliberately skip the plugin's trigram indexing: Flock searches its own index
    // (flockSearchIndexedBlocks), which also covers keyword synonyms, and skipping avoids
    // instantiating every block twice at startup.
    const blockSearcher = this.blockSearcher;

    const rebuildSearchIndex = () => {
      const cachedIndex = workspace.flockSearchIndexedBlocks;
      if (Array.isArray(cachedIndex)) {
        blockSearcher.indexedBlocks_ = cachedIndex;
        return;
      }

      const newIndex = buildSearchIndex();
      workspace.flockSearchIndexedBlocks = newIndex;
      blockSearcher.indexedBlocks_ = newIndex;
    };

    this.blockSearcher.indexBlocks = rebuildSearchIndex;
    workspace.flockBuildSearchIndex = rebuildSearchIndex;
    blockSearcher.indexedBlocks_ = workspace.flockSearchIndexedBlocks || null;

    // Override only the search primitive — native matchBlocks consumes it, so flyout rendering
    // and screen-reader announcements stay upstream; matchBlocks is wrapped below to localise
    // the placeholder and no-match labels.
    blockSearcher.blockTypesMatching = (rawQuery) => matchBlockDefinitions(workspace, rawQuery);

    if (!workspace.flockSearchIndexScheduled) {
      workspace.flockSearchIndexScheduled = true;
      const scheduleBuild = () => {
        workspace.flockSearchIndexScheduled = false;
        if (!workspace.flockSearchIndexedBlocks) {
          rebuildSearchIndex();
        }
      };

      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(scheduleBuild, {
          timeout: 1000,
        });
      } else {
        setTimeout(scheduleBuild, 0);
      }
    }

    // Keep a reference so other helpers can see the active search category.
    workspace.flockSearchCategory = this;
  };

  const toolboxBlocks = getBlocksFromToolbox(workspace);

  function getBlockMessage(blockType) {
    const definition = Blockly.Blocks?.[blockType];
    if (!definition) {
      return '';
    }

    const message0 =
      (typeof definition.message0 === 'string' && definition.message0) ||
      (typeof definition.json?.message0 === 'string' && definition.json.message0) ||
      '';

    if (!message0) {
      return '';
    }

    const resolvedMessage = Blockly.utils.replaceMessageReferences(message0);
    return translate(resolvedMessage);
  }

  function buildBlockLabel(block) {
    const parts = [];
    for (const input of block.inputList) {
      for (const field of input.fieldRow) {
        const text = field.getText().trim();
        if (!text || text === '*') continue;
        if (field instanceof Blockly.FieldDropdown) {
          parts.push(`[${text}]`);
        } else if (!field.EDITABLE) {
          parts.push(text);
        } else {
          parts.push(`(${text})`);
        }
      }
      if (input.type === (Blockly.inputTypes?.VALUE ?? 1)) {
        parts.push('( )');
      }
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function buildSearchIndex() {
    const blockCreationWorkspace = new Blockly.Workspace();
    const indexedBlocks = [];

    function applyFieldValues(block, fieldValues) {
      if (!block || !fieldValues) {
        return;
      }

      Object.entries(fieldValues).forEach(([fieldName, value]) => {
        const field = block.getField(fieldName);
        if (value === undefined || value === null || !field) {
          return;
        }

        if (typeof value === 'object') {
          field.loadState(value);
          return;
        }

        const normalizedValue = typeof value === 'string' ? value : String(value);
        block.setFieldValue(normalizedValue, fieldName);
      });
    }

    function addBlockFieldTerms(block, searchTerms, runDebugFields) {
      block.inputList.forEach((input) => {
        input.fieldRow.forEach((field) => {
          const fieldText = field.getText();
          if (fieldText) {
            searchTerms.add(fieldText);
            runDebugFields.push({
              name: field.name,
              text: fieldText,
              kind: field.constructor?.name,
            });
          }

          if (!indexesFieldValues(field)) {
            return;
          }

          if (!fieldText && typeof field.getValue === 'function') {
            const fieldValue = field.getValue();
            if (typeof fieldValue === 'string' && fieldValue.trim()) {
              searchTerms.add(fieldValue);
              runDebugFields.push({
                name: field.name,
                value: fieldValue,
                kind: field.constructor?.name,
              });
            }
          }

          if (field instanceof Blockly.FieldDropdown) {
            field.getOptions(true).forEach((option) => {
              if (typeof option[0] === 'string') {
                searchTerms.add(option[0]);
                runDebugFields.push({
                  name: field.name,
                  option: option[0],
                  kind: field.constructor?.name,
                });
              } else if ('alt' in option[0]) {
                searchTerms.add(option[0].alt);
                runDebugFields.push({
                  name: field.name,
                  option: option[0].alt,
                  kind: field.constructor?.name,
                });
              }
            });
          }
        });
      });
    }

    try {
      toolboxBlocks.forEach((blockInfo) => {
        const type = blockInfo.type;
        if (!type || type === '') {
          return;
        }

        const searchTerms = new Set();
        searchTerms.add(type.replaceAll('_', ' '));

        const runDebugFields = [];

        const keyword = blockInfo.keyword || blockInfo.full?.keyword;
        if (keyword) {
          searchTerms.add(keyword);
        }

        // Fresh definition blocks have a blank name; the Functions flyout
        // fills in the default ("do something"), so index and serve them the
        // same way. Rebuilt on language change, so this tracks translations.
        const defaultFields = blockInfo.full ? procedureDefDefaultFields(blockInfo.full) : null;
        const full = defaultFields
          ? { ...blockInfo.full, fields: { ...(blockInfo.full.fields ?? {}), ...defaultFields } }
          : (blockInfo.full ?? blockInfo);

        let block = null;
        try {
          block = blockCreationWorkspace.newBlock(type);
        } catch (error) {
          console.warn(`Search index: could not instantiate ${type}`, error);
        }
        if (!block) {
          // Still index the type and keyword so the block stays reachable
          // even when it cannot be instantiated headlessly (e.g. a call
          // block with no procedure model yet).
          indexedBlocks.push({
            ...blockInfo,
            full,
            text: Array.from(searchTerms).join(' ').toLowerCase(),
            outputCheck: type === 'procedures_callreturn' ? null : false,
          });
          return;
        }
        applyFieldValues(block, full?.fields);

        try {
          const labelText = typeof block.toString === 'function' ? block.toString().trim() : '';
          if (labelText) {
            searchTerms.add(labelText);
          } else {
            const fallbackMessage = getBlockMessage(type);
            if (fallbackMessage) searchTerms.add(fallbackMessage);
          }

          const blockLabel = buildBlockLabel(block) || getBlockMessage(type) || '';

          addBlockFieldTerms(block, searchTerms, runDebugFields);

          const inputDefinitions = full?.inputs;
          if (inputDefinitions) {
            Object.values(inputDefinitions).forEach((definition) => {
              const shadowType = definition?.shadow?.type;
              if (!shadowType) {
                return;
              }

              const shadowBlock = blockCreationWorkspace.newBlock(shadowType);
              if (!shadowBlock) {
                return;
              }
              applyFieldValues(shadowBlock, definition?.shadow?.fields);
              addBlockFieldTerms(shadowBlock, searchTerms, runDebugFields);
              shadowBlock.dispose(true);
            });
          }

          (workspace.flockBlockLabelMap ??= new Map()).set(type, blockLabel);
          indexedBlocks.push({
            ...blockInfo,
            full,
            text: Array.from(searchTerms).join(' ').toLowerCase(),
            // What the block can plug into: false for a statement, null for an
            // untyped output. Used to filter the value-socket block picker.
            outputCheck: block.outputConnection
              ? (block.outputConnection.getCheck() ?? null)
              : false,
          });
        } catch (error) {
          console.warn(`Search index: could not index ${type}`, error);
          indexedBlocks.push({
            ...blockInfo,
            full,
            text: Array.from(searchTerms).join(' ').toLowerCase(),
            outputCheck: type === 'procedures_callreturn' ? null : false,
          });
        }
      });
    } finally {
      blockCreationWorkspace.dispose();
    }

    return indexedBlocks;
  }

  const searchToolboxItem = workspace
    .getToolbox()
    ?.getToolboxItems?.()
    ?.find(
      (item) =>
        item instanceof SearchCategory ||
        item.getToolboxItemDef?.().kind === 'search' ||
        item.toolboxItemDef?.kind === 'search'
    );

  if (searchToolboxItem?.initBlockSearcher) {
    searchToolboxItem.initBlockSearcher();
  }

  // Wrap native matchBlocks only to localise the placeholder labels the plugin hard-codes
  // in English ("Type to search for blocks", "No matching blocks found").
  const nativeMatchBlocks = SearchCategory.prototype.matchBlocks;
  SearchCategory.prototype.matchBlocks = function () {
    nativeMatchBlocks.call(this);
    const label = this.flyoutItems_?.find?.((item) => item.kind === 'label');
    if (!label) return;
    const query = this.searchField?.value?.trim() || '';
    const localised = query ? translate('search_no_matching') : translate('search_type_to_search');
    if (label.text !== localised) {
      label.text = localised;
      this.parentToolbox_.refreshSelection();
    }
  };

  const toolboxDef = workspace.options.languageTree;
  workspace.updateToolbox(toolboxDef);
}
