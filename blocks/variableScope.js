import * as Blockly from 'blockly';

const PROCEDURE_DEFINITION_TYPES = new Set([
  'procedures_defnoreturn',
  'procedures_defreturn',
  'procedures_defprefab',
]);
const DECLARING_FIELDS = ['ID_VAR', 'CLONE_VAR'];
const LOCAL_BLOCK_TYPE = 'local_variable';
const LOOP_TYPES = new Set([
  'controls_for',
  'controls_forEach',
  'table_for_each_row',
  'create_copies',
  'create_table_copies',
]);
const LOOP_FIELDS = {
  create_copies: ['ITEM_VAR', 'INDEX'],
  create_table_copies: ['ITEM_VAR', 'ROW_VAR', 'INDEX'],
};
const SECTION_SCOPED = { create_copies: ['DO', 'THEN'], create_table_copies: ['DO', 'THEN'] };
const WRITING_FIELDS = { variables_set: ['VAR'], math_change: ['VAR'] };

function procedureParamIds(block) {
  if (!PROCEDURE_DEFINITION_TYPES.has(block.type)) return [];
  return (block.argData_ ?? []).map((arg) => arg.model.getId());
}

function variableFieldIds(block, names) {
  const fields = names ? names.map((name) => block.getField(name)) : [...block.getFields()];
  return fields
    .filter((field) => field instanceof Blockly.FieldVariable && field.getValue())
    .map((field) => field.getValue());
}

function declaredVariableIds(block) {
  return variableFieldIds(block, DECLARING_FIELDS);
}

function localBlockVariableIds(block) {
  if (block.type !== LOCAL_BLOCK_TYPE) return [];
  const id = block.getFieldValue('VAR');
  return id ? [id] : [];
}

function scopedVariableIds(block) {
  if (block.type === LOCAL_BLOCK_TYPE) return localBlockVariableIds(block);
  if (LOOP_TYPES.has(block.type)) {
    return (LOOP_FIELDS[block.type] ?? ['VAR', 'INDEX'])
      .map((name) => block.getFieldValue(name))
      .filter(Boolean);
  }
  if (!PROCEDURE_DEFINITION_TYPES.has(block.type)) return [];
  const body = block.getInputTargetBlock('STACK')?.getDescendants(false) ?? [];
  return [...procedureParamIds(block), ...body.flatMap(declaredVariableIds)];
}

function scopedSections(block) {
  return SECTION_SCOPED[block.type] ?? (LOOP_TYPES.has(block.type) ? ['DO'] : null);
}

function coversChild(ancestor, child) {
  const sections = scopedSections(ancestor);
  if (sections && child) {
    return sections.some((name) => ancestor.getInputTargetBlock(name) === child);
  }
  const encloses = LOOP_TYPES.has(ancestor.type) || PROCEDURE_DEFINITION_TYPES.has(ancestor.type);
  return !child || !encloses || child !== ancestor.getNextBlock();
}

function headerLoopVariableIds(connection) {
  const ids = new Set();
  let block = connection.getSourceBlock();
  let input = block.inputList.find((candidate) => candidate.connection === connection);
  while (block) {
    if (input && !scopedSections(block)?.includes(input.name) && LOOP_TYPES.has(block.type)) {
      scopedVariableIds(block).forEach((id) => ids.add(id));
    }
    const parent = block.getParent();
    input = parent?.getInputWithBlock(block);
    block = parent;
  }
  return ids;
}

function placesOwnLoopVariable(output, input) {
  if (output.type !== Blockly.ConnectionType.OUTPUT_VALUE) return false;
  const ids = headerLoopVariableIds(input);
  if (!ids.size) return false;
  return output
    .getSourceBlock()
    .getDescendants(false)
    .some((block) => variableFieldIds(block).some((id) => ids.has(id)));
}

export function refusesLoopHeaderDrop(a, b) {
  return placesOwnLoopVariable(a, b) || placesOwnLoopVariable(b, a);
}

export function isInsideProcedureDefinition(block) {
  for (let ancestor = block; ancestor; ancestor = ancestor.getSurroundParent()) {
    if (PROCEDURE_DEFINITION_TYPES.has(ancestor.type)) return true;
  }
  return false;
}

function idsInScope(block, scopeOf = scopedVariableIds) {
  const ids = new Set();
  for (
    let child = null, ancestor = block;
    ancestor;
    child = ancestor, ancestor = ancestor.getParent()
  ) {
    if (coversChild(ancestor, child)) scopeOf(ancestor).forEach((id) => ids.add(id));
  }
  return ids;
}

function alwaysLocalVariableIds(block) {
  if (PROCEDURE_DEFINITION_TYPES.has(block.type)) return procedureParamIds(block);
  if (block.type === LOCAL_BLOCK_TYPE || LOOP_TYPES.has(block.type)) {
    return scopedVariableIds(block);
  }
  return [];
}

function writtenVariableIds(block) {
  return variableFieldIds(block, [...DECLARING_FIELDS, ...(WRITING_FIELDS[block.type] ?? [])]);
}

function analyseScopes(workspace) {
  const blocks = workspace.getAllBlocks(false);
  const scopes = new Map(
    blocks.map((block) => [block, scopedVariableIds(block)]).filter(([, ids]) => ids.length)
  );
  const local = new Set([...scopes.values()].flat());
  const declaredLocal = new Set(blocks.flatMap(alwaysLocalVariableIds));
  const outsideReads = new Map();
  for (const block of blocks) {
    const usedIds = variableFieldIds(block).filter((id) => local.has(id));
    if (!usedIds.length) continue;
    const scope = idsInScope(block, (ancestor) => scopes.get(ancestor) ?? []);
    const written = writtenVariableIds(block);
    for (const id of usedIds.filter((used) => !scope.has(used))) {
      if (declaredLocal.has(id) && !written.includes(id)) {
        outsideReads.set(block, [...(outsideReads.get(block) ?? []), id]);
      } else {
        local.delete(id);
      }
    }
  }
  for (const [block, ids] of outsideReads) {
    const unavailable = ids.filter((id) => local.has(id));
    if (unavailable.length) outsideReads.set(block, unavailable);
    else outsideReads.delete(block);
  }
  return { local, outsideReads };
}

export function localVariableIds(workspace) {
  return analyseScopes(workspace).local;
}

export function unavailableVariableUses(workspace) {
  return analyseScopes(workspace).outsideReads;
}

export function outOfScopeLocalIds(block) {
  if (!block?.workspace || block.isInFlyout || block.isDeadOrDying()) return new Set();
  const hidden = localVariableIds(block.workspace);
  idsInScope(block).forEach((id) => hidden.delete(id));
  return hidden;
}

export function procedureLocalVariables(
  definition,
  workspaceLocal = localVariableIds(definition.workspace)
) {
  const local = new Set(workspaceLocal);
  procedureParamIds(definition).forEach((id) => local.delete(id));
  for (let block = definition.getInputTargetBlock('STACK'); block; block = block.getNextBlock()) {
    localBlockVariableIds(block).forEach((id) => local.delete(id));
  }
  const variableMap = definition.workspace.getVariableMap();
  return [...new Set(scopedVariableIds(definition))]
    .filter((id) => local.has(id))
    .map((id) => variableMap.getVariableById(id))
    .filter(Boolean);
}

function variableOptions(block, keep, valueOf) {
  const workspace = block?.workspace;
  if (!workspace) return [];
  const hidden = outOfScopeLocalIds(block);
  return workspace
    .getVariableMap()
    .getAllVariables()
    .filter((variable) => valueOf(variable) === keep || !hidden.has(variable.getId()))
    .map((variable) => [variable.name, valueOf(variable)]);
}

export class VariableNameDropdown extends Blockly.FieldDropdown {
  constructor(fixedOptions, valueOf = (variable) => variable.name) {
    super(function () {
      return [
        ...fixedOptions(),
        ...variableOptions(this.getSourceBlock(), this.candidateValue_ ?? this.getValue(), valueOf),
      ];
    });
    this.candidateValue_ = null;
  }

  doClassValidation_(newValue) {
    this.candidateValue_ = newValue;
    try {
      this.getOptions(false);
      return super.doClassValidation_(newValue);
    } finally {
      this.candidateValue_ = null;
    }
  }
}

// Like VariableNameDropdown, but stores the variable's id, so it serializes as
// field_variable does ({ id }) and follows renames.
export class VariableIdDropdown extends VariableNameDropdown {
  constructor(fixedOptions) {
    super(fixedOptions, (variable) => variable.getId());
  }

  referencesVariables() {
    return true;
  }

  getVariable() {
    return this.getSourceBlock()?.workspace?.getVariableMap().getVariableById(this.getValue()) ?? null;
  }

  getText_() {
    return this.getVariable()?.name ?? super.getText_();
  }

  refreshVariableName() {
    this.forceRerender();
  }

  saveState(doFullSerialization) {
    const variable = this.getVariable();
    if (!variable) return this.getValue();
    const state = { id: variable.getId() };
    if (doFullSerialization) {
      state.name = variable.name;
      state.type = variable.type;
    }
    return state;
  }

  loadState(state) {
    if (state && typeof state === 'object') {
      const workspace = this.getSourceBlock()?.workspace;
      const variable =
        workspace && state.name
          ? Blockly.Variables.getOrCreateVariablePackage(workspace, state.id, state.name, state.type ?? '')
          : null;
      this.setValue(variable?.getId() ?? state.id);
      return;
    }
    this.setValue(state);
  }
}
