import { BREAK, CONTINUE, RETURN, Scope, evaluate, node, statement } from './compiler.js';
import { listIndex, optionValue } from './data.js';

const LOOP_BUDGET_MS = 16;

const COMPARE = {
  EQ: (a, b) => a == b,
  NEQ: (a, b) => a != b,
  LT: (a, b) => a < b,
  LTE: (a, b) => a <= b,
  GT: (a, b) => a > b,
  GTE: (a, b) => a >= b,
};

const ARITHMETIC = {
  ADD: (a, b) => a + b,
  MINUS: (a, b) => a - b,
  MULTIPLY: (a, b) => a * b,
  DIVIDE: (a, b) => a / b,
  POWER: (a, b) => Math.pow(a, b),
};

const SINGLE = {
  NEG: (x) => -x,
  ABS: Math.abs,
  ROOT: Math.sqrt,
  LN: Math.log,
  EXP: Math.exp,
  POW10: (x) => Math.pow(10, x),
  ROUND: Math.round,
  ROUNDUP: Math.ceil,
  ROUNDDOWN: Math.floor,
  SIN: (x) => Math.sin((x / 180) * Math.PI),
  COS: (x) => Math.cos((x / 180) * Math.PI),
  TAN: (x) => Math.tan((x / 180) * Math.PI),
  LOG10: (x) => Math.log(x) / Math.log(10),
  ASIN: (x) => (Math.asin(x) / Math.PI) * 180,
  ACOS: (x) => (Math.acos(x) / Math.PI) * 180,
  ATAN: (x) => (Math.atan(x) / Math.PI) * 180,
};

const ROUND = { ROUND: Math.round, ROUNDUP: Math.ceil, ROUNDDOWN: Math.floor };

function unary(c, block, name, fallback, fn) {
  const arg = c.value(block, name, fallback);
  const run = arg.run;
  return arg.async ? node.async(async (f) => fn(await run(f))) : node.sync((f) => fn(run(f)));
}

// One closure per operator and operand shape, so each operator gets its own
// call sites instead of sharing one generic closure that calls through `fn`.
const SPECIALISED = {
  ADD: [(a, b) => (f) => a(f) + b(f), (a, k) => (f) => a(f) + k, (k, b) => (f) => k + b(f)],
  MINUS: [(a, b) => (f) => a(f) - b(f), (a, k) => (f) => a(f) - k, (k, b) => (f) => k - b(f)],
  MULTIPLY: [(a, b) => (f) => a(f) * b(f), (a, k) => (f) => a(f) * k, (k, b) => (f) => k * b(f)],
  DIVIDE: [(a, b) => (f) => a(f) / b(f), (a, k) => (f) => a(f) / k, (k, b) => (f) => k / b(f)],
  MODULO: [(a, b) => (f) => a(f) % b(f), (a, k) => (f) => a(f) % k, (k, b) => (f) => k % b(f)],
  EQ: [(a, b) => (f) => a(f) == b(f), (a, k) => (f) => a(f) == k, (k, b) => (f) => k == b(f)],
  NEQ: [(a, b) => (f) => a(f) != b(f), (a, k) => (f) => a(f) != k, (k, b) => (f) => k != b(f)],
  LT: [(a, b) => (f) => a(f) < b(f), (a, k) => (f) => a(f) < k, (k, b) => (f) => k < b(f)],
  LTE: [(a, b) => (f) => a(f) <= b(f), (a, k) => (f) => a(f) <= k, (k, b) => (f) => k <= b(f)],
  GT: [(a, b) => (f) => a(f) > b(f), (a, k) => (f) => a(f) > k, (k, b) => (f) => k > b(f)],
  GTE: [(a, b) => (f) => a(f) >= b(f), (a, k) => (f) => a(f) >= k, (k, b) => (f) => k >= b(f)],
};

function binary(c, block, nameA, nameB, fallback, fn, op) {
  const a = c.value(block, nameA, fallback);
  const b = c.value(block, nameB, fallback);
  if (a.async || b.async) return evaluate([a, b], ([x, y]) => fn(x, y));
  const shapes = optionValue(SPECIALISED, op);
  if (a.constant && b.constant) return node.constant(fn(a.value, b.value));
  if (!shapes) return node.sync((f) => fn(a.run(f), b.run(f)));
  if (b.constant) return node.sync(shapes[1](a.run, b.value));
  if (a.constant) return node.sync(shapes[2](a.value, b.run));
  return node.sync(shapes[0](a.run, b.run));
}

export function loopBudget(rt) {
  let started = performance.now();
  let count = 0;
  return () => {
    if ((count++ & 15) !== 0 || performance.now() - started <= LOOP_BUDGET_MS) return null;
    return new Promise((resolve) => rt.loopYield(resolve)).then(() => {
      started = performance.now();
    });
  };
}

function runner(n) {
  return n.async ? n.run : null;
}

function ifChain(c, clauses, elseBody) {
  const conditions = clauses.map((clause) => clause.condition);
  const bodies = clauses.map((clause) => clause.body);
  const all = [...conditions, ...bodies, ...(elseBody ? [elseBody] : [])];
  if (!all.some((n) => n.async)) {
    const conds = conditions.map((n) => n.run);
    const runs = bodies.map((n) => n.run);
    const otherwise = elseBody?.run;
    return node.sync((f) => {
      for (let i = 0; i < conds.length; i++) {
        if (conds[i](f)) return runs[i](f);
      }
      return otherwise ? otherwise(f) : undefined;
    });
  }
  return node.async(async (f) => {
    for (let i = 0; i < conditions.length; i++) {
      const value = conditions[i].async ? await conditions[i].run(f) : conditions[i].run(f);
      if (value) return bodies[i].async ? await bodies[i].run(f) : bodies[i].run(f);
    }
    if (!elseBody) return undefined;
    return elseBody.async ? await elseBody.run(f) : elseBody.run(f);
  });
}

function oneBased(block) {
  return block.workspace.options.oneBasedIndex !== false;
}

function isClause(block) {
  return block && block.type === 'if_clause';
}

function listSource(c, block, name) {
  const target = block.getInputTargetBlock(name);
  return { value: c.value(block, name, undefined), isVariable: target?.type === 'variables_get' };
}

export function registerCoreExecutors(map) {
  const define = (type, fn) => map.set(type, fn);

  define('math_number', (block) => node.constant(Number(block.getFieldValue('NUM'))));
  define('text', (block) => node.constant(String(block.getFieldValue('TEXT') ?? '')));
  define('text_multiline', (block) => node.constant(String(block.getFieldValue('TEXT') ?? '')));
  define('colour', (block) => node.constant(block.getFieldValue('COLOR')));
  define('logic_boolean', (block) => node.constant(block.getFieldValue('BOOL') === 'TRUE'));
  define('logic_null', () => node.constant(null));
  define('comment', () => node.empty);

  define('variables_get', (block, c) => {
    const { get } = c.variable(block.getFieldValue('VAR'));
    return node.sync(get);
  });

  define('variables_set', (block, c) => {
    const { set } = c.variable(block.getFieldValue('VAR'));
    const value = c.value(block, 'VALUE', 0);
    const run = value.run;
    return value.async
      ? node.async(async (f) => {
          set(f, await run(f));
        })
      : node.sync((f) => {
          set(f, run(f));
        });
  });

  define('local_variable', (block, c) => {
    const { set } = c.variable(block.getFieldValue('VAR'));
    if (!c.hasValue(block, 'VALUE')) return node.sync((f) => set(f, undefined));
    const value = c.value(block, 'VALUE', undefined);
    const run = value.run;
    return value.async
      ? node.async(async (f) => {
          set(f, await run(f));
        })
      : node.sync((f) => {
          set(f, run(f));
        });
  });

  define('math_change', (block, c) => {
    const { get, set } = c.variable(block.getFieldValue('VAR'));
    const delta = c.value(block, 'DELTA', 0);
    const run = delta.run;
    const base = (f) => {
      const current = get(f);
      return typeof current === 'number' ? current : 0;
    };
    return delta.async
      ? node.async(async (f) => {
          const start = base(f);
          set(f, start + (await run(f)));
        })
      : node.sync((f) => {
          const start = base(f);
          set(f, start + run(f));
        });
  });

  define('math_arithmetic', (block, c) =>
    binary(c, block, 'A', 'B', 0, optionValue(ARITHMETIC, block.getFieldValue('OP')), block.getFieldValue('OP'))
  );
  define('math_single', (block, c) => unary(c, block, 'NUM', 0, optionValue(SINGLE, block.getFieldValue('OP'))));
  define('math_round', (block, c) => {
    const op = block.getFieldValue('OP');
    const places = Number(block.getFieldValue('PLACES')) || 0;
    const mode = optionValue(ROUND, op) ? op : 'ROUND';
    if (places === 0 && mode !== 'ROUND') return unary(c, block, 'NUM', 0, ROUND[mode]);
    return c.apiValue('roundTo', [c.value(block, 'NUM', 0), node.constant(places), node.constant(mode)]);
  });
  define('math_modulo', (block, c) =>
    binary(c, block, 'DIVIDEND', 'DIVISOR', 0, (a, b) => a % b, 'MODULO')
  );
  define('math_constrain', (block, c) =>
    evaluate(
      [c.value(block, 'VALUE', 0), c.value(block, 'LOW', 0), c.value(block, 'HIGH', Infinity)],
      ([value, low, high]) => Math.min(Math.max(value, low), high)
    )
  );
  define('math_random_int', (block, c) =>
    c.apiValue('randomInteger', [c.value(block, 'FROM', 0), c.value(block, 'TO', 0)])
  );

  define('logic_compare', (block, c) =>
    binary(c, block, 'A', 'B', 0, optionValue(COMPARE, block.getFieldValue('OP')), block.getFieldValue('OP'))
  );

  define('logic_operation', (block, c) => {
    const and = block.getFieldValue('OP') === 'AND';
    const hasA = c.hasValue(block, 'A');
    const hasB = c.hasValue(block, 'B');
    const missing = !hasA && !hasB ? false : and;
    const a = c.value(block, 'A', missing);
    const b = c.value(block, 'B', missing);
    if (!a.async && !b.async) {
      const ra = a.run;
      const rb = b.run;
      return and ? node.sync((f) => ra(f) && rb(f)) : node.sync((f) => ra(f) || rb(f));
    }
    return node.async(async (f) => {
      const first = a.async ? await a.run(f) : a.run(f);
      if (and ? !first : first) return first;
      return b.async ? await b.run(f) : b.run(f);
    });
  });

  define('logic_negate', (block, c) => unary(c, block, 'BOOL', true, (x) => !x));

  define('logic_ternary', (block, c) => {
    const test = c.value(block, 'IF', false);
    const then = c.value(block, 'THEN', null);
    const otherwise = c.value(block, 'ELSE', null);
    if (!test.async && !then.async && !otherwise.async) {
      return node.sync((f) => (test.run(f) ? then.run(f) : otherwise.run(f)));
    }
    return node.async(async (f) => {
      const value = test.async ? await test.run(f) : test.run(f);
      const branch = value ? then : otherwise;
      return branch.async ? await branch.run(f) : branch.run(f);
    });
  });

  define('text_join', (block, c) => {
    const count = block.itemCount_ ?? 0;
    const items = Array.from({ length: count }, (_, i) => c.value(block, 'ADD' + i, ''));
    if (count === 0) return node.constant('');
    if (count === 1) return evaluate(items, ([a]) => String(a));
    if (count === 2) return evaluate(items, ([a, b]) => String(a) + String(b));
    return evaluate(items, (values) => values.join(''));
  });

  define('lists_create_empty', () => node.sync(() => []));
  define('lists_create_with', (block, c) => {
    const count = block.itemCount_ ?? 0;
    return evaluate(
      Array.from({ length: count }, (_, i) => c.value(block, 'ADD' + i, null)),
      (values) => values
    );
  });
  define('lists_length', (block, c) => {
    const list = c.value(block, 'VALUE', undefined);
    const fresh = !c.hasValue(block, 'VALUE');
    return evaluate([list], ([value]) => (fresh ? [] : value).length);
  });

  define('lists_getIndex', (block, c) => {
    const mode = block.getFieldValue('MODE') || 'GET';
    const where = block.getFieldValue('WHERE') || 'FROM_START';
    const hasList = c.hasValue(block, 'VALUE');
    const listNode = c.value(block, 'VALUE', undefined);
    const atNode = c.value(block, 'AT', oneBased(block) ? 1 : 0);
    const list = (value) => (hasList ? value : []);
    let op;
    switch (where) {
      case 'FIRST':
        op = optionValue(
          { GET: (l) => l[0], GET_REMOVE: (l) => l.shift(), REMOVE: (l) => l.shift() },
          mode
        );
        break;
      case 'LAST':
        op = optionValue(
          { GET: (l) => l.slice(-1)[0], GET_REMOVE: (l) => l.pop(), REMOVE: (l) => l.pop() },
          mode
        );
        break;
      case 'FROM_START':
        op = optionValue(
          {
            GET: (l, at) => l[listIndex(at - 1)],
            GET_REMOVE: (l, at) => l.splice(at - 1, 1)[0],
            REMOVE: (l, at) => l.splice(at - 1, 1),
          },
          mode
        );
        break;
      case 'FROM_END':
        op = optionValue(
          {
            GET: (l, at) => l.slice(-at)[0],
            GET_REMOVE: (l, at) => l.splice(-at, 1)[0],
            REMOVE: (l, at) => l.splice(-at, 1),
          },
          mode
        );
        break;
      case 'RANDOM':
        op = (l) => {
          const x = c.apiCall('randomInteger', [0, l.length - 1]);
          return mode === 'GET' ? l[x] : l.splice(x, 1)[0];
        };
        break;
    }
    const usesAt = where === 'FROM_START' || where === 'FROM_END';
    const inputs = usesAt ? [listNode, atNode] : [listNode];
    if (!oneBased(block)) {
      const zeroBased = optionValue(
        {
          FROM_START: {
            GET: (l, at) => l[listIndex(at)],
            GET_REMOVE: (l, at) => l.splice(at, 1)[0],
            REMOVE: (l, at) => l.splice(at, 1),
          },
          FROM_END: {
            GET: (l, at) => l.slice(-(at + 1))[0],
            GET_REMOVE: (l, at) => l.splice(-(at + 1), 1)[0],
            REMOVE: (l, at) => l.splice(-(at + 1), 1),
          },
        },
        where
      );
      if (zeroBased) op = optionValue(zeroBased, mode);
    }
    const compute = ([l, at]) => op(list(l), at);
    return mode === 'REMOVE' ? statement(inputs, compute) : evaluate(inputs, compute);
  });

  define('lists_setIndex', (block, c) => {
    const mode = block.getFieldValue('MODE') || 'SET';
    const where = block.getFieldValue('WHERE') || 'FROM_START';
    const hasList = c.hasValue(block, 'LIST');
    const listNode = c.value(block, 'LIST', undefined);
    const atNode = c.value(block, 'AT', oneBased(block) ? 1 : 0);
    const valueNode = c.value(block, 'TO', null);
    const insert = mode === 'INSERT';
    const base = oneBased(block) ? 1 : 0;
    // The position is worked out before the new value is evaluated, as in the
    // generated `list[position] = value`.
    const positions = {
      FIRST: () => 0,
      LAST: (l) => (insert ? null : l.length - 1),
      FROM_START: (_l, at) => (insert ? at - base : listIndex(at - base)),
      FROM_END: (l, at) => l.length - (base ? at : at + 1),
      RANDOM: (l) => c.apiCall('randomInteger', [0, l.length - 1]),
    };
    const write = (l, position, v) => {
      if (!insert) l[position] = v;
      else if (where === 'FIRST') l.unshift(v);
      else if (where === 'LAST') l.push(v);
      else l.splice(position, 0, v);
    };
    const usesAt = where === 'FROM_START' || where === 'FROM_END';
    const target = evaluate(usesAt ? [listNode, atNode] : [listNode], ([value, at]) => {
      const l = hasList ? value : [];
      return { l, position: optionValue(positions, where)(l, at) };
    });
    if (!target.async && !valueNode.async) {
      return node.sync((f) => {
        const { l, position } = target.run(f);
        write(l, position, valueNode.run(f));
      });
    }
    return node.async(async (f) => {
      const { l, position } = target.async ? await target.run(f) : target.run(f);
      write(l, position, valueNode.async ? await valueNode.run(f) : valueNode.run(f));
    });
  });

  define('controls_flow_statements', (block) => {
    const signal = block.getFieldValue('FLOW') === 'BREAK' ? BREAK : CONTINUE;
    return node.sync(() => signal);
  });

  define('if_clause', (block, c) => {
    const mode = block.getFieldValue('MODE');
    const prev = block.getPreviousBlock();
    if (isClause(prev) && mode !== 'IF') return node.empty;
    const chain = [];
    for (let cur = block; cur && isClause(cur);) {
      chain.push(cur);
      const next = cur.getNextBlock();
      if (next && isClause(next) && next.getFieldValue('MODE') === 'IF') break;
      cur = next;
    }
    const clauses = [
      { condition: c.value(chain[0], 'COND', false), body: c.statements(chain[0], 'DO') },
    ];
    let elseBody = null;
    for (let i = 1; i < chain.length; i++) {
      const clauseMode = chain[i].getFieldValue('MODE');
      if (clauseMode === 'ELSEIF') {
        clauses.push({
          condition: c.value(chain[i], 'COND', false),
          body: c.statements(chain[i], 'DO'),
        });
        continue;
      }
      if (clauseMode === 'ELSE') elseBody = c.statements(chain[i], 'DO');
      break;
    }
    return ifChain(c, clauses, elseBody);
  });

  define('controls_if', (block, c) => {
    const clauses = [];
    for (let n = 0; block.getInput('IF' + n); n++) {
      clauses.push({
        condition: c.value(block, 'IF' + n, false),
        body: c.statements(block, 'DO' + n),
      });
    }
    const elseBody = block.getInput('ELSE') ? c.statements(block, 'ELSE') : null;
    return ifChain(c, clauses, elseBody);
  });

  define('controls_repeat_ext', (block, c) => {
    const times = block.getField('TIMES')
      ? node.constant(Number(block.getFieldValue('TIMES')))
      : c.value(block, 'TIMES', 0);
    const live = block.getInputTargetBlock('TIMES')?.type === 'variables_get';
    const body = c.loopBody(block, 'DO');
    const runAsync = runner(body);
    const runSync = body.run;
    return node.async(async (f) => {
      let end = times.async ? await times.run(f) : times.run(f);
      for (let count = 0; count < end; count++) {
        await c.apiCall('wait', [0.005]);
        const signal = runAsync ? await runAsync(f) : runSync(f);
        if (signal === BREAK) break;
        if (signal === RETURN) return RETURN;
        if (live) end = times.run(f);
      }
    });
  });

  define('controls_whileUntil', (block, c) => {
    const until = block.getFieldValue('MODE') === 'UNTIL';
    const condition = c.value(block, 'BOOL', false);
    const body = c.loopBody(block, 'DO');
    const runAsync = runner(body);
    const runSync = body.run;
    return node.async(async (f) => {
      const pace = c.rt.loopPacer();
      while (true) {
        await new Promise((resolve) => pace(resolve));
        const value = condition.async ? await condition.run(f) : condition.run(f);
        if (!(until ? !value : value)) break;
        const signal = runAsync ? await runAsync(f) : runSync(f);
        if (signal === BREAK) break;
        if (signal === RETURN) return RETURN;
      }
    });
  });

  define('controls_for', (block, c) => {
    const loopScope = new Scope(c.scope);
    const slot = loopScope.declare(block.getFieldValue('VAR'));
    const {
      result: { from, to, by, body },
      captures,
    } = c.capturesFrames(() =>
      c.inScope(loopScope, () => ({
        from: c.value(block, 'FROM', 0),
        to: c.value(block, 'TO', 0),
        by: c.value(block, 'BY', 1),
        body: c.loopBody(block, 'DO'),
      }))
    );
    const [fromAsync, toAsync, byAsync, bodyAsync] = [from, to, by, body].map(runner);
    const [fromRun, toRun, byRun, bodyRun] = [from, to, by, body].map((n) => n.run);
    return node.async(async (f) => {
      const tick = loopBudget(c.rt);
      let frame = { v: [undefined], p: f };
      frame.v[slot] = fromAsync ? await fromAsync(frame) : fromRun(frame);
      while (true) {
        const increment = byAsync ? await byAsync(frame) : byRun(frame);
        const limit = toAsync ? await toAsync(frame) : toRun(frame);
        if (!(increment > 0 ? frame.v[slot] <= limit : frame.v[slot] >= limit)) break;
        const pause = tick();
        if (pause) await pause;
        const signal = bodyAsync ? await bodyAsync(frame) : bodyRun(frame);
        if (signal === BREAK) break;
        if (signal === RETURN) return RETURN;
        if (captures) frame = { v: [frame.v[slot]], p: f };
        frame.v[slot] += byAsync ? await byAsync(frame) : byRun(frame);
      }
    });
  });

  define('controls_forEach', (block, c) => {
    const id = block.getFieldValue('VAR');
    const source = listSource(c, block, 'LIST');
    const hasList = c.hasValue(block, 'LIST');
    const itemScope = new Scope(c.scope);
    if (c.local.has(id)) itemScope.declare(id);
    const {
      result: { assign, body },
      captures,
    } = c.capturesFrames(() =>
      c.inScope(itemScope, () => ({
        assign: c.variable(id).set,
        body: c.loopBody(block, 'DO'),
      }))
    );
    const size = itemScope.size;
    const bodyAsync = runner(body);
    const bodyRun = body.run;
    return node.async(async (f) => {
      const tick = loopBudget(c.rt);
      const initial = hasList
        ? source.value.async
          ? await source.value.run(f)
          : source.value.run(f)
        : [];
      let frame = { v: new Array(size), p: f };
      for (const key in initial) {
        if (captures) frame = { v: new Array(size), p: f };
        const list = source.isVariable ? source.value.run(f) : initial;
        assign(frame, list[listIndex(key)]);
        const pause = tick();
        if (pause) await pause;
        const signal = bodyAsync ? await bodyAsync(frame) : bodyRun(frame);
        if (signal === BREAK) break;
        if (signal === RETURN) return RETURN;
      }
    });
  });

  define('procedures_callnoreturn', (block, c) => procedureCall(block, c));
  define('procedures_callreturn', (block, c) => procedureCall(block, c));
}

function procedureCall(block, c) {
  const name = block.getFieldValue('NAME');
  const args = (block.arguments_ ?? []).map((_, i) => c.value(block, 'ARG' + i, null));
  const record = c.procedure(name);
  const call = (values) => {
    if (!record?.call) throw new ReferenceError(`${name} is not defined`);
    return record.call(c.rt.programFrame, values);
  };
  return node.async(evaluate(args, call).run);
}
