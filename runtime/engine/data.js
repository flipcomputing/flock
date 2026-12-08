const MAX_DEPTH = 16;
const PREFAB_SLOT = '__prefabSlot';
const halts = new WeakSet();
const engineFunctions = new WeakSet();

export function halt() {
  const error = new Error('aborted');
  Object.defineProperty(error, 'name', { value: 'AbortError' });
  halts.add(error);
  return error;
}

export function isHalt(error) {
  return halts.has(error);
}

export function markEngineFunction(fn) {
  engineFunctions.add(fn);
  return fn;
}

function isObjectLike(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function dropped(source) {
  console.warn('Flock engine: dropped a host object from ' + source);
  return undefined;
}

// Reads through property descriptors so getters never run, and defines each
// copied field so a `__proto__` key stays an ordinary field.
function copyPlain(value, convert, onAccessor) {
  const read = (key) => {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc) return undefined;
    return 'value' in desc ? convert(desc.value) : onAccessor();
  };
  if (Array.isArray(value)) {
    const length = Object.getOwnPropertyDescriptor(value, 'length').value;
    const copy = [];
    for (let i = 0; i < length; i++) copy.push(read(String(i)));
    return copy;
  }
  const copy = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {
      value: read(key),
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  const slot = Object.getOwnPropertyDescriptor(value, PREFAB_SLOT);
  if (slot && !slot.enumerable && Number.isInteger(slot.value)) {
    Object.defineProperty(copy, PREFAB_SLOT, { value: slot.value });
  }
  return copy;
}

function isPlain(value) {
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

export function fromHost(value, source, report, depth = 0) {
  if (!isObjectLike(value)) return value;
  if (typeof value === 'function') return engineFunctions.has(value) ? value : dropped(source);
  if (depth >= MAX_DEPTH) return dropped(source);
  if (isPlain(value)) {
    const copy = copyPlain(
      value,
      (item) => fromHost(item, source, report, depth + 1),
      () => dropped(source)
    );
    return !Array.isArray(value) && Object.isFrozen(value) ? Object.freeze(copy) : copy;
  }
  if (!(value instanceof Promise)) return dropped(source);
  return Promise.prototype.then.call(
    value,
    (result) => fromHost(result, source, report),
    (error) => {
      report(error);
      throw halt();
    }
  );
}

export function toHost(value, name, depth = 0) {
  if (!isObjectLike(value) || typeof value === 'function') return value;
  if (depth >= MAX_DEPTH)
    throw new TypeError(`Flock engine: ${name} cannot take values nested this deeply`);
  if (value instanceof Promise) return value;
  if (!isPlain(value)) throw new TypeError(`Flock engine: ${name} cannot take this kind of object`);
  return copyPlain(
    value,
    (item) => toHost(item, name, depth + 1),
    () => {
      throw new TypeError(`Flock engine: ${name} cannot take getters or setters`);
    }
  );
}

export function optionValue(table, key) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}

const LIST_POSITION = /^(?:0|[1-9]\d*)$/;

export function listIndex(key) {
  if (
    typeof key === 'string'
      ? LIST_POSITION.test(key)
      : !isObjectLike(key) && typeof key !== 'symbol'
  ) {
    return key;
  }
  throw new TypeError('Flock sandbox: a list position must be a number');
}
