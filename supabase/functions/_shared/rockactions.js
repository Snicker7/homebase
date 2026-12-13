// Input checks for the rock actions that ride on the api function. Pure, so
// the shapes are tested without a database. Whether a move or delete is
// allowed is not decided here: that needs the week, and lives in rocks.js.
import { daysInMonth, weekday } from './recur.js';

export const ROCK_ACTIONS = ['rockWeek', 'rockCheckIn', 'rockMove', 'rockDelete', 'rockAdd', 'rockCover', 'slotSave', 'slotDelete'];

// A weekly event over a daily rock, eight weeks deep, is 56 decisions; nobody
// sends more than that by hand.
const MAX_RESOLUTIONS = 60;

const isDay = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))) return false;
  const [y, m, d] = String(v).split('-').map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
};
const isTime = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
const isEmail = (v) => /^[^@\s]+@[^@\s]+$/.test(String(v || ''));

/** Null is both parents; anything else has to at least look like a person. */
export function validateWho(raw) {
  if (raw == null || raw === '') return { who: null };
  const who = String(raw).trim().toLowerCase();
  return isEmail(who) ? { who } : { error: 'who must be one of you, or both' };
}

export function validateWeek(p) {
  const week = String(p.week || '').trim();
  if (!isDay(week) || weekday(week) !== 1) return { error: 'a week starts on a Monday' };
  return { week };
}

export function validateInstanceId(p) {
  const id = String(p.id || '').trim();
  return id ? { id } : { error: 'rock required' };
}

/** Who a shared rock is for: one of you, or null for both. */
export function validateCover(p) {
  const v = validateInstanceId(p);
  if (v.error) return v;
  const w = validateWho(p.person);
  if (w.error) return { error: w.error };
  return { id: v.id, person: w.who };
}

export function validateCheckIn(p) {
  const v = validateInstanceId(p);
  if (v.error) return v;
  const status = String(p.status || '');
  if (status !== 'done' && status !== 'missed') return { error: 'a check-in is done or missed' };
  return { id: v.id, status };
}

const slot = (p) => {
  const day = String(p.day || '').trim();
  const time = String(p.time || '').trim().slice(0, 5);
  if (!isDay(day)) return { error: 'date must be a real YYYY-MM-DD date' };
  if (!isTime(time)) return { error: 'time must be HH:MM' };
  return { day, time };
};

export function validateMove(p) {
  const v = validateInstanceId(p);
  if (v.error) return v;
  const s = slot(p);
  return s.error ? s : { id: v.id, day: s.day, time: s.time };
}

export function validateAdd(p) {
  const rockId = String(p.rockId || '').trim();
  if (!rockId) return { error: 'rock required' };
  const w = validateWho(p.person);
  if (w.error) return w;
  const s = slot(p);
  return s.error ? s : { rockId, person: w.who, day: s.day, time: s.time };
}

/** What the editor sends back with a refused save: a move or a delete per overlapped rock. */
export function validateResolutions(raw) {
  if (raw == null) return { resolutions: [] };
  if (!Array.isArray(raw) || raw.length > MAX_RESOLUTIONS) return { error: 'too many rocks to resolve in one save' };
  const out = [];
  for (const r of raw) {
    const id = String((r && r.id) || '').trim();
    if (!id) return { error: 'rock required' };
    if (out.some((o) => o.id === id)) return { error: 'one decision per rock' };
    if (r.delete === true) { out.push({ id, delete: true }); continue; }
    const s = slot(r);
    if (s.error) return s;
    out.push({ id, day: s.day, time: s.time });
  }
  return { resolutions: out };
}

const MAX_SLOT_TITLE = 200;

/** One line of the usual week: a rock on a weekday at a time, for one of you or both. */
export function validateSlot(p) {
  const rockId = String(p.rockId || '').trim();
  if (!rockId) return { error: 'pick a rock' };
  const w = validateWho(p.person);
  if (w.error) return { error: w.error };
  const weekday = Number(p.weekday);
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return { error: 'pick a day of the week' };
  const time = String(p.time || '').trim().slice(0, 5);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { error: 'time must be HH:MM' };
  const minutes = Number(p.minutes);
  if (!Number.isInteger(minutes) || minutes < 1) return { error: 'how long it lasts must be a number of minutes' };
  if (+time.slice(0, 2) * 60 + +time.slice(3, 5) + minutes > 1440) return { error: 'it has to end by midnight' };
  const title = String(p.title || '').trim();
  if (!title) return { error: 'it needs a name' };
  if (title.length > MAX_SLOT_TITLE) return { error: 'the name must be ' + MAX_SLOT_TITLE + ' characters or fewer' };
  const id = p.id == null || p.id === '' ? null : Number(p.id);
  if (id !== null && (!Number.isInteger(id) || id < 1)) return { error: 'unknown slot' };
  return { id, rockId, person: w.who, weekday, time, minutes, title };
}

export function validateSlotId(p) {
  const id = Number(p.id);
  return Number.isInteger(id) && id >= 1 ? { id } : { error: 'unknown slot' };
}
