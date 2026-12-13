// supabase/functions/_shared/service.js
// Ported from the Apps Script glue (samsite/habits/backend/main.gs). Runs
// synchronously against a journaled store; the caller owns the transaction.
import * as E from './engine.js';
import { WEEKLY_ROLLOVER_HOUR, CHECKUP_TTL_MS } from './config.js';

// Denver wall-clock hour the chore digest goes out unless a setting overrides it.
const DEFAULT_DIGEST_HOUR = '08:00';
import { tzDate, tzHour, tzHourStr, tzMonthStart, tzStamp } from './clock.js';
import { signToken } from './token.js';

export function createService(ctx) {
  const store = ctx.store;

  // ── date helpers (main.gs 62-98) ──
  const todayStr = () => tzDate(ctx.now());
  // ISO day-of-week in TZ: 1=Mon..7=Sun. Derived from the formatted date so
  // there is one date-format dependency, not two.
  const currentDow = () => E.isoDow(todayStr());
  const currentHourInt = () => tzHour(ctx.now());
  // The weekly freeze period in force right now — see WEEKLY_ROLLOVER_HOUR.
  function currentMondayStr() {
    const monday = E.mondayOf(todayStr(), currentDow());
    if (currentDow() === 1 && currentHourInt() < WEEKLY_ROLLOVER_HOUR) return E.shiftDays(monday, -7);
    return monday;
  }
  // The period a record button writes right now — see lastClosedPeriodKey.
  const recordablePeriodKey = (cat) => E.lastClosedPeriodKey(cat.cadence, todayStr(), currentDow());
  // First day of the current month, e.g. "2026-06-01" — stable across the month.
  const currentMonthStr = () => tzMonthStart(ctx.now());

  // ── storage helpers (main.gs 100-360) ──
  function choreStateOf(cat) {
    const m = store.choreStatesAll();
    let s = E.repairChoreState(cat, m[cat.id], todayStr());
    if (!s) {
      const cur = E.claimablePeriodKey(cat, todayStr());
      s = { since: cur, sweepFrom: cur, chargedThrough: todayStr() };
    }
    if (s !== m[cat.id]) {
      m[cat.id] = s;
      store.saveChoreStates(m);
    }
    return s;
  }
  // Vacation hold: while set (and still in the future) the sweep and the chore
  // reminder emails stand down; when it lapses — or is ended early — the paused
  // stretch is forgiven, not back-charged.
  const chorePauseUntil = () => store.getSetting('chorePauseUntil') || '';

  // Cheap pre-check so stateResponse doesn't do the sweep's work every load.
  function sweepNeeded() {
    const today = todayStr();
    const pu = chorePauseUntil();
    if (pu && today < pu) return false;
    if (pu) return true; // lapsed — the next sweep forgives the gap
    const chores = activeChores();
    if (!chores.length) return false;
    const m = store.choreStatesAll();
    for (let i = 0; i < chores.length; i++) {
      const cat = chores[i];
      const s = E.repairChoreState(cat, m[cat.id], today);
      if (!s) return true;
      if (s !== m[cat.id]) return true; // a repaired record must be written back
      if (s.chargedThrough && s.chargedThrough >= today) continue; // today's drain already ran
      if (cat.cadence !== 'once' && E.chorePeriodClosed(cat, s.sweepFrom, today)) {
        return true;
      }
    }
    return false;
  }

  // Charge the accrual owed since the last sweep. The penalty runs by the DAY,
  // not the period: each overdue day drains the value once more, landing on the
  // LATEST closed period — a chore can't be done twice, so once its next period
  // comes due the older one is lost (its pot dissolves, nobody can back-claim
  // it) and the new one starts its own clock. Each period stops draining at
  // CHORE_ACCRUAL_CAP, and one chore never drains twice in a day. `getRows` is
  // a lazy memoized reader (same pattern as maybeRefresh) — appended penalty
  // rows are also pushed into the memo so a claim that follows in the same
  // request sees its pot.
  function sweepChores(getRows) {
    const today = todayStr();
    const pu = chorePauseUntil();
    if (pu) {
      if (today < pu) return;
      endChorePause(pu);
    }
    const chores = activeChores();
    if (!chores.length) return;
    const m = store.choreStatesAll();
    let dirty = false;
    chores.forEach(function (cat) {
      let s = E.repairChoreState(cat, m[cat.id], today);
      if (s !== m[cat.id]) { m[cat.id] = s; dirty = true; } // keys this cadence can't walk
      if (!s) {
        const cur0 = E.claimablePeriodKey(cat, today);
        s = m[cat.id] = { since: cur0, sweepFrom: cur0, chargedThrough: today };
        dirty = true;
        return;
      }
      // States written before daily accrual existed: start the clock now, don't
      // back-charge the pre-feature past.
      if (!s.chargedThrough) { s.chargedThrough = E.shiftDays(today, -1); dirty = true; }
      if (s.sweepFrom === 'done') {
        if (s.chargedThrough !== today) { s.chargedThrough = today; dirty = true; }
        return;
      }
      let day = s.chargedThrough;
      let from = s.sweepFrom;
      let guard = 0;
      while (day < today && guard++ < 400) {
        day = E.shiftDays(day, 1);
        const target = accrualTarget(cat, from, day);
        if (!target) continue;
        const claimed = E.isChoreClaimed(getRows(), cat.id, target);
        // Anything older is lost — never look back at it again. A daily chore's
        // pointer instead marks the start of its unclaimed run, and only moves
        // once a claim ends that run.
        if (cat.cadence !== 'daily') from = target;
        else if (claimed) from = day;
        if (store.isHoliday(day)) continue; // a holiday costs nothing, but the period still ages
        if (claimed) continue;
        const span = cat.cadence === 'daily' ? E.dailyRunKeys(getRows(), cat.id, target, from) : target;
        if (E.choreDrainCount(getRows(), cat.id, span) >= E.CHORE_ACCRUAL_CAP) continue;
        applyChorePenalty(cat, target, getRows());
      }
      if (day !== s.chargedThrough) { s.chargedThrough = day; dirty = true; }
      if (from !== s.sweepFrom) { s.sweepFrom = from; dirty = true; }
    });
    if (dirty) store.saveChoreStates(m);
  }

  // The period one day's drain lands on: the latest period closed as of that
  // day, or null when nothing has closed yet.
  function accrualTarget(cat, from, dayStr) {
    if (cat.cadence === 'once') return E.chorePeriodClosed(cat, 'once', dayStr) ? 'once' : null;
    if (cat.cadence === 'daily') return yesterdayFrom(from, dayStr);
    return E.latestClosedPeriod(cat, from, dayStr);
  }

  // A daily chore's latest closed period is simply the day before — unless the
  // sweep pointer sits on `dayStr` itself, when nothing has closed yet. Spelled
  // out so a pointer years back at the start of a long run costs no walk.
  function yesterdayFrom(from, dayStr) {
    const y = E.shiftDays(dayStr, -1);
    return from <= y ? y : null;
  }

  // The days a daily chore's pot spans as of `dayStr`: its unclaimed run up to
  // yesterday. Empty when nothing has closed since the pointer.
  function dailyRun(cat, floor, dayStr, rows) {
    const end = yesterdayFrom(floor, dayStr);
    return end ? E.dailyRunKeys(rows, cat.id, end, floor) : [];
  }

  // The one closed period still catchable: the latest one. Older periods are
  // lost the moment their successor comes due. Derived rather than stored so an
  // un-claimed row can't resurrect a period the calendar has already passed.
  function catchablePeriod(cat, s, today) {
    if (cat.cadence === 'once') return E.chorePeriodClosed(cat, 'once', today) ? 'once' : null;
    if (cat.cadence === 'daily') return null; // the pot rides on today's claim instead
    const start = s.sweepFrom > s.since ? s.sweepFrom : s.since;
    return E.latestClosedPeriod(cat, start, today);
  }

  // The paused stretch owes nothing: jump each chore's sweep pointer past every
  // period that closed while paused.
  function endChorePause(resumeDate) {
    const m = store.choreStatesAll();
    let dirty = false;
    activeChores().forEach(function (cat) {
      const s = E.repairChoreState(cat, m[cat.id], resumeDate);
      if (!s) return;
      if (s !== m[cat.id]) { m[cat.id] = s; dirty = true; }
      if (cat.cadence !== 'once') {
        const next = E.resumeSweepFrom(cat, s.sweepFrom, resumeDate);
        if (next !== s.sweepFrom) { s.sweepFrom = next; dirty = true; }
      }
      // The accrual clock skips the paused days too.
      if (!s.chargedThrough || s.chargedThrough < resumeDate) { s.chargedThrough = resumeDate; dirty = true; }
    });
    if (dirty) store.saveChoreStates(m);
    store.deleteSetting('chorePauseUntil');
  }

  function doPauseChores(p) {
    requireUser(p);
    const until = String(p.until || '').trim();
    if (!E.validPeriodKey('daily', until)) return { ok: false, error: 'Pick a real date like 2026-09-10.' };
    if (until <= todayStr()) return { ok: false, error: 'Pick a date after today — chores resume that morning.' };
    // Settle what was already owed before the break starts.
    let rows = null;
    sweepChores(function () { if (rows === null) rows = store.readLedgerRows(); return rows; });
    store.setSetting('chorePauseUntil', until);
    return { ok: true, pauseUntil: until };
  }

  function doResumeChores(p) {
    requireUser(p);
    const pu = chorePauseUntil();
    if (!pu) return { ok: false, error: 'chores aren\'t paused' };
    const today = todayStr();
    endChorePause(pu < today ? pu : today);
    return { ok: true, pauseUntil: '' };
  }

  // One period's drain: append the penalty rows and keep the in-memory ledger
  // in step so later pot math in this request is right.
  function applyChorePenalty(cat, periodKey, rows) {
    E.chorePenaltyAmounts(cat, store.allowlist()).forEach(function (p) {
      const ev = {
        type: 'penalty', category: cat.id, periodKey: periodKey,
        amount: p.amount, actor: p.actor,
        balanceAfter: E.round2(E.deriveWallet(rows, p.actor) + p.amount),
        note: 'Unclaimed: ' + cat.name,
      };
      const id = store.appendLedger({ ...ev, timestamp: ctx.now() });
      rows.push({ id: id, timestamp: ctx.now(), type: 'penalty', category: cat.id, periodKey: periodKey, result: '', freezeUsed: false, amount: p.amount, balanceAfter: ev.balanceAfter, actor: p.actor, note: ev.note });
    });
  }
  function walletOf(email) { return E.deriveWallet(store.readLedgerRows(), email); }
  // The ledger balance is the habits side only. Card spending filed to this
  // person's wallet is money already gone, so every figure that reaches the
  // wallet tile — the state read, an action reply, the check-up link's
  // "Wallet:" line — nets it off. Ledger rows keep the ledger balance.
  function netWallet(email, ledgerBalance) { return E.round2(ledgerBalance - store.walletSpend(email)); }
  function catStateOf(email, catId, cat) {
    const m = store.statesAll();
    if (!m[email]) m[email] = { cats: {} };
    if (!m[email].cats) m[email].cats = {};
    let s = m[email].cats[catId];
    if (s) {
      const migrated = E.migrateCatState(cat, s);
      if (migrated === s) return s;
      s = migrated;
    } else {
      s = E.initialCatState(cat, currentPeriodStart(cat));
    }
    m[email].cats[catId] = s;
    store.saveStatesAll(m);
    return s;
  }
  function saveCatState(email, catId, s) {
    const m = store.statesAll();
    if (!m[email]) m[email] = { cats: {} };
    if (!m[email].cats) m[email].cats = {};
    m[email].cats[catId] = s;
    store.saveStatesAll(m);
  }

  function categoryById(id) {
    const list = store.categoriesAll();
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  function activeCategories() {
    return store.categoriesAll().filter(function (c) { return c.active; });
  }
  // A category written before chores existed has no kind — it is a habit.
  function isHabit(c) { return c.kind !== 'chore'; }
  function activeHabits() { return activeCategories().filter(isHabit); }
  function activeChores() { return activeCategories().filter(function (c) { return !isHabit(c); }); }
  // id -> display name, so history reads "Bedtime" after a rename instead of the
  // slug it was first created under.
  function categoryNames() {
    const m = {};
    store.categoriesAll().forEach(function (c) { m[c.id] = c.name; });
    return m;
  }
  // Period start for the category's freezeRefresh cadence (a "YYYY-MM-DD").
  function currentPeriodStart(cat) {
    if (cat.freezeRefresh === 'daily') return todayStr();
    if (cat.freezeRefresh === 'monthly') return currentMonthStr();
    return currentMondayStr();
  }

  // ── ledger helpers (main.gs 451-485) ──
  // A row whose timestamp is empty or unreadable shows no date rather than
  // taking the whole dashboard down with it.
  function formatTimestamp(v) {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d.getTime())) return '';
    return tzStamp(d);
  }
  // This actor's entry rows for one category, as references into `rows` so a
  // caller's in-place amount fixes feed straight into the balance re-derivation.
  function entryRowsFor(rows, email, categoryId) {
    const a = String(email || '').toLowerCase();
    return rows.filter(function (r) {
      return r.type === 'entry' &&
        String(r.actor || '').toLowerCase() === a &&
        String(r.category) === String(categoryId);
    });
  }
  // `mine` is one actor's rows from runningBalanceRows — already carrying the
  // correct balanceAfter. Taking them pre-scanned keeps stateResponse to a single
  // pass for the wallet and the panel together.
  // The wallet's real history is the habits ledger plus the card transactions
  // filed to that person's wallet. The stored balance_after knows nothing about
  // the card side, so the column is re-derived across the merged series and
  // lands exactly on the figure the dashboard shows.
  function mergedWalletRows(ledgerRows, cardRows) {
    const keyed = [];
    ledgerRows.forEach(function (r, i) {
      keyed.push({ day: tzDate(r.timestamp), tier: 0, i: i, row: r });
    });
    cardRows.forEach(function (c, i) {
      // Midday UTC keeps the calendar day intact once formatted in TZ.
      const ts = new Date(c.date + 'T12:00:00Z');
      keyed.push({ day: tzDate(ts), tier: 1, i: i, row: {
        id: c.id, timestamp: ts, type: 'card', category: '', periodKey: '', result: '',
        freezeUsed: false, amount: c.amount, merchant: c.merchant, note: '', actor: '',
      } });
    });
    keyed.sort(function (a, b) {
      if (a.day !== b.day) return a.day < b.day ? -1 : 1;
      return a.tier - b.tier || a.i - b.i;
    });
    let bal = 0;
    return keyed.map(function (k) {
      const r = k.row;
      const out = Object.assign({}, r);
      bal = (r.type === 'spend' || r.type === 'card') ? E.round2(bal - r.amount) : E.round2(bal + r.amount);
      out.balanceAfter = bal;
      return out;
    });
  }

  function recentLedger(mine, n) {
    mine = mine.slice(Math.max(0, mine.length - n));
    const names = categoryNames();
    return mine.reverse().map(function (r) {
      return {
        id: r.id,
        // Deleting an entry row replays the habit's history, so any own row goes.
        // A card row is undone by re-filing the transaction in the inbox.
        // A gift received is the giver's to take back, not the receiver's.
        canDelete: r.type === 'spend' || (r.type === 'deposit' && !isGift(r)) || r.type === 'entry' || r.type === 'claim',
        merchant: r.merchant || '',
        timestamp: formatTimestamp(r.timestamp),
        type: r.type, category: r.category,
        categoryName: names[r.category] || r.category,
        periodKey: r.periodKey, result: r.result,
        freezeUsed: r.freezeUsed, amount: r.amount, balanceAfter: r.balanceAfter,
        actor: r.actor, note: r.note,
      };
    });
  }

  // ── dashboard (main.gs 651-778) ──
  function requireUser(p) {
    const email = String(p.user || '').toLowerCase();
    if (!email || store.allowlist().indexOf(email) === -1) throw new Error('not authorized — please log in again');
    return email;
  }
  // Make sure m[email].cats has a state for every cat; returns true if it added any.
  function ensureCatStates(m, email, cats) {
    if (!m[email]) m[email] = { cats: {} };
    if (!m[email].cats) m[email].cats = {};
    let changed = false;
    cats.forEach(function (cat) {
      const s = m[email].cats[cat.id];
      if (!s) {
        m[email].cats[cat.id] = E.initialCatState(cat, currentPeriodStart(cat));
        changed = true;
        return;
      }
      const migrated = E.migrateCatState(cat, s);
      if (migrated !== s) {
        m[email].cats[cat.id] = migrated;
        changed = true;
      }
    });
    return changed;
  }

  // True when this user has a category whose period has rolled over, whose state
  // is missing, or whose state predates the derived-freeze shape — i.e. when
  // stateResponse must write.
  function refreshNeeded(email, cats) {
    const m = store.statesAll();
    for (let i = 0; i < cats.length; i++) {
      const s = m[email] && m[email].cats && m[email].cats[cats[i].id];
      if (!s || s.freezesUsedThisPeriod == null || s.freezeRefresh == null || s.since == null) return true;
      if (E.refreshAction(s, cats[i], currentPeriodStart(cats[i])) !== 'none') return true;
    }
    return false;
  }
  function catPublicFromState(cat, s, entryRows) {
    const next = recordablePeriodKey(cat);
    let recorded = null;
    (entryRows || []).forEach(function (r) {
      if (r.type === 'entry' && String(r.category) === String(cat.id) &&
          String(r.periodKey) === next) recorded = r.result;
    });
    return {
      id: cat.id, name: cat.name, emoji: cat.emoji, cadence: cat.cadence,
      notes: cat.notes || '',
      streak: s.streak, freezeAvailable: E.freezesLeft(cat, s),
      lastRecordedKey: s.lastRecordedKey,
      // The answer already on file for the recordable period — the card buttons
      // switch from "record" to "change your answer?" on this.
      recordedResult: recorded,
      potential: E.payout(cat, s.streak + 1),
      nextPeriodKey: next,
    };
  }
  function catPublic(email, cat) {
    return catPublicFromState(cat, catStateOf(email, cat.id, cat));
  }
  // The dashboard card and the morning digest read a chore the same way.
  function choreView(c, rows) {
    const st = choreStateOf(c);
    const current = E.claimablePeriodKey(c, todayStr());
    // A joint claim leaves one row per person; name them in allowlist order.
    const claimants = store.allowlist().filter(function (who) {
      return rows.some(function (r0) {
        return r0.type === 'claim' && String(r0.category) === c.id &&
          String(r0.periodKey) === current && String(r0.actor || '').toLowerCase() === who;
      });
    });
    const claimant = claimants.length ? claimants.map(store.displayName).join(' & ') : null;
    // An anytime chore is never finished, so it reports how many times it was
    // done today rather than who closed it out. The card keeps its button.
    const anytime = c.cadence === 'anytime';
    const doneToday = anytime ? rows.filter(function (r0) {
      return r0.type === 'claim' && String(r0.category) === c.id && String(r0.periodKey) === current;
    }).length : 0;
    // Only the latest closed period is still catchable — lost ones drop off
    // the card rather than sitting there as an uncollectable pot.
    const catchable = catchablePeriod(c, st, todayStr());
    const outstanding = E.outstandingChorePeriods(rows, c.id).filter(function (o) {
      return o.periodKey === catchable && (c.cadence === 'once' || o.periodKey >= st.since);
    });
    // What today's claim collects on top of the value. Only a daily chore's
    // missed run rolls forward onto today; other cadences keep their pot on
    // the back-claim in `outstanding`.
    // A once-chore drained under the old due-date rule keeps that pot until
    // someone claims it, so the claim pays the drains back.
    const pot = c.cadence === 'daily' ? E.chorePotFor(rows, c.id, dailyRun(c, st.sweepFrom, todayStr(), rows))
      : c.cadence === 'once' ? E.chorePotFor(rows, c.id, 'once') : 0;
    return {
      id: c.id, name: c.name, emoji: c.emoji, kind: 'chore', cadence: c.cadence,
      value: c.value, assignee: c.assignee, assigneeName: c.assignee ? store.displayName(c.assignee) : '',
      dueDay: c.dueDay || '', notes: c.notes || '',
      claimablePeriodKey: current,
      claimedBy: anytime ? null : claimant, doneToday: doneToday, outstanding: outstanding, pot: pot,
      group: E.choreGroup(c, todayStr(), outstanding.length > 0),
    };
  }
  function stateResponse(email) {
    const active = activeHabits();
    // Freezes refresh at each category's period rollover. The hourly dispatch is
    // not the only thing allowed to do it: between a boundary and the next
    // dispatch run the dashboard would otherwise report — and a miss would spend —
    // the previous period's leftovers.
    if (refreshNeeded(email, active) || sweepNeeded()) {
      active.forEach(maybeRefresh);
      let rows0 = null;
      sweepChores(function () { if (rows0 === null) rows0 = store.readLedgerRows(); return rows0; });
      const mm = store.statesAll();
      if (ensureCatStates(mm, email, active)) store.saveStatesAll(mm);
    }
    const rows = store.readLedgerRows(); // ONE read serves both wallets + the ledger panel
    const myRows = E.runningBalanceRows(rows, email); // ...and ONE pass serves both of mine
    const myState = (store.statesAll()[email] || {}).cats || {};
    const cats = active.map(function (c) {
      return catPublicFromState(c, myState[c.id] || E.initialCatState(c, currentPeriodStart(c)), myRows);
    });
    const chores = activeChores().map(function (c) { return choreView(c, rows); });
    const resp = {
      ok: true, user: email, name: store.displayName(email),
      pauseUntil: chorePauseUntil(),
      wallet: netWallet(email, myRows.length ? myRows[myRows.length - 1].balanceAfter : 0),
      cardSpend: store.walletSpend(email),
      cats: cats,
      chores: chores,
      ledger: recentLedger(mergedWalletRows(myRows, store.walletTxns(email)), 20),
    };
    const pe = store.partnerOf(email);
    if (pe) resp.partner = { name: store.displayName(pe), wallet: netWallet(pe, E.deriveWallet(rows, pe)) };
    return resp;
  }

  // ── refresh (main.gs 1280-1301) ──
  // Refresh a category's freezes/bonus when its period boundary has passed.
  function maybeRefresh(cat) {
    const newStart = currentPeriodStart(cat);
    // One ledger read serves the whole loop: each actor's rows are independent,
    // so a bonus appended for one person can't change what the next one is owed.
    // Deferred because maybeRefresh runs on every record/amend/delete and only
    // an actual rollover needs the ledger at all.
    let rows = null;
    const getRows = function () { if (rows === null) rows = store.readLedgerRows(); return rows; };
    store.allowlist().forEach(function (email) {
      const s = catStateOf(email, cat.id, cat);
      const act = E.refreshAction(s, cat, newStart);
      if (act === 'none') return;
      if (act === 'rebase') {
        saveCatState(email, cat.id, E.applyRebase(s, cat, newStart));
        return;
      }
      const hadEntries = E.periodHasEntries(cat, entryRowsFor(getRows(), email, cat.id), s.periodStart);
      const out = E.applyRefresh(s, E.deriveWallet(getRows(), email), cat, newStart, hadEntries);
      saveCatState(email, cat.id, out.state);
      if (out.event) { out.event.actor = email; store.appendLedger({ ...out.event, timestamp: ctx.now() }); }
    });
  }

  // ── mutations (main.gs 780-1226) ──

  // Dashboard path: the SERVER decides which period is being recorded (the
  // just-closed one, in TZ), so device clocks can't skew entries.
  function doRecord(p) {
    const person = requireUser(p);
    const cat = categoryById(p.categoryId);
    if (!cat) return { ok: false, error: 'unknown category' };
    return recordEntry(person, cat, recordablePeriodKey(cat), p.result);
  }
  // Signed-link path: the token carried a server-issued period key.
  function recordFor(person, categoryId, periodKey, result) {
    const cat = categoryById(categoryId);
    if (!cat) return { ok: false, error: 'unknown category' };
    person = String(person || '').trim().toLowerCase();
    if (store.allowlist().indexOf(person) === -1) return { ok: false, error: 'unknown person' };
    return recordEntry(person, cat, String(periodKey), result);
  }
  function recordEntry(person, cat, periodKey, result) {
    if (!isHabit(cat)) return { ok: false, error: 'chores are claimed, not answered — use its card on the dashboard' };
    // Archiving stops the prompting and the emails; a link sent before it was
    // archived must not still pay into the wallet.
    if (!cat.active) return { ok: false, error: 'that habit is archived' };
    if (result !== 'on_time' && result !== 'missed') {
      return { ok: false, error: 'result must be "on_time" or "missed"' };
    }
    maybeRefresh(cat); // a miss must spend this period's freezes, not last one's
    const rows = store.readLedgerRows(); // read after the refresh, so any bonus row is in it
    // The ledger, not state's most-recent key, decides whether this period is
    // already spoken for — otherwise an old signed check-up link credits a period
    // that a later entry has already superseded.
    if (E.isPeriodRecorded(rows, person, cat.id, periodKey)) {
      return { ok: false, error: 'period ' + periodKey + ' already recorded' };
    }
    const entryFps = E.freezePeriodStart(cat.freezeRefresh, E.periodKeyDate(periodKey));
    if (entryFps !== currentPeriodStart(cat)) {
      // A late answer: its freeze period already rolled over, so the live path
      // would spend the wrong period's freeze. Append and replay from this
      // period instead — the same route an amend gap-fill takes.
      const lateId = store.appendLedger({
        type: 'entry', category: cat.id, periodKey: periodKey, result: result,
        freezeUsed: false, amount: 0, balanceAfter: '', actor: person,
        timestamp: ctx.now(),
      });
      const late = replayAndSave(person, cat, periodKey, lateId);
      const le = late.entry || {};
      return {
        ok: true, user: person, wallet: netWallet(person, late.wallet), cat: catPublic(person, cat),
        event: { type: 'entry', category: cat.id, periodKey: periodKey, result: result,
          freezeUsed: le.freezeUsed === true, amount: Number(le.amount) || 0 },
      };
    }
    const s = catStateOf(person, cat.id, cat);
    const out = E.applyEntry(s, E.deriveWallet(rows, person), cat, { periodKey: periodKey, result: result, actor: person });
    store.appendLedger({ ...out.event, timestamp: ctx.now() });
    saveCatState(person, cat.id, out.state);
    return { ok: true, user: person, wallet: netWallet(person, out.balance), cat: catPublic(person, cat), event: out.event };
  }

  function doSpend(p) {
    const email = requireUser(p);
    const out = E.applySpend(walletOf(email), { amount: Number(p.amount), note: p.note || '', actor: email });
    store.appendLedger({ ...out.event, timestamp: ctx.now() });
    return { ok: true, wallet: netWallet(email, out.balance), event: out.event };
  }

  // A gift is a spend on the giver's wallet and a deposit on the partner's,
  // tied by one period key so taking the gift back removes both halves.
  const GIFT_KEY = 'gift:';
  function isGift(r) { return String(r.periodKey || '').indexOf(GIFT_KEY) === 0; }

  function doGive(p) {
    const email = requireUser(p);
    const partner = store.partnerOf(email);
    if (!partner) return { ok: false, error: 'nobody to give to' };
    const amount = E.round2(Number(p.amount));
    if (!(amount > 0)) return { ok: false, error: 'gift amount must be positive' };
    const rows = store.readLedgerRows();
    const balance = E.deriveWallet(rows, email);
    // A spend may run a wallet negative, but a gift may not: going into debt to
    // fund the other wallet would mint money for the pair of you. Card spending
    // is money already gone, so the limit is the figure the wallet tile shows.
    const have = netWallet(email, balance);
    if (amount > have) {
      return { ok: false, error: have > 0 ? 'you only have ' + money(have) + ' to give' : 'there is nothing in your wallet to give' };
    }
    const note = String(p.note || '').trim();
    const tail = note ? ': ' + note : '';
    const key = GIFT_KEY + crypto.randomUUID();
    const out = E.applySpend(balance, { amount: amount, note: 'Gift to ' + store.displayName(partner) + tail, actor: email });
    const into = E.applyDeposit(E.deriveWallet(rows, partner), { amount: amount, note: 'Gift from ' + store.displayName(email) + tail, actor: partner });
    store.appendLedger({ ...out.event, periodKey: key, timestamp: ctx.now() });
    store.appendLedger({ ...into.event, periodKey: key, timestamp: ctx.now() });
    return { ok: true, wallet: netWallet(email, out.balance), event: out.event };
  }

  function doDeleteEntry(p) {
    const email = requireUser(p);
    const id = p.id;
    if (!id) return { ok: false, error: 'missing id' };
    const rows = store.readLedgerRows();
    let match = null;
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i].id) === String(id)) { match = rows[i]; break; }
    }
    if (!match) return { ok: false, error: 'entry not found — reload and try again' };
    if (String(match.actor).toLowerCase() !== String(email).toLowerCase()) {
      return { ok: false, error: 'you can only remove your own entries' };
    }
    if (match.type === 'entry') {
      const cat = categoryById(match.category);
      if (!cat) return { ok: false, error: 'unknown category' };
      // Settle any pending rollover first — replaying against a stale period
      // start pays the closed week's bonus twice.
      maybeRefresh(cat);
      store.deleteLedgerRow(match.id);
      // replayAndSave re-reads the ledger, so it sees the deletion.
      const out = replayAndSave(email, cat, match.periodKey, null);
      return { ok: true, wallet: netWallet(email, out.wallet), cat: catPublic(email, cat) };
    }
    if (match.type === 'claim') {
      const ccat = categoryById(match.category);
      store.deleteLedgerRow(match.id);
      // A once-chore was archived by its claim; taking the claim back reopens it.
      if (ccat && !isHabit(ccat) && ccat.cadence === 'once') {
        const clist = store.categoriesAll();
        for (let ci = 0; ci < clist.length; ci++) if (clist[ci].id === ccat.id) clist[ci].active = true;
        store.saveCategories(clist);
      }
      // No sweep state to rewind: both the accrual target and the catchable
      // period are derived as "the latest closed period", so an un-claimed row
      // resumes accruing on its own if it is still the latest — and stays lost
      // if a later period has already come due.
      return { ok: true, wallet: walletWithout(rows, email, match.id) };
    }
    if (match.type !== 'spend' && match.type !== 'deposit') {
      return { ok: false, error: 'that row can\'t be removed here' };
    }
    if (isGift(match)) {
      if (match.type === 'deposit') {
        return { ok: false, error: 'only ' + store.displayName(store.partnerOf(email)) + ' can take this gift back' };
      }
      rows.forEach(function (r) {
        if (r.type === 'deposit' && r.periodKey === match.periodKey) store.deleteLedgerRow(r.id);
      });
    }
    store.deleteLedgerRow(match.id);
    return { ok: true, wallet: walletWithout(rows, email, match.id) };
  }
  // The wallet as it stands once `id` is gone, computed from the rows we already
  // read. Wallets stay derived from the ledger — never cached — so the only thing
  // worth avoiding is reading the same ledger twice in one request.
  function walletWithout(rows, email, id) {
    return netWallet(email, E.deriveWallet(rows.filter(function (r) { return String(r.id) !== String(id); }), email));
  }

  // Rewrite this actor's entry rows for `cat` from `fromPeriodKey` onward to the
  // replayed history and store the replayed state. Rows for earlier periods keep
  // the amounts they were paid: the streak walks all of history, but a rule
  // changed since those rows were written must not cash itself in retroactively
  // (see replayFrom). `excludeId` keeps the directly-changed row out of the
  // ripple count shown to the user. The caller has already written its mutation.
  function replayAndSave(email, cat, fromPeriodKey, excludeId) {
    const rows = store.readLedgerRows(); // post-mutation
    const mine = entryRowsFor(rows, email, cat.id);
    const curStart = currentPeriodStart(cat);
    const r = E.replayFrom(cat, mine, curStart, fromPeriodKey);
    const corrected = {};
    r.entries.forEach(function (e) { corrected[String(e.id)] = e; });
    let changed = 0;
    mine.forEach((row) => {
      const e = corrected[String(row.id)];
      if (!e) return; // before the edited period — never re-priced
      if (E.isTrueFlag(row.freezeUsed) === e.freezeUsed && (Number(row.amount) || 0) === e.amount) return;
      if (String(row.id) !== String(excludeId)) changed++;
      row.freezeUsed = e.freezeUsed;
      row.amount = e.amount;
      store.updateLedgerRow(row.id, { freezeUsed: e.freezeUsed, amount: e.amount });
    });
    // balanceAfter is cosmetic (the app re-derives) but keep rows readable.
    const a = String(email || '').toLowerCase();
    const myAll = rows.filter((x) => String(x.actor || '').toLowerCase() === a);
    const rb = E.runningBalanceRows(rows, email);
    for (let i = 0; i < rb.length; i++) {
      if (Number(myAll[i].balanceAfter) !== rb[i].balanceAfter) {
        myAll[i].balanceAfter = rb[i].balanceAfter;
        store.updateLedgerRow(myAll[i].id, { balanceAfter: rb[i].balanceAfter });
      }
    }
    const wallet = rb.length ? rb[rb.length - 1].balanceAfter : 0;
    // Unused-freeze bonuses are settled once, at the rollover that paid them, and
    // an edit leaves them alone in both directions. Re-settling them let a
    // back-filled answer mint a bonus for a period that had earned nothing.
    const s = catStateOf(email, cat.id, cat);
    saveCatState(email, cat.id, {
      streak: r.state.streak,
      periodStart: s.periodStart,
      freezeRefresh: s.freezeRefresh,
      freezesUsedThisPeriod: r.state.freezesUsedThisPeriod,
      lastRecordedKey: r.state.lastRecordedKey,
      since: s.since,
    });
    return {
      wallet: wallet, changed: changed,
      entry: excludeId != null ? corrected[String(excludeId)] || null : null,
    };
  }

  // Change or back-fill the answer for any closed period. Dashboard only —
  // signed email links stay single-purpose, and the same cap as doRecord's
  // (nothing open or future) means amend can't inflate a streak any further
  // than honest recording could.
  function doAmend(p) {
    const email = requireUser(p);
    const result = p.result;
    const periodKey = String(p.periodKey || '');
    const cat = categoryById(p.categoryId);
    if (!cat) return { ok: false, error: 'unknown category' };
    if (!isHabit(cat)) return { ok: false, error: 'chores are claimed, not answered — use its card on the dashboard' };
    if (!cat.active) return { ok: false, error: 'that habit is archived' };
    if (result !== 'on_time' && result !== 'missed') {
      return { ok: false, error: 'result must be "on_time" or "missed"' };
    }
    if (!E.validPeriodKey(cat.cadence, periodKey)) {
      return { ok: false, error: cat.cadence === 'weekly'
        ? 'pick a week like 2026-W33'
        : 'pick a real date (YYYY-MM-DD)' };
    }
    const latest = recordablePeriodKey(cat);
    if (E.periodKeyDate(periodKey) > E.periodKeyDate(latest)) {
      return { ok: false, error: 'that ' + (cat.cadence === 'weekly' ? 'week' : 'day') +
        ' isn\'t over yet — the latest you can record is ' + latest };
    }
    maybeRefresh(cat); // settle any pending rollover before touching history
    const rows = store.readLedgerRows();
    const before = entryRowsFor(rows, email, cat.id);
    let target = null;
    for (let i = 0; i < before.length; i++) {
      if (String(before[i].periodKey) === periodKey) { target = before[i]; break; }
    }
    if (target && String(target.result) === result) {
      return { ok: true, unchanged: true, wallet: netWallet(email, E.deriveWallet(rows, email)) };
    }
    let targetId;
    if (target) {
      store.updateLedgerRow(target.id, { result: result });
      targetId = target.id;
    } else {
      targetId = store.appendLedger({
        type: 'entry', category: cat.id, periodKey: periodKey, result: result,
        freezeUsed: false, amount: 0, balanceAfter: '', actor: email,
        timestamp: ctx.now(),
      });
    }
    const out = replayAndSave(email, cat, periodKey, targetId);
    const ae = out.entry || {};
    return {
      ok: true, wallet: netWallet(email, out.wallet), cat: catPublic(email, cat),
      event: { periodKey: periodKey, result: result,
        freezeUsed: ae.freezeUsed === true, amount: Number(ae.amount) || 0 },
      ripple: { entriesChanged: out.changed },
    };
  }

  // Everything this person has recorded for one habit — the dashboard's 20-row
  // ledger window is not enough for the past-date picker.
  function doCatHistory(p) {
    const email = requireUser(p);
    const cat = categoryById(p.categoryId);
    if (!cat) return { ok: false, error: 'unknown category' };
    const mine = entryRowsFor(store.readLedgerRows(), email, cat.id);
    mine.sort(function (a, b) {
      const da = E.periodKeyDate(a.periodKey);
      const db = E.periodKeyDate(b.periodKey);
      return da < db ? 1 : da > db ? -1 : 0;
    });
    return {
      ok: true,
      entries: mine.map(function (r) {
        return { periodKey: String(r.periodKey), result: r.result, freezeUsed: E.isTrueFlag(r.freezeUsed) };
      }),
    };
  }

  // "I did it" — claim the current period, or back-claim a penalized past one.
  function doClaim(p) {
    const email = requireUser(p);
    const cat = categoryById(p.categoryId);
    if (!cat) return { ok: false, error: 'unknown chore' };
    if (isHabit(cat)) return { ok: false, error: 'that\'s a habit — record it with its ✅/❌ buttons' };
    if (!cat.active) return { ok: false, error: 'that chore is archived' };
    if (cat.assignee && cat.assignee !== email) {
      return { ok: false, error: 'that chore is assigned to ' + store.displayName(cat.assignee) };
    }
    // "We did it": both of you split the payout, so only a shared chore qualifies.
    const together = p.together === true || p.together === 'true';
    if (together && cat.assignee) {
      return { ok: false, error: 'that chore is assigned to ' + store.displayName(cat.assignee) + ' — claim it alone' };
    }
    const partner = together ? store.partnerOf(email) : null;
    if (together && !partner) return { ok: false, error: 'nobody to share it with' };
    const s = choreStateOf(cat);
    const current = E.claimablePeriodKey(cat, todayStr());
    const periodKey = p.periodKey ? String(p.periodKey) : current;
    if (!E.validPeriodKey(cat.cadence, periodKey)) {
      return { ok: false, error: 'that isn\'t a valid period for this chore' };
    }
    if (periodKey > current) return { ok: false, error: 'that period hasn\'t started yet' };
    // Nothing ever closes on an anytime chore, so there is no past to collect.
    if (cat.cadence === 'anytime' && periodKey !== current) {
      return { ok: false, error: 'this chore has no deadline — there is nothing to catch up' };
    }
    if (cat.cadence === 'daily' && periodKey !== current) {
      return { ok: false, error: 'a daily chore is claimed for today — the pot from missed days comes with it' };
    }
    if (cat.cadence !== 'once' && periodKey < s.since) {
      return { ok: false, error: 'this chore only started being tracked in ' + s.since };
    }
    let rows = null;
    const getRows = function () { if (rows === null) rows = store.readLedgerRows(); return rows; };
    sweepChores(getRows); // a back-claim's pot must be settled before it pays out
    // Only the open period and the one most recently closed can be claimed: once
    // a chore comes due again, the period before it is gone for good.
    if (periodKey !== current) {
      const catchable = catchablePeriod(cat, choreStateOf(cat), todayStr());
      if (periodKey !== catchable) {
        return { ok: false, error: periodKey + ' is gone — it came due again before anyone did it' };
      }
    }
    // One claim per period is what a period MEANS; an anytime chore has none,
    // so it can be claimed as often as it is actually done.
    if (cat.cadence !== 'anytime' && E.isChoreClaimed(getRows(), cat.id, periodKey)) {
      return { ok: false, error: 'already done — ' + periodKey + ' is claimed' };
    }
    // The sweep above may have moved the pointer; read it back before spanning the run.
    const pot = cat.cadence === 'daily'
      ? E.chorePotFor(getRows(), cat.id, dailyRun(cat, choreStateOf(cat).sweepFrom, todayStr(), getRows()))
      : E.chorePotFor(getRows(), cat.id, periodKey);
    const total = E.chorePayout(cat, pot);
    // The partner's half rounds down to the cent; the tapper keeps the remainder.
    const partnerAmount = together ? Math.floor(Math.round(total * 100) / 2) / 100 : 0;
    const amount = E.round2(total - partnerAmount);
    const wallet = E.round2(E.deriveWallet(getRows(), email) + amount);
    store.appendLedger({
      type: 'claim', category: cat.id, periodKey: periodKey,
      amount: amount, actor: email, balanceAfter: wallet,
      timestamp: ctx.now(),
    });
    if (together) {
      store.appendLedger({
        type: 'claim', category: cat.id, periodKey: periodKey,
        amount: partnerAmount, actor: partner,
        balanceAfter: E.round2(E.deriveWallet(getRows(), partner) + partnerAmount),
        timestamp: ctx.now(),
      });
    }
    if (cat.cadence === 'once') {
      const list = store.categoriesAll();
      for (let i = 0; i < list.length; i++) if (list[i].id === cat.id) list[i].active = false;
      store.saveCategories(list); // done is done — the card disappears
    }
    return {
      ok: true, wallet: netWallet(email, wallet),
      event: { periodKey: periodKey, amount: amount, pot: pot, together: together, partnerAmount: partnerAmount },
    };
  }

  function doListCategories(p) {
    requireUser(p);
    return {
      ok: true, categories: store.categoriesAll(),
      people: store.allowlist().map(function (e) { return { email: e, name: store.displayName(e) }; }),
    };
  }

  function doSaveCategory(p) {
    requireUser(p);
    const raw = p.category ? (typeof p.category === 'string' ? JSON.parse(p.category) : p.category) : p;
    const cat = E.normalizeCategory(raw);
    const errs = E.validateCategory(cat);
    if (errs.length) return { ok: false, error: errs.join(' ') };
    // The pure engine can't see the allowlist, so this check belongs to the
    // glue, not validateCategory.
    if (!isHabit(cat) && cat.assignee && store.allowlist().indexOf(cat.assignee) === -1) {
      return { ok: false, error: 'assignee must be one of the two of you' };
    }
    const list = store.categoriesAll();
    let idx = -1;
    for (let i = 0; i < list.length; i++) if (list[i].id === cat.id) idx = i;
    const oldCadence = idx >= 0 ? list[idx].cadence : null;
    if (idx >= 0) {
      // Each kind's state machinery (streak state vs. choreStates) replays
      // against the ledger under assumptions the other kind's rows would
      // corrupt — a category's kind is fixed for its lifetime.
      const oldKind = list[idx].kind === 'chore' ? 'chore' : 'habit';
      const newKind = isHabit(cat) ? 'habit' : 'chore';
      if (oldKind !== newKind) {
        return { ok: false, error: 'a category can\'t change between habit and chore — archive it and create a new one' };
      }
      // The admin form carries only the fields it renders. Anything it omits
      // keeps its stored value — otherwise every edit wiped the emoji and
      // un-archived an archived category.
      if (raw.emoji == null) cat.emoji = list[idx].emoji || '';
      if (raw.notes == null) cat.notes = list[idx].notes || '';
      if (raw.active == null) cat.active = list[idx].active !== false;
      // A period that has already ended must be settled under the cadence that
      // was in force when it ended. Without this the rebase below — which is
      // right to refuse payment for an *edit* — also swallows the real rollover.
      if (list[idx].active && cat.freezeRefresh !== list[idx].freezeRefresh) {
        maybeRefresh(list[idx]);
      }
      list[idx] = cat;
    } else {
      list.push(cat);
    }
    store.saveCategories(list);
    if (!isHabit(cat)) {
      const cm = store.choreStatesAll();
      if (oldCadence && oldCadence !== cat.cadence) {
        // The stored `since` is a period key in the OLD cadence's format
        // (e.g. a date vs. "YYYY-MM" vs. "YYYY-Www") — doClaim's lexicographic
        // `periodKey < since` floor and stateResponse's outstanding filter both
        // compare it against NEW-format keys, so preserving it silently
        // mismatches (a daily->monthly edit bricks claiming all month; a
        // daily->weekly edit disables the floor entirely). Restart both at the
        // current period instead.
        const cur = E.claimablePeriodKey(cat, todayStr());
        cm[cat.id] = { since: cur, sweepFrom: cur, chargedThrough: todayStr() };
        store.saveChoreStates(cm);
      } else if (!cm[cat.id]) {
        const cur2 = E.claimablePeriodKey(cat, todayStr());
        cm[cat.id] = { since: cur2, sweepFrom: cur2, chargedThrough: todayStr() };
        store.saveChoreStates(cm);
      }
    }
    return { ok: true, categories: list };
  }

  function doArchiveCategory(p) {
    requireUser(p);
    const id = p.categoryId;
    const list = store.categoriesAll();
    for (let i = 0; i < list.length; i++) if (list[i].id === id) list[i].active = false;
    store.saveCategories(list);
    return { ok: true, categories: list };
  }

  function doUnarchiveCategory(p) {
    requireUser(p);
    const id = p.categoryId;
    const list = store.categoriesAll();
    let cat = null;
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) { list[i].active = true; cat = list[i]; }
    }
    store.saveCategories(list);
    // Archived categories are skipped by maybeRefresh, so the stored period start
    // is however old the archive is. Left alone, the next refresh reads that gap
    // as one period ending and pays an unused-freeze bonus for weeks the habit
    // wasn't running. Resume in the current period instead, unpaid.
    if (cat && isHabit(cat)) restartPeriod(cat);
    if (cat && !isHabit(cat) && cat.cadence !== 'once') {
      // The archived stretch owes nothing — resume sweeping at the current period.
      const cm = store.choreStatesAll();
      const s = cm[cat.id] || { since: E.claimablePeriodKey(cat, todayStr()) };
      s.sweepFrom = E.claimablePeriodKey(cat, todayStr());
      s.chargedThrough = todayStr(); // the daily clock skips the archived stretch too
      cm[cat.id] = s;
      store.saveChoreStates(cm);
    }
    return { ok: true, categories: list };
  }

  // Move everyone's state for this category into the current period without
  // settling the previous one.
  function restartPeriod(cat) {
    const newStart = currentPeriodStart(cat);
    store.allowlist().forEach(function (email) {
      const s = catStateOf(email, cat.id, cat);
      if (s.periodStart === newStart && s.freezeRefresh === cat.freezeRefresh) return;
      saveCatState(email, cat.id, E.applyRestart(s, cat, newStart));
    });
  }

  // ── emails and check-up links (main.gs 1224-1363) ──
  const money = (n) => '$' + Number(n).toFixed(2);

  // Runs hourly. Sends reminders + check-ups for categories scheduled this hour,
  // and performs freeze/bonus refresh when a category's period has rolled over.
  // Weekly categories are gated to one reminder (Sun) + one check-up (Mon) —
  // a mid-week check-up would record the still-open week.
  async function dispatch() {
    const hour = tzHourStr(ctx.now());
    const dow = currentDow();
    const cats = activeHabits();
    // Each step is isolated: a throw anywhere in here used to swallow every
    // remaining email for the hour, so one bad record meant a silent morning
    // with nothing to show for it. Failures are collected and returned, so the
    // mail still goes out AND the caller still sees the hour go red.
    const failures = [];
    const attempt = async (what, fn) => {
      try { await fn(); } catch (e) { failures.push(what + ' — ' + ((e && e.message) || e)); }
    };
    await attempt('refresh/sweep', async () => {
      cats.forEach(maybeRefresh);
      let rows = null;
      sweepChores(() => { if (rows === null) rows = store.readLedgerRows(); return rows; });
    });
    for (const cat of cats) {
      if (cat.reminderTime && cat.reminderTime === hour && E.shouldSendReminder(cat, dow)) {
        await attempt('reminder ' + cat.id, () => sendReminder(cat));
      }
      if (cat.checkupTime && cat.checkupTime === hour && E.shouldSendCheckup(cat, dow)) {
        await attempt('check-up ' + cat.id, () => sendCheckup(cat));
      }
    }
    // One morning digest per person replaces per-chore nags. A pause silences
    // it too — nobody needs "dishes on the line" from a beach chair.
    const digestHour = store.getSetting('choreDigestTime') || DEFAULT_DIGEST_HOUR;
    if (hour === digestHour && !(chorePauseUntil() > todayStr())) {
      await attempt('chore digest', () => sendChoreDigest());
    }
    return { ok: failures.length === 0, failures };
  }

  async function sendReminder(cat) {
    for (const to of store.allowlist()) {
      const s = catStateOf(to, cat.id, cat);
      const potential = E.payout(cat, s.streak + 1);
      const subject = (cat.emoji || '🔥') + ' ' + cat.name + ' — ' + money(potential) + ' on the line';
      const heading = E.escapeHtml(cat.emoji || '🔥') + ' ' + E.escapeHtml(cat.name);
      const html =
        '<div style="font-family:system-ui,Arial,sans-serif;max-width:480px">' +
        '<h2>' + heading + '</h2>' +
        '<p>Doing it earns <b>you</b> <b>' + money(potential) + '</b>.</p>' +
        '<ul><li>Streak: <b>' + s.streak + '</b></li>' +
        '<li>Freezes left: <b>' + E.freezesLeft(cat, s) + '</b></li></ul></div>';
      // push is the same message as a notification; the sender picks one.
      const push = { title: (cat.emoji || '🔥') + ' ' + cat.name, body: money(potential) + ' on the line. Streak ' + s.streak + '.', url: '#/' };
      await ctx.mail.send({ to, subject, html, push });
    }
  }

  // Everything due today for one person: their own chores plus the shared
  // ones, minus anything already claimed. Nothing due, no email.
  async function sendChoreDigest() {
    const rows = store.readLedgerRows();
    const views = activeChores().map(function (c) { return choreView(c, rows); })
      .filter(function (v) { return v.group === 'today' && !v.claimedBy; });
    for (const to of store.allowlist()) {
      const mine = views.filter(function (v) { return !v.assignee || v.assignee === to; });
      if (!mine.length) continue;
      const names = mine.map(function (v) { return v.name; }).join(', ');
      const items = mine.map(function (v) {
        const pot = v.outstanding.reduce(function (sum, o) { return E.round2(sum + o.pot); }, v.pot || 0);
        return '<li><b>' + E.escapeHtml(v.emoji || '🧹') + ' ' + E.escapeHtml(v.name) + '</b> — ' + money(v.value) +
          (v.assignee ? '' : ' (shared)') +
          (pot > 0 ? '. A pot of <b>' + money(pot) + '</b> is waiting from missed ' + (v.cadence === 'once' ? 'time' : 'periods') : '') +
          '</li>';
      }).join('');
      const subject = '🧹 Chores today: ' + names;
      const html =
        '<div style="font-family:system-ui,Arial,sans-serif;max-width:480px">' +
        '<h2>Today\'s chores</h2><ul>' + items + '</ul>' +
        '<p><a href="' + ctx.dashboardUrl + '">Open the dashboard</a> to claim one when it\'s done.</p></div>';
      await ctx.mail.send({ to, subject, html, push: { title: '🧹 Chores today', body: names, url: '#/' } });
    }
  }

  async function sendCheckup(cat) {
    // Ask about the period that just closed — the same one the dashboard buttons
    // write, so a check-up answer and a dashboard tap can't land on different keys.
    const periodKey = recordablePeriodKey(cat);
    const btn = 'display:inline-block;padding:14px 22px;margin:6px 0;border-radius:10px;font-size:18px;text-decoration:none;color:#fff';
    const rows = store.readLedgerRows();
    const exp = ctx.now().getTime() + CHECKUP_TTL_MS;
    for (const to of store.allowlist()) {
      if (E.isPeriodRecorded(rows, to, cat.id, periodKey)) continue; // already recorded — no nag
      const link = async (result) =>
        ctx.dashboardUrl + '?t=' + encodeURIComponent(await signToken({ person: to, categoryId: cat.id, periodKey, result, exp }, ctx.secret));
      const yesUrl = await link('on_time');
      const noUrl = await link('missed');
      const subject = 'Did you do ' + cat.name + '? ' + (cat.emoji || '');
      const html =
        '<div style="font-family:system-ui,Arial,sans-serif;max-width:480px">' +
        '<h2>' + E.escapeHtml(cat.emoji || '☀️') + ' ' + E.escapeHtml(cat.name) +
        ' — ' + E.escapeHtml(periodKey) + '</h2>' +
        '<p><a href="' + yesUrl + '" style="' + btn + ';background:#2e7d32">✅ Yes</a></p>' +
        '<p><a href="' + noUrl + '" style="' + btn + ';background:#b00020">❌ No</a></p>' +
        '<p style="color:#666;font-size:13px">If you miss and still have a freeze, it\'s used automatically.</p></div>';
      // A notification cannot carry the two signed answers; it opens the
      // dashboard, where the same period is waiting for a tap.
      const push = { title: 'Did you do ' + cat.name + '? ' + (cat.emoji || ''), body: 'Tap to answer for ' + periodKey + '.', url: '#/' };
      await ctx.mail.send({ to, subject, html, push });
    }
  }

  // The token carried the person, category, period and answer; the caller has
  // already verified its signature and expiry.
  function checkup(payload) {
    return recordFor(payload.person, payload.categoryId, payload.periodKey, payload.result);
  }

  function route(p) {
    switch (p.action) {
      case 'state': return stateResponse(requireUser(p));
      case 'record': return doRecord(p);
      case 'spend': return doSpend(p);
      case 'give': return doGive(p);
      case 'deleteEntry': return doDeleteEntry(p);
      case 'amend': return doAmend(p);
      case 'catHistory': return doCatHistory(p);
      case 'claim': return doClaim(p);
      case 'pauseChores': return doPauseChores(p);
      case 'resumeChores': return doResumeChores(p);
      case 'listCategories': return doListCategories(p);
      case 'saveCategory': return doSaveCategory(p);
      case 'archiveCategory': return doArchiveCategory(p);
      case 'unarchiveCategory': return doUnarchiveCategory(p);
      default: return { ok: true, name: 'Homebase API' };
    }
  }

  return { route, recordFor, dispatch, checkup };
}
