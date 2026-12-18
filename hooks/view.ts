import type {
  CodexSession,
  Dismissed,
  Entry,
  Limits,
  Tool,
  Window,
} from '../types';
import {
  byPriority,
  MOST_SESSIONS,
  STALLED_MS,
  SUCCEEDED,
  TOOLS,
} from './collect';
import { wrap } from './layout';
import { describe, NEAR_PERCENT } from './limits';

// What every host draws from the polls' state: which sessions get a cell,
// their headers, prompt and entry rows, the limits and the notes above.

const PROMPT_LINES = 2;
// Rows one call, output or thought may take; Codex's replies wrap whole.
const MOST_ROWS = 3;
// A running session's log quiet this long says so.
const QUIET_SHOWN_MS = 10_000;
const LIMITS_GAP = '   ';

export type Shown = CodexSession & { tool: Tool };

// What a host outside Claude Code draws: the sessions that get a cell, the
// running ones that do not, and what the pane shows above them.
export type View = {
  list: Shown[];
  unseen: Shown[];
  limits: { [tool in Tool]: Limits | null };
  used: Tool[];
  names: { [threadId: string]: string };
  problem: string;
};
export type Row = { kind: Entry['kind']; text: string; isFirst: boolean };
export type LimitText = { window: Window; text: string; gap: string };

export const quiet = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (seconds < 60) return `${seconds}s`;

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
};

// Finished ages redraw on the minute tick: no seconds, they would stand.
const ago = (ms: number) => (ms < 60_000 ? 'just now' : `${quiet(ms)} ago`);

// Cuts text to `room` columns with an ellipsis.
export const fit = (text: string, room: number) => {
  const chars = [...text];

  return chars.length <= room
    ? text
    : `${chars
        .slice(0, Math.max(1, room - 1))
        .join('')
        .trimEnd()}…`;
};

// The prompt's rows and the word that toggles it, when the closed prompt
// hides some: closed, its first lines cut at the edge; open, all of it
// wrapped, as far as `most` rows go. The word ends the last row; an open
// prompt whose last row has no room for it goes without.
export const promptRows = (
  prompt: string,
  width: number,
  most: number,
  isOpen: boolean,
) => {
  const lines = prompt.split('\n').filter((line) => line.trim() !== '');
  const isLong = (line: string) => [...line].length > width;
  const canOpen =
    lines.length > PROMPT_LINES || lines.slice(0, PROMPT_LINES).some(isLong);
  const all = isOpen ? lines.flatMap((line) => wrap(line, width)) : lines;
  const rows = all.slice(0, most);
  const isCut = all.length > most;

  const word = isOpen ? 'less' : 'more';
  const last = [...(rows[rows.length - 1] ?? '')];
  const hasRoom = !isOpen || isCut || last.length < width - word.length;
  const toggle = canOpen && hasRoom ? word : '';
  const shown = rows.map((row, at) => {
    const isLast = at === rows.length - 1;
    const room = isLast && toggle ? width - toggle.length - 1 : width;
    const chars = [...row];

    return chars.length > room || (isLast && isCut)
      ? `${chars.slice(0, room - 1).join('')}…`
      : row;
  });

  return { rows: shown, toggle };
};

// A CLI's limits show once it ran an agent here, or when one nears its end.
// Its windows share a row when they fit, else take one each.
export const limitRows = (
  all: { [tool in Tool]: Limits | null },
  ran: Tool[],
  width: number,
  now: number,
): LimitText[][] =>
  TOOLS.flatMap((tool) => {
    const windows = all[tool]?.windows ?? [];
    const isNear = windows.some(
      (one) => one.usedPercent >= NEAR_PERCENT && one.resetsAt > now,
    );
    if (windows.length === 0 || (!ran.includes(tool) && !isNear)) return [];

    const texts = windows.map(
      (one, at) => `${at === 0 ? `${tool} ` : ''}${describe(one, now)}`,
    );
    const isOneLine = [...texts.join(LIMITS_GAP)].length <= width;
    const shown = windows.map((window, at) => ({
      window,
      text: texts[at] ?? '',
      gap: isOneLine && at > 0 ? LIMITS_GAP : '',
    }));

    return isOneLine ? [shown] : shown.map((one) => [one]);
  });

// The last `room` rows of the entries, each wrapped to `width`; wraps from
// the end only as far as the cell shows.
export const tailRows = (entries: Entry[], width: number, room: number) => {
  const rows: Row[] = [];
  for (let i = entries.length - 1; i >= 0 && rows.length < room; i--) {
    const entry = entries[i];
    if (!entry) continue;

    const all = wrap(entry.text, width);
    const most = entry.kind === 'say' ? all.length : MOST_ROWS;
    const cut = all.length > most;
    const kept = all.slice(0, most);
    if (cut) kept[most - 1] = `${kept[most - 1]?.slice(0, -1)}…`;
    const parts = kept.map((text, at) => ({
      kind: entry.kind,
      text,
      isFirst: at === 0,
    }));
    rows.unshift(...parts);
  }

  return rows.slice(-room);
};

export type Status = {
  word: string;
  wait: string;
  isStalled: boolean;
  color: 'yellow' | 'green' | 'red';
  isFaded: boolean;
};

// A session header's state and color. A run that ended in trouble says
// how, in red; one that succeeded fades, so running ones lead. A running
// one whose log went quiet says for how long: a stuck agent stands out.
export const status = (session: CodexSession, now: number): Status => {
  const { isDone, activity } = session;
  const ms = now - session.mtimeMs;
  const ended = { wait: '', isStalled: false };
  if (isDone && activity === SUCCEEDED) {
    const word = `done ${ago(ms)}`;

    return { ...ended, word, color: 'green', isFaded: true };
  }
  if (isDone) {
    const word = `${activity} ${ago(ms)}`;

    return { ...ended, word, color: 'red', isFaded: false };
  }

  const wait = ms < QUIET_SHOWN_MS ? '' : `(quiet ${quiet(ms)})`;
  const isStalled = ms >= STALLED_MS;

  return { word: activity, wait, isStalled, color: 'yellow', isFaded: false };
};

// The Agent tool's subagents are told apart from `claude -p` runs.
export const labelOf = (session: Shown) =>
  session.tool === 'claude' && session.path.includes('/subagents/')
    ? 'subagent'
    : session.tool;

// Lines under the limits: a lasting opencode problem, and the running
// sessions that got no cell.
export const notesOf = (problem: string, unseen: number) => [
  ...(problem ? [`opencode sessions not shown: ${problem}`] : []),
  ...(unseen === 1 ? ['1 more running session not shown'] : []),
  ...(unseen > 1 ? [`${unseen} more running sessions not shown`] : []),
];

// A dismissed session, finished or stalled, comes back once it writes
// again: each CLI can resume a session in place.
const isShown = (session: CodexSession, gone: Dismissed[]) =>
  session.isOurs === true &&
  !gone.some(
    (one) => one.path === session.path && session.mtimeMs <= one.mtimeMs,
  );

// The sessions that get a cell, at most `most`, and the running ones that
// do not. Running, then the newest, get a cell; each keeps its place.
export const pick = (
  stores: Shown[],
  gone: Dismissed[],
  most = MOST_SESSIONS,
) => {
  const shown = stores.filter((one) => isShown(one, gone));
  const newest = [...shown].sort(byPriority).slice(0, most);
  const list = shown.filter((one) => newest.includes(one));
  const unseen = shown.filter((one) => !one.isDone && !list.includes(one));

  return { list, unseen };
};
