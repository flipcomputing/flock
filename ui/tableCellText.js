import { numberText, typedCell } from '../api/tables.js';
import { formatDateTime, formatTime } from '../blocks/fieldTimes.js';
import { contrastRatio } from '../blocks/colourcontrast.js';
import { formatMoney } from '../blocks/tableData.js';
import { translate } from '../main/translation.js';

let colourProbe;

export function colourRgb(css) {
  colourProbe ??= document.createElement('canvas').getContext('2d');
  colourProbe.fillStyle = '#000000';
  colourProbe.fillStyle = css;
  const resolved = colourProbe.fillStyle;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(resolved);
  if (hex) return hex.slice(1).map((part) => parseInt(part, 16));
  const rgba = /^rgba\((\d+), (\d+), (\d+), [\d.]+\)$/.exec(resolved);
  return rgba ? rgba.slice(1).map(Number) : null;
}

export function textColourOn(css) {
  const rgb = colourRgb(css);
  if (!rgb) return null;
  return contrastRatio(rgb, [0, 0, 0]) >= contrastRatio(rgb, [255, 255, 255])
    ? '#000000'
    : '#ffffff';
}

export function cellText(spec, value) {
  if (!typedCell(spec, value).ok || (value === '' && spec?.type !== 'checkbox')) {
    return String(value);
  }
  if (!spec?.type && typeof value === 'number') return numberText(null, value);
  if (spec?.type === 'checkbox') {
    return translate(value === true ? 'table_checkbox_ticked' : 'table_checkbox_unticked');
  }
  try {
    if (spec?.type === 'number') return numberText(spec, typedCell(spec, value).value);
    if (spec?.type === 'money') return formatMoney(value, spec.currency);
    if (spec?.type === 'time') return formatTime(value);
    if (spec?.type === 'datetime') return formatDateTime(value);
  } catch {
    return String(value);
  }
  return String(value);
}
