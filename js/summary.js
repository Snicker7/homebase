// The "left this month" block at the top of the Budget screen, built from one
// month_summary row. Pure so it can be tested without a DOM.
import { esc, money } from './util.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// 1st, 2nd, 3rd, 11th, 22nd: the teens all take "th".
export function ordinal(n) {
  const d = Number(n), t = d % 100;
  const suffix = t >= 11 && t <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[d % 10] || 'th');
  return d + suffix;
}

// upcoming is the recurring_upcoming rows behind r.upcoming_recurring. Both
// new figures are skipped when the row lacks them: Pages can deploy before the
// migration lands, and an old row must not print "$0.00 received".
export function summaryHtml(r, upcoming) {
  const remaining = Number(r.remaining);
  const noHistory = !Number(r.months_in_window);
  const part = (label, value, note) =>
    '<div class="summary-part"><span>' + esc(label) +
    (note ? ' <span class="muted">' + esc(note) + '</span>' : '') +
    '</span><span>' + money(value) + '</span></div>';
  return (
    '<div class="summary' + (remaining < 0 ? ' over' : '') + '">' +
      '<div class="summary-lead"><span class="summary-label">Left this month</span>' +
      '<b class="summary-amt">' + money(remaining) + '</b></div>' +
      '<div class="summary-parts">' +
        part('Expected income', r.expected_income, noHistory ? 'no income history yet' : '') +
        (r.actual_income == null ? '' : part('Actual income so far', r.actual_income)) +
        part('Spent, filed', -Number(r.spent_filed)) +
        part('Spent, unfiled', -Number(r.spent_unfiled)) +
      '</div>' +
      recurringHtml(r, upcoming) +
    '</div>'
  );
}

// Recurring charges that have not hit yet, already taken out of "left this
// month". The total is the line; the merchants behind it open on a tap.
function recurringHtml(r, upcoming) {
  const total = Number(r.upcoming_recurring);
  if (!total) return '';
  const rows = (upcoming || []).map((u) =>
    '<div class="summary-part"><span>' + esc(u.merchant) + ' · around the ' + ordinal(u.expected_day) + '</span>' +
    '<span>' + money(-Number(u.amount)) + '</span></div>').join('');
  return (
    '<details class="summary-more">' +
      '<summary class="summary-part"><span>Recurring still to come</span><span>' + money(-total) + '</span></summary>' +
      rows +
    '</details>'
  );
}

// One row per month, newest first, from month_totals. thisMonth is "YYYY-MM";
// that row is still moving and says so.
export function monthsHtml(rows, thisMonth) {
  if (!rows || !rows.length) return '';
  const cell = (label, value, cls) =>
    '<span class="month-cell' + (cls ? ' ' + cls : '') + '"><span class="muted">' + label + '</span>' +
    '<span class="num">' + money(value) + '</span></span>';
  return rows.map((r) => {
    const ym = String(r.month).slice(0, 7);
    const net = Number(r.net);
    return (
      '<div class="month-row">' +
        '<div class="month-name">' + esc(MONTHS[+ym.slice(5) - 1] + ' ' + ym.slice(0, 4)) +
        (ym === thisMonth ? ' <span class="muted">so far</span>' : '') + '</div>' +
        '<div class="month-cells">' +
          cell('Income', r.income) +
          cell('Expenses', -Number(r.expenses)) +
          cell('Net', net, net < 0 ? 'over' : 'ahead') +
        '</div>' +
      '</div>'
    );
  }).join('');
}

// The personal wallets beneath it: what the habit and chore side paid each of
// you this month, and what left the wallet. One row per person, built from
// wallet_month. Pure, like summaryHtml.
export function walletsHtml(rows) {
  if (!rows || !rows.length) return '';
  const line = (w) =>
    '<div class="summary-part"><span>' + esc(w.name) + '</span>' +
    '<span>' + money(w.earned) + ' earned · ' + money(-Number(w.spent)) + ' spent</span></div>';
  return (
    '<div class="summary">' +
      '<div class="summary-lead"><span class="summary-label">Wallets this month</span></div>' +
      '<div class="summary-parts">' + rows.map(line).join('') + '</div>' +
    '</div>'
  );
}
