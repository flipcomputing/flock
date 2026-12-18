import { evaluate, node, sequence, statement } from './compiler.js';
import { arg, apiValue, callApi, compileValue } from './specs.js';
import { fromHost, optionValue } from './data.js';
import {
  SIDE_OPTIONS,
  TRANSFORM_HERE,
  compileOptions,
  createMesh,
  createModelLike,
  groupParent,
  hasStatements,
  initialTransform,
  opt,
  registerMesh,
} from './flockBlocks.js';
import { meshBlockIdMap, meshMap, generateUniqueId } from '../../generators/mesh-state.js';
import { normaliseColourInput } from '../../blocks/colourvalidation.js';
import { CUBE_FACES } from '../../api/freeformgeometry.js';
import { lineBlockOptions } from '../../blocks/lineOptions.js';
import { isScreenBoard, SCREEN_BOARD_DEFAULTS } from '../../blocks/boardPlacementOptions.js';
import { addedColumnType, convertBlockCall } from '../../blocks/tableData.js';
import {
  PIE_COUNT_ROWS,
  PIE_DEFAULT_COLOURS,
  PIE_RADIUS,
  PIE_THICKNESS,
} from '../../api/piegeometry.js';
import {
  PICTOGRAM_EACH,
  PICTOGRAM_NONE,
  PICTOGRAM_SIZE,
} from '../../api/pictogramgeometry.js';

const { variable, input, constant, field, flag, name, object, list } = arg;

const awaits = (block, fieldName = 'MODE') => block.getFieldValue(fieldName) === 'AWAIT';

const animationOptions = () => [
  ['reverse', flag('REVERSE')],
  ['loop', flag('LOOP')],
  ['easing', field('EASING')],
];

function sideEntry(block) {
  const side = optionValue(SIDE_OPTIONS, block.getFieldValue('SIDE'));
  return side ? ['side', constant(side)] : null;
}

function alignment(block) {
  return [
    ['hAlign', constant(block.getFieldValue('H_ALIGN') || 'LEFT')],
    ['vAlign', constant(block.getFieldValue('V_ALIGN') || 'TOP')],
  ];
}

function microbitDeviceName(block) {
  const device = block.getFieldValue('DEVICE');
  if (!device || device === '__any__') return null;
  const variables = block.workspace?.getVariableMap();
  const byId = variables?.getVariableById(device);
  if (byId) return byId.name;
  return variables?.getAllVariables().find((v) => v.name === device)?.name ?? device;
}

function wallEntry(block, thickness, innerDiameter) {
  const isNumber = (inputName) => block.getInputTargetBlock(inputName)?.type === 'math_number';
  const innerDrives =
    isNumber('THICKNESS') &&
    block.getInputTargetBlock('INNER_DIAMETER') &&
    (!isNumber('INNER_DIAMETER') || block.wallDriver_ === 'INNER_DIAMETER');
  return innerDrives
    ? opt.input('innerDiameter', 'INNER_DIAMETER', innerDiameter)
    : opt.input('thickness', 'THICKNESS', thickness);
}

// Keyframes are read from the blocks inside the list, as the generator did,
// rather than by running the list.
function keyframeNodes(block, c, property, { colourKeyframes }) {
  const frames = block.getInputTargetBlock('KEYFRAMES')?.inputList ?? [];
  return frames.map((frameInput) => {
    const frame = frameInput.connection?.targetBlock() ?? null;
    if (!frame) {
      const colour = property === 'color' || (colourKeyframes && property === 'colour_keyframe');
      return {
        value: colour ? node.constant('#ffffff') : c.apiValue('createVector3', [], () => [0, 0, 0]),
        duration: node.constant(1),
      };
    }
    const isColourFrame = colourKeyframes && frame.type === 'colour_keyframe';
    const vector = !isColourFrame && ['position', 'rotation', 'scaling'].includes(property);
    const value = vector
      ? c.apiValue(
          'createVector3',
          ['X', 'Y', 'Z'].map((axis) => c.value(frame, axis, 0))
        )
      : c.value(frame, 'VALUE', undefined);
    return { value, duration: c.value(frame, 'DURATION', undefined) };
  });
}

export function registerApiExecutors(map) {
  const define = (type, fn) => map.set(type, fn);
  const api = (type, apiName, specs, options = () => ({})) =>
    define(type, (block, c) => callApi(block, c, apiName, specs(block, c), options(block, c)));
  const value = (type, apiName, specs) =>
    define(type, (block, c) => apiValue(block, c, apiName, specs(block, c)));
  const fieldValue = (type, fieldName, map = (v) => v) =>
    define(type, (block) => node.constant(map(block.getFieldValue(fieldName))));
  const dataValue = (type, spec) => define(type, (block, c) => compileValue(block, c, spec(block)));
  const awaited = () => ({ awaitResult: true });
  const awaitedBy = (fieldName) => (block) => ({ awaitResult: awaits(block, fieldName) });
  const mesh = (type, apiName, fieldName) =>
    api(type, apiName, () => [variable(fieldName)], awaited);

  // Animation and movement
  const animationName = () => ['animationName', input('ANIMATION_NAME', 'Idle')];
  api('switch_animation', 'switchAnimation', () => [variable('MODEL'), object(animationName())]);
  api(
    'play_animation',
    'playAnimation',
    () => [variable('MODEL'), object(animationName())],
    awaited
  );
  fieldValue('animation_name', 'ANIMATION_NAME', (v) => v ?? '');
  api(
    'glide_to_object',
    'glideToObject',
    (block) => [
      variable('MODEL1'),
      variable('MODEL2'),
      object(
        ['offsetX', input('X_OFFSET', 0)],
        ['offsetY', input('Y_OFFSET', 0)],
        ['offsetZ', input('Z_OFFSET', 0)],
        sideEntry(block),
        ['gap', input('GAP', 0)],
        ['duration', input('DURATION', 0)],
        ...animationOptions()
      ),
    ],
    awaitedBy('MODE')
  );
  define('glide_to_axis', (block, c) => {
    const axis = block.getFieldValue('AXIS');
    const target = input('TARGET', 0);
    const current = constant('__current__');
    if (axis === 'forward' || axis === 'sideways') {
      return callApi(
        block,
        c,
        'glideDirection',
        [
          variable('MESH_VAR'),
          object(
            ['direction', constant(axis)],
            ['distance', target],
            ['duration', input('DURATION', 0)],
            ...animationOptions()
          ),
        ],
        { awaitResult: awaits(block) }
      );
    }
    return callApi(
      block,
      c,
      'glideTo',
      [
        variable('MESH_VAR'),
        object(
          ['x', axis === 'x' ? target : current],
          ['y', axis === 'y' ? target : current],
          ['z', axis !== 'x' && axis !== 'y' ? target : current],
          ['duration', input('DURATION', 0)],
          ...animationOptions()
        ),
      ],
      { awaitResult: awaits(block) }
    );
  });
  api(
    'rotate_to_object',
    'rotateToObject',
    (block) => [
      variable('MODEL1'),
      variable('MODEL2'),
      object(
        [
          'mode',
          constant(
            block.getFieldValue('ROTATE_MODE') === 'SAME_ROTATION' ? 'same_rotation' : 'towards'
          ),
        ],
        ['duration', input('DURATION', 0)],
        ...animationOptions()
      ),
    ],
    awaitedBy('MODE')
  );
  api(
    'look_at',
    'lookAt',
    () => [variable('MODEL1'), object(['target', variable('MODEL2')], ['useY', flag('USE_Y')])],
    awaited
  );
  api('jump', 'jump', () => [
    variable('MODEL_VAR'),
    object(['jumpHeight', input('JUMP_HEIGHT', 1.5)]),
  ]);
  api(
    'move_to_object',
    'moveToObject',
    (block) => [
      variable('MODEL1'),
      block.getFieldValue('MODEL2') === '__random__' ? constant('__random__') : variable('MODEL2'),
      object(
        ['speed', input('SPEED', 3)],
        sideEntry(block),
        ['gap', input('GAP', 0)],
        block.getFieldValue('PATH') === 'WANDERING' ? ['wander', constant(true)] : null
      ),
    ],
    awaitedBy('MODE')
  );
  define('move_forward', (block, c) => {
    const direction = block.getFieldValue('DIRECTION');
    const apiName =
      direction === 'sideways' ? 'moveSideways' : direction === 'strafe' ? 'strafe' : 'moveForward';
    return callApi(block, c, apiName, [variable('MODEL'), input('SPEED', 0)]);
  });
  api(
    'move_to',
    'moveTo',
    (block) => [
      variable('MODEL1'),
      object(
        ['target', variable('MODEL2')],
        sideEntry(block),
        ['offsetX', input('X_OFFSET', 0)],
        ['offsetY', input('Y_OFFSET', 0)],
        ['offsetZ', input('Z_OFFSET', 0)]
      ),
    ],
    awaited
  );
  define('move_by_xyz_single', (block, c) => {
    const coordinate = block.getFieldValue('COORDINATE') || 'x_coordinate';
    const amount = input('VALUE', 0);
    const zero = constant(0);
    return callApi(
      block,
      c,
      'moveByVector',
      [
        variable('BLOCK_NAME'),
        object(
          ['x', coordinate === 'x_coordinate' ? amount : zero],
          ['y', coordinate === 'y_coordinate' ? amount : zero],
          ['z', coordinate === 'z_coordinate' ? amount : zero]
        ),
      ],
      { awaitResult: true }
    );
  });
  api(
    'move_to_xyz_single',
    'positionAtSingleCoordinate',
    (block) => [
      variable('MODEL'),
      constant(block.getFieldValue('COORDINATE') || 'x_coordinate'),
      input('VALUE', 0),
    ],
    awaited
  );
  const resizeLike = (type, apiName, keys) =>
    api(
      type,
      apiName,
      (block) => [
        variable('BLOCK_NAME'),
        object(
          [keys[0], input('X', 0)],
          [keys[1], input('Y', 0)],
          [keys[2], input('Z', 0)],
          ['xOrigin', constant(block.getFieldValue('X_ORIGIN') || "'CENTRE'")],
          ['yOrigin', constant(block.getFieldValue('Y_ORIGIN') || "'CENTRE'")],
          ['zOrigin', constant(block.getFieldValue('Z_ORIGIN') || "'CENTRE'")]
        ),
      ],
      awaited
    );
  resizeLike('resize', 'resize', ['width', 'height', 'depth']);
  const point = (type, apiName, suffix) =>
    api(
      type,
      apiName,
      () => [
        variable('MESH'),
        object(
          ['x', input(`X_${suffix}`, 0)],
          ['y', input(`Y_${suffix}`, 0)],
          ['z', input(`Z_${suffix}`, 0)]
        ),
      ],
      awaited
    );
  point('set_pivot', 'setPivot', 'PIVOT');
  point('set_anchor', 'setAnchor', 'ANCHOR');
  api(
    'flip',
    'flip',
    (block) => {
      const axis = String(block.getFieldValue('AXIS') || 'x_coordinate').toLowerCase();
      return [
        variable('MESH'),
        constant(axis.includes('y') ? 'y' : axis.includes('z') ? 'z' : 'x'),
      ];
    },
    awaited
  );
  api('set_speed', 'setSpeed', (block) => [
    variable('MESH_VAR'),
    constant(block.getFieldValue('DIRECTION') || 'forward'),
    input('SPEED', 0),
  ]);
  define('stop_follow', (block, c) => callApi(block, c, 'stopFollow', [variable('FOLLOWER_MESH')]));

  // Parenting
  api('parent', 'setParent', () => [variable('PARENT_MESH'), variable('CHILD_MESH')], awaited);
  api(
    'parent_children',
    'setParent',
    () => [variable('PARENT_MESH'), input('MESH_LIST', [])],
    awaited
  );
  api(
    'parent_child',
    'parentChild',
    () => [
      variable('PARENT_MESH'),
      variable('CHILD_MESH'),
      input('X_OFFSET', 0),
      input('Y_OFFSET', 0),
      input('Z_OFFSET', 0),
    ],
    awaited
  );
  mesh('remove_parent', 'removeParent', 'CHILD_MESH');
  api(
    'attach',
    'attach',
    (block) => [
      variable('MESH_TO_ATTACH'),
      variable('TARGET_MESH'),
      object(
        ['boneName', constant(block.getFieldValue('BONE_NAME') ?? '')],
        ['x', input('X_OFFSET', 0)],
        ['y', input('Y_OFFSET', 0)],
        ['z', input('Z_OFFSET', 0)]
      ),
    ],
    awaited
  );
  mesh('drop', 'drop', 'MESH_TO_DETACH');

  // Effects and visibility
  api(
    'highlight',
    'highlight',
    () => [variable('MODEL_VAR'), object(['color', input('COLOR', '#FFD700')])],
    awaited
  );
  api(
    'tint',
    'tint',
    () => [variable('MODEL_VAR'), object(['color', input('COLOR', '#AA336A')])],
    awaited
  );
  mesh('glow', 'glow', 'MODEL_VAR');
  mesh('clear_effects', 'clearEffects', 'MODEL_VAR');
  mesh('show', 'show', 'MODEL_VAR');
  mesh('hide', 'hide', 'MODEL_VAR');
  mesh('stop_animations', 'stopAnimations', 'MODEL_VAR');
  api('set_shadow', 'setShadow', () => [variable('MESH'), object(['cast', flag('CAST')])], awaited);
  api('set_material', 'setMaterial', () => [variable('MESH'), input('MATERIAL', {})]);
  api(
    'add_physics_shape',
    'setPhysicsShape',
    () => [variable('MODEL_VAR'), field('SHAPE_TYPE')],
    awaited
  );
  api('describe', 'describeMesh', () => [variable('MESH_VAR'), input('TEXT', '')], awaited);

  // Sensing values
  value('touching_surface', 'isTouchingSurface', () => [variable('MODEL_VAR')]);
  value('distance_to', 'distanceTo', () => [variable('MODEL1'), variable('MODEL2')]);
  value('all_clones_of', 'getClonesOf', () => [variable('MESH')]);
  value('random_colour', 'randomColour', () => []);
  value('random_seeded_int', 'seededRandom', () => [
    input('FROM', 0),
    input('TO', 10),
    input('SEED', 123456),
  ]);
  value('vector', 'createVector3', () => [input('X', 0), input('Y', 0), input('Z', 0)]);
  value('now', 'currentDateTime', () => []);
  value('date_part', 'datePart', (block) => [
    constant(block.getFieldValue('PART') || 'year'),
    input('DATE', ''),
  ]);
  value('convert_range', 'convertRange', () =>
    ['VALUE', 'FROM_LOW', 'FROM_HIGH', 'TO_LOW', 'TO_HIGH'].map((inputName) => input(inputName, 0))
  );
  define('to_number', (block, c) => {
    const [apiName, args] = convertBlockCall(block);
    return apiValue(block, c, apiName, [input('STRING', ''), ...args.map(constant)]);
  });
  value('convert_using', 'convertUsing', (block) => {
    const pairs = Array.from({ length: block.pairCount_ ?? 0 }, (_, i) =>
      list(input(`FROM${i}`, ''), input(`TO${i}`, ''))
    );
    const op = block.getFieldValue('OP');
    const compare = ['NEQ', 'LT', 'LTE', 'GT', 'GTE'].includes(op) ? [constant(op)] : [];
    return [input('VALUE', ''), list(...pairs), input('OTHERWISE', ''), ...compare];
  });

  // Plain values
  fieldValue('colour_from_string', 'COLOR', (v) => normaliseColourInput(v) ?? '#000000');
  fieldValue('date_value', 'DATE');
  fieldValue('datetime_value', 'DATETIME');
  fieldValue('time_value', 'TIME');
  fieldValue('emoji_value', 'EMOJI');
  fieldValue('min_centre_max', 'PIVOT_OPTION');
  fieldValue('money_value', 'AMOUNT', (v) => {
    const amount = Number(v);
    return Number.isFinite(amount) ? amount : 0;
  });
  fieldValue('same_number', 'NUM', (v) => (v === '' ? null : Number(v)));
  define('rest', () => node.constant(null));
  define('xyz_keyframe', (block, c) =>
    evaluate(
      [
        c.apiValue(
          'createVector3',
          ['X', 'Y', 'Z'].map((axis) => c.value(block, axis, undefined))
        ),
        c.value(block, 'DURATION', undefined),
      ],
      ([value, duration]) => ({ value, duration })
    )
  );
  define('colour_keyframe', (block, c) =>
    evaluate(
      [c.value(block, 'COLOR', undefined), c.value(block, 'DURATION', undefined)],
      ([value, duration]) => ({ value, duration })
    )
  );
  define('midi_note', (block, c) => c.value(block, 'NOTE', 60));
  dataValue('note', () =>
    object(['pitch', input('PITCH', 60)], ['duration', input('DURATION', 0.5)])
  );
  dataValue('text_material', () =>
    object(
      ['text', input('TEXT', '')],
      ['color', input('COLOR', '#000000')],
      ['background', input('BACKGROUND_COLOR', '#ffffff')],
      ['alpha', input('ALPHA', 1)],
      ['scale', input('SCALE', 1)],
      ['angle', input('ANGLE', 0)],
      ['size', input('SIZE', 0)]
    )
  );
  dataValue('gradient_material', () =>
    object(
      ['color', input('COLOR', '#ffffff')],
      ['materialName', constant('none.png')],
      ['alpha', input('ALPHA', 1)]
    )
  );
  dataValue('gradient_colour', (block) =>
    object(
      ['color', input('COLORS', [])],
      ['materialName', constant('none.png')],
      ['direction', constant(Number(block.getFieldValue('DIRECTION')) || 0)]
    )
  );
  dataValue('gradient_texture_material', (block) =>
    object(
      ['color', input('COLORS', [])],
      ['materialName', constant(block.getFieldValue('TEXTURE_SET') || 'none.png')],
      [
        'direction',
        constant(
          block.getFieldValue('MODE') === 'across'
            ? Number(block.getFieldValue('DIRECTION')) || 0
            : 'height'
        ),
      ],
      ['bands', constant(block.getFieldValue('STYLE') === 'bands')],
      ['alpha', input('ALPHA', 1)],
      ['scale', input('SCALE', 1)],
      ['noise', input('NOISE', 0)]
    )
  );
  define('instrument', (block, c) => {
    const presets = {
      piano: ['square', { attack: 0.1, decay: 0.3, sustain: 0.7, release: 1.0 }],
      guitar: ['sawtooth', { attack: 0.1, decay: 0.2, sustain: 0.6, release: 0.9 }],
      violin: ['triangle', { attack: 0.15, decay: 0.5, sustain: 0.8, release: 1.2 }],
    };
    const preset = optionValue(presets, block.getFieldValue('INSTRUMENT_TYPE'));
    return apiValue(
      block,
      c,
      'createInstrument',
      preset ? [constant(preset[0]), constant(preset[1])] : [constant('sine')]
    );
  });

  // Scene
  define('set_background_color', (block, c) => {
    meshMap.sky = block;
    meshBlockIdMap.sky = block.id;
    const material = block.getInputTargetBlock('COLOR')?.type === 'material';
    const colour = c.value(block, 'COLOR', '#6495ED');
    return statement([colour], ([value]) =>
      c.apiCall('setSky', [material ? '#6495ED' : value, { clear: true }])
    );
  });
  define('main_light', (block, c) => {
    const style = block.getFieldValue('STYLE') || 'SOFT';
    return sequence([
      callApi(block, c, 'lightIntensity', [input('INTENSITY', 1.0)]),
      callApi(block, c, 'lightColor', [
        input('DIFFUSE', '#FFFFFF'),
        input('GROUND_COLOR', '#808080'),
      ]),
      callApi(block, c, 'lightStyle', [constant(style)]),
    ]);
  });
  api('enable_shadows', 'enableShadows', () => [
    object(['enabled', flag('ENABLED')], ['all', flag('ALL')]),
  ]);
  api(
    'get_light',
    'getMainLight',
    () => [],
    () => ({ assign: 'VAR' })
  );
  api('set_fog', 'setFog', () => [
    object(
      ['fogColorHex', input('FOG_COLOR', '#9932CC')],
      ['fogMode', field('FOG_MODE')],
      ['fogDensity', input('DENSITY', 0.1)],
      ['fogStart', input('START', 50)],
      ['fogEnd', input('END', 100)]
    ),
  ]);
  api('device_camera_background', 'setCameraBackground', () => [field('CAMERA')]);
  define('set_xr_view_mode', (block, c) =>
    sequence([
      callApi(block, c, 'setXRViewMode', [field('VIEW')]),
      callApi(block, c, 'setXRCameraMotionMode', [field('MOTION')]),
    ])
  );
  api('set_xr_ui_placement', 'setXRUIPlacement', () => [field('PLACEMENT')]);
  api('set_ar_scene_size', 'setARSceneSize', () => [
    input('SIZE', 80),
    input('DISTANCE', 30),
    input('HEIGHT', 0),
  ]);
  api('set_vr_comfort', 'setVRComfort', () => [
    field('TUNNEL'),
    field('STRENGTH'),
    input('COLOR', '#000000'),
    input('ALPHA', 1),
    field('REST_FRAME'),
    field('REST_FRAME_SHOW'),
    field('REST_FRAME_SPACING'),
    input('REST_FRAME_COLOR', '#ccd9ff'),
  ]);
  api('add_teleport_target', 'addTeleportTarget', () => [field('TARGET')]);
  api('remove_teleport_target', 'removeTeleportTarget', () => [field('TARGET')]);
  api('camera_control', 'cameraControl', () => [field('KEY'), field('ACTION')]);
  api('set_action_key', 'setActionKey', () => [field('ACTION'), field('KEY')]);
  api('show_physics', 'showPhysics', () => [flag('SHOW')]);
  api('export_mesh', 'exportMesh', (block) => [
    variable('MESH_VAR'),
    field('FORMAT'),
    object(
      ['unitSize', constant(Number(block.getFieldValue('UNIT_SIZE')))],
      ['unit', field('UNIT')]
    ),
  ]);
  api(
    'camera_follow',
    'attachCamera',
    () => [
      variable('MESH_VAR'),
      object(
        ['radius', input('RADIUS', 7)],
        ['angle', input('ANGLE', 90)],
        ['front', flag('FRONT')],
        ['name', name('CAM_VAR')]
      ),
    ],
    () => ({ awaitResult: true, assign: 'CAM_VAR' })
  );
  define('control_particle_system', (block, c) => {
    const apiName = optionValue(
      {
        start: 'startParticleSystem',
        stop: 'stopParticleSystem',
        reset: 'resetParticleSystem',
      },
      block.getFieldValue('ACTION')
    );
    return apiName ? callApi(block, c, apiName, [variable('SYSTEM_NAME')]) : node.empty;
  });
  define('control_animation_group', (block, c) => {
    const apiName = optionValue(
      {
        play: 'playAnimationGroup',
        pause: 'pauseAnimationGroup',
        stop: 'stopAnimationGroup',
      },
      block.getFieldValue('ACTION')
    );
    return apiName ? callApi(block, c, apiName, [variable('GROUP_NAME')]) : node.empty;
  });
  api('animate_from', 'animateFrom', () => [variable('GROUP_NAME'), input('TIME', undefined)]);
  define('animate_keyframes', (block, c) => {
    const property = block.getFieldValue('PROPERTY') || 'color';
    const frames = keyframeNodes(block, c, block.getFieldValue('PROPERTY'), {
      colourKeyframes: false,
    });
    const nodes = frames.flatMap(({ value: v, duration }) => [v, duration]);
    const meshVar = c.variable(block.getFieldValue('MESH'));
    const settings = {
      property,
      easing: block.getFieldValue('EASING') || 'Linear',
      reverse: block.getFieldValue('REVERSE') === 'TRUE',
      loop: block.getFieldValue('LOOP') === 'TRUE',
    };
    return statement(
      nodes,
      (vals, f) =>
        c.apiCall('animateKeyFrames', [
          meshVar.get(f),
          {
            keyframes: frames.map((_, i) => ({ value: vals[2 * i], duration: vals[2 * i + 1] })),
            ...settings,
          },
        ]),
      { awaitResult: awaits(block) }
    );
  });

  // Shapes and models
  const shape = (type, apiName, entries) =>
    define(type, (block, c) =>
      createMesh(apiName, [...entries(block), opt.tuple('position')])(block, c)
    );
  shape('create_capsule', 'createCapsule', () => [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('diameter', 'DIAMETER', 1.5),
    opt.input('height', 'HEIGHT', 2),
  ]);
  shape('create_plane', 'createPlane', () => [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('width', 'WIDTH', 1),
    opt.input('height', 'HEIGHT', 1),
  ]);
  shape('create_wedge', 'createWedge', (block) => [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('width', 'WIDTH', 2),
    opt.input('height', 'HEIGHT', 1),
    opt.input('depth', 'DEPTH', 1),
    opt.input('peak', 'PEAK', 0),
    opt.constant('axis', block.getFieldValue('AXIS') === 'Z' ? 'Z' : 'X'),
  ]);
  shape('create_ring', 'createRing', (block) => [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('diameter', 'DIAMETER', 2),
    wallEntry(block, 0.25, 1.5),
    opt.input('height', 'HEIGHT', 0.5),
    opt.input('tessellation', 'SIDES', 24),
  ]);
  shape('create_donut', 'createDonut', (block) => [
    opt.input('color', 'COLOR', '#9932CC'),
    opt.input('diameter', 'DIAMETER', 1),
    wallEntry(block, 0.5, 0.5),
    opt.input('tessellation', 'SIDES', 24),
  ]);
  define('create_freeform', (block, c) => {
    const entries = [
      opt.input('color', 'COLOR', '#ef7a7a'),
      opt.input('vertices', 'VERTICES', null),
    ];
    const faces = block.getFaces?.() ?? CUBE_FACES;
    if (JSON.stringify(faces) !== JSON.stringify(CUBE_FACES))
      entries.push(opt.constant('faces', faces));
    const rounding = block.getFieldValue('ROUNDING') ?? 'none';
    if (rounding === 'edges') {
      entries.push(opt.constant('rounding', 'edges'), opt.input('radius', 'RADIUS', 0.1));
    } else if (rounding === 'smooth') {
      entries.push(opt.constant('rounding', 'smooth'));
    }
    entries.push(opt.tuple('position'));
    return createMesh('createFreeform', entries)(block, c);
  });
  define('create_line', (block, c) =>
    createMesh('createLine', [
      opt.input('color', 'COLOR', '#ef7a7a'),
      opt.input('width', 'WIDTH', 0.1),
      opt.input('points', 'POINTS', null),
      ...lineBlockOptions(block).map(([key, value]) => opt.constant(key, value)),
      opt.tuple('position'),
    ])(block, c)
  );
  api(
    'add_line_point',
    'addLinePoint',
    () => [variable('LINE_VAR'), input('POINT', null)],
    awaited
  );
  define('create_marker', (block, c) =>
    createMesh('createMarker', [
      opt.constant('type', block.getFieldValue('TYPE') || 'cross'),
      opt.tuple('position'),
      opt.constant('edit', block.getFieldValue('EDIT') === 'TRUE'),
    ])(block, c)
  );
  const targetCamera = (type) => (block, c) => {
    const targetId = block.getFieldValue('TARGET');
    const targetVar = targetId === '__origin__' ? null : c.variable(targetId);
    const entries = [
      opt.constant('type', type),
      targetVar
        ? opt.node('target', node.sync(targetVar.get))
        : opt.constant('target', '__origin__'),
      opt.input('distance', 'DISTANCE', 7),
      opt.input('up', 'UP', 30),
      opt.input('around', 'AROUND', 0),
      ...(type === 'follow' ? [opt.constant('mode', block.getFieldValue('MODE') ?? 'keep')] : []),
      opt.constant('visible', block.getFieldValue('VISIBLE') === 'TRUE'),
    ];
    return createMesh('createCamera', entries)(block, c);
  };
  define('create_orbit_camera', targetCamera('orbit'));
  define('create_follow_camera', targetCamera('follow'));
  define(
    'load_multi_object',
    createModelLike('createObject', () => [
      opt.input('color', 'COLORS', '#000000'),
      opt.input('scale', 'SCALE', 1),
      opt.xyz('position'),
    ])
  );
  define('create_3d_text', (block, c) => {
    const fontKey = block.getFieldValue('FONT') || '__fonts_FreeSans_Bold_json';
    const font =
      fontKey === '__fonts_FreeSans_Bold_json'
        ? './fonts/FreeSans_Bold.json'
        : './fonts/FreeSans_Bold.json';
    const id = block.getFieldValue('ID_VAR');
    return createModelLike(
      'create3DText',
      () => [
        opt.input('text', 'TEXT', 'Hello World'),
        opt.constant('font', font),
        opt.input('color', 'COLOR', '#FFFFFF'),
        opt.input('size', 'SIZE', 50),
        opt.input('depth', 'DEPTH', 1.0),
        opt.input('spacing', 'SPACING', 0),
        opt.xyz('position'),
        ...(block.getFieldValue('HORIZONTAL') === 'TRUE' ? [opt.constant('horizontal', true)] : []),
        TRANSFORM_HERE,
        opt.constant('modelId', `${c.variableName(id)}__${block.id}`),
      ],
      { transformBefore: TRANSFORM_HERE, noModelName: true }
    )(block, c);
  });
  define('create_group', (block, c) => {
    const id = block.getFieldValue('ID_VAR');
    const target = c.variable(id);
    const meshId = `${c.variableName(id)}__${block.id}`;
    registerMesh(block);
    const outer = groupParent(c);
    const active = block.getFieldValue('ACTIVE') === 'TRUE';
    const body = block.getInput('DO')
      ? c.withGroupParent(active ? id : null, () => c.chainOf(block, 'DO'))
      : node.empty;
    return sequence([
      node.sync((f) => {
        target.set(f, c.apiCall('createGroup', [meshId]));
      }),
      body,
      outer
        ? node.sync((f) => void c.apiCall('joinGroup', [outer.get(f), target.get(f)]))
        : node.empty,
    ]);
  });
  define('clone_mesh', (block, c) => {
    const cloneVar = block.getFieldValue('CLONE_VAR');
    const target = c.variable(cloneVar);
    const cloneId = `${c.variableName(block.getFieldValue('SOURCE_MESH'))}_${generateUniqueId()}`;
    registerMesh(block);
    const group = groupParent(c);
    const source = c.variable(block.getFieldValue('SOURCE_MESH'));
    const entries = [
      opt.node('sourceMeshName', node.sync(source.get)),
      opt.constant('cloneId', cloneId),
      opt.constant('cloneName', c.variableName(cloneVar)),
      opt.constant('blockKey', block.id),
      ...(block.getFieldValue('MODE') === 'LINKED' ? [opt.constant('mode', 'linked')] : []),
      ...initialTransform(block),
    ];
    if (hasStatements(block, 'DO')) {
      entries.push(
        opt.callback(
          'callback',
          c.callback([cloneVar], () => c.chainOf(block, 'DO'))
        )
      );
    }
    if (hasStatements(block, 'THEN')) {
      entries.push(
        opt.callback(
          'then',
          c.callback([cloneVar], () => c.chainOf(block, 'THEN'))
        )
      );
    }
    const options = compileOptions(block, c, entries);
    return statement(options.nodes, (vals, f) => {
      target.set(f, c.apiCall('cloneMesh', [options.build(vals, f)]));
      if (group) c.apiCall('joinGroup', [group.get(f), target.get(f)]);
    });
  });
  const copiesBlock = (block, c) => {
    registerMesh(block);
    const sourceId = block.getFieldValue('SOURCE_MESH');
    const source = c.variable(sourceId);
    const collectionId = block.getFieldValue('ID_VAR');
    const target = c.variable(collectionId);
    const fromTable = block.type === 'create_table_copies';
    const ids = ['ITEM_VAR', 'INDEX', ...(fromTable ? ['ROW_VAR'] : [])].map((name) =>
      block.getFieldValue(name)
    );
    const params = ids.map((id, i) => (!id || ids.indexOf(id) < i ? `#unused${i}` : id));
    const entries = [
      opt.node('sourceMeshName', node.sync(source.get)),
      opt.constant('copiesId', `${c.variableName(collectionId).slice(0, 40)}_${generateUniqueId()}`),
      ...(fromTable
        ? [
            opt.node('table', node.sync(c.variable(block.getFieldValue('TABLE')).get)),
            opt.constant('links', {
              width: block.getFieldValue('WIDTH'),
              height: block.getFieldValue('HEIGHT'),
              depth: block.getFieldValue('DEPTH'),
              size: block.getFieldValue('SIZE'),
              colour: block.getFieldValue('COLOR'),
              material: block.getFieldValue('MATERIAL'),
              alpha: block.getFieldValue('ALPHA'),
              label: block.getFieldValue('LABEL'),
              note: block.getFieldValue('NOTE'),
            }),
            ...(block.getFieldValue('SCALE_MODE') === 'UNIT' ? [opt.input('scale', 'SCALE', 1)] : []),
          ]
        : [opt.input('count', 'COUNT', 1)]),
      opt.constant('layout', block.getFieldValue('LAYOUT')),
      opt.input('spacing', 'SPACING', 1.2),
      opt.input('perRow', 'PER_ROW', 3),
      opt.constant('blockKey', block.id),
      ...initialTransform(block),
    ];
    for (const [key, input] of [
      ['callback', 'DO'],
      ['then', 'THEN'],
    ]) {
      if (hasStatements(block, input)) {
        entries.push(opt.callback(key, c.callback(params, () => c.chainOf(block, input))));
      }
    }
    const options = compileOptions(block, c, entries);
    return statement(options.nodes, (vals, f) => {
      target.set(f, c.apiCall('createCopies', [options.build(vals, f)]));
    });
  };
  define('create_copies', copiesBlock);
  define('create_table_copies', copiesBlock);
  define('mirror_mesh', (block, c) => {
    const mirrorVar = block.getFieldValue('ID_VAR');
    const target = c.variable(mirrorVar);
    const mirrorName = c.variableName(mirrorVar);
    const axis = String(block.getFieldValue('AXIS') || 'x_coordinate').toLowerCase();
    registerMesh(block);
    const group = groupParent(c);
    const source = c.variable(block.getFieldValue('SOURCE_MESH'));
    const about = c.variable(block.getFieldValue('ABOUT'));
    const entries = [
      opt.constant('mirrorId', mirrorName),
      opt.constant('mirrorName', mirrorName),
      opt.constant('axis', axis.includes('y') ? 'y' : axis.includes('z') ? 'z' : 'x'),
      { key: 'aboutMeshName', make: (f) => about.get(f) },
      opt.constant('blockKey', block.id),
    ];
    if (block.getInput('DO') && block.getInputTargetBlock('DO')) {
      entries.push(
        opt.callback(
          'callback',
          c.callback([mirrorVar], () => c.chainOf(block, 'DO'))
        )
      );
    }
    if (hasStatements(block, 'THEN')) {
      entries.push(
        opt.callback(
          'then',
          c.callback([mirrorVar], () => c.chainOf(block, 'THEN'))
        )
      );
    }
    const options = compileOptions(block, c, entries);
    return statement(options.nodes, (vals, f) => {
      target.set(f, c.apiCall('mirror', [source.get(f), options.build(vals, f)]));
      if (group) c.apiCall('joinGroup', [group.get(f), target.get(f)]);
    });
  });
  const meshOperation = (type, apiName, withBase) =>
    define(type, (block, c) => {
      const resultId = block.getFieldValue('RESULT_VAR');
      const target = c.variable(resultId);
      const meshId = `${c.variableName(resultId)}__${block.id}`;
      meshMap[meshId] = block;
      meshBlockIdMap[meshId] = block.id;
      const group = groupParent(c);
      const specs = [
        constant(meshId),
        ...(withBase ? [variable('BASE_MESH')] : []),
        input('MESH_LIST', []),
      ];
      const inner = callApi(block, c, apiName, specs, { awaitResult: true, assign: 'RESULT_VAR' });
      if (!group) return inner;
      return sequence([
        inner,
        node.sync((f) => void c.apiCall('joinGroup', [group.get(f), target.get(f)])),
      ]);
    });
  meshOperation('merge_meshes', 'mergeMeshes', false);
  meshOperation('subtract_meshes', 'subtractMeshes', true);
  meshOperation('embed_meshes', 'embedMeshes', true);
  meshOperation('intersection_meshes', 'intersectMeshes', false);
  meshOperation('hull_meshes', 'createHull', false);

  define('ground_level', (block, c) => {
    if (!block.getParent()?.type.startsWith('math_')) return node.constant(-999999);
    let owner = block.getParent();
    while (owner && !(owner.getInput('X') && owner.getInput('Z'))) owner = owner.getParent();
    const usesGroundLevel = (t) =>
      !!t?.getDescendants(false).some((b) => b.type === 'ground_level');
    const axis = (inputName) =>
      owner && !usesGroundLevel(owner.getInputTargetBlock(inputName))
        ? c.value(owner, inputName, 0)
        : node.constant(0);
    let inCondition = false;
    for (let b = block.getParent(); b; b = b.getParent()) inCondition ||= b.type === 'wait_until';
    const height = c.apiValue('groundLevelAt', [axis('X'), axis('Z')]);
    if (inCondition) return height;
    return node.async(async (f) => {
      await c.apiCall('groundReady', []);
      return height.async ? await height.run(f) : height.run(f);
    });
  });

  // Sound
  const playSound = (type, nameField) =>
    define(type, (block, c) => {
      const id = block.getFieldValue('ID_VAR');
      const target = c.variable(id);
      const soundId = `${c.variableName(id)}__${block.id}`;
      const play = callApi(
        block,
        c,
        'playSound',
        [
          constant(block.getFieldValue('MESH_NAME') ?? '__everywhere__'),
          object(
            ['id', constant(soundId)],
            ['soundName', field(nameField)],
            ['loop', constant(block.getFieldValue('MODE') === 'LOOP')],
            ['volume', input('VOLUME', 1)],
            ['playbackRate', input('SPEED', 1)]
          ),
        ],
        { awaitResult: block.getFieldValue('ASYNC') === 'AWAIT' }
      );
      return sequence([node.sync((f) => void target.set(f, soundId)), play]);
    });
  playSound('play_sound', 'SOUND_NAME');
  playSound('play_theme', 'THEME_NAME');
  api(
    'play_notes',
    'playNotes',
    () => [
      variable('MESH'),
      object(
        ['notes', input('NOTES', [])],
        ['durations', input('DURATIONS', [])],
        ['instrument', input('INSTRUMENT', undefined)]
      ),
    ],
    awaitedBy('ASYNC')
  );
  define('play_tune_notes', (block, c) => {
    const instrument = c.hasValue(block, 'INSTRUMENT')
      ? c.value(block, 'INSTRUMENT', undefined)
      : c.apiValue('createInstrument', [], () => ['sine']);
    return callApi(
      block,
      c,
      'playMusic',
      [
        constant(block.getFieldValue('MESH_NAME') ?? '__everywhere__'),
        object(['notes', input('NOTES', [])], ['instrument', arg.node(() => instrument)]),
      ],
      { awaitResult: true }
    );
  });
  define('play_tune', (block, c) => (block.getInput('DO') ? c.chainOf(block, 'DO') : node.empty));
  api('stop_all_sounds', 'stopAllSounds', () => []);
  api('set_music_speed', 'setMusicSpeed', (block) => [
    constant(block.getFieldValue('MESH_NAME') ?? '__everywhere__'),
    input('SPEED', 1.0),
  ]);
  define('speak', (block, c) => {
    const meshInput = block.getInput('MESH_INPUT');
    const meshField = meshInput ? meshInput.fieldRow.find((f) => f.name === 'MESH_NAME') : null;
    const meshValue = meshField ? meshField.getValue() : '__everywhere__';
    const asyncMode = block.getFieldValue('ASYNC') || 'START';
    return callApi(
      block,
      c,
      'speak',
      [
        constant(meshValue ?? '__everywhere__'),
        input('TEXT', ''),
        object(
          ['voice', constant(block.getFieldValue('VOICE') || 'default')],
          ['rate', input('RATE', 1)],
          ['pitch', input('PITCH', 1)],
          ['volume', input('VOLUME', 1)],
          ['language', constant(block.getFieldValue('LANGUAGE') || 'en-US')],
          ['mode', constant(asyncMode.toLowerCase())]
        ),
      ],
      { awaitResult: asyncMode === 'AWAIT' }
    );
  });
  api(
    'create_instrument',
    'createInstrument',
    () => [
      field('TYPE'),
      object(
        ['volume', input('VOLUME', 1)],
        ['effect', field('EFFECT')],
        ['effectRate', input('EFFECT_RATE', 5)],
        ['effectDepth', input('EFFECT_DEPTH', 0.5)],
        ['attack', input('ATTACK', 0.1)],
        ['decay', input('DECAY', 0.5)],
        ['sustain', input('SUSTAIN', 0.7)],
        ['release', input('RELEASE', 1)]
      ),
    ],
    () => ({ assign: 'INSTRUMENT' })
  );

  // Text and UI
  api('subtitle', 'showSubtitle', () => [input('TEXT', ''), input('DURATION', 0)]);
  api('enable_subtitles', 'enableSubtitles', () => [object(['enabled', flag('ENABLED')])]);
  define('ui_input', (block, c) => {
    const target = c.variable(block.getFieldValue('INPUT_VAR'));
    const options = compileOptions(block, c, [
      opt.input('text', 'TEXT', ''),
      opt.input('x', 'X', 0),
      opt.input('y', 'Y', 0),
      opt.constant('size', block.getFieldValue('SIZE') || 'medium'),
      opt.input('fontSize', 'TEXT_SIZE', 24),
      opt.input('textColor', 'TEXT_COLOR', '#000000'),
      opt.input('backgroundColor', 'BACKGROUND_COLOR', '#ffffff'),
      { key: 'id', make: (f) => target.get(f) },
      opt.constant('hAlign', block.getFieldValue('H_ALIGN') || 'LEFT'),
      opt.constant('vAlign', block.getFieldValue('V_ALIGN') || 'TOP'),
      opt.constant('blockKey', block.id),
    ]);
    return statement(
      options.nodes,
      async (vals, f) => target.set(f, await c.apiCall('UIInput', [options.build(vals, f)])),
      { awaitResult: true }
    );
  });
  define('ui_slider', (block, c) => {
    const sliderVar = block.getFieldValue('SLIDER_VAR');
    const target = c.variable(sliderVar);
    const start = c.value(block, 'VALUE', 50);
    const options = compileOptions(block, c, [
      opt.constant('id', `${c.variableName(sliderVar)}_slider`),
      opt.input('min', 'MIN', 0),
      opt.input('max', 'MAX', 100),
      opt.input('value', 'VALUE', 50),
      opt.input('x', 'X', 100),
      opt.input('y', 'Y', 50),
      opt.constant('size', block.getFieldValue('SIZE') || 'MEDIUM'),
      ...alignment(block).map(([key, spec]) => opt.constant(key, spec.constant)),
      opt.input('textColor', 'COLOR', '#000000'),
      opt.input('backgroundColor', 'BACKGROUND', '#ffffff'),
      opt.constant('blockKey', block.id),
      {
        key: 'onChange',
        make: (f) => (changed) => {
          target.set(f, Math.round(changed * 100) / 100);
        },
      },
      { key: 'getValue', make: (f) => () => target.get(f) },
    ]);
    return sequence([
      statement([start], ([first], f) => target.set(f, first)),
      statement(options.nodes, (vals, f) => c.apiCall('UISlider', [options.build(vals, f)])),
    ]);
  });

  define('show_variable', (block, c) => {
    const id = block.getFieldValue('VAR');
    const name = c.variableName(id);
    if (block.getFieldValue('MODE') === 'HIDE') {
      return statement([], () => c.apiCall('hideVariable', [name]));
    }
    const target = c.variable(id);
    const options = compileOptions(block, c, [
      opt.constant('name', name),
      opt.input('label', 'LABEL', ''),
      opt.constant('style', block.getFieldValue('STYLE') || 'NORMAL'),
      opt.input('color', 'COLOR', ''),
      opt.input('x', 'X', 10),
      opt.input('y', 'Y', 10),
      ...alignment(block).map(([key, spec]) => opt.constant(key, spec.constant)),
      opt.constant('blockKey', block.id),
      { key: 'getValue', make: (f) => () => target.get(f) },
    ]);
    return statement(options.nodes, (vals, f) =>
      c.apiCall('showVariable', [options.build(vals, f)])
    );
  });

  // micro:bit
  define('microbit_input', (block, c) => {
    const event = block.getFieldValue('EVENT');
    const device = microbitDeviceName(block);
    const make = c.callback([], () => c.chainOf(block, 'DO'));
    return node.sync((f) => {
      if (device) c.apiCall('onMicrobitEvent', [device, event, make(f)]);
      else c.apiCall('whenKeyEvent', [event, make(f)]);
    });
  });
  api('add_microbit', 'addMicrobit', (block) => [
    constant(
      block.workspace.getVariableMap().getVariableById(block.getFieldValue('MICROBIT_VAR'))?.name ??
        ''
    ),
    input('CHANNEL', 1),
  ]);
  api('microbit_show_image', 'microbitShowImage', (block) => [
    constant(microbitDeviceName(block) ?? ''),
    constant(block.getFieldValue('IMAGE') ?? ''),
  ]);
  api('microbit_scroll_text', 'microbitScrollText', (block) => [
    constant(microbitDeviceName(block) ?? ''),
    input('TEXT', ''),
  ]);

  // Tables
  const table = variable('TABLE');
  define('create_board', (block, c) => {
    const board = [
      opt.node('table', node.sync(c.variable(block.getFieldValue('TABLE')).get)),
      opt.input('color', 'COLOR', '#1f2937'),
      opt.input('width', 'WIDTH', 4),
      opt.input('height', 'HEIGHT', 3),
      opt.input('rows', 'ROWS', 10),
      opt.input('size', 'SIZE', 0),
    ];
    if (!isScreenBoard(block)) {
      return createMesh('createBoard', [...board, opt.tuple('position')])(block, c);
    }
    const id = block.getFieldValue('ID_VAR');
    const target = c.variable(id);
    const boardId = `${c.variableName(id)}__${block.id}`;
    const options = compileOptions(block, c, [
      ...board,
      opt.constant('placement', 'screen'),
      opt.input('x', 'SCREEN_X', SCREEN_BOARD_DEFAULTS.x),
      opt.input('y', 'SCREEN_Y', SCREEN_BOARD_DEFAULTS.y),
      opt.constant('hAlign', block.getFieldValue('H_ALIGN') || SCREEN_BOARD_DEFAULTS.hAlign),
      opt.constant('vAlign', block.getFieldValue('V_ALIGN') || SCREEN_BOARD_DEFAULTS.vAlign),
      opt.constant('blockKey', block.id),
    ]);
    return statement(options.nodes, (vals, f) =>
      target.set(f, c.apiCall('createBoard', [boardId, options.build(vals, f)]))
    );
  });
  define('create_pie_chart', (block, c) =>
    createMesh('createPieChart', [
      opt.node('table', node.sync(c.variable(block.getFieldValue('TABLE')).get)),
      opt.constant('labels', block.getFieldValue('LABELS') ?? ''),
      opt.constant('sizes', block.getFieldValue('SIZES') ?? PIE_COUNT_ROWS),
      opt.constant('colours', block.getFieldValue('COLOURS') ?? PIE_DEFAULT_COLOURS),
      opt.input('radius', 'RADIUS', PIE_RADIUS),
      opt.input('thickness', 'THICKNESS', PIE_THICKNESS),
      opt.tuple('position'),
    ])(block, c)
  );
  define('create_pictogram', (block, c) =>
    createMesh('createPictogram', [
      opt.node('table', node.sync(c.variable(block.getFieldValue('TABLE')).get)),
      opt.constant('labels', block.getFieldValue('LABELS') ?? ''),
      opt.constant('sizes', block.getFieldValue('SIZES') ?? PIE_COUNT_ROWS),
      opt.input('each', 'EACH', PICTOGRAM_EACH),
      opt.constant('shape', block.getFieldValue('SHAPE') ?? 'cube'),
      opt.constant('layout', block.getFieldValue('LAYOUT') ?? 'ROW'),
      opt.constant('numbers', block.getFieldValue('NUMBERS') !== 'FALSE'),
      opt.constant('emoji', block.getFieldValue('EMOJI') ?? PICTOGRAM_NONE),
      opt.constant('colours', block.getFieldValue('COLOURS') ?? PIE_DEFAULT_COLOURS),
      opt.constant('material', block.getFieldValue('MATERIAL') ?? PICTOGRAM_NONE),
      opt.input('size', 'SIZE', PICTOGRAM_SIZE),
      opt.tuple('position'),
    ])(block, c)
  );
  define('table_add_row', (block, c) =>
    block.getFieldValue('POSITION') === 'ROW'
      ? callApi(block, c, 'insertTableRow', [table, input('ROW', 1), input('VALUES', [])])
      : callApi(block, c, 'addTableRow', [table, input('VALUES', [])])
  );
  api('table_add_column', 'addTableColumn', (block, c) => {
    const type = addedColumnType(block);
    const values = c.hasValue(block, 'VALUES') || type ? [input('VALUES', undefined)] : [];
    return [table, input('NAME', ''), ...values, ...(type ? [constant(type)] : [])];
  });
  define('table_get_value', (block, c) =>
    apiValue(block, c, block.getFieldValue('AS') === 'TEXT' ? 'getTableText' : 'getTableValue', [
      table,
      input('ROW', 1),
      input('COLUMN', ''),
    ])
  );
  api('table_set_value', 'setTableValue', () => [
    table,
    input('ROW', 1),
    input('COLUMN', ''),
    input('VALUE', ''),
  ]);
  define('table_get_row', (block, c) => {
    const pick = optionValue(
      { FIRST: 'first', LAST: 'last', RANDOM: 'random' },
      block.getFieldValue('MODE')
    );
    return pick
      ? apiValue(block, c, 'pickTableRow', [table, constant(pick)])
      : apiValue(block, c, 'getTableRow', [table, input('ROW', 1)]);
  });
  value('table_find_row', 'findTableRow', (block) => [
    table,
    input('COLUMN', ''),
    input('VALUE', ''),
    constant(block.getFieldValue('WHERE') === 'LAST' ? 'last' : 'first'),
  ]);
  define('table_sort', (block, c) => {
    const order = block.getFieldValue('ORDER');
    if (order === 'RANDOM') return callApi(block, c, 'shuffleTable', [table]);
    return callApi(block, c, 'sortTable', [
      table,
      input('COLUMN', ''),
      constant(order === 'DESCENDING' ? 'DESCENDING' : 'ASCENDING'),
    ]);
  });
  api('table_delete_column', 'deleteTableColumn', () => [table, input('COLUMN', '')]);
  define('table_delete_row', (block, c) =>
    block.getFieldValue('MODE') === 'ALL'
      ? callApi(block, c, 'deleteAllTableRows', [table])
      : callApi(block, c, 'deleteTableRow', [table, input('ROW', 1)])
  );
  api('table_set_row', 'setTableRow', () => [table, input('ROW', 1), input('VALUES', [])]);
  api('table_set_column', 'setTableColumn', () => [
    table,
    input('COLUMN', ''),
    input('VALUES', []),
  ]);
  value('table_column_names', 'getTableColumnNames', () => [table]);
  value('table_row_count', 'getTableRowCount', () => [table]);
  define('table_row_values', (block, c) =>
    apiValue(block, c, block.getFieldValue('AS') === 'TEXT' ? 'getRowTexts' : 'getRowValues', [
      input('ROW', ''),
    ])
  );
  define('table_get', (block, c) => node.sync(c.variable(block.getFieldValue('TABLE')).get));

  // Prefabs
  define('procedures_callprefab', (block, c) => {
    const id = block.getFieldValue('ID_VAR');
    const target = c.variable(id);
    registerMesh(block);
    const group = groupParent(c);
    const procedureName = block.getFieldValue('NAME');
    const record = c.procedure(procedureName);
    const args = (block.arguments_ || []).map((_, i) => c.value(block, 'ARG' + i, null));
    const position = ['X', 'Y', 'Z', 'ROTATE_Y'].map((inputName) => c.value(block, inputName, 0));
    const material = block.hasMaterial_?.() ?? true;
    const build = async (prefabGroup, values) => {
      if (!record?.call) throw new ReferenceError(`${procedureName} is not defined`);
      const args = fromHost([...values, prefabGroup], 'addPrefab', (error) =>
        c.rt.reportHost(error)
      );
      await record.call(c.rt.programFrame, args);
    };
    return statement(
      [...position, ...args],
      async (vals, f) => {
        const [x, y, z, rotationY, ...argValues] = vals;
        const options = { x, y, z, rotationY, args: argValues };
        if (!material) options.material = false;
        options.build = build;
        target.set(
          f,
          await c.apiCall('addPrefab', [`${c.variableName(id)}__${block.id}`, options])
        );
        if (group) c.apiCall('joinGroup', [group.get(f), target.get(f)]);
      },
      { awaitResult: true }
    );
  });

  define('wait', (block, c) =>
    statement([c.value(block, 'DURATION', 1)], ([ms]) => c.apiCall('wait', [ms / 1000]), {
      awaitResult: true,
    })
  );
}
