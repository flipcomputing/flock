import { evaluate, node, statement } from './compiler.js';

// Argument specs for blocks that call one API function. Each spec describes
// one argument in the order the generated call listed it, so the inputs are
// evaluated in the same order.
export const arg = {
  variable: (field) => ({ variable: field }),
  input: (input, fallback) => ({ input, fallback }),
  constant: (value) => ({ constant: value }),
  field: (field, map = (value) => value) => ({ field, map }),
  flag: (field) => ({ field, map: (value) => value === 'TRUE' }),
  name: (field) => ({ name: field }),
  object: (...entries) => ({ object: entries.filter(Boolean) }),
  list: (...items) => ({ list: items }),
  node: (make) => ({ make }),
  callback: (make) => ({ callback: make }),
};

function prepare(block, c, spec, nodes) {
  if (spec === undefined) return () => undefined;
  if ('constant' in spec) return () => spec.constant;
  if ('field' in spec) {
    const value = spec.map(block.getFieldValue(spec.field));
    return () => value;
  }
  if ('name' in spec) {
    const value = c.variableName(block.getFieldValue(spec.name));
    return () => value;
  }
  if ('variable' in spec) {
    nodes.push(node.sync(c.variable(block.getFieldValue(spec.variable)).get));
    return (take) => take();
  }
  if ('input' in spec) {
    nodes.push(c.value(block, spec.input, spec.fallback));
    return (take) => take();
  }
  if ('make' in spec) {
    nodes.push(spec.make(block, c));
    return (take) => take();
  }
  if ('callback' in spec) {
    const make = spec.callback(block, c);
    return (_take, f) => make(f);
  }
  if ('object' in spec) {
    const parts = spec.object.map(([key, part]) => [key, prepare(block, c, part, nodes)]);
    return (take, f) => {
      const result = {};
      for (const [key, get] of parts) result[key] = get(take, f);
      return result;
    };
  }
  if ('list' in spec) {
    const parts = spec.list.map((part) => prepare(block, c, part, nodes));
    return (take, f) => parts.map((get) => get(take, f));
  }
  throw new Error('Unknown argument spec');
}

export function compileArgs(block, c, specs) {
  const nodes = [];
  const getters = specs.map((spec) => prepare(block, c, spec, nodes));
  const build = (vals, f) => {
    let at = 0;
    const take = () => vals[at++];
    return getters.map((get) => get(take, f));
  };
  return { nodes, build };
}

export function compileValue(block, c, spec) {
  const { nodes, build } = compileArgs(block, c, [spec]);
  return evaluate(nodes, (vals, f) => build(vals, f)[0]);
}

// `[target =] [await] apiName(args)`.
export function callApi(block, c, apiName, specs, { awaitResult = false, assign = null } = {}) {
  const { nodes, build } = compileArgs(block, c, specs);
  const target = assign ? c.variable(block.getFieldValue(assign)) : null;
  const call = (vals, f) => c.apiCall(apiName, build(vals, f));
  if (!target) return statement(nodes, call, { awaitResult });
  if (!awaitResult) return statement(nodes, (vals, f) => target.set(f, call(vals, f)));
  return statement(nodes, async (vals, f) => target.set(f, await call(vals, f)), {
    awaitResult: true,
  });
}

export function apiValue(block, c, apiName, specs) {
  const { nodes, build } = compileArgs(block, c, specs);
  return evaluate(nodes, (vals, f) => c.apiCall(apiName, build(vals, f)));
}
