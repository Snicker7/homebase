// Where the money goes. Month: what is left once expected income meets the
// spend so far, then each spending category against its trailing average with
// a pace bar. History: twelve months of bars per category with
// the average as a line. Months: income, expenses and net for each of the last
// twelve months. All read views under RLS; nothing here writes.
import { sb } from './api.js';
import { $, esc, money, denverToday } from './util.js';
import { barChart } from './chart.js';
import { summaryHtml, walletsHtml, monthsHtml } from './summary.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym) => { const m = /^(\d{4})-(\d{2})/.exec(ym || ''); return m ? MONTHS[+m[2] - 1] : ''; };

export async function renderBudget(view) {
  $('budgetTabMonth').className = view === 'month' ? 'seg-on' : 'ghost';
  $('budgetTabHistory').className = view === 'history' ? 'seg-on' : 'ghost';
  $('budgetTabMonths').className = view === 'months' ? 'seg-on' : 'ghost';
  const list = $('budgetList');
  const empty = $('budgetEmpty');
  const meta = $('budgetMeta');
  const summary = $('budgetSummary');
  const wallets = $('budgetWallets');
  list.innerHTML = '<p class="muted">Loading…</p>';
  empty.hidden = true; meta.hidden = true; summary.hidden = true; wallets.hidden = true;
  try {
    if (view === 'history') await renderHistory(list, empty, meta);
    else if (view === 'months') await renderMonths(list, empty, meta);
    else await renderMonth(list, empty, meta, summary, wallets);
  } catch (err) {
    list.innerHTML = '';
    empty.hidden = false;
    empty.textContent = err.message;
  }
}

async function renderMonth(list, empty, meta, summary, wallets) {
  const [pace, month, wallet, upcoming] = await Promise.all([
    sb.from('category_pace').select('*'),
    sb.from('month_summary').select('*').single(),
    sb.from('wallet_month').select('*').order('name'),
    sb.from('recurring_upcoming').select('*').order('expected_day'),
  ]);
  if (pace.error) throw new Error(pace.error.message);
  if (month.error) throw new Error(month.error.message);
  const data = pace.data;
  const w = month.data;
  meta.hidden = false;
  meta.textContent = 'Day ' + w.day_of_month + ' of ' + w.days_in_month +
    (w.months_in_window ? ' · average over the last ' + w.months_in_window + ' month' + (w.months_in_window === 1 ? '' : 's') : ' · no history yet');
  summary.hidden = false;
  // Like the wallets below, the merchant list is an extra: without it the
  // total still shows.
  summary.innerHTML = summaryHtml(w, upcoming.error ? [] : upcoming.data);
  // The wallets block is an extra, not the screen. Pages can deploy before the
  // migration lands, and a missing view must not blank the whole month.
  const walletHtml = wallet.error ? '' : walletsHtml(wallet.data);
  wallets.innerHTML = walletHtml;
  wallets.hidden = !walletHtml;
  list.innerHTML = '';
  if (!data.length) { empty.hidden = false; empty.textContent = 'No spending categories yet.'; return; }
  // Over-pace first, then by how far over, then by spend.
  data.sort((a, b) =>
    ((b.over_pace ? 1 : 0) - (a.over_pace ? 1 : 0)) ||
    ((Number(b.spent) - Number(b.expected)) - (Number(a.spent) - Number(a.expected))) ||
    (Number(b.spent) - Number(a.spent)));
  data.forEach((c) => list.appendChild(paceRow(c)));
}

function paceRow(c) {
  const spent = Number(c.spent), avg = Number(c.average), exp = Number(c.expected);
  const el = document.createElement('div');
  el.className = 'pace' + (c.over_pace ? ' over' : '');
  // The bar is spend against the whole month's average; the tick is where
  // spend should be today.
  const full = Math.max(avg, spent, 0.01);
  const fill = Math.max(0, Math.min(100, spent / full * 100));
  const tick = Math.max(0, Math.min(100, exp / full * 100));
  const diff = spent - exp;
  const status = !avg && !spent ? 'nothing yet'
    : c.over_pace ? 'over by ' + money(diff)
    : 'under by ' + money(-diff);
  el.innerHTML =
    '<div class="pace-head"><span class="pace-name">' + esc((c.emoji ? c.emoji + ' ' : '') + c.name) + '</span>' +
    '<span class="pace-nums"><b>' + money(spent) + '</b> <span class="muted">of ' + money(avg) + '</span></span></div>' +
    '<div class="pace-bar"><div class="pace-fill" style="width:' + fill.toFixed(1) + '%"></div>' +
    '<div class="pace-tick" style="left:' + tick.toFixed(1) + '%"></div></div>' +
    '<div class="pace-status">' + esc(status) + '</div>';
  return el;
}

// Twelve months per spend category, oldest to newest, the trailing average
// drawn across. Months with no spend are zero bars, not gaps.
async function renderHistory(list, empty, meta) {
  const [pace, rows] = await Promise.all([
    sb.from('category_pace').select('category_id,name,emoji,average'),
    sb.from('monthly_actuals').select('category_id,month,total').eq('kind', 'spend').gte('month', twelveMonthsAgo()),
  ]);
  if (pace.error) throw new Error(pace.error.message);
  if (rows.error) throw new Error(rows.error.message);
  list.innerHTML = '';
  if (!pace.data.length) { empty.hidden = false; empty.textContent = 'No spending categories yet.'; return; }
  const months = lastTwelveMonths();
  meta.hidden = false;
  meta.textContent = monthLabel(months[0]) + ' to ' + monthLabel(months[11]) + ' · line is the trailing average';
  const byCat = {};
  rows.data.forEach((r) => { (byCat[r.category_id] ||= {})[String(r.month).slice(0, 7)] = Number(r.total); });
  pace.data
    .sort((a, b) => Number(b.average) - Number(a.average))
    .forEach((c) => {
      const values = months.map((m) => (byCat[c.category_id] || {})[m] || 0);
      const el = document.createElement('div');
      el.className = 'hist';
      el.innerHTML =
        '<div class="pace-head"><span class="pace-name">' + esc((c.emoji ? c.emoji + ' ' : '') + c.name) + '</span>' +
        '<span class="pace-nums muted">avg ' + money(c.average) + '</span></div>' +
        barChart({ values, labels: months.map((m) => monthLabel(m).slice(0, 1)), line: Number(c.average) || undefined, format: money });
      list.appendChild(el);
    });
}

// One row per month, newest first. A month with no money moved has no row in
// month_totals and none here.
async function renderMonths(list, empty, meta) {
  const months = lastTwelveMonths();
  const rows = await sb.from('month_totals').select('*').gte('month', months[0] + '-01').order('month', { ascending: false });
  if (rows.error) throw new Error(rows.error.message);
  list.innerHTML = monthsHtml(rows.data, months[11]);
  if (!rows.data.length) { empty.hidden = false; empty.textContent = 'No months yet.'; return; }
  meta.hidden = false;
  meta.textContent = 'Actual income and expenses · unfiled spending counts, transfers do not';
}

// "YYYY-MM" for the last twelve calendar months, oldest first. Anchored on
// Denver's date, not the browser's, so the keys line up with the month buckets
// the views cut in Denver time.
function lastTwelveMonths() {
  const [year, month] = denverToday().split('-').map(Number);
  const out = [];
  for (let back = 11; back >= 0; back--) {
    const n = month - 1 - back;
    const y = year + Math.floor(n / 12);
    const m = ((n % 12) + 12) % 12 + 1;
    out.push(y + '-' + ('0' + m).slice(-2));
  }
  return out;
}
const twelveMonthsAgo = () => lastTwelveMonths()[0] + '-01';
