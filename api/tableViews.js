import { liveTable } from './tables.js';

export function followTable(view) {
  const missing = !liveTable(view.table);
  if (missing && !view.hiddenForTable) {
    view.hiddenForTable = true;
    view.shownBeforeTable = view.isShown();
    if (view.shownBeforeTable) view.setShown(false);
  } else if (!missing && view.hiddenForTable) {
    view.hiddenForTable = false;
    if (view.shownBeforeTable && !view.isShown()) view.setShown(true);
  }
}
