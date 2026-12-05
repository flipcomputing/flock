import * as Blockly from 'blockly';
import { localVariableIds, procedureLocalVariables } from '../../blocks/variableScope.js';
import { javascriptGenerator } from 'blockly/javascript';
import { buildContainedIdSet } from '../../blocks/sectionContainment.js';
import { fromHost, halt, isHalt, markEngineFunction, toHost } from './data.js';

export const BREAK = { signal: 'break' };
export const CONTINUE = { signal: 'continue' };
export const RETURN = { signal: 'return' };

const noop = () => undefined;

export const PROCEDURE_DEFINITIONS = new Set([
  'procedures_defnoreturn',
  'procedures_defreturn',
  'procedures_defprefab',
]);

export const node = {
  sync: (run) => ({ run, async: false }),
  async: (run) => ({ run, async: true }),
  constant: (value) => ({ run: () => value, async: false, constant: true, value }),
  empty: { run: noop, async: false },
};

export class Scope {
  constructor(parent, { elidable = false, isFunction = false } = {}) {
    this.parent = parent;
    this.slots = new Map();
    this.elidable = elidable;
    this.isFunction = isFunction;
    this.hoists = [];
  }

  get hasFrame() {
    return !this.elidable || this.slots.size > 0;
  }

  declare(id) {
    if (!this.slots.has(id)) this.slots.set(id, this.slots.size);
    return this.slots.get(id);
  }

  get size() {
    return this.slots.size;
  }
}

function frameAt(hops) {
  switch (hops) {
    case 0:
      return (f) => f;
    case 1:
      return (f) => f.p;
    case 2:
      return (f) => f.p.p;
    default:
      return (f) => {
        for (let i = 0; i < hops; i++) f = f.p;
        return f;
      };
  }
}

export function evaluate(nodes, fn) {
  const runs = nodes.map((n) => n.run);
  if (!nodes.some((n) => n.async)) {
    switch (runs.length) {
      case 0:
        return node.sync((f) => fn([], f));
      case 1: {
        const [a] = runs;
        return node.sync((f) => fn([a(f)], f));
      }
      case 2: {
        const [a, b] = runs;
        return node.sync((f) => fn([a(f), b(f)], f));
      }
      default:
        return node.sync((f) =>
          fn(
            runs.map((r) => r(f)),
            f
          )
        );
    }
  }
  return node.async(async (f) => {
    const values = [];
    for (const n of nodes) values.push(n.async ? await n.run(f) : n.run(f));
    return fn(values, f);
  });
}

export function statement(nodes, fn, { awaitResult = false } = {}) {
  if (awaitResult) {
    const run = evaluate(nodes, fn).run;
    return node.async(async (f) => {
      await run(f);
      return undefined;
    });
  }
  // Not awaited: wait for the inputs, but not for a promise the call returns.
  const inner = evaluate(nodes, (values, f) => {
    fn(values, f);
  });
  const run = inner.run;
  return inner.async
    ? node.async(async (f) => {
        await run(f);
        return undefined;
      })
    : node.sync((f) => {
        run(f);
        return undefined;
      });
}

export function sequence(nodes) {
  nodes = nodes.filter((n) => n !== node.empty);
  if (nodes.length === 0) return node.empty;
  if (nodes.length === 1) return nodes[0];
  const runs = nodes.map((n) => n.run);
  if (!nodes.some((n) => n.async)) {
    return node.sync((f) => {
      for (const run of runs) {
        const signal = run(f);
        if (signal !== undefined) return signal;
      }
      return undefined;
    });
  }
  const flags = nodes.map((n) => n.async);
  return node.async(async (f) => {
    for (let i = 0; i < runs.length; i++) {
      const signal = flags[i] ? await runs[i](f) : runs[i](f);
      if (signal !== undefined) return signal;
    }
    return undefined;
  });
}

export function withFrame(body, size) {
  if (size === 0) return body;
  const run = body.run;
  return body.async
    ? node.async((f) => run({ v: new Array(size), p: f }))
    : node.sync((f) => run({ v: new Array(size), p: f }));
}

export class Compiler {
  constructor(workspace, executors, rt) {
    this.workspace = workspace;
    this.executors = executors;
    this.rt = rt;
    this.unsupported = new Set();
    this.scope = null;
    this.procedures = new Map();
    this.local = localVariableIds(workspace);
    this.loopDepth = 0;
    this.capturingCallbacks = 0;
    this.groupParentId = null;
    this.programScope = null;
    this.programFrame = { v: [], p: null };
  }

  // Whether compiling the body created a callback that can outlive one pass of
  // it, so each pass needs its own frame (as JS gives each loop pass its own let).
  capturesFrames(compile) {
    const before = this.capturingCallbacks;
    const result = compile();
    return { result, captures: this.capturingCallbacks !== before };
  }

  executorFor(block) {
    const executor = this.executors.get(block.type);
    if (!executor) this.unsupported.add(block.type);
    return executor;
  }

  block(block) {
    const executor = this.executorFor(block);
    return executor ? executor(block, this) : node.empty;
  }

  value(block, name, fallback) {
    const target = block.getInputTargetBlock(name);
    if (!target || !target.isEnabled()) return node.constant(fallback);
    const result = this.block(target);
    return result === node.empty ? node.constant(fallback) : result;
  }

  hasValue(block, name) {
    const target = block.getInputTargetBlock(name);
    return !!target && target.isEnabled();
  }

  inScope(scope, compile) {
    const previous = this.scope;
    this.scope = scope;
    try {
      return compile();
    } finally {
      this.scope = previous;
    }
  }

  declareLocals(first) {
    for (let b = first; b; b = b.getNextBlock()) {
      if (b.type === 'local_variable' && b.isEnabled()) {
        const id = b.getFieldValue('VAR');
        if (id) this.scope.declare(id);
      }
    }
  }

  chain(first) {
    this.declareLocals(first);
    const nodes = [];
    for (let b = first; b; b = b.getNextBlock()) {
      if (!b.isEnabled()) continue;
      nodes.push(this.block(b));
    }
    return sequence(nodes);
  }

  chainOf(block, name) {
    const first = block.getInputTargetBlock(name);
    return first ? this.chain(first) : node.empty;
  }

  statements(block, name) {
    const first = block.getInputTargetBlock(name);
    if (!first) return node.empty;
    const scope = new Scope(this.scope, { elidable: true });
    const body = this.inScope(scope, () => this.chain(first));
    return withFrame(body, scope.size);
  }

  loopBody(block, name) {
    this.loopDepth++;
    try {
      return this.statements(block, name);
    } finally {
      this.loopDepth--;
    }
  }

  resolve(id) {
    let hops = 0;
    for (let s = this.scope; s; s = s.parent) {
      if (s.slots.has(id)) return { hops, index: s.slots.get(id), scope: s };
      if (s.hasFrame) hops++;
    }
    return null;
  }

  variableName(id) {
    return this.workspace.getVariableMap().getVariableById(id)?.name ?? id;
  }

  generatedName(id) {
    return javascriptGenerator.nameDB_.getName(id, Blockly.Names.NameType.VARIABLE);
  }

  withGroupParent(groupId, compile) {
    const previous = this.groupParentId;
    this.groupParentId = groupId;
    try {
      return compile();
    } finally {
      this.groupParentId = previous;
    }
  }

  variableIdByName(name) {
    return this.workspace.getVariableMap().getVariable(name)?.getId() ?? null;
  }

  variable(id) {
    const found = id ? this.resolve(id) : null;
    if (!found) {
      const name = this.variableName(id);
      const fail = () => {
        throw new ReferenceError(`${name} is not defined`);
      };
      return { get: fail, set: fail };
    }
    const index = found.index;
    if (found.scope === this.programScope) {
      const program = this.programFrame;
      return {
        get: () => program.v[index],
        set: (_f, value) => {
          program.v[index] = value;
        },
      };
    }
    const at = frameAt(found.hops);
    return {
      get: (f) => at(f).v[index],
      set: (f, value) => {
        at(f).v[index] = value;
      },
    };
  }

  // A callback the API calls: a fresh function scope whose parameters shadow the
  // variables with the same ids, as the generated `async function(name) {}` did.
  callback(paramIds, compileBody) {
    this.capturingCallbacks++;
    const scope = new Scope(this.scope, { isFunction: true });
    const slots = paramIds.map((id) => scope.declare(id));
    const body = this.inScope(scope, compileBody);
    const run = body.run;
    const bodyAsync = body.async;
    const report = (error) => this.rt.reportProject(error);
    return (f) =>
      markEngineFunction(async (...args) => {
        const frame = { v: new Array(scope.size), p: f };
        for (let i = 0; i < slots.length; i++) {
          frame.v[slots[i]] = fromHost(args[i], 'a callback argument', report);
        }
        for (const hoist of scope.hoists) hoist(frame);
        if (bodyAsync) await run(frame);
        else run(frame);
        return undefined;
      });
  }

  // A plain synchronous callback returning a value, like the generated
  // `(row) => (formula)`.
  valueCallback(paramIds, compileValue) {
    this.capturingCallbacks++;
    const scope = new Scope(this.scope, { isFunction: true });
    const slots = paramIds.map((id) => scope.declare(id));
    const value = this.inScope(scope, compileValue);
    if (value.async) return null;
    const run = value.run;
    return (f) =>
      (...args) => {
        const frame = { v: new Array(scope.size), p: f };
        for (let i = 0; i < slots.length; i++) frame.v[slots[i]] = args[i];
        return run(frame);
      };
  }

  // Function declarations are hoisted: they exist from the start of the
  // enclosing function, before the statements before them have run.
  hoist(init) {
    let scope = this.scope;
    while (scope && !scope.isFunction) scope = scope.parent;
    scope?.hoists.push(init);
  }

  procedure(name) {
    return this.procedures.get(name) ?? null;
  }

  compileProcedures(topBlocks) {
    const defs = topBlocks.filter((b) => PROCEDURE_DEFINITIONS.has(b.type) && b.isEnabled());
    for (const def of defs) this.procedures.set(def.getFieldValue('NAME'), { def, call: null });
    for (const def of defs) {
      const record = this.procedures.get(def.getFieldValue('NAME'));
      record.call = this.compileProcedure(def);
    }
  }

  compileProcedure(def) {
    const scope = new Scope(this.scope, { isFunction: true });
    const paramIds = (def.argData_ ?? []).map((arg) => arg.model.getId());
    const groupId = def.type === 'procedures_defprefab' ? `__prefab_${def.id}` : null;
    if (groupId) paramIds.push(groupId);
    const paramSlots = paramIds.map((id) => scope.declare(id));
    const returnSlot = scope.declare(`__return_${def.id}`);
    const locals = procedureLocalVariables(def).map((variable) => ({
      slot: scope.declare(variable.getId()),
      initial: variable.name,
    }));
    const { body, result } = this.inScope(scope, () => {
      const first = def.getInputTargetBlock('STACK');
      const compileBody = () => (first ? this.chain(first) : node.empty);
      const body = groupId ? this.withGroupParent(groupId, compileBody) : compileBody();
      const result =
        def.type === 'procedures_defreturn' && this.hasValue(def, 'RETURN')
          ? this.value(def, 'RETURN', undefined)
          : null;
      return { body, result };
    });
    const runBody = body.run;
    const bodyAsync = body.async;
    const runResult = result?.run;
    const resultAsync = result?.async;
    const size = scope.size;
    return async (outer, args) => {
      const frame = { v: new Array(size), p: outer };
      for (let i = 0; i < paramSlots.length; i++) frame.v[paramSlots[i]] = args[i];
      for (const { slot, initial } of locals) frame.v[slot] = initial;
      for (const hoist of scope.hoists) hoist(frame);
      const signal = bodyAsync ? await runBody(frame) : runBody(frame);
      if (signal === RETURN) return frame.v[returnSlot];
      if (!runResult) return undefined;
      return resultAsync ? await runResult(frame) : runResult(frame);
    };
  }

  // Calls a Flock API function the way the sandbox wrapper did: arguments are
  // copied in, plain data copied out, and an API error is reported and halts
  // the calling script.
  apiCall(name, args) {
    if (this.rt.signal?.aborted) throw halt();
    const fn = this.rt.api[name];
    if (typeof fn !== 'function') throw new TypeError(`${name} is not a function`);
    let result;
    try {
      result = fn(...args.map((arg) => toHost(arg, name)));
    } catch (error) {
      this.rt.reportHost(error);
      throw halt();
    }
    return fromHost(result, name, (error) => this.rt.reportHost(error));
  }

  api(name, argNodes, buildArgs = (values) => values, { awaitResult = false } = {}) {
    return statement(argNodes, (values) => this.apiCall(name, buildArgs(values)), { awaitResult });
  }

  apiValue(name, argNodes, buildArgs = (values) => values, { awaitResult = false } = {}) {
    const inner = evaluate(argNodes, (values) => this.apiCall(name, buildArgs(values)));
    if (!awaitResult) return inner;
    const run = inner.run;
    return node.async(async (f) => await run(f));
  }
}

export function compileWorkspace(workspace, executors, rt) {
  javascriptGenerator.init(workspace);
  const compiler = new Compiler(workspace, executors, rt);
  const topBlocks = workspace.getTopBlocks(true);

  const contained = buildContainedIdSet(workspace);

  const programScope = new Scope(null, { isFunction: true });
  compiler.programScope = programScope;
  const globals = Blockly.Variables.allUsedVarModels(workspace).filter(
    (variable) => !compiler.local.has(variable.getId())
  );
  const globalInitial = globals.map((variable) => ({
    slot: programScope.declare(variable.getId()),
    initial: variable.name,
  }));

  const statements = compiler.inScope(programScope, () => {
    for (const top of topBlocks) {
      if (top.type === 'section' && !contained.has(top.id)) {
        programScope.declare(`__section_${top.id}`);
      }
    }
    compiler.compileProcedures(topBlocks);
    const nodes = [];
    for (const top of topBlocks) {
      if (contained.has(top.id)) continue;
      if (!top.isEnabled() && !top.getNextBlock()) continue;
      if (PROCEDURE_DEFINITIONS.has(top.type)) continue;
      if (top.outputConnection) {
        if (top.isEnabled()) nodes.push(statement([compiler.block(top)], () => undefined));
        continue;
      }
      nodes.push(compiler.chain(top));
    }
    return sequence(nodes);
  });

  javascriptGenerator.finish('');
  if (compiler.unsupported.size) return { unsupported: [...compiler.unsupported].sort() };

  return {
    unsupported: [],
    readGlobal(id) {
      const slot = programScope.slots.get(id);
      return slot === undefined ? undefined : compiler.programFrame.v?.[slot];
    },
    run() {
      const frame = compiler.programFrame;
      frame.v = new Array(programScope.size);
      for (const { slot, initial } of globalInitial) frame.v[slot] = initial;
      rt.programFrame = frame;
      for (const hoist of programScope.hoists) hoist(frame);
      return (async () => {
        if (statements.async) await statements.run(frame);
        else statements.run(frame);
      })();
    },
  };
}

export { isHalt };
