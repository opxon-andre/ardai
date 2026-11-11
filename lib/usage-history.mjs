import { readJson, writeJsonAtomic } from './util.mjs';
import { withFileLock } from './file-lock.mjs';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
// Fixed-size round-robin archives. Store interval sums, never averages of sums.
export const ARCHIVES = [
  { step: 5 * MINUTE, slots: 577 },
  { step: HOUR, slots: 745 },
  { step: DAY, slots: 367 },
];
export const RANGES = {
  day: { duration: DAY, archive: 0, label: '1 Tag' },
  week: { duration: 7 * DAY, archive: 1, label: '1 Woche' },
  month: { duration: 30 * DAY, archive: 1, label: '1 Monat' },
  'six-months': { duration: 183 * DAY, archive: 2, label: '6 Monate' },
  year: { duration: 365 * DAY, archive: 2, label: '1 Jahr' },
};
const FIELDS = ['fresh', 'cached', 'output'];
const zero = () => ({ fresh: 0, cached: 0, output: 0 });
const values = (u = {}) => Object.fromEntries(FIELDS.map((k) => [k, Math.max(0, Number(u[k]) || 0)]));
const withTotal = (u) => ({ ...u, input: u.fresh + u.cached, total: u.fresh + u.cached + u.output });

function transact(file, update) {
  return withFileLock(file, () => {
    const data = readJson(file, null);
    const result = update(data);
    if (result.changed) writeJsonAtomic(file, result.data);
    return result.value;
  }, 'Verbrauchsdaten werden gerade aktualisiert. Bitte erneut versuchen.');
}

function check(data) {
  if (data && data.version !== 1) throw new Error('Unbekannte Version der Verbrauchshistorie.');
}

function summary(data, raw = {}) {
  const display = {}, totals = {};
  for (const [name, family] of Object.entries(data.families)) {
    totals[name] = { ...withTotal(family.total), final: raw[name]?.final !== false };
    const count = Object.fromEntries(FIELDS.map((k) => [k, Math.max(0, family.total[k] - family.baseline[k])]));
    display[name] = { ...withTotal(count), final: totals[name].final, since: family.resetAt || data.startedAt, reset: Boolean(family.resetAt) };
  }
  return { startedAt: data.startedAt, updatedAt: data.updatedAt, totals, display };
}

// First observation only establishes a baseline: no old log data is imported.
export function sampleUsage(file, observation, names, now = Date.now()) {
  return transact(file, (stored) => {
    const raw = typeof observation === 'function' ? observation() : observation;
    names ||= Object.keys(raw);
    check(stored);
    const data = stored || { version: 1, startedAt: now, updatedAt: now, families: {} };
    let changed = !stored;
    for (const name of new Set([...names, ...Object.keys(raw)])) {
      const current = values(raw[name]);
      let family = data.families[name];
      if (!family) {
        data.families[name] = { observed: current, observedRuns: raw[name]?.runs || 0, total: zero(), baseline: zero(), resetAt: null, archives: ARCHIVES.map(() => []) };
        changed = true;
        continue;
      }
      // Observations are collected under the writer lock, so a second UI cannot
      // overwrite a newer sample. Apply final corrections to provisional usage.
      const removedLogs = (raw[name]?.runs || 0) < family.observedRuns;
      changed ||= family.observedRuns !== (raw[name]?.runs || 0) || FIELDS.some((key) => current[key] !== family.observed[key]);
      const delta = zero();
      for (const key of FIELDS) {
        delta[key] = removedLogs ? 0 : Math.max(-family.total[key], current[key] - family.observed[key]);
        family.observed[key] = current[key];
        family.total[key] += delta[key];
      }
      family.observedRuns = raw[name]?.runs || 0;
      if (!FIELDS.some((key) => delta[key] !== 0) && !removedLogs) continue;
      changed = true;
      ARCHIVES.forEach(({ step, slots }, index) => {
        const bucket = Math.floor(now / step), slot = bucket % slots;
        const amount = withTotal(delta).total;
        if (amount < 0) {
          let remaining = -amount;
          // A final usage report can correct an earlier provisional estimate.
          // Correct recent buckets instead of plotting negative consumption.
          family.archives[index].filter((entry) => entry && entry[0] > bucket - slots)
            .sort((a, b) => b[0] - a[0]).forEach((entry) => {
              const correction = Math.min(remaining, entry[1]);
              entry[1] -= correction; remaining -= correction;
            });
          return;
        }
        if (!amount) return;
        let entry = family.archives[index][slot];
        if (!entry || entry[0] !== bucket) entry = family.archives[index][slot] = [bucket, 0];
        entry[1] += amount;
      });
    }
    if (changed) data.updatedAt = now;
    return { data, changed, value: summary(data, raw) };
  });
}

export function resetUsage(file, name, now = Date.now()) {
  return transact(file, (data) => {
    check(data);
    if (!data || !Object.hasOwn(data.families, name)) throw new Error('Unbekannte Agentenfamilie.');
    const family = data.families[name];
    family.baseline = { ...family.total };
    family.resetAt = now;
    return { data, changed: true, value: summary(data) };
  });
}

export function usageSeries(file, range = 'day', now = Date.now()) {
  if (!Object.hasOwn(RANGES, range)) throw new Error('Unbekannter Zeitraum.');
  const data = readJson(file, null);
  check(data);
  const { duration, archive, label } = RANGES[range], { step, slots } = ARCHIVES[archive];
  const endBucket = Math.floor(now / step), startBucket = Math.floor((now - duration) / step);
  const series = Object.entries(data?.families || {}).map(([name, family]) => ({
    name, total: withTotal(family.total),
    points: Array.from({ length: endBucket - startBucket + 1 }, (_, i) => {
      const bucket = startBucket + i, entry = family.archives[archive][bucket % slots];
      return [bucket * step, entry?.[0] === bucket ? entry[1] : 0];
    }),
  }));
  return { range, label, step, from: now - duration, to: now, startedAt: data?.startedAt || null, series };
}
