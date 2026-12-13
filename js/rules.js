// Rule changes and paused weeks in the browser: the Rules screen, and the
// Approve, Decline, Withdraw and End pause buttons wherever they appear (the
// Week tab shows the same buttons in its banners). What is allowed is decided
// by the api function; this file reads, draws and asks.
import { sb, api } from './api.js';
import { $, banner, denverToday } from './util.js';
import { addDays } from '../supabase/functions/_shared/recur.js';
import { weekStart } from '../supabase/functions/_shared/rocks.js';
import { loadNames, loadProposals } from './week.js';
import { rulesHtml, usualWeekHtml } from './weekhtml.js';

// As far ahead as the server lets a week be paused.
const WEEKS_AHEAD = 8;

export async function renderRules(body) {
  $('calTitle').textContent = 'Rules';
  $('calPrev').hidden = true; $('calNext').hidden = true;
  const [rocksRes, slotsRes, names, asks] = await Promise.all([
    sb.from('rocks').select('*').order('sort'), sb.from('rock_slots').select('*'), loadNames(), loadProposals()]);
  if (rocksRes.error) throw new Error(rocksRes.error.message);
  if (slotsRes.error) throw new Error(slotsRes.error.message);
  USUAL = { slots: slotsRes.data, rocks: rocksRes.data, names };
  const thisWeek = weekStart(denverToday());
  const taken = new Set(asks.pauses.map((p) => p.week));
  const weeks = [];
  for (let n = 0; n <= WEEKS_AHEAD; n++) {
    const w = addDays(thisWeek, 7 * n);
    if (!taken.has(w)) weeks.push(w);
  }
  body.innerHTML = rulesHtml(rocksRes.data, asks.changes, asks.pauses.filter((p) => p.week >= thisWeek), { me: asks.me, names, weeks }) +
    '<div id="usualWeek">' + usualWeekHtml(USUAL.slots, USUAL.rocks, names, null) + '</div>';
}

// What the usual-week section was drawn from, so Edit can redraw it with a
// slot in the form without another round trip.
let USUAL = null;
function drawUsual(editing) {
  const box = $('usualWeek');
  if (!box || !USUAL) return;
  box.innerHTML = usualWeekHtml(USUAL.slots, USUAL.rocks, USUAL.names, editing);
  if (editing) box.querySelector('.slot-form').scrollIntoView({ block: 'nearest' });
}

let afterChange = () => {};
/** calendar.js re-renders whichever view is showing after a decision. */
export const onRulesChange = (fn) => { afterChange = fn; };

function fail(message) {
  const el = $('calBody').querySelector('[data-rules-error]');
  if (el) { el.hidden = false; el.textContent = message; } else banner(message, true);
}

async function act(action, payload) {
  const res = await api(action, payload);
  if (!res.ok) { fail(res.error || 'That did not save.'); return; }
  await afterChange();
}

$('calBody').addEventListener('click', async (ev) => {
  const edit = ev.target.closest('[data-slot-edit]');
  if (edit && USUAL) { drawUsual(USUAL.slots.find((s) => String(s.id) === edit.dataset.slotEdit) || null); return; }
  if (ev.target.closest('[data-slot-cancel]')) { drawUsual(null); return; }
  const gone = ev.target.closest('[data-slot-delete]');
  if (gone) {
    // Two taps: the first arms it. Removing a line changes every week to come.
    if (!gone.dataset.armed) { gone.dataset.armed = '1'; gone.textContent = 'Remove from every week?'; return; }
    await act('slotDelete', { id: Number(gone.dataset.slotDelete) });
    return;
  }
  const el = ev.target.closest('[data-rule-decide],[data-pause-decide],[data-rule-withdraw],[data-pause-end]');
  if (!el) return;
  const d = el.dataset;
  el.disabled = true;
  try {
    if (d.ruleDecide) await act('ruleDecide', { id: d.ruleDecide, approve: d.approve === '1' });
    else if (d.pauseDecide) await act('pauseDecide', { id: d.pauseDecide, approve: d.approve === '1' });
    else if (d.ruleWithdraw) await act('ruleWithdraw', { id: d.ruleWithdraw });
    else await act('pauseEnd', { id: d.pauseEnd });
  } finally {
    el.disabled = false;
  }
});

$('calBody').addEventListener('submit', async (ev) => {
  const form = ev.target;
  if (form.matches('[data-rule-form]')) {
    ev.preventDefault();
    await act('rulePropose', { rockId: form.dataset.ruleForm, minimum: Number(form.elements.minimum.value), target: Number(form.elements.target.value) });
  } else if (form.matches('[data-slot-form]')) {
    ev.preventDefault();
    const f = form.elements;
    await act('slotSave', {
      id: form.dataset.slotForm || null, rockId: f.rockId.value, person: f.person.value || null,
      weekday: Number(f.weekday.value), time: f.time.value, minutes: Number(f.minutes.value), title: f.title.value,
    });
  } else if (form.matches('[data-pause-form]')) {
    ev.preventDefault();
    await act('pausePropose', { week: form.elements.week.value, reason: form.elements.reason.value });
  }
});
