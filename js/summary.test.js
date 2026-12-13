import test from 'node:test';
import assert from 'node:assert';
import { summaryHtml, walletsHtml, monthsHtml, ordinal } from './summary.js';

const row = { expected_income: '1250.00', spent_filed: '65.00', spent_unfiled: '40.00', remaining: '1145.00', months_in_window: 2 };

test('summaryHtml leads with what is left and lists the three parts', () => {
  const html = summaryHtml(row);
  assert.match(html, /Left this month/);
  assert.match(html, /\$1145\.00/);
  assert.match(html, /Expected income.*\$1250\.00/s);
  assert.match(html, /Spent, filed.*\$65\.00/s);
  assert.match(html, /Spent, unfiled.*\$40\.00/s);
  assert.doesNotMatch(html, /class="summary over"/);
});

test('summaryHtml flags a negative remainder', () => {
  const html = summaryHtml({ ...row, remaining: '-105.00' });
  assert.match(html, /class="summary over"/);
  assert.match(html, /−\$105\.00/);
});

test('summaryHtml says when there is no income history to expect from', () => {
  const html = summaryHtml({ ...row, expected_income: '0.00', remaining: '-105.00', months_in_window: 0 });
  assert.match(html, /no income history yet/);
});

const wallets = [
  { email: 'ann@x.com', name: 'Ann', earned: '48.25', spent: '31.00' },
  { email: 'bo@x.com', name: 'Bo', earned: '12.00', spent: '4.50' },
];

test('walletsHtml lists each person with what they earned and spent', () => {
  const html = walletsHtml(wallets);
  assert.match(html, /Wallets this month/);
  assert.match(html, /Ann.*\$48\.25.*−\$31\.00/s);
  assert.match(html, /Bo.*\$12\.00.*−\$4\.50/s);
});

test('walletsHtml escapes a name rather than trusting it', () => {
  const html = walletsHtml([{ email: 'x@x.com', name: '<script>', earned: '0', spent: '0' }]);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test('walletsHtml renders nothing when there are no wallets to show', () => {
  assert.strictEqual(walletsHtml([]), '');
  assert.strictEqual(walletsHtml(undefined), '');
});

/* ── actual income and recurring charges ───────────────────────────────── */
const full = { ...row, actual_income: '3250.00', upcoming_recurring: '310.00' };
const upcoming = [{ merchant: 'State Farm', amount: '310.00', expected_day: 24 }];

test('summaryHtml puts actual income under expected income', () => {
  assert.match(summaryHtml(full, upcoming), /Expected income.*Actual income so far.*\$3250\.00.*Spent, filed/s);
});

test('summaryHtml shows zero income received, since nothing yet is still news', () => {
  assert.match(summaryHtml({ ...full, actual_income: '0.00' }), /Actual income so far.*\$0\.00/s);
});

test('summaryHtml lists recurring charges still to come with their usual day', () => {
  const html = summaryHtml(full, upcoming);
  assert.match(html, /Recurring still to come.*−\$310\.00/s);
  assert.match(html, /State Farm · around the 24th.*−\$310\.00/s);
});

test('summaryHtml leaves the recurring line out when nothing is upcoming', () => {
  assert.doesNotMatch(summaryHtml({ ...full, upcoming_recurring: '0.00' }, []), /Recurring/);
});

test('summaryHtml renders a row from before the migration without the new lines', () => {
  const html = summaryHtml(row);
  assert.doesNotMatch(html, /Actual income/);
  assert.doesNotMatch(html, /Recurring/);
});

test('summaryHtml escapes a merchant rather than trusting the bank', () => {
  const html = summaryHtml(full, [{ merchant: '<script>', amount: '310.00', expected_day: 1 }]);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test('ordinal handles the teens', () => {
  assert.deepStrictEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 30, 31].map(ordinal),
    ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '30th', '31st']);
});

/* ── months ────────────────────────────────────────────────────────────── */
const months = [
  { month: '2026-12-01', income: '3250.00', expenses: '1200.00', net: '2050.00' },
  { month: '2026-11-01', income: '6500.00', expenses: '6810.25', net: '-310.25' },
];

test('monthsHtml gives each month its income, expenses and net', () => {
  const html = monthsHtml(months, '2026-12');
  assert.match(html, /Nov 2026.*\$6500\.00.*−\$6810\.25.*−\$310\.25/s);
  assert.strictEqual(html.split('class="month-row"').length - 1, 2);
});

test('monthsHtml marks the current month as unfinished and a negative net as over', () => {
  const html = monthsHtml(months, '2026-12');
  assert.match(html, /Dec 2026 <span class="muted">so far<\/span>/);
  assert.doesNotMatch(html, /Nov 2026 <span class="muted">so far/);
  assert.strictEqual(html.split('month-cell over').length - 1, 1);
});

test('monthsHtml renders nothing when there are no months', () => {
  assert.strictEqual(monthsHtml([], '2026-12'), '');
  assert.strictEqual(monthsHtml(undefined, '2026-12'), '');
});
