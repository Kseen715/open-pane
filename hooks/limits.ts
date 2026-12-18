import type { Limits, Window } from '../types';

// Codex writes the account's rate limits into every token_count event.
type RawWindow = {
  used_percent?: number;
  window_minutes?: number;
  resets_at?: number;
};
type Record = {
  timestamp?: string;
  type?: string;
  payload?: {
    type?: string;
    rate_limits?: { primary?: RawWindow; secondary?: RawWindow };
  };
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MINUTES = 24 * 60;

const window = (raw: RawWindow | undefined): Window | undefined =>
  raw?.used_percent === undefined || raw.resets_at === undefined
    ? undefined
    : {
        minutes: raw.window_minutes ?? 0,
        usedPercent: raw.used_percent,
        resetsAt: raw.resets_at * 1000,
      };

const parse = (line: string): Record | undefined => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

// The newest limits in a piece of a rollout, scanning from its end.
export const lastLimits = (text: string): Limits | undefined => {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]?.includes('"rate_limits"')) continue;

    const record = parse(lines[i] ?? '');
    const limits = record?.payload?.rate_limits;
    const windows = [window(limits?.primary), window(limits?.secondary)];
    const known = windows.filter((one) => one !== undefined);
    if (known.length > 0) {
      return { windows: known, at: Date.parse(record?.timestamp ?? '') };
    }
  }

  return undefined;
};

const pad = (n: number) => String(n).padStart(2, '0');

const span = (ms: number): string => {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  const days = Math.floor(minutes / DAY_MINUTES);
  const hours = Math.floor((minutes % DAY_MINUTES) / 60);
  if (days > 0) return `${days}d ${hours}h`;

  return `${hours}h ${pad(minutes % 60)}m`;
};

const label = (minutes: number): string =>
  minutes === 7 * DAY_MINUTES
    ? 'week'
    : minutes % 60 === 0
      ? `${minutes / 60}h`
      : `${minutes}m`;

// "5h 17%, resets 15:49 (in 1h 18m)"; a window past its reset shows reset.
export const describe = (one: Window, now: number): string => {
  const name = label(one.minutes);
  if (one.resetsAt <= now) return `${name}: reset since last seen`;

  const at = new Date(one.resetsAt);
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const isToday = at.toDateString() === new Date(now).toDateString();
  const when = isToday ? time : `${WEEKDAYS[at.getDay()]} ${time}`;

  return `${name} ${one.usedPercent}%, resets ${when} (in ${span(
    one.resetsAt - now,
  )})`;
};
