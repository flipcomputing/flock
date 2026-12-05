const ASSET_FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export function isAssetName(name) {
  return typeof name === 'string' && name.length <= 100 && ASSET_FILE_NAME.test(name);
}

export function assetName(name) {
  if (!isAssetName(name)) {
    const shown = typeof name === 'string' ? JSON.stringify(name.slice(0, 100)) : typeof name;
    throw new TypeError(`Flock: ${shown} is not an asset file name`);
  }
  return name;
}

export function assetUrl(folder, name) {
  return folder + assetName(name);
}
