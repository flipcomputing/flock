export const MONITOR_DEFAULTS = { color: '#d998b9', x: 10, y: 10 };

export const showVariableShadows = {
  LABEL: { shadow: { type: 'text', fields: { TEXT: '' } } },
  COLOR: { shadow: { type: 'colour', fields: { COLOR: MONITOR_DEFAULTS.color } } },
  X: { shadow: { type: 'math_number', fields: { NUM: MONITOR_DEFAULTS.x } } },
  Y: { shadow: { type: 'math_number', fields: { NUM: MONITOR_DEFAULTS.y } } },
};
