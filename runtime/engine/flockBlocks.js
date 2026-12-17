import { BREAK, RETURN, Scope, evaluate, node, sequence, statement } from './compiler.js';
import { loopBudget } from './coreBlocks.js';
import { optionValue } from './data.js';
import { startColumns, startData, startRows } from '../../blocks/tableData.js';
import { meshBlockIdMap, meshMap } from '../../generators/mesh-state.js';

function modelVar(block, c, field) {
  return node.sync(c.variable(block.getFieldValue(field)).get);
}

function values(block, c, spec) {
  return spec.map(([, input, fallback]) => c.value(block, input, fallback));
}

function keyed(spec, vals) {
  const result = {};
  spec.forEach(([key], i) => {
    result[key] = vals[i];
  });
  return result;
}

function reportFailures(c, promise) {
  promise.catch((error) => c.rt.reportProject(error));
}

// Option entries in the order the generated object literal listed them, so the
// API receives the same objects with the same key order.
export const opt = {
  input: (key, input, fallback) => ({ key, inputs: [[input, fallback]], build: ([v]) => v }),
  constant: (key, value) => ({ key, constant: value }),
  object: (key, parts) => ({
    key,
    inputs: parts.map(([, input, fallback]) => [input, fallback]),
    build: (vals) => Object.fromEntries(parts.map(([name], i) => [name, vals[i]])),
  }),
  xyz: (key, inputs = ['X', 'Y', 'Z'], fallback = 0) =>
    opt.object(
      key,
      ['x', 'y', 'z'].map((axis, i) => [axis, inputs[i], fallback])
    ),
  tuple: (key, inputs = ['X', 'Y', 'Z'], fallback = 0) => ({
    key,
    inputs: inputs.map((input) => [input, fallback]),
    build: (vals) => vals,
  }),
  callback: (key, make) => ({ key, make }),
  node: (key, valueNode) => ({ key, node: valueNode }),
};

export function initialTransform(block) {
  const entries = [];
  if (block.positionShown_) {
    entries.push(opt.xyz('position', ['POSITION_X', 'POSITION_Y', 'POSITION_Z'], null));
  }
  if (block.rotateShown_) {
    entries.push(opt.xyz('rotation', ['ROTATE_X', 'ROTATE_Y', 'ROTATE_Z'], 0));
  }
  if (block.resizeShown_) {
    entries.push(
      opt.object('size', [
        ['width', 'SIZE_X', 1],
        ['height', 'SIZE_Y', 1],
        ['depth', 'SIZE_Z', 1],
      ])
    );
  }
  return entries;
}

export function compileOptions(block, c, entries) {
  const nodes = [];
  const plan = entries.map((entry) => {
    if ('constant' in entry) return entry;
    if (entry.make) return entry;
    if (entry.node) {
      nodes.push(entry.node);
      return { key: entry.key, count: 1, build: ([v]) => v };
    }
    const own = entry.inputs.map(([input, fallback]) => c.value(block, input, fallback));
    nodes.push(...own);
    return { key: entry.key, count: own.length, build: entry.build };
  });
  const build = (vals, f) => {
    const result = {};
    let at = 0;
    for (const entry of plan) {
      if ('constant' in entry) result[entry.key] = entry.constant;
      else if (entry.make) result[entry.key] = entry.make(f);
      else {
        result[entry.key] = entry.build(vals.slice(at, at + entry.count));
        at += entry.count;
      }
    }
    return result;
  };
  return { nodes, build };
}

export function registerMesh(block) {
  meshMap[block.id] = block;
  meshBlockIdMap[block.id] = block.id;
}

export function groupParent(c) {
  return c.groupParentId ? c.variable(c.groupParentId) : null;
}

export function hasStatements(block, name) {
  return !!block.getInput(name) && !!block.getInputTargetBlock(name);
}

// `name = createX(meshId, { ... })`, then parenting, `runDo` and `runThen`.
export function createMesh(apiName, entries) {
  return (block, c) => {
    const id = block.getFieldValue('ID_VAR');
    const target = c.variable(id);
    const meshId = `${c.variableName(id)}__${block.id}`;
    registerMesh(block);
    const group = groupParent(c);
    const hasDo = hasStatements(block, 'DO');
    const doFn = hasDo ? c.callback([id], () => c.chainOf(block, 'DO')) : null;
    const thenFn = hasStatements(block, 'THEN')
      ? c.callback([id], () => c.chainOf(block, 'THEN'))
      : null;
    const all = [...entries, ...initialTransform(block)];
    if (hasDo) all.push(opt.constant('hasDo', true));
    const options = compileOptions(block, c, all);
    return statement(options.nodes, (vals, f) => {
      target.set(f, c.apiCall(apiName, [meshId, options.build(vals, f)]));
      if (group) c.apiCall('joinGroup', [group.get(f), target.get(f)]);
      if (doFn) c.apiCall('runDo', [target.get(f), doFn(f)]);
      if (thenFn) c.apiCall('runThen', [target.get(f), thenFn(f)]);
    });
  };
}

// `name = createModel({ ... callback, then })` and its siblings.
export function createModelLike(
  apiName,
  entries,
  { transformBefore = null, noModelName = false } = {}
) {
  return (block, c) => {
    const id = block.getFieldValue('ID_VAR');
    const target = c.variable(id);
    registerMesh(block);
    const group = groupParent(c);
    const all = noModelName
      ? []
      : [
          opt.constant('modelName', block.getFieldValue('MODELS')),
          opt.constant('modelId', `${c.variableName(id)}__${block.id}`),
        ];
    for (const entry of entries(block)) {
      if (entry === transformBefore) all.push(...initialTransform(block));
      else all.push(entry);
    }
    if (!transformBefore) all.push(...initialTransform(block));
    if (hasStatements(block, 'DO')) {
      all.push(
        opt.callback(
          'callback',
          c.callback([id], () => c.chainOf(block, 'DO'))
        )
      );
    }
    if (hasStatements(block, 'THEN')) {
      all.push(
        opt.callback(
          'then',
          c.callback([id], () => c.chainOf(block, 'THEN'))
        )
      );
    }
    const options = compileOptions(block, c, all);
    return statement(options.nodes, (vals, f) => {
      target.set(f, c.apiCall(apiName, [options.build(vals, f)]));
      if (group) c.apiCall('joinGroup', [group.get(f), target.get(f)]);
    });
  };
}

export const TRANSFORM_HERE = {};

function eventName(block, c) {
  const input = block.getInputTargetBlock('EVENT_NAME');
  if (input?.type === 'text') return node.constant(String(input.getFieldValue('TEXT')).trim());
  return c.value(block, 'EVENT_NAME', undefined);
}

export function registerFlockExecutors(map) {
  const define = (type, fn) => map.set(type, fn);

  define('start', (block, c) => {
    const make = c.callback([], () => c.chainOf(block, 'DO'));
    return node.sync((f) => {
      reportFailures(c, make(f)());
    });
  });

  define('forever', (block, c) => {
    const make = c.callback([], () => c.chainOf(block, 'DO'));
    return node.sync((f) => {
      c.apiCall('forever', [make(f)]);
    });
  });

  define('when_clicked', (block, c) => {
    const modelId = block.getFieldValue('MODEL_VAR');
    const model = c.variable(modelId);
    const sections = ['DO'];
    for (let i = 0; i < (block.thenCount_ || 0); i++) sections.push('THEN' + i);
    const makers = sections.map((name) => c.callback([modelId], () => c.chainOf(block, name)));
    const trigger = block.getFieldValue('TRIGGER');
    const mode = block.getFieldValue('MODE') || 'wait';
    const applyToGroup = !block.getSurroundParent();
    return node.sync((f) => {
      const options = { trigger, callback: makers.map((make) => make(f)), mode };
      if (applyToGroup) options.applyToGroup = true;
      c.apiCall('onTrigger', [model.get(f), options]);
    });
  });

  define('on_event', (block, c) => {
    const name = eventName(block, c);
    const make = c.callback([], () => c.chainOf(block, 'DO'));
    return statement([name], ([eventValue], f) => c.apiCall('onEvent', [eventValue, make(f)]));
  });

  define('broadcast_event', (block, c) => c.api('broadcastEvent', [eventName(block, c)]));

  define('wait_seconds', (block, c) =>
    c.api('wait', [c.value(block, 'DURATION', 1)], undefined, { awaitResult: true })
  );

  define('wait_until', (block, c) => {
    const condition = c.value(block, 'CONDITION', false);
    const run = condition.run;
    if (condition.async) {
      return node.async(async (f) => {
        do {
          await c.apiCall('waitUntil', [() => true]);
        } while (!(await run(f)));
        return undefined;
      });
    }
    return statement([], (_, f) => c.apiCall('waitUntil', [() => run(f)]), { awaitResult: true });
  });

  define('print_text', (block, c) =>
    c.api(
      'printText',
      [
        c.value(block, 'TEXT', ''),
        c.value(block, 'DURATION', 0),
        c.value(block, 'COLOR', '#9932CC'),
      ],
      ([text, duration, color]) => [{ text, duration, color }]
    )
  );

  define('say', (block, c) => {
    const spec = [
      ['text', 'TEXT', ''],
      ['duration', 'DURATION', 0],
      ['textColor', 'TEXT_COLOR', '#000000'],
      ['backgroundColor', 'BACKGROUND_COLOR', '#ffffff'],
      ['alpha', 'ALPHA', 1],
      ['size', 'SIZE', 24],
    ];
    const mode = block.getFieldValue('MODE') || '';
    return c.api(
      'say',
      [modelVar(block, c, 'MESH_VAR'), ...values(block, c, spec)],
      ([mesh, ...vals]) => [mesh, { ...keyed(spec, vals), mode, blockKey: block.id }],
      { awaitResult: block.getFieldValue('ASYNC') === 'AWAIT' }
    );
  });

  const shape = (type, apiName, entries) =>
    define(type, createMesh(apiName, [...entries, opt.tuple('position')]));
  shape('create_box', 'createBox', [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('width', 'WIDTH', 1),
    opt.input('height', 'HEIGHT', 1),
    opt.input('depth', 'DEPTH', 1),
  ]);
  shape('create_sphere', 'createSphere', [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('diameterX', 'DIAMETER_X', 1),
    opt.input('diameterY', 'DIAMETER_Y', 1),
    opt.input('diameterZ', 'DIAMETER_Z', 1),
  ]);
  shape('create_cylinder', 'createCylinder', [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('height', 'HEIGHT', 2),
    opt.input('diameterTop', 'DIAMETER_TOP', 1),
    opt.input('diameterBottom', 'DIAMETER_BOTTOM', 1),
    opt.input('tessellation', 'TESSELLATIONS', 12),
  ]);
  define('create_fly_camera', (block, c) =>
    createMesh('createCamera', [
      opt.constant('type', 'fly'),
      opt.tuple('position'),
      opt.constant('visible', block.getFieldValue('VISIBLE') === 'TRUE'),
    ])(block, c)
  );

  define(
    'load_model',
    createModelLike('createModel', (block) => [
      ...(block.colorsEdited && block.getInputTargetBlock('COLORS')?.isEnabled()
        ? [opt.input('colors', 'COLORS', undefined)]
        : []),
      opt.input('scale', 'SCALE', 1),
      opt.xyz('position'),
    ])
  );
  define(
    'load_object',
    createModelLike('createObject', () => [
      opt.input('color', 'COLOR', '#000000'),
      opt.input('scale', 'SCALE', 1),
      opt.xyz('position'),
    ])
  );
  define(
    'load_character',
    createModelLike(
      'createCharacter',
      () => [
        opt.input('scale', 'SCALE', 1),
        opt.xyz('position'),
        TRANSFORM_HERE,
        opt.object('colors', [
          ['hair', 'HAIR_COLOR', '#000000'],
          ['skin', 'SKIN_COLOR', '#FFE0BD'],
          ['eyes', 'EYES_COLOR', '#0000FF'],
          ['sleeves', 'SLEEVES_COLOR', '#FFFFFF'],
          ['shorts', 'SHORTS_COLOR', '#000000'],
          ['tshirt', 'TSHIRT_COLOR', '#FF0000'],
        ]),
      ],
      { transformBefore: TRANSFORM_HERE }
    )
  );

  define('set_sky_color', (block, c) => {
    meshMap.sky = block;
    meshBlockIdMap.sky = block.id;
    return c.api('setSky', [c.value(block, 'COLOR', '#6495ED')]);
  });

  define('map_name', (block) => node.constant(block.getFieldValue('MAP_NAME')));
  define('create_map', (block, c) => {
    meshMap.ground = block;
    meshBlockIdMap.ground = block.id;
    const source = block.getInputTargetBlock('MAP');
    const fromTable = source && source.type !== 'map_name';
    return c.api(fromTable ? 'createMapFromTable' : 'createMap', [
      c.value(block, 'MAP', 'NONE'),
      c.value(block, 'MATERIAL', null),
    ]);
  });

  define('material', (block, c) => {
    const materialName = block.getFieldValue('TEXTURE_SET');
    return evaluate(
      [
        c.value(block, 'BASE_COLOR', '#ffffff'),
        c.value(block, 'ALPHA', 1),
        c.value(block, 'SCALE', 1),
        c.value(block, 'ANGLE', 0),
      ],
      ([color, alpha, scale, angle]) => ({ color, materialName, alpha, scale, angle })
    );
  });

  const transform = (type, apiName, field, inputs = ['X', 'Y', 'Z']) =>
    define(type, (block, c) =>
      c.api(
        apiName,
        [modelVar(block, c, field), ...inputs.map((input) => c.value(block, input, 0))],
        ([mesh, x, y, z]) => [mesh, { x, y, z }],
        { awaitResult: true }
      )
    );
  transform('move_by_xyz', 'moveByVector', 'BLOCK_NAME');
  transform('move_to_xyz', 'positionAt', 'MODEL');
  transform('rotate_model_xyz', 'rotate', 'MODEL');

  define('glide_to_seconds', (block, c) => {
    const reverse = block.getFieldValue('REVERSE') === 'TRUE';
    const loop = block.getFieldValue('LOOP') === 'TRUE';
    const easing = block.getFieldValue('EASING');
    return c.api(
      'glideTo',
      [
        modelVar(block, c, 'MESH_VAR'),
        c.value(block, 'X', 0),
        c.value(block, 'Y', 0),
        c.value(block, 'Z', 0),
        c.value(block, 'DURATION', 0),
      ],
      ([mesh, x, y, z, duration]) => [mesh, { x, y, z, duration, reverse, loop, easing }],
      { awaitResult: block.getFieldValue('MODE') === 'AWAIT' }
    );
  });

  define('get_property', (block, c) => {
    const property = block.getFieldValue('PROPERTY');
    return c.apiValue('getProperty', [modelVar(block, c, 'MESH')], ([mesh]) => [mesh, property]);
  });

  define('dispose', (block, c) => c.api('dispose', [modelVar(block, c, 'MODEL_VAR')]));

  define('set_alpha', (block, c) =>
    c.api(
      'setAlpha',
      [modelVar(block, c, 'MESH'), c.value(block, 'ALPHA', undefined)],
      ([mesh, value]) => [mesh, { value }],
      { awaitResult: true }
    )
  );

  define('change_color', (block, c) =>
    c.api(
      'changeColor',
      [modelVar(block, c, 'MODEL_VAR'), c.value(block, 'COLOR', '#ffffff')],
      ([mesh, color]) => [mesh, { color }],
      { awaitResult: true }
    )
  );

  define('add_physics', (block, c) => {
    const type = block.getFieldValue('PHYSICS_TYPE');
    return c.api('setPhysics', [modelVar(block, c, 'MODEL_VAR')], ([mesh]) => [mesh, type], {
      awaitResult: true,
    });
  });

  define('apply_force', (block, c) =>
    c.api(
      'applyForce',
      [
        modelVar(block, c, 'MESH_VAR'),
        c.value(block, 'X', 0),
        c.value(block, 'Y', 0),
        c.value(block, 'Z', 0),
      ],
      ([mesh, forceX, forceY, forceZ]) => [mesh, { forceX, forceY, forceZ }]
    )
  );

  define('set_xr_mode', (block, c) => {
    const mode = block.getFieldValue('MODE');
    return c.api('setXRMode', [], () => [mode], { awaitResult: true });
  });

  define('canvas_controls', (block, c) => {
    const controls = block.getFieldValue('CONTROLS') == 'TRUE';
    return c.api('canvasControls', [], () => [controls]);
  });

  define('button_controls', (block, c) => {
    const control = block.getFieldValue('CONTROL');
    const mode = block.getFieldValue('ENABLED');
    return c.api('buttonControls', [c.value(block, 'COLOR', '#ffffff')], ([color]) => [
      control,
      mode,
      color,
    ]);
  });

  define('on_screen_controls', (block, c) => {
    const movement = block.getFieldValue('MOVEMENT');
    const actions = block.getFieldValue('ACTIONS');
    const mode = block.getFieldValue('ENABLED');
    return c.api(
      'onScreenControls',
      [
        c.value(block, 'COLOR', '#ffffff'),
        c.value(block, 'BACKGROUND', '#000000'),
        c.value(block, 'ALPHA', 0),
      ],
      ([color, background, alpha]) => [movement, actions, mode, color, background, alpha]
    );
  });

  define('create_particle_effect', (block, c) => {
    const id = block.getFieldValue('ID_VAR');
    const target = c.variable(id);
    const name = c.variableName(id);
    const emitter = c.variable(block.getFieldValue('EMITTER_MESH'));
    const options = compileOptions(block, c, [
      opt.node('emitterMesh', node.sync(emitter.get)),
      opt.input('emitRate', 'RATE', 10),
      opt.object('colors', [
        ['start', 'START_COLOR', '#FFFFFF'],
        ['end', 'END_COLOR', '#000000'],
      ]),
      opt.object('alphas', [
        ['start', 'START_ALPHA', 1],
        ['end', 'END_ALPHA', 1],
      ]),
      opt.object('sizes', [
        ['start', 'MIN_SIZE', 0.1],
        ['end', 'MAX_SIZE', 1],
      ]),
      opt.object('lifetime', [
        ['min', 'MIN_LIFETIME', 1],
        ['max', 'MAX_LIFETIME', 5],
      ]),
      opt.constant('shape', block.getFieldValue('SHAPE')),
      opt.constant('gravity', block.getFieldValue('GRAVITY') === 'TRUE'),
      opt.xyz('direction'),
      {
        key: 'rotation',
        inputs: [
          ['MIN_ANGULAR_SPEED', 0],
          ['MAX_ANGULAR_SPEED', 0],
          ['MIN_INITIAL_ROTATION', 0],
          ['MAX_INITIAL_ROTATION', 0],
        ],
        build: ([minSpeed, maxSpeed, minRotation, maxRotation]) => ({
          angularSpeed: { min: minSpeed, max: maxSpeed },
          initialRotation: { min: minRotation, max: maxRotation },
        }),
      },
      opt.constant('blockKey', block.id),
    ]);
    return statement(options.nodes, (vals, f) =>
      target.set(f, c.apiCall('createParticleEffect', [name, options.build(vals, f)]))
    );
  });

  define('get_camera', (block, c) => {
    const target = c.variable(block.getFieldValue('VAR'));
    return statement([], (_, f) => target.set(f, c.apiCall('getCamera', [])));
  });

  define('switch_camera', (block, c) =>
    c.api('switchCamera', [modelVar(block, c, 'CAMERA')], undefined, { awaitResult: true })
  );

  define('interact_indicator', (block, c) => {
    const enabled = block.getFieldValue('ENABLED') == 'TRUE';
    return c.api('interactIndicator', [], () => [enabled]);
  });

  define('time', (block, c) => {
    const unit = block.getFieldValue('UNIT') || 'seconds';
    return c.apiValue('getTime', [], () => [unit]);
  });

  define('rotate_anim_seconds', (block, c) => {
    const reverse = block.getFieldValue('REVERSE') === 'TRUE';
    const loop = block.getFieldValue('LOOP') === 'TRUE';
    const easing = block.getFieldValue('EASING');
    return c.api(
      'rotateAnim',
      [
        modelVar(block, c, 'MESH_VAR'),
        c.value(block, 'ROT_X', 0),
        c.value(block, 'ROT_Y', 0),
        c.value(block, 'ROT_Z', 0),
        c.value(block, 'DURATION', 0),
      ],
      ([mesh, x, y, z, duration]) => [mesh, { x, y, z, duration, reverse, loop, easing }],
      { awaitResult: block.getFieldValue('MODE') === 'AWAIT' }
    );
  });

  transform('rotate_to', 'rotateTo', 'MODEL');

  const alignment = (block) => [
    opt.constant('hAlign', block.getFieldValue('H_ALIGN') || 'LEFT'),
    opt.constant('vAlign', block.getFieldValue('V_ALIGN') || 'TOP'),
    opt.constant('blockKey', block.id),
  ];

  define('ui_text', (block, c) => {
    const target = c.variable(block.getFieldValue('TEXTBLOCK_VAR'));
    const options = compileOptions(block, c, [
      opt.input('text', 'TEXT', ''),
      opt.input('x', 'X', 0),
      opt.input('y', 'Y', 0),
      opt.input('fontSize', 'FONT_SIZE', 24),
      opt.input('color', 'COLOR', ''),
      opt.input('backgroundColor', 'BACKGROUND_COLOR', '#ffffff'),
      opt.input('alpha', 'ALPHA', 1),
      opt.input('duration', 'DURATION', 0),
    ]);
    const tail = compileOptions(block, c, alignment(block));
    return statement(options.nodes, (vals, f) => {
      const settings = { ...options.build(vals, f), id: target.get(f), ...tail.build([], f) };
      target.set(f, c.apiCall('UIText', [settings]));
    });
  });

  define('ui_button', (block, c) => {
    const id = block.getFieldValue('BUTTON_VAR');
    const target = c.variable(id);
    const options = compileOptions(block, c, [
      opt.input('text', 'TEXT', ''),
      opt.input('x', 'X', 0),
      opt.input('y', 'Y', 0),
      opt.constant('width', block.getFieldValue('SIZE')),
      opt.constant('textSize', block.getFieldValue('TEXT_SIZE')),
      opt.input('textColor', 'TEXT_COLOR', ''),
      opt.input('backgroundColor', 'BACKGROUND_COLOR', ''),
      opt.constant('buttonId', `${c.variableName(id)}__${block.id}`),
      ...alignment(block),
    ]);
    return statement(options.nodes, (vals, f) =>
      target.set(f, c.apiCall('UIButton', [options.build(vals, f)]))
    );
  });

  define('action_pressed', (block, c) => {
    const action = block.getFieldValue('ACTION');
    return c.apiValue('actionPressed', [], () => [action]);
  });

  define('when_action_event', (block, c) => {
    const action = block.getFieldValue('ACTION');
    const released = block.getFieldValue('EVENT') === 'released';
    const make = c.callback([], () => c.chainOf(block, 'DO'));
    return statement([], (_, f) => c.apiCall('whenActionEvent', [action, make(f), released]));
  });

  define('on_collision', (block, c) => {
    const trigger = block.getFieldValue('TRIGGER');
    if (trigger !== 'OnIntersectionEnterTrigger' && trigger !== 'OnIntersectionExitTrigger') {
      return node.empty;
    }
    const modelId = block.getFieldValue('MODEL_VAR');
    const otherId = block.getFieldValue('OTHER_MODEL_VAR');
    const secondId = block.callbackVar2Id ?? otherId;
    const model = c.variable(modelId);
    const other = c.variable(otherId);
    const make = c.callback([modelId, secondId], () => c.chainOf(block, 'DO'));
    const groupKey = block.getSurroundParent()
      ? null
      : block.callbackVar2Id
        ? 'applyToGroupSelf'
        : 'applyToGroupOther';
    return statement([], (_, f) => {
      const options = { trigger, callback: make(f) };
      if (groupKey) options[groupKey] = true;
      c.apiCall('onIntersect', [model.get(f), other.get(f), options]);
    });
  });

  define('mesh_exists', (block, c) => c.apiValue('meshExists', [modelVar(block, c, 'MODEL_VAR')]));
  define('meshes_touching', (block, c) =>
    c.apiValue('checkMeshesTouching', [modelVar(block, c, 'MESH1'), modelVar(block, c, 'MESH2')])
  );
  define('set_bounciness', (block, c) =>
    c.api('setBounciness', [modelVar(block, c, 'MESH_VAR'), c.value(block, 'BOUNCINESS', 0.5)])
  );
  define('set_mass', (block, c) =>
    c.api('setMass', [modelVar(block, c, 'MESH_VAR'), c.value(block, 'MASS', 1)])
  );
  define('restart', (block, c) => c.api('restartProject', []));

  define('tag_object', (block, c) => {
    const tagId = block.getFieldValue('TAG_VAR');
    const tag = c.variable(tagId);
    const tagName = c.variableName(tagId);
    const hasObjects = c.hasValue(block, 'OBJECTS');
    const objects = c.value(block, 'OBJECTS', undefined);
    return statement(
      [],
      async (_, f) => {
        tag.set(f, c.apiCall('createTag', [tagName]));
        const list = objects.async ? await objects.run(f) : objects.run(f);
        await c.apiCall('tagObject', [hasObjects ? list : [], tag.get(f)]);
      },
      { awaitResult: true }
    );
  });

  define('all_with_tag', (block, c) =>
    c.apiValue('getObjectsWithTag', [modelVar(block, c, 'TAG_VAR')])
  );

  define('combine', (block, c) => {
    const hasTools = !!block.getInput('TOOLS');
    if (block.getFieldValue('ACTIVE') !== 'TRUE') {
      return sequence([
        c.chainOf(block, 'PARTS'),
        ...(hasTools ? [c.chainOf(block, 'TOOLS')] : []),
      ]);
    }
    const id = block.getFieldValue('RESULT_VAR');
    const target = c.variable(id);
    const meshId = `${c.variableName(id)}__${block.id}`;
    registerMesh(block);
    const group = groupParent(c);
    const compartment = (name) => {
      const groupId = c.internal(`group ${name}`, block.id);
      return c.callback([groupId], () => c.withGroupParent(groupId, () => c.chainOf(block, name)));
    };
    const build = compartment('PARTS');
    const tools = hasTools ? compartment('TOOLS') : null;
    const operation = block.getFieldValue('OPERATION');
    return statement(
      [],
      async (_, f) => {
        const options = { operation, build: build(f) };
        if (tools) options.tools = tools(f);
        target.set(f, await c.apiCall('combineMeshes', [meshId, options]));
        if (group) c.apiCall('joinGroup', [group.get(f), target.get(f)]);
      },
      { awaitResult: true }
    );
  });

  define('math_on_list', (block, c) => {
    const fn = optionValue(LIST_MATHS, block.getFieldValue('OP'));
    const hasList = c.hasValue(block, 'LIST');
    return evaluate([c.value(block, 'LIST', undefined)], ([value]) => fn(hasList ? value : []));
  });

  define('table_create', (block, c) => {
    const id = block.getFieldValue('VAR');
    const target = c.variable(id);
    const name = c.variableName(id);
    const columns = startColumns(block);
    const rows = startRows(block);
    const entries = Object.entries(startData(block).types);
    const extra = rows.length || entries.length ? [rows, ...(entries.length ? [entries] : [])] : [];
    return statement([], (_, f) =>
      target.set(f, c.apiCall('createTable', [name, ...structuredClone([columns, ...extra])]))
    );
  });

  define('table_from', (block, c) => {
    const id = block.getFieldValue('VAR');
    const target = c.variable(id);
    const name = c.variableName(id);
    const source = c.variableName(block.getFieldValue('SOURCE'));
    return sequence([
      statement([], (_, f) => target.set(f, c.apiCall('copyTable', [name, source]))),
      c.statements(block, 'DO'),
    ]);
  });

  define('table_column_menu', (block) => node.constant(String(block.getFieldValue('COLUMN'))));
  define('table_get_column', (block, c) =>
    c.apiValue('getTableColumn', [modelVar(block, c, 'TABLE'), c.value(block, 'COLUMN', '')])
  );
  define('table_row_value', (block, c) =>
    c.apiValue(block.getFieldValue('AS') === 'TEXT' ? 'getRowText' : 'getRowValue', [
      c.value(block, 'ROW', ''),
      c.value(block, 'COLUMN', ''),
    ])
  );

  define('table_for_each_row', (block, c) => {
    const rowId = block.getFieldValue('VAR');
    const indexId = block.getFieldValue('INDEX');
    const table = c.variable(block.getFieldValue('TABLE'));
    const rowScope = new Scope(c.scope);
    if (c.local.has(rowId)) rowScope.declare(rowId);
    const hasIndex = indexId && indexId !== rowId;
    if (hasIndex && c.local.has(indexId)) rowScope.declare(indexId);
    const { result, captures } = c.capturesFrames(() =>
      c.inScope(rowScope, () => ({
        setRow: c.variable(rowId).set,
        setIndex: hasIndex ? c.variable(indexId).set : null,
        body: c.loopBody(block, 'DO'),
      }))
    );
    const { setRow, setIndex, body } = result;
    const size = rowScope.size;
    return node.async(async (f) => {
      const tick = loopBudget(c.rt);
      let frame = { v: new Array(size), p: f };
      for (let counter = 1; counter <= c.apiCall('getTableRowCount', [table.get(f)]); counter++) {
        if (captures) frame = { v: new Array(size), p: f };
        setRow(frame, c.apiCall('getTableRow', [table.get(f), counter]));
        if (setIndex) setIndex(frame, counter);
        const pause = tick();
        if (pause) await pause;
        const signal = body.async ? await body.run(frame) : body.run(frame);
        if (signal === BREAK) break;
        if (signal === RETURN) return RETURN;
      }
    });
  });
  define('skin_colour', (block) => node.constant(block.getFieldValue('COLOR')));

  define('scale', (block, c) => {
    const origins = {
      xOrigin: block.getFieldValue('X_ORIGIN') || "'CENTRE'",
      yOrigin: block.getFieldValue('Y_ORIGIN') || "'CENTRE'",
      zOrigin: block.getFieldValue('Z_ORIGIN') || "'CENTRE'",
    };
    return c.api(
      'scale',
      [
        modelVar(block, c, 'BLOCK_NAME'),
        c.value(block, 'X', 0),
        c.value(block, 'Y', 0),
        c.value(block, 'Z', 0),
      ],
      ([mesh, x, y, z]) => [mesh, { x, y, z, ...origins }],
      { awaitResult: true }
    );
  });

  define('follow', (block, c) => {
    const position = optionValue(SIDE_OPTIONS, block.getFieldValue('SIDE')) ?? 'at';
    return c.api(
      'makeFollow',
      [
        modelVar(block, c, 'FOLLOWER_MESH'),
        modelVar(block, c, 'TARGET_MESH'),
        c.value(block, 'X_OFFSET', 0),
        c.value(block, 'Y_OFFSET', 0),
        c.value(block, 'Z_OFFSET', 0),
      ],
      ([follower, target, x, y, z]) => [follower, target, position, x, y, z]
    );
  });

  define('animation', (block, c) => {
    const property = block.getFieldValue('PROPERTY');
    const group = c.variable(block.getFieldValue('ANIMATION_GROUP'));
    const mesh = c.variable(block.getFieldValue('MESH'));
    const list = block.getInputTargetBlock('KEYFRAMES');
    const keyframes = (list?.inputList ?? []).map((input) => {
      const frame = input.connection?.targetBlock() ?? null;
      if (!frame) {
        const value =
          property === 'color' || property === 'colour_keyframe'
            ? node.constant('#ffffff')
            : c.apiValue('createVector3', [], () => [0, 0, 0]);
        return { value, duration: node.constant(1) };
      }
      let value;
      if (
        frame.type !== 'colour_keyframe' &&
        ['position', 'rotation', 'scaling'].includes(property)
      ) {
        value = c.apiValue('createVector3', [
          c.value(frame, 'X', 0),
          c.value(frame, 'Y', 0),
          c.value(frame, 'Z', 0),
        ]);
      } else {
        value = c.value(frame, 'VALUE', undefined);
      }
      return { value, duration: c.value(frame, 'DURATION', undefined) };
    });
    const settings = {
      easing: block.getFieldValue('EASING') || 'Linear',
      reverse: block.getFieldValue('REVERSE') === 'TRUE',
      loop: block.getFieldValue('LOOP') === 'TRUE',
      mode: block.getFieldValue('MODE'),
    };
    const frameNodes = keyframes.flatMap(({ value, duration }) => [value, duration]);
    return statement(
      [],
      async (_, f) => {
        const groupValue = group.get(f);
        const meshValue = mesh.get(f);
        const run = evaluate(frameNodes, (vals) => vals).run;
        const vals = await run(f);
        const frames = keyframes.map((_, i) => ({ value: vals[2 * i], duration: vals[2 * i + 1] }));
        group.set(
          f,
          await c.apiCall('createAnimation', [
            groupValue,
            meshValue,
            {
              property,
              keyframes: frames,
              easing: settings.easing,
              reverse: settings.reverse,
              loop: settings.loop,
              mode: settings.mode,
            },
          ])
        );
      },
      { awaitResult: true }
    );
  });
}

export const SIDE_OPTIONS = {
  PLACE_CENTER: 'center',
  PLACE_ON_TOP: 'on_top',
  PLACE_UNDER: 'under',
  PLACE_LEFT: 'left',
  PLACE_RIGHT: 'right',
  PLACE_FRONT: 'front',
  PLACE_BEHIND: 'behind',
  PLACE_NEAR: 'near',
};

const sum = (list) => list.reduce((x, y) => x + y, 0);

const LIST_MATHS = {
  SUM: sum,
  MIN: (list) => Math.min(...list),
  MAX: (list) => Math.max(...list),
  AVERAGE: (list) => sum(list) / list.length,
  MEDIAN: (list) => {
    const numbers = list.filter((x) => typeof x === 'number');
    if (!numbers.length) return null;
    numbers.sort((a, b) => b - a);
    return numbers.length % 2 === 0
      ? (numbers[numbers.length / 2 - 1] + numbers[numbers.length / 2]) / 2
      : numbers[(numbers.length - 1) / 2];
  },
  MODE: (values) => {
    const counts = [];
    let maxCount = 0;
    for (const value of values) {
      const found = counts.find((entry) => entry[0] === value);
      const count = found ? ++found[1] : (counts.push([value, 1]), 1);
      maxCount = Math.max(count, maxCount);
    }
    return counts.filter((entry) => entry[1] === maxCount).map((entry) => entry[0]);
  },
  STD_DEV: (numbers) => {
    const n = numbers.length;
    if (!n) return null;
    const mean = numbers.reduce((x, y) => x + y) / n;
    let variance = 0;
    for (const value of numbers) variance += Math.pow(value - mean, 2);
    return Math.sqrt(variance / n);
  },
  RANDOM: (list) => list[Math.floor(Math.random() * list.length)],
};
