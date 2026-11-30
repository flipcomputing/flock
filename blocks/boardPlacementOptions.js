export const SCREEN = 'SCREEN';
export const WORLD = 'WORLD';
export const SCREEN_BOARD_DEFAULTS = { x: 20, y: 20, hAlign: 'RIGHT', vAlign: 'TOP' };

export const isScreenBoard = (block) => block.getFieldValue('PLACEMENT') === SCREEN;
