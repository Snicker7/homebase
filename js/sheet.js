// Bottom sheets: what a tap on the calendar opens. One at a time, over the
// day that was tapped rather than at the far end of the page. Each owner
// registers how to close its own sheet, so dismissing one (the scrim, Escape,
// or another sheet opening) runs that owner's cleanup too.
import { $ } from './util.js';

const sheets = new Map();

export function registerSheet(el, close) { sheets.set(el, close); }

export function openSheet(el) {
  for (const [other, close] of sheets) if (other !== el && !other.hidden) close();
  el.hidden = false;
  el.scrollTop = 0;
  $('sheetScrim').hidden = false;
}

/** Call after hiding a sheet: the scrim goes when the last one has. */
export function sheetClosed() {
  if ([...sheets.keys()].every((el) => el.hidden)) $('sheetScrim').hidden = true;
}

const dismiss = () => { for (const [el, close] of sheets) if (!el.hidden) close(); };
$('sheetScrim').addEventListener('click', dismiss);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') dismiss(); });
