import { NAME_MAX_LENGTH } from '../config.js';

export function limitName(name, max = NAME_MAX_LENGTH) {
  if (typeof name !== 'string' || name.length <= max) return name;
  return name.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
}

export function limitInputLength(input, max = NAME_MAX_LENGTH) {
  input.maxLength = max;
  return input;
}

export function limitFieldLength(field) {
  if (!field) return;
  const widgetCreate = field.widgetCreate_;
  field.widgetCreate_ = function (...args) {
    return limitInputLength(widgetCreate.apply(this, args));
  };
}

export function promptForName(message, defaultValue, callback) {
  callback(limitName(window.prompt(message, defaultValue)));
}
