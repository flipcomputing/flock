export function lineBlockOptions(block) {
  const options = [];
  const field = (name, key, fallback) => {
    const value = block.getFieldValue(name) ?? fallback;
    if (value !== fallback) options.push([key, value]);
  };
  field('COLOR_SPREAD', 'colorSpread', 'smooth');
  field('STYLE', 'style', 'solid');
  field('ENDS', 'ends', 'none');
  if (block.getFieldValue('CURVED') === 'TRUE') options.push(['curved', true]);
  if (block.getFieldValue('CLOSED') === 'TRUE') options.push(['closed', true]);
  return options;
}
