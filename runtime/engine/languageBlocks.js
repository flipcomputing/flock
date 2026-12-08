import { PROCEDURE_DEFINITIONS, RETURN, evaluate, node, sequence, statement } from './compiler.js';
import { findOwningSection } from '../../blocks/sectionContainment.js';
import { optionValue } from './data.js';

function oneBased(block) {
  return block.workspace.options.oneBasedIndex !== false;
}

function slice(sequence, where1, at1, where2, at2, oneBasedIndex) {
  if (where1 === 'FIRST' && where2 === 'LAST') return null;
  const start = optionValue(
    {
      FIRST: () => 0,
      FROM_START: () => (oneBasedIndex ? at1 - 1 : at1),
      FROM_END: () => sequence.length - (oneBasedIndex ? at1 : at1 + 1),
    },
    where1
  )();
  const end = optionValue(
    {
      LAST: () => sequence.length,
      FROM_START: () => (oneBasedIndex ? at2 : at2 + 1),
      FROM_END: () => sequence.length - (oneBasedIndex ? at2 - 1 : at2),
    },
    where2
  )();
  return sequence.slice(start, end);
}

const SORT_COMPARE = {
  NUMERIC: (a, b) => Number(a) - Number(b),
  TEXT: (a, b) => (String(a) > String(b) ? 1 : -1),
  IGNORE_CASE: (a, b) => (String(a).toLowerCase() > String(b).toLowerCase() ? 1 : -1),
};

const TRIM = {
  LEFT: (text) => text.replace(/^[\s\xa0]+/, ''),
  RIGHT: (text) => text.replace(/[\s\xa0]+$/, ''),
  BOTH: (text) => text.trim(),
};

const CASE = {
  UPPERCASE: (text) => text.toUpperCase(),
  LOWERCASE: (text) => text.toLowerCase(),
  TITLECASE: (text) =>
    text.replace(/\S+/g, (word) => word[0].toUpperCase() + word.substring(1).toLowerCase()),
};

const CONSTANTS = {
  PI: Math.PI,
  E: Math.E,
  GOLDEN_RATIO: (1 + Math.sqrt(5)) / 2,
  SQRT2: Math.SQRT2,
  SQRT1_2: Math.SQRT1_2,
  INFINITY: Infinity,
};

function isPrime(n) {
  if (n == 2 || n == 3) return true;
  if (isNaN(n) || n <= 1 || n % 1 !== 0 || n % 2 === 0 || n % 3 === 0) return false;
  for (let x = 6; x <= Math.sqrt(n) + 1; x += 6) {
    if (n % (x - 1) === 0 || n % (x + 1) === 0) return false;
  }
  return true;
}

const NUMBER_PROPERTY = {
  EVEN: (n) => n % 2 === 0,
  ODD: (n) => n % 2 === 1,
  WHOLE: (n) => n % 1 === 0,
  POSITIVE: (n) => n > 0,
  NEGATIVE: (n) => n < 0,
  PRIME: isPrime,
};

const BACKSPACE = new RegExp(String.fromCharCode(8), 'g');

function replaceAll(haystack, needle, replacement) {
  const escaped = needle.replace(/([-()[\]{}+?*.$^|,:#<!\\])/g, '\\$1').replace(BACKSPACE, '\\x08');
  return haystack.replace(new RegExp(escaped, 'g'), replacement);
}

function count(haystack, needle) {
  return needle.length === 0 ? haystack.length + 1 : haystack.split(needle).length - 1;
}

export function declareSections(c, blocks) {
  for (const block of blocks) {
    if (block.type === 'section') c.scope.declare(c.internal('section', block.id));
  }
}

export function registerLanguageExecutors(map) {
  const define = (type, fn) => map.set(type, fn);
  const value1 = (type, input, fallback, fn) =>
    define(type, (block, c) => evaluate([c.value(block, input, fallback)], ([v]) => fn(v, block)));

  value1('text_length', 'VALUE', '', (text) => text.length);
  value1('text_isEmpty', 'VALUE', '', (text) => !text.length);
  value1('text_reverse', 'TEXT', '', (text) => text.split('').reverse().join(''));
  define('lists_isEmpty', (block, c) => {
    const has = c.hasValue(block, 'VALUE');
    return evaluate([c.value(block, 'VALUE', undefined)], ([list]) => !(has ? list : []).length);
  });
  define('lists_reverse', (block, c) => {
    const has = c.hasValue(block, 'LIST');
    return evaluate([c.value(block, 'LIST', undefined)], ([list]) =>
      (has ? list : []).slice().reverse()
    );
  });

  define('text_trim', (block, c) => {
    const fn = optionValue(TRIM, block.getFieldValue('MODE'));
    return evaluate([c.value(block, 'TEXT', '')], ([text]) => fn(text));
  });
  define('text_changeCase', (block, c) => {
    const fn = optionValue(CASE, block.getFieldValue('CASE'));
    return evaluate([c.value(block, 'TEXT', '')], ([text]) => fn(text));
  });
  define('text_count', (block, c) =>
    evaluate([c.value(block, 'TEXT', ''), c.value(block, 'SUB', '')], ([text, sub]) =>
      count(text, sub)
    )
  );
  define('text_replace', (block, c) =>
    evaluate(
      [c.value(block, 'TEXT', ''), c.value(block, 'FROM', ''), c.value(block, 'TO', '')],
      ([text, from, to]) => replaceAll(text, from, to)
    )
  );
  define('text_append', (block, c) => {
    const { get, set } = c.variable(block.getFieldValue('VAR'));
    const suffix = c.value(block, 'TEXT', '');
    return suffix.async
      ? node.async(async (f) => {
          const current = get(f);
          set(f, current + String(await suffix.run(f)));
        })
      : node.sync((f) => {
          const current = get(f);
          set(f, current + String(suffix.run(f)));
        });
  });
  define('text_indexOf', (block, c) => {
    const last = block.getFieldValue('END') !== 'FIRST';
    const shift = oneBased(block) ? 1 : 0;
    return evaluate([c.value(block, 'VALUE', ''), c.value(block, 'FIND', '')], ([text, find]) => {
      const index = last ? text.lastIndexOf(find) : text.indexOf(find);
      return index + shift;
    });
  });
  define('lists_indexOf', (block, c) => {
    const last = block.getFieldValue('END') !== 'FIRST';
    const shift = oneBased(block);
    const has = c.hasValue(block, 'VALUE');
    return evaluate(
      [c.value(block, 'VALUE', undefined), c.value(block, 'FIND', '')],
      ([value, find]) => {
        const list = has ? value : [];
        const index = last ? list.lastIndexOf(find) : list.indexOf(find);
        return shift ? index + 1 : index;
      }
    );
  });
  define('text_charAt', (block, c) => {
    const where = block.getFieldValue('WHERE') || 'FROM_START';
    const base = oneBased(block);
    const ops = {
      FIRST: (text) => text.charAt(0),
      LAST: (text) => text.slice(-1),
      FROM_START: (text, at) => text.charAt(base ? at - 1 : at),
      FROM_END: (text, at) => text.slice(base ? -at : -(at + 1)).charAt(0),
      RANDOM: (text) => text[Math.floor(Math.random() * text.length)],
    };
    const usesAt = where === 'FROM_START' || where === 'FROM_END';
    const inputs = [c.value(block, 'VALUE', '')];
    if (usesAt) inputs.push(c.value(block, 'AT', base ? 1 : 0));
    return evaluate(inputs, ([text, at]) => optionValue(ops, where)(text, at));
  });
  const subsequence = (type, input, empty) =>
    define(type, (block, c) => {
      const where1 = block.getFieldValue('WHERE1');
      const where2 = block.getFieldValue('WHERE2');
      const base = oneBased(block);
      const has = c.hasValue(block, input);
      const inputs = [c.value(block, input, undefined)];
      const at1 = where1 === 'FROM_START' || where1 === 'FROM_END';
      const at2 = where2 === 'FROM_START' || where2 === 'FROM_END';
      if (at1) inputs.push(c.value(block, 'AT1', base ? 1 : 0));
      if (at2) inputs.push(c.value(block, 'AT2', base ? 1 : 0));
      return evaluate(inputs, (vals) => {
        const sequenceValue = has ? vals[0] : empty();
        const first = at1 ? vals[1] : undefined;
        const second = at2 ? vals[at1 ? 2 : 1] : undefined;
        const result = slice(sequenceValue, where1, first, where2, second, base);
        if (result !== null) return result;
        return type === 'lists_getSublist' ? sequenceValue.slice(0) : sequenceValue;
      });
    });
  subsequence('text_getSubstring', 'STRING', () => '');
  subsequence('lists_getSublist', 'LIST', () => []);

  define('lists_repeat', (block, c) =>
    evaluate([c.value(block, 'ITEM', null), c.value(block, 'NUM', 0)], ([item, n]) => {
      const array = [];
      for (let i = 0; i < n; i++) array[i] = item;
      return array;
    })
  );
  define('lists_split', (block, c) => {
    const split = block.getFieldValue('MODE') === 'SPLIT';
    const has = c.hasValue(block, 'INPUT');
    return evaluate(
      [c.value(block, 'INPUT', undefined), c.value(block, 'DELIM', '')],
      ([input, delim]) => (split ? (has ? input : '').split(delim) : (has ? input : []).join(delim))
    );
  });
  define('lists_sort', (block, c) => {
    const compare = optionValue(SORT_COMPARE, block.getFieldValue('TYPE'));
    const direction = block.getFieldValue('DIRECTION') === '1' ? 1 : -1;
    const has = c.hasValue(block, 'LIST');
    return evaluate([c.value(block, 'LIST', undefined)], ([value]) => {
      const list = has ? value : [];
      return compare ? list.slice().sort((a, b) => compare(a, b) * direction) : list.slice();
    });
  });
  define('lists_shuffle', (block, c) => {
    const has = c.hasValue(block, 'LIST');
    return evaluate([c.value(block, 'LIST', undefined)], ([value]) => {
      const copy = (has ? value : []).slice();
      for (let i = copy.length - 1; i > 0; i--) {
        const j = c.apiCall('randomInteger', [0, i]);
        const tmp = copy[i];
        copy[i] = copy[j];
        copy[j] = tmp;
      }
      return copy;
    });
  });
  define('lists_add_item', (block, c) => {
    const { get, set } = c.variable(block.getFieldValue('LIST'));
    const item = c.value(block, 'TO', '');
    const ensureList = (f) => {
      if (!Array.isArray(get(f))) set(f, []);
    };
    return item.async
      ? node.async(async (f) => {
          ensureList(f);
          get(f).push(await item.run(f));
        })
      : node.sync((f) => {
          ensureList(f);
          get(f).push(item.run(f));
        });
  });
  define('lists_delete_nth', (block, c) => {
    const { get } = c.variable(block.getFieldValue('LIST'));
    const index = c.value(block, 'INDEX', 0);
    return index.async
      ? node.async(async (f) => {
          if (Array.isArray(get(f))) get(f).splice(await index.run(f), 1);
        })
      : node.sync((f) => {
          if (Array.isArray(get(f))) get(f).splice(index.run(f), 1);
        });
  });

  define('math_constant', (block) => node.constant(optionValue(CONSTANTS, block.getFieldValue('CONSTANT'))));
  define('math_random_float', () => node.sync(() => Math.random()));
  define('math_trig', map.get('math_single'));
  define('math_number_property', (block, c) => {
    const property = block.getFieldValue('PROPERTY');
    if (property === 'DIVISIBLE_BY') {
      return evaluate(
        [c.value(block, 'NUMBER_TO_CHECK', 0), c.value(block, 'DIVISOR', 0)],
        ([n, divisor]) => n % divisor === 0
      );
    }
    const fn = optionValue(NUMBER_PROPERTY, property);
    return evaluate([c.value(block, 'NUMBER_TO_CHECK', 0)], ([n]) => fn(n));
  });

  define('keyword', () => node.empty);
  for (const type of PROCEDURE_DEFINITIONS) define(type, () => node.empty);
  define('keyword_value', () => node.constant(null));

  define('procedures_ifreturn', (block, c) => {
    let def = block.getSurroundParent();
    while (def && !PROCEDURE_DEFINITIONS.has(def.type)) def = def.getSurroundParent();
    if (!def) return node.empty;
    const result = c.variable(c.internal('return', def.id));
    const condition = c.value(block, 'CONDITION', false);
    const value = block.getInput('VALUE')
      ? c.value(block, 'VALUE', undefined)
      : node.constant(undefined);
    if (!condition.async && !value.async) {
      return node.sync((f) => {
        if (!condition.run(f)) return undefined;
        result.set(f, value.run(f));
        return RETURN;
      });
    }
    return node.async(async (f) => {
      if (!(condition.async ? await condition.run(f) : condition.run(f))) return undefined;
      result.set(f, value.async ? await value.run(f) : value.run(f));
      return RETURN;
    });
  });

  define('section', (block, c) => {
    const key = c.internal('section', block.id);
    c.scope.declare(key);
    const section = c.variable(key);
    const ids = block.containedBlockIds_ || [];
    const children = ids
      .map((id) => block.workspace.getBlockById(id))
      .filter((child) => child && child.isEnabled());
    const make = c.callback([], () => {
      declareSections(c, children);
      return sequence(
        children.map((child) =>
          child.outputConnection ? statement([c.block(child)], () => undefined) : c.chain(child)
        )
      );
    });
    c.hoist((f) => section.set(f, make(f)));
    if (block.getFieldValue('START') !== 'TRUE') return node.empty;
    const nested = !!findOwningSection(block.workspace, block.id);
    const load = nested ? 'loadSection' : 'loadSectionQueued';
    return statement([], (_, f) => c.apiCall(load, [section.get(f)]), { awaitResult: true });
  });

  define('section_control', (block, c) => {
    const targetId = block.getFieldValue('SECTION');
    const target = targetId && block.workspace.getBlockById(targetId);
    const action = block.getFieldValue('ACTION');
    const owner = findOwningSection(block.workspace, block.id);
    const nested = !!owner;
    if (!target || target.type !== 'section') {
      if (action !== 'SWITCH') return node.empty;
      if (owner) {
        return node.sync(() => {
          c.apiCall('unloadAllSections', []);
          return RETURN;
        });
      }
      return statement([], () => c.apiCall('unloadAllSectionsQueued', []), { awaitResult: true });
    }
    const section = c.variable(c.internal('section', target.id));
    const calls = nested
      ? {
          LOAD: ['loadSection', true],
          UNLOAD: ['unloadSection', false],
          SWITCH: ['switchSection', true],
        }
      : {
          LOAD: ['loadSectionQueued', true],
          UNLOAD: ['unloadSectionQueued', true],
          SWITCH: ['switchSectionQueued', true],
        };
    const [apiName, awaitResult] = optionValue(calls, action) ?? calls.LOAD;
    const unloadsOwner =
      nested &&
      ((action === 'UNLOAD' && target.id === owner.id) ||
        (action === 'SWITCH' && target.id !== owner.id));
    if (awaitResult) {
      return node.async(async (f) => {
        await c.apiCall(apiName, [section.get(f)]);
        return unloadsOwner ? RETURN : undefined;
      });
    }
    return node.sync((f) => {
      c.apiCall(apiName, [section.get(f)]);
      return unloadsOwner ? RETURN : undefined;
    });
  });
}
