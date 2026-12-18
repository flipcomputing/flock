const varRef = (name) => ({ id: 'v_' + name });

export const num = (n) => ({ block: { type: 'math_number', fields: { NUM: n } } });
export const txt = (s) => ({ block: { type: 'text', fields: { TEXT: s } } });
export const bool = (b) => ({
  block: { type: 'logic_boolean', fields: { BOOL: b ? 'TRUE' : 'FALSE' } },
});
export const colour = (c) => ({ block: { type: 'colour', fields: { COLOR: c } } });
export const get = (v) => ({ block: { type: 'variables_get', fields: { VAR: varRef(v) } } });
export const arith = (op, a, b) => ({
  block: { type: 'math_arithmetic', fields: { OP: op }, inputs: { A: a, B: b } },
});
export const cmp = (op, a, b) => ({
  block: { type: 'logic_compare', fields: { OP: op }, inputs: { A: a, B: b } },
});
export const logic = (op, a, b) => ({
  block: { type: 'logic_operation', fields: { OP: op }, inputs: { A: a, B: b } },
});
const withItems = (type, items) => ({
  block: {
    type,
    extraState: { itemCount: items.length },
    inputs: Object.fromEntries(items.map((item, i) => ['ADD' + i, item])),
  },
});
export const join = (...items) => withItems('text_join', items);
export const list = (...items) => withItems('lists_create_with', items);
export const getIndex = (l, where, at, mode = 'GET') => ({
  block: {
    type: 'lists_getIndex',
    fields: { MODE: mode, WHERE: where },
    extraState: { isStatement: mode === 'REMOVE' },
    inputs: { VALUE: l, ...(at ? { AT: at } : {}) },
  },
});
export const length = (l) => ({ block: { type: 'lists_length', inputs: { VALUE: l } } });
export const single = (op, n) => ({
  block: { type: 'math_single', fields: { OP: op }, inputs: { NUM: n } },
});
export const ternary = (c, a, b) => ({
  block: { type: 'logic_ternary', inputs: { IF: c, THEN: a, ELSE: b } },
});
export const callReturn = (name, args) => ({
  block: {
    type: 'procedures_callreturn',
    extraState: { name, params: args.map(([param]) => param) },
    inputs: Object.fromEntries(args.map(([, value], i) => ['ARG' + i, value])),
  },
});
export const prop = (v, p) => ({
  block: { type: 'get_property', fields: { MESH: varRef(v), PROPERTY: p } },
});

export const chain = (...stmts) => {
  const blocks = stmts.map((s) => structuredClone(s));
  for (let i = blocks.length - 2; i >= 0; i--) blocks[i].next = { block: blocks[i + 1] };
  return blocks[0];
};
const body = (stmts) => (stmts.length ? { DO: { block: chain(...stmts) } } : {});

export const print = (value) => ({ type: 'print_text', inputs: { TEXT: value } });
export const set = (v, value) => ({
  type: 'variables_set',
  fields: { VAR: varRef(v) },
  inputs: { VALUE: value },
});
export const change = (v, value) => ({
  type: 'math_change',
  fields: { VAR: varRef(v) },
  inputs: { DELTA: value },
});
export const setIndex = (l, where, at, value, mode = 'SET') => ({
  type: 'lists_setIndex',
  fields: { MODE: mode, WHERE: where },
  inputs: { LIST: l, ...(at ? { AT: at } : {}), TO: value },
});
export const ifClause = (mode, cond, ...stmts) => ({
  type: 'if_clause',
  fields: { MODE: mode },
  inputs: { ...(cond ? { COND: cond } : {}), ...body(stmts) },
});
export const repeat = (n, ...stmts) => ({
  type: 'controls_repeat_ext',
  inputs: { TIMES: n, ...body(stmts) },
});
export const forLoop = (v, from, to, by, ...stmts) => ({
  type: 'controls_for',
  fields: { VAR: varRef(v) },
  inputs: { FROM: from, TO: to, BY: by, ...body(stmts) },
});
export const forEach = (v, l, ...stmts) => ({
  type: 'controls_forEach',
  fields: { VAR: varRef(v) },
  inputs: { LIST: l, ...body(stmts) },
});
export const whileLoop = (c, ...stmts) => ({
  type: 'controls_whileUntil',
  fields: { MODE: 'WHILE' },
  inputs: { BOOL: c, ...body(stmts) },
});
export const flow = (f) => ({ type: 'controls_flow_statements', fields: { FLOW: f } });
export const local = (v, value) => ({
  type: 'local_variable',
  fields: { VAR: varRef(v) },
  inputs: value ? { VALUE: value } : {},
});
export const waitSeconds = (s) => ({ type: 'wait_seconds', inputs: { DURATION: num(s) } });
export const broadcast = (name) => ({ type: 'broadcast_event', inputs: { EVENT_NAME: txt(name) } });
export const box = (v, x) => ({
  type: 'create_box',
  fields: { ID_VAR: varRef(v) },
  inputs: {
    COLOR: colour('#ff0000'),
    WIDTH: num(1),
    HEIGHT: num(2),
    DEPTH: num(3),
    X: num(x),
    Y: num(0),
    Z: num(0),
  },
});
export const moveBy = (v, x) => ({
  type: 'move_by_xyz',
  fields: { BLOCK_NAME: varRef(v) },
  inputs: { X: num(x), Y: num(0), Z: num(0) },
});

export const start = (...stmts) => ({ type: 'start', x: 0, y: 0, inputs: body(stmts) });
export const onEvent = (name, ...stmts) => ({
  type: 'on_event',
  x: 0,
  y: 600,
  inputs: { EVENT_NAME: txt(name), ...body(stmts) },
});
export const defReturn = (name, params, stmts, result) => ({
  type: 'procedures_defreturn',
  x: 400,
  y: 0,
  fields: { NAME: name },
  extraState: { params: params.map((p) => ({ name: p, id: 'v_' + p })) },
  inputs: { ...(stmts.length ? { STACK: { block: chain(...stmts) } } : {}), RETURN: result },
});

export function project(vars, top) {
  return {
    blocks: { languageVersion: 0, blocks: top },
    variables: [...vars, 'unused'].map((name) => ({ name, id: 'v_' + name })),
  };
}

const valueBlock = (type, fields = {}, inputs = {}, extraState) => ({
  block: { type, fields, inputs, ...(extraState ? { extraState } : {}) },
});
const textOp = (type, fields, inputs, extraState) => valueBlock(type, fields, inputs, extraState);

const ifReturn = (condition, value) => ({
  type: 'procedures_ifreturn',
  inputs: { CONDITION: condition, ...(value ? { VALUE: value } : {}) },
});

const stopEarly = (n) => ({
  type: 'procedures_callnoreturn',
  extraState: { name: 'stopEarly', params: ['n'] },
  inputs: { ARG0: num(n) },
});

const callStatement = (name) => ({
  type: 'procedures_callnoreturn',
  extraState: { name, params: [] },
});
const defNoReturn = (name, stmts) => ({
  type: 'procedures_defnoreturn',
  x: 400,
  y: 300,
  fields: { NAME: name },
  extraState: { params: [] },
  inputs: stmts.length ? { STACK: { block: chain(...stmts) } } : {},
});

export const cases = {
  arithmetic: project(
    ['a', 'b', 'msg', 's3', 's10', 'shi', 'sempty', 'zero', 'flag'],
    [
      start(
        set('a', num(7)),
        set('s3', txt('3')),
        set('s10', txt('10')),
        set('shi', txt('hi')),
        set('sempty', txt('')),
        set('zero', num(0)),
        set('b', arith('DIVIDE', get('a'), num(2))),
        print(get('b')),
        print(arith('POWER', num(2), num(10))),
        print(arith('ADD', get('s3'), num(4))),
        print(arith('MINUS', get('s10'), num(4))),
        print(single('ROOT', num(81))),
        print(single('NEG', get('a'))),
        change('msg', num(5)),
        print(get('msg')),
        change('a', num(1)),
        print(get('a')),
        print(join(txt('x'), get('a'), txt('y'), { block: { type: 'logic_null' } })),
        print(join(get('a'), get('b'))),
        print(join()),
        set('flag', cmp('EQ', txt('8'), get('a'))),
        print(get('flag')),
        set('flag', cmp('LT', get('b'), num(3))),
        print(get('flag')),
        set('flag', logic('AND', get('a'), get('shi'))),
        print(get('flag')),
        set('flag', logic('OR', get('zero'), get('sempty'))),
        print(get('flag')),
        set('flag', logic('AND', bool(false), get('unused'))),
        print(get('flag')),
        print(ternary(bool(true), txt('yes'), txt('no')))
      ),
    ]
  ),
  lists: project(
    ['l', 'x'],
    [
      start(
        set('l', list(num(10), num(20), num(30), num(40))),
        print(getIndex(get('l'), 'FROM_START', num(2))),
        print(getIndex(get('l'), 'FROM_END', num(1))),
        print(getIndex(get('l'), 'FIRST')),
        print(getIndex(get('l'), 'LAST')),
        print(length(get('l'))),
        setIndex(get('l'), 'FROM_START', num(1), txt('a')),
        setIndex(get('l'), 'LAST', null, txt('z'), 'INSERT'),
        setIndex(get('l'), 'FROM_END', num(2), txt('m')),
        print(join(get('l'), txt(';'), length(get('l')))),
        set('x', getIndex(get('l'), 'FROM_START', num(2), 'GET_REMOVE')),
        print(join(get('x'), txt('|'), get('l'))),
        print(getIndex(get('x'), 'FIRST')),
        print(length(txt('hello')))
      ),
    ]
  ),
  loops: project(
    ['i', 'total', 'item', 'n'],
    [
      start(
        set('total', num(0)),
        forLoop('i', num(1), num(10), num(3), change('total', get('i'))),
        print(get('total')),
        forLoop('i', num(5), num(1), num(-2), print(join(txt('down '), get('i')))),
        forEach('item', list(txt('p'), txt('q'), txt('r')), print(get('item'))),
        set('n', num(0)),
        whileLoop(
          cmp('LT', get('n'), num(5)),
          change('n', num(1)),
          ifClause('IF', cmp('EQ', get('n'), num(2)), flow('CONTINUE')),
          print(join(txt('n='), get('n'))),
          ifClause('IF', cmp('EQ', get('n'), num(4)), flow('BREAK'))
        ),
        repeat(num(3), change('total', num(100))),
        print(get('total')),
        ifClause('IF', cmp('GT', get('total'), num(1000)), print(txt('big'))),
        ifClause('ELSEIF', cmp('GT', get('total'), num(300)), print(txt('medium'))),
        ifClause('ELSE', null, print(txt('small'))),
        ifClause('IF', bool(false), print(txt('never'))),
        ifClause('ELSE', null, print(txt('else ran')))
      ),
    ]
  ),
  procedures: project(
    ['n', 'r', 'k'],
    [
      defReturn(
        'fact',
        ['n'],
        [
          local('k', num(1)),
          ifClause(
            'IF',
            cmp('GT', get('n'), num(1)),
            set(
              'k',
              arith(
                'MULTIPLY',
                get('n'),
                callReturn('fact', [['n', arith('MINUS', get('n'), num(1))]])
              )
            )
          ),
        ],
        get('k')
      ),
      start(
        set('r', callReturn('fact', [['n', num(6)]])),
        print(get('r')),
        print(callReturn('fact', [['n', num(10)]]))
      ),
    ]
  ),
  events: project(
    ['box1', 'count'],
    [
      onEvent('ping', change('count', num(1)), print(join(txt('ping '), get('count')))),
      start(
        set('count', num(0)),
        box('box1', 2),
        print(get('box1')),
        print(prop('box1', 'POSITION_X')),
        moveBy('box1', 3),
        print(prop('box1', 'POSITION_X')),
        broadcast('ping'),
        waitSeconds(0.2),
        broadcast('ping'),
        waitSeconds(0.2),
        print(join(txt('done '), get('count')))
      ),
    ]
  ),
  text: project(
    ['s', 'acc'],
    [
      start(
        set('s', txt('  Hello Flock World  ')),
        print(textOp('text_trim', { MODE: 'BOTH' }, { TEXT: get('s') })),
        print(join(txt('['), textOp('text_trim', { MODE: 'LEFT' }, { TEXT: get('s') }), txt(']'))),
        print(textOp('text_changeCase', { CASE: 'UPPERCASE' }, { TEXT: get('s') })),
        print(textOp('text_changeCase', { CASE: 'TITLECASE' }, { TEXT: txt('hello big world') })),
        print(textOp('text_length', {}, { VALUE: get('s') })),
        print(textOp('text_indexOf', { END: 'FIRST' }, { VALUE: get('s'), FIND: txt('o') })),
        print(textOp('text_indexOf', { END: 'LAST' }, { VALUE: get('s'), FIND: txt('o') })),
        print(
          textOp(
            'text_charAt',
            { WHERE: 'FROM_START' },
            { VALUE: get('s'), AT: num(3) },
            '<mutation at="true"></mutation>'
          )
        ),
        print(
          textOp(
            'text_charAt',
            { WHERE: 'LAST' },
            { VALUE: txt('xyz') },
            '<mutation at="false"></mutation>'
          )
        ),
        print(
          textOp(
            'text_getSubstring',
            { WHERE1: 'FROM_START', WHERE2: 'FROM_END' },
            { STRING: get('s'), AT1: num(2), AT2: num(3) },
            '<mutation at1="true" at2="true"></mutation>'
          )
        ),
        print(textOp('text_count', {}, { TEXT: txt('banana'), SUB: txt('an') })),
        print(textOp('text_replace', {}, { TEXT: txt('a.b.c'), FROM: txt('.'), TO: txt('-') })),
        print(textOp('text_reverse', {}, { TEXT: txt('stressed') })),
        set('acc', txt('a')),
        {
          type: 'text_append',
          fields: { VAR: { id: 'v_acc' } },
          inputs: { TEXT: num(5) },
        },
        print(get('acc'))
      ),
    ]
  ),
  more_lists: project(
    ['l', 'w'],
    [
      start(
        set('l', list(num(5), num(3), num(10), num(1))),
        print(textOp('lists_indexOf', { END: 'FIRST' }, { VALUE: get('l'), FIND: num(10) })),
        print(
          textOp(
            'lists_getSublist',
            { WHERE1: 'FROM_START', WHERE2: 'LAST' },
            { LIST: get('l'), AT1: num(1) },
            { at1: true, at2: false }
          )
        ),
        set(
          'w',
          textOp('lists_split', { MODE: 'SPLIT' }, { INPUT: txt('a,b,c'), DELIM: txt(',') })
        ),
        print(length(get('w'))),
        print(textOp('lists_split', { MODE: 'JOIN' }, { INPUT: get('w'), DELIM: txt('+') })),
        print(textOp('lists_repeat', {}, { ITEM: txt('x'), NUM: num(3) })),
        print(textOp('math_on_list', { OP: 'SUM' }, { LIST: get('l') })),
        print(textOp('math_on_list', { OP: 'MAX' }, { LIST: get('l') })),
        print(textOp('math_on_list', { OP: 'AVERAGE' }, { LIST: get('l') })),
        print(textOp('math_on_list', { OP: 'MEDIAN' }, { LIST: get('l') }))
      ),
    ]
  ),
  more_maths: project(
    ['n'],
    [
      start(
        set('n', num(17)),
        print(textOp('math_modulo', {}, { DIVIDEND: get('n'), DIVISOR: num(5) })),
        print(textOp('math_constrain', {}, { VALUE: get('n'), LOW: num(0), HIGH: num(10) })),
        print(textOp('math_round', { OP: 'ROUNDUP' }, { NUM: num(2.1) })),
        print(textOp('math_round', { OP: 'ROUND', PLACES: '2' }, { NUM: num(1.005) })),
        print(textOp('math_round', { OP: 'ROUNDDOWN', PLACES: '1' }, { NUM: num(2.19) })),
        print(textOp('math_round', { OP: 'ROUND' }, { NUM: num(-2.5) })),
        print(textOp('to_number', { TYPE: 'INT' }, { STRING: num(3.7) })),
        print(textOp('to_number', { TYPE: 'MONEY_GBP', AS: 'TEXT' }, { STRING: num(1.5) })),
        print(
          textOp('to_number', { TYPE: 'FLOAT', AS: 'TEXT', PLACES: '1', UNIT: 's' }, { STRING: num(12.34) })
        ),
        print(textOp('to_number', { TYPE: 'DATE', AS: 'VALUE' }, { STRING: num(5) })),
        print(textOp('math_single', { OP: 'ABS' }, { NUM: num(-4) })),
        print(textOp('math_constant', { CONSTANT: 'PI' })),
        set(
          'n',
          textOp('math_number_property', { PROPERTY: 'PRIME' }, { NUMBER_TO_CHECK: get('n') })
        ),
        print(get('n'))
      ),
    ]
  ),
  evaluation_order: project(
    ['n', 's', 'l', 'r'],
    [
      defReturn('bumpN', [], [change('n', num(10))], num(1)),
      defReturn('growS', [], [set('s', txt('abcXabcX'))], txt('X')),
      defReturn('shrinkL', [], [setIndex(get('l'), 'LAST', null, num(0), 'INSERT')], num(9)),
      start(
        set('n', num(5)),
        change('n', callReturn('bumpN', [])),
        print(get('n')),
        set('s', txt('aXb')),
        print(
          textOp(
            'text_indexOf',
            { END: 'LAST' },
            { VALUE: get('s'), FIND: callReturn('growS', []) }
          )
        ),
        set('s', txt('start')),
        {
          type: 'text_append',
          fields: { VAR: { id: 'v_s' } },
          inputs: { TEXT: callReturn('growS', []) },
        },
        print(get('s')),
        set('l', list(num(1), num(2), num(3))),
        setIndex(get('l'), 'FROM_END', num(1), callReturn('shrinkL', [])),
        print(get('l'))
      ),
    ]
  ),
  board: {
    ...project(
      ['board'],
      [
        start(
          {
            type: 'table_create',
            fields: { VAR: { id: 'v_Scores' } },
            extraState: { columns: ['Name', 'Points'] },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Scores' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Ada'), num(12)) },
          },
          {
            type: 'create_board',
            fields: { ID_VAR: varRef('board'), TABLE: { id: 'v_Scores' } },
            inputs: {
              COLOR: colour('#1f2937'),
              WIDTH: num(4),
              HEIGHT: num(3),
              ROWS: num(5),
              X: num(0),
              Y: num(1),
              Z: num(2),
            },
          }
        ),
      ]
    ),
    variables: [
      { name: 'board', id: 'v_board' },
      { name: 'Scores', id: 'v_Scores', type: 'Table' },
    ],
  },
  table_from: {
    ...project(
      [],
      [
        start(
          {
            type: 'table_create',
            fields: { VAR: { id: 'v_Scores' } },
            extraState: { columns: ['Name', 'Points'], rows: [['Ada', 12]] },
          },
          {
            type: 'table_from',
            fields: { VAR: { id: 'v_Top' }, SOURCE: { id: 'v_Scores' } },
            inputs: {
              DO: {
                block: {
                  type: 'table_add_column',
                  fields: { TABLE: { id: 'v_Top' }, TYPE: 'NUMBER', PLACES: '0', UNIT: 'th' },
                  inputs: { NAME: txt('Rank') },
                },
              },
            },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Top' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Bo'), num(9), num(2)) },
          },
          print({
            block: {
              type: 'table_get_value',
              fields: { AS: 'TEXT', TABLE: { id: 'v_Top' } },
              inputs: { ROW: num(2), COLUMN: txt('Rank') },
            },
          }),
          print({
            block: {
              type: 'table_row_value',
              fields: { AS: 'TEXT' },
              inputs: {
                COLUMN: txt('Points'),
                ROW: {
                  block: {
                    type: 'table_get_row',
                    fields: { MODE: 'FIRST', TABLE: { id: 'v_Scores' } },
                  },
                },
              },
            },
          }),
          print({
            block: {
              type: 'table_row_values',
              fields: { AS: 'TEXT' },
              inputs: {
                ROW: {
                  block: {
                    type: 'table_get_row',
                    fields: { MODE: 'LAST', TABLE: { id: 'v_Top' } },
                  },
                },
              },
            },
          })
        ),
      ]
    ),
    variables: [
      { name: 'Scores', id: 'v_Scores', type: 'Table' },
      { name: 'Top', id: 'v_Top', type: 'Table' },
    ],
  },
  copies: project(
    ['cube', 'cubes', 'item', 'n'],
    [
      start(box('cube', 0), {
        type: 'create_copies',
        fields: {
          ID_VAR: varRef('cubes'),
          SOURCE_MESH: varRef('cube'),
          ITEM_VAR: varRef('item'),
          INDEX: varRef('n'),
          LAYOUT: 'GRID',
        },
        extraState: '<mutation has_do="true" has_then="true"></mutation>',
        inputs: {
          COUNT: num(3),
          SPACING: num(1.5),
          PER_ROW: num(2),
          DO: { block: print(get('n')) },
          THEN: { block: print(join(txt('then '), get('n'))) },
        },
      }),
    ]
  ),
  copies_rotated: project(
    ['cube', 'cubes', 'item', 'n'],
    [
      start(box('cube', 0), {
        type: 'create_copies',
        fields: {
          ID_VAR: varRef('cubes'),
          SOURCE_MESH: varRef('cube'),
          ITEM_VAR: varRef('item'),
          INDEX: varRef('n'),
          LAYOUT: 'ROW',
        },
        extraState: '<mutation has_do="true" rotate="true"></mutation>',
        inputs: {
          COUNT: num(3),
          SPACING: num(1.5),
          ROTATE_X: num(0),
          ROTATE_Y: num(90),
          ROTATE_Z: num(0),
          DO: {
            block: print(
              textOp('math_round', { OP: 'ROUND', PLACES: '1' }, { NUM: prop('item', 'POSITION_Z') })
            ),
          },
        },
      }),
    ]
  ),
  copies_dispose: project(
    ['cube', 'cubes', 'item', 'n'],
    [
      start(
        box('cube', 0),
        {
          type: 'create_copies',
          fields: {
            ID_VAR: varRef('cubes'),
            SOURCE_MESH: varRef('cube'),
            ITEM_VAR: varRef('item'),
            INDEX: varRef('n'),
            LAYOUT: 'ROW',
          },
          inputs: { COUNT: num(3), SPACING: num(1.2), PER_ROW: num(3) },
        },
        waitSeconds(0.5),
        { type: 'dispose', fields: { MODEL_VAR: varRef('cubes') } },
        print(prop('cube', 'VISIBLE'))
      ),
    ]
  ),
  copies_exists: project(
    ['cube', 'cubes', 'item', 'n'],
    [
      start(
        box('cube', 0),
        {
          type: 'create_copies',
          fields: {
            ID_VAR: varRef('cubes'),
            SOURCE_MESH: varRef('cube'),
            ITEM_VAR: varRef('item'),
            INDEX: varRef('n'),
            LAYOUT: 'ROW',
          },
          inputs: { COUNT: num(3), SPACING: num(1.2), PER_ROW: num(3) },
        },
        {
          type: 'wait_until',
          inputs: {
            CONDITION: { block: { type: 'mesh_exists', fields: { MODEL_VAR: varRef('cubes') } } },
          },
        },
        print(txt('ready'))
      ),
    ]
  ),
  copies_hide_colour: project(
    ['cube', 'cubes', 'item', 'n'],
    [
      start(
        box('cube', 0),
        {
          type: 'create_copies',
          fields: {
            ID_VAR: varRef('cubes'),
            SOURCE_MESH: varRef('cube'),
            ITEM_VAR: varRef('item'),
            INDEX: varRef('n'),
            LAYOUT: 'ROW',
          },
          inputs: { COUNT: num(3), SPACING: num(1.2), PER_ROW: num(3) },
        },
        {
          type: 'wait_until',
          inputs: {
            CONDITION: { block: { type: 'mesh_exists', fields: { MODEL_VAR: varRef('cubes') } } },
          },
        },
        waitSeconds(0.5),
        { type: 'hide', fields: { MODEL_VAR: varRef('cubes') } },
        {
          type: 'change_color',
          fields: { MODEL_VAR: varRef('cubes') },
          inputs: { COLOR: colour('#3366cc') },
        },
        print(prop('cube', 'VISIBLE')),
        print(prop('cube', 'COLOUR'))
      ),
    ]
  ),
  copies_table: {
    ...project(
      ['cube', 'forest', 'item', 'n', 'row'],
      [
        start(
          {
            type: 'table_create',
            fields: { VAR: { id: 'v_Trees' } },
            extraState: { columns: ['Name', 'Height'] },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Trees' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Oak'), num(4)) },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Trees' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Ash'), num(2)) },
          },
          box('cube', 0),
          {
            type: 'create_table_copies',
            fields: {
              ID_VAR: varRef('forest'),
              SOURCE_MESH: varRef('cube'),
              TABLE: { id: 'v_Trees' },
              HEIGHT: 'Height',
              SIZE: '__none__',
              COLOR: 'Name',
              ITEM_VAR: varRef('item'),
              ROW_VAR: varRef('row'),
              INDEX: varRef('n'),
              LAYOUT: 'ROW',
            },
            extraState: '<mutation has_do="true" has_then="false"></mutation>',
            inputs: {
              SPACING: num(1.2),
              PER_ROW: num(3),
              DO: {
                block: print(
                  join(get('n'), {
                    block: {
                      type: 'table_row_value',
                      fields: { AS: 'TEXT' },
                      inputs: { COLUMN: txt('Name'), ROW: get('row') },
                    },
                  })
                ),
              },
            },
          },
          waitSeconds(0.5),
          print(prop('cube', 'MAX_Y'))
        ),
      ]
    ),
    variables: [
      { name: 'cube', id: 'v_cube' },
      { name: 'forest', id: 'v_forest' },
      { name: 'item', id: 'v_item' },
      { name: 'n', id: 'v_n' },
      { name: 'row', id: 'v_row' },
      { name: 'Trees', id: 'v_Trees', type: 'Table' },
    ],
  },
  pie_chart: {
    ...project(
      ['pie'],
      [
        start(
          {
            type: 'table_create',
            fields: { VAR: { id: 'v_Votes' } },
            extraState: { columns: ['Pet', 'Count'] },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Votes' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Cat'), num(3)) },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Votes' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Dog'), num(1)) },
          },
          {
            type: 'create_pie_chart',
            fields: {
              ID_VAR: varRef('pie'),
              TABLE: { id: 'v_Votes' },
              LABELS: 'Pet',
              SIZES: 'Count',
              COLOURS: '__default__',
            },
            inputs: { RADIUS: num(2), THICKNESS: num(0.6), X: num(0), Y: num(1), Z: num(2) },
          }
        ),
      ]
    ),
    variables: [
      { name: 'pie', id: 'v_pie' },
      { name: 'Votes', id: 'v_Votes', type: 'Table' },
    ],
  },
  pictogram: {
    ...project(
      ['pictogram'],
      [
        start(
          {
            type: 'table_create',
            fields: { VAR: { id: 'v_Travel' } },
            extraState: { columns: ['Way', 'Icon', 'Children'] },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Travel' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Walk'), txt('\u{1F6B6}'), num(3)) },
          },
          {
            type: 'table_add_row',
            fields: { TABLE: { id: 'v_Travel' }, POSITION: 'END' },
            inputs: { VALUES: list(txt('Bus'), txt('\u{1F68C}'), num(1.5)) },
          },
          {
            type: 'create_pictogram',
            fields: {
              ID_VAR: varRef('pictogram'),
              TABLE: { id: 'v_Travel' },
              LABELS: 'Way',
              SIZES: 'Children',
              SHAPE: 'disc',
              LAYOUT: 'STACK',
              NUMBERS: 'FALSE',
              EMOJI: 'Icon',
              COLOURS: '__default__',
              MATERIAL: '__none__',
            },
            inputs: { EACH: num(1), SIZE: num(1), X: num(0), Y: num(1), Z: num(2) },
          }
        ),
      ]
    ),
    variables: [
      { name: 'pictogram', id: 'v_pictogram' },
      { name: 'Travel', id: 'v_Travel', type: 'Table' },
    ],
  },
  board_screen: {
    ...project(
      ['board'],
      [
        start(
          {
            type: 'table_create',
            fields: { VAR: { id: 'v_Scores' } },
            extraState: { columns: ['Name', 'Points'] },
          },
          {
            type: 'create_board',
            fields: {
              ID_VAR: varRef('board'),
              TABLE: { id: 'v_Scores' },
              PLACEMENT: 'SCREEN',
              V_ALIGN: 'BOTTOM',
            },
            inputs: {
              COLOR: colour('#1f2937'),
              WIDTH: num(4),
              HEIGHT: num(3),
              ROWS: num(5),
              SCREEN_X: num(30),
              SCREEN_Y: num(-10),
            },
          }
        ),
      ]
    ),
    variables: [
      { name: 'board', id: 'v_board' },
      { name: 'Scores', id: 'v_Scores', type: 'Table' },
    ],
  },
  lines: (() => {
    const vector = (x, y, z) => ({
      block: { type: 'vector', inputs: { X: num(x), Y: num(y), Z: num(z) } },
    });
    const line = (v, fields, inputs) => ({
      type: 'create_line',
      fields: { ID_VAR: varRef(v), ...fields },
      inputs: { X: num(0), Y: num(0), Z: num(0), ...inputs },
    });
    return {
      ...project(
        ['plain', 'fancy', 'fromTable'],
        [
          start(
            {
              type: 'table_create',
              fields: { VAR: { id: 'v_Path' } },
              extraState: { columns: ['x', 'y'] },
            },
            line(
              'plain',
              {},
              {
                COLOR: colour('#ff0000'),
                WIDTH: num(0.2),
                POINTS: list(vector(0, 0, 0), vector(1, 1, 0), vector(2, 0, 0)),
              }
            ),
            line(
              'fancy',
              {
                COLOR_SPREAD: 'repeat',
                STYLE: 'dashed',
                ENDS: 'both',
                CURVED: 'TRUE',
                CLOSED: 'FALSE',
              },
              {
                COLOR: list(colour('#ff0000'), colour('#0000ff')),
                WIDTH: list(num(0.3), num(0.05)),
                POINTS: list(vector(0, 0, 0), vector(1, 2, 0), vector(3, 0, 1)),
              }
            ),
            line(
              'fromTable',
              {},
              {
                COLOR: colour('#00ff00'),
                WIDTH: num(0.1),
                POINTS: {
                  block: { type: 'table_get', fields: { TABLE: { id: 'v_Path' } } },
                },
              }
            ),
            {
              type: 'add_line_point',
              fields: { LINE_VAR: varRef('plain') },
              inputs: { POINT: vector(3, 1, 0) },
            }
          ),
        ]
      ),
      variables: [
        { name: 'plain', id: 'v_plain' },
        { name: 'fancy', id: 'v_fancy' },
        { name: 'fromTable', id: 'v_fromTable' },
        { name: 'Path', id: 'v_Path', type: 'Table' },
      ],
    };
  })(),
  ui_slider: project(
    ['level'],
    [
      start(
        {
          type: 'ui_slider',
          fields: { SLIDER_VAR: varRef('level'), SIZE: 'MEDIUM' },
          inputs: {
            MIN: num(0),
            MAX: num(100),
            VALUE: num(50),
            X: num(100),
            Y: num(50),
            COLOR: colour('#ffffff'),
            BACKGROUND: colour('#000080'),
          },
        },
        set('level', num(80)),
        waitSeconds(0.2),
        print(get('level'))
      ),
    ]
  ),
  show_variable: project(
    ['score'],
    [
      start(
        set('score', num(1)),
        {
          type: 'show_variable',
          fields: { MODE: 'SHOW', VAR: varRef('score'), STYLE: 'LARGE' },
          inputs: {
            LABEL: txt('Points'),
            COLOR: colour('#000080'),
            X: num(20),
            Y: num(30),
          },
        },
        set('score', num(5)),
        waitSeconds(0.2),
        { type: 'show_variable', fields: { MODE: 'HIDE', VAR: varRef('score') } },
        print(get('score'))
      ),
    ]
  ),
  uses_score_variable: project(['score'], [start(set('score', num(3)), print(get('score')))]),
  if_return: project(
    ['n', 'i'],
    [
      defReturn(
        'sign',
        ['n'],
        [
          ifReturn(cmp('LT', get('n'), num(0)), txt('negative')),
          ifReturn(cmp('EQ', get('n'), num(0)), txt('zero')),
        ],
        txt('positive')
      ),
      defReturn(
        'firstOver',
        ['n'],
        [
          {
            type: 'controls_for',
            fields: { VAR: varRef('i') },
            inputs: {
              FROM: num(1),
              TO: num(10),
              BY: num(1),
              DO: {
                block: {
                  type: 'procedures_ifreturn',
                  inputs: {
                    CONDITION: cmp('GT', arith('MULTIPLY', get('i'), get('i')), get('n')),
                    VALUE: get('i'),
                  },
                },
              },
            },
          },
        ],
        num(-1)
      ),
      {
        type: 'procedures_defnoreturn',
        x: 400,
        y: 600,
        fields: { NAME: 'stopEarly' },
        extraState: { params: [{ name: 'n', id: 'v_n' }] },
        inputs: {
          STACK: {
            block: chain(
              print(txt('before')),
              ifReturn(cmp('GT', get('n'), num(5))),
              print(txt('after'))
            ),
          },
        },
      },
      start(
        print(callReturn('sign', [['n', num(-3)]])),
        print(callReturn('sign', [['n', num(0)]])),
        print(callReturn('sign', [['n', num(4)]])),
        print(callReturn('firstOver', [['n', num(20)]])),
        print(callReturn('firstOver', [['n', num(500)]])),
        stopEarly(9),
        stopEarly(1)
      ),
    ]
  ),
  score_procedure: project(
    [],
    [defNoReturn('score', [print(txt('scored'))]), start(callStatement('score'))]
  ),
  object_names: project(
    ['my box', 'other', 'thing', 'joined thing', 'sparks', 'pájaro'],
    [
      start(
        box('my box', 0),
        box('other', 3),
        box('pájaro', 6),
        print(get('pájaro')),
        set('thing', get('other')),
        { type: 'stop_follow', fields: { FOLLOWER_MESH: varRef('thing') } },
        {
          type: 'create_particle_effect',
          fields: {
            ID_VAR: varRef('sparks'),
            EMITTER_MESH: varRef('thing'),
            SHAPE: 'circle_texture.png',
            GRAVITY: 'FALSE',
          },
        },
        print(get('sparks')),
        {
          type: 'merge_meshes',
          fields: { RESULT_VAR: varRef('joined thing') },
          inputs: { MESH_LIST: list(get('my box'), get('other')) },
        },
        print(get('joined thing'))
      ),
    ]
  ),
  odd_names: (() => {
    const long = 'a very long object name '.repeat(5).slice(0, 100);
    const names = ['class', '1up', 'say "hi" \\ now', '🎉 party', '__proto__', long];
    return project(
      [...names, 'party merge'],
      [
        start(
          ...names.flatMap((name, i) => [box(name, i * 2), print(get(name)), moveBy(name, 1)]),
          {
            type: 'merge_meshes',
            fields: { RESULT_VAR: varRef('party merge') },
            inputs: { MESH_LIST: list(get('🎉 party'), get(long)) },
          },
          print(get('party merge'))
        ),
      ]
    );
  })(),
};

cases.copies_table_scale = (() => {
  const project = structuredClone(cases.copies_table);
  const find = (block) => {
    if (!block) return null;
    if (block.type === 'create_table_copies') return block;
    for (const input of Object.values(block.inputs ?? {})) {
      const found = find(input.block);
      if (found) return found;
    }
    return find(block.next?.block);
  };
  const copies = project.blocks.blocks.map(find).find(Boolean);
  copies.fields.SCALE_MODE = 'UNIT';
  copies.inputs.SCALE = num(2);
  return project;
})();
