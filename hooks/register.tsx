import { atom, read, update } from 'claude-code';
import type { Hook, Register, RenderInput } from 'claude-code';

import type {
  CodexSession,
  Dismissed,
  Entry,
  Launch,
  Limits,
  Tool,
  Window,
} from '../types';
import { grid, wrap } from './layout';
import {
  describe,
  fromClaude,
  fromOpencode,
  lastLimits,
  NEAR_PERCENT,
} from './limits';
import * as cc from './claude';
import * as oc from './opencode';
import { firstNewline, parseLine, utf8Length } from './rollout';
import type { Parsed } from './rollout';

const PANE = 'subagents';
const TITLE = 'Subagents';
const POLL_MS = 1000;
const CHUNK = 4 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const MOST_SESSIONS = 6;
const MOST_ENTRIES = 300;
const PROMPT_LINES = 2;
// Entry rows an open prompt leaves below it.
const OPEN_ENTRY_ROWS = 2;
// Columns a header keeps for what its session does, however narrow.
const MIN_WORD = 4;
// Columns before a header's text: the spinner, or the `n: ` the engine
// draws ahead of a Button with a hotkey.
const LEAD = 3;
// Rows one call, output or thought may take; Codex's replies wrap whole.
const MOST_ROWS = 3;
// A Claude agent found finished longer ago than this was never shown here.
const DONE_READ_MS = 30_000;
// How a done session that met no trouble ended.
const SUCCEEDED = 'succeeded';
// A running session's log quiet this long says so; this long, in red.
const QUIET_SHOWN_MS = 10_000;
const STALLED_MS = 3 * 60_000;
// How a Codex run ended that went quiet with no process holding its rollout:
// killed mid-turn, it wrote no end. A new write brings it back.
const LOST = 'lost';
// The holder of a stalled rollout is asked at most this often.
const LOST_CHECK_MS = 15_000;
const LIMITS_GAP = '   ';
// Each CLI's limits in this order, and its rows in the pane.
const TOOLS: Tool[] = ['codex', 'claude', 'opencode'];
// opencode asks its Console over the network: it must not hold the poll.
const OPENCODE_LIMITS_MS = 15_000;
// Thoughts and output share the quiet gray; italic tells a thought apart
// where a theme draws no color.
const STYLES = {
  say: {},
  think: { color: 'gray', italic: true },
  call: { color: 'cyan' },
  output: { color: 'gray' },
} as const;
// A limit window this full draws bold: a quiet step before red.
const WARN_PERCENT = 75;
// The newest token_count sits near a rollout's end.
const LIMITS_TAIL = 256 * 1024;
// Codex writes its first line a moment after the command starts, or after a
// background command already returned.
const GRACE_MS = 30_000;
const CODEX_RE = /\bcodex\b/;
// Only a run: reading opencode's config or models starts no session.
const OPENCODE_RE = /\bopencode\s+run\b/;
// Prints the Claude and opencode session ids in the environment of the Codex
// process that holds the rollout ($1) open: Claude's commands inherit the
// first, opencode's the second. "-" for one it lacks, nothing when no
// process holds the rollout.
const OWNER_SH = `
for p in $(pgrep codex); do
  for fd in /proc/$p/fd/*; do
    [ "$(readlink "$fd")" = "$1" ] || continue
    e=/proc/$p/environ
    c=$(tr '\\0' '\\n' < "$e" | sed -n 's/^CLAUDE_CODE_SESSION_ID=//p')
    o=$(tr '\\0' '\\n' < "$e" | sed -n 's/^OPENCODE_SESSION_ID=//p')
    echo "\${c:--} \${o:--}"
    exit
  done
done`;

// Change a tag when its value's fields change: a reload keeps old values.
const sessions = atom({ plugin: 'open-pane', key: 'sessions' } as const, [], {
  shape: 'sessions-7',
});
const startedAt = atom({ plugin: 'open-pane', key: 'startedAt' } as const, 0, {
  shape: 'startedAt-1',
});
const limits = atom({ plugin: 'open-pane', key: 'limits' } as const, null, {
  shape: 'limits-1',
});
const claudeLimits = atom(
  { plugin: 'open-pane', key: 'claudeLimits' } as const,
  null,
  { shape: 'claudeLimits-1' },
);
const opencodeLimits = atom(
  { plugin: 'open-pane', key: 'opencodeLimits' } as const,
  null,
  { shape: 'opencodeLimits-1' },
);
const opencodeProblem = atom(
  { plugin: 'open-pane', key: 'opencodeProblem' } as const,
  '',
  { shape: 'opencodeProblem-1' },
);
const used = atom({ plugin: 'open-pane', key: 'used' } as const, [], {
  shape: 'used-1',
});
// Written once a minute so the reset countdowns redraw.
const minute = atom({ plugin: 'open-pane', key: 'minute' } as const, 0, {
  shape: 'minute-1',
});
// Thread names Codex keeps for named threads, by thread id.
// Written every second while a session runs, for its spinner and timer.
const second = atom({ plugin: 'open-pane', key: 'second' } as const, 0, {
  shape: 'second-1',
});
// Paths of the sessions whose whole prompt the person opened by a click.
const expanded = atom({ plugin: 'open-pane', key: 'expanded' } as const, [], {
  shape: 'expanded-1',
});
// The finished sessions the person dismissed by a click, as last written
// then: one that writes again, resumed, shows again.
const dismissed = atom({ plugin: 'open-pane', key: 'dismissed' } as const, [], {
  shape: 'dismissed-2',
});
const names = atom(
  { plugin: 'open-pane', key: 'names' } as const,
  {},
  {
    shape: 'names-1',
  },
);
const launches = atom({ plugin: 'open-pane', key: 'launches' } as const, [], {
  shape: 'launches-2',
});
const opencode = atom({ plugin: 'open-pane', key: 'opencode' } as const, [], {
  shape: 'opencode-2',
});
const claude = atom({ plugin: 'open-pane', key: 'claude' } as const, [], {
  shape: 'claude-2',
});

type Engine = Parameters<Hook<'session.start'>>[0];
type Found = { path: string; size: number; mtimeMs: number };

const pad = (n: number) => String(n).padStart(2, '0');

// Codex files a rollout under the local date the session started on.
const dayDirs = (root: string, now: number): string[] =>
  [now, now - DAY_MS].map((ms) => {
    const d = new Date(ms);
    const month = pad(d.getMonth() + 1);

    return `${root}/${d.getFullYear()}/${month}/${pad(d.getDate())}`;
  });

const findRollouts = async ($: Engine, root: string, since: number) => {
  const found: Found[] = [];
  for (const dir of dayDirs(root, Date.now())) {
    const list = await $.fs.list(dir).catch(() => []);
    for (const entry of list) {
      const isRollout =
        entry.kind === 'file' && /^rollout-.*\.jsonl$/.test(entry.name);
      if (isRollout && entry.mtimeMs >= since) {
        found.push({ path: `${dir}/${entry.name}`, ...entry });
      }
    }
  }

  return found;
};

const fresh = (file: Found): CodexSession => ({
  id: file.path.replace(/\.jsonl$/, '').slice(-8),
  path: file.path,
  threadId: '',
  model: '',
  effort: '',
  cwd: '',
  prompt: '',
  entries: [],
  isDone: false,
  activity: 'starting',
  isOurs: undefined,
  isSkipping: false,
  offset: 0,
  mtimeMs: file.mtimeMs,
});

// True or false when the holding process says whose it is, else undefined.
const isOwnedBy = async ($: Engine, path: string, owners: cc.Owners) => {
  const { stdout } = await $.process
    .run(['sh', '-c', OWNER_SH, 'owner', path])
    .catch(() => ({ stdout: '' }));
  const owner = stdout.trim();
  if (owner === '') return undefined;

  const [claude = '', opencode = ''] = owner
    .split(' ')
    .map((one) => (one === '-' ? '' : one));

  return cc.isOwner({ claude, opencode }, owners);
};

// This session, the `claude` runs it owns (a Codex they start is its too)
// and its opencode sessions.
const ownersOf = async ($: Engine, self: string): Promise<cc.Owners> => {
  const runs = (await read($, claude)).map((one) => one.threadId);

  return {
    claude: new Set([self, ...runs].filter((id) => id !== '')),
    opencode: new Set((await read($, opencode)).map((one) => one.threadId)),
  };
};

// Running sessions first, then the most recently written: a finished one
// keeps its cell until a running or newer session needs it.
const byPriority = (a: CodexSession, b: CodexSession) =>
  Number(a.isDone) - Number(b.isDone) || b.mtimeMs - a.mtimeMs;

// What a store keeps: every running session, and finished ones while they
// rank among the first MOST_SESSIONS. The pane counts running ones it has
// no cell for.
const kept = <T extends CodexSession>(list: T[]) =>
  [...list]
    .sort(byPriority)
    .filter((one, at) => !one.isDone || at < MOST_SESSIONS);

const isLaunched = (startedAt: number, list: Launch[], tool: Launch['tool']) =>
  list.some(
    (one) =>
      one.tool === tool &&
      startedAt >= one.from &&
      (one.to === 0 || startedAt <= one.to + GRACE_MS),
  );

const apply = (
  session: CodexSession,
  text: string,
  list: Launch[],
  parse: (line: string) => Parsed | Parsed[],
): CodexSession => {
  // Over 40 lines: one pass over the lines, each kind sets its own fields.
  const added: Entry[] = [];
  let { threadId, cwd, prompt, isDone, activity, isOurs } = session;
  let { model, effort } = session;
  for (const parsed of text.split('\n').flatMap((line) => parse(line))) {
    if (parsed?.kind === 'entries') {
      added.push(...parsed.entries);
      // A done session stays done, and keeps how it ended, until a prompt.
      if (!isDone) activity = parsed.activity;
    }
    if (parsed?.kind === 'meta') {
      threadId = parsed.threadId;
      cwd = parsed.cwd;
      // A rollout no process holds open any more: Claude's if it began
      // during a Claude tool call that runs Codex.
      isOurs ??= isLaunched(parsed.startedAt, list, 'codex');
    }
    if (parsed?.kind === 'model') {
      model = parsed.model;
      effort = parsed.effort;
    }
    if (parsed?.kind === 'prompt') prompt = parsed.text;
    if (parsed?.kind === 'prompt') {
      isDone = false;
      activity = 'starting';
    }
    if (parsed?.kind === 'done') {
      isDone = true;
      activity = parsed.outcome ?? SUCCEEDED;
    }
  }
  const entries = [...session.entries, ...added].slice(-MOST_ENTRIES);

  const changed = {
    threadId,
    model,
    effort,
    cwd,
    prompt,
    isDone,
    activity,
    isOurs,
  };

  return { ...session, ...changed, entries };
};

const skipLine = async ($: Engine, session: CodexSession, length: number) => {
  const { base64 } = await $.fs.read(session.path, {
    as: 'bytes',
    offset: session.offset,
    length,
  });
  const at = firstNewline(base64);
  if (at < 0) return { ...session, offset: session.offset + length };

  const note: Entry = { kind: 'output', text: '(skipped a line over 4 MiB)' };
  const entries = [...session.entries, note].slice(-MOST_ENTRIES);

  return {
    ...session,
    offset: session.offset + at + 1,
    isSkipping: false,
    entries,
  };
};

const readNew = async (
  $: Engine,
  session: CodexSession,
  file: Found,
  list: Launch[],
  owners: cc.Owners,
  parse: (line: string) => Parsed | Parsed[] = parseLine,
) => {
  let next = { ...session, mtimeMs: file.mtimeMs };
  if (next.isOurs === undefined) {
    next.isOurs = await isOwnedBy($, file.path, owners);
  }
  while (next.offset < file.size && next.isOurs !== false) {
    const length = Math.min(file.size - next.offset, CHUNK);
    if (next.isSkipping) {
      next = await skipLine($, next, length);
      continue;
    }

    const chunk = await $.fs.read(file.path, { offset: next.offset, length });
    const end = chunk.lastIndexOf('\n');
    if (end < 0 && length === CHUNK) next = { ...next, isSkipping: true };
    if (end < 0) {
      if (length < CHUNK) break;
      continue;
    }

    const whole = chunk.slice(0, end + 1);
    const offset = next.offset + utf8Length(whole);
    next = apply({ ...next, offset }, whole, list, parse);
  }

  return next;
};

const lostChecked = new Map<string, number>();

// A running rollout quiet past the stall mark that no process holds open:
// its Codex is gone. A failed check says nothing.
const markLost = async ($: Engine, session: CodexSession) => {
  const now = await $.clock.now();
  const isStalled =
    !session.isDone &&
    session.isOurs === true &&
    now - session.mtimeMs >= STALLED_MS;
  const last = lostChecked.get(session.path) ?? 0;
  if (!isStalled || now - last < LOST_CHECK_MS) return session;

  lostChecked.set(session.path, now);
  const { stdout } = await $.process
    .run(['sh', '-c', OWNER_SH, 'owner', session.path])
    .catch(() => ({ stdout: '?' }));

  return stdout.trim() === ''
    ? { ...session, isDone: true, activity: LOST }
    : session;
};

const poll = async (
  $: Engine,
  root: string,
  since: number,
  sessionId: string,
) => {
  const found = await findRollouts($, root, since);
  const known = await read($, sessions);
  const list = await read($, launches);
  const owners = await ownersOf($, sessionId);
  const updated = await Promise.all(
    found.map(async (file) => {
      const session =
        known.find((one) => one.path === file.path) ?? fresh(file);
      const isNew = file.size > session.offset && session.isOurs !== false;
      if (!isNew) return markLost($, session);

      const isLost = session.isDone && session.activity === LOST;
      const base = isLost
        ? { ...session, isDone: false, activity: 'starting' }
        : session;

      return readNew($, base, file, list, owners);
    }),
  );
  const isSame =
    updated.length === known.length &&
    updated.every((one) => known.includes(one));
  if (isSame) return;

  // Sessions found not ours stay listed, unread, so they are not read again.
  const theirs = updated.filter((one) => one.isOurs === false);
  // Cells go in start order (the path holds the start time), so a write does
  // not move a session to another cell.
  const newest = kept(updated.filter((one) => one.isOurs !== false)).sort(
    (a, b) => (a.path < b.path ? 1 : -1),
  );
  await update($, sessions, () => [...newest, ...theirs]);
};

// A failure that lasts until the person fixes it: the pane names it.
class Lasting extends Error {}

const sqlite = async ($: Engine, db: string, sql: string) => {
  const ran = await $.process
    .run(['sqlite3', '-readonly', '-json', db, sql])
    .catch(() => {
      throw new Lasting('sqlite3 could not run, is it on PATH?');
    });
  if (ran.exitCode === 0) return ran.stdout;

  const problem = oc.lastingProblem(ran.stderr);
  throw problem ? new Lasting(problem) : new Error(ran.stderr);
};

// A poll that passed clears the problem; one that failed for a passing
// reason leaves it as it was, so a single failure shows nothing.
const noteProblem = async ($: Engine, polled: Promise<boolean | void>) => {
  const problem = await polled.then(
    (asked) => (asked === false ? undefined : ''),
    (error) => (error instanceof Lasting ? error.message : undefined),
  );
  const known = await read($, opencodeProblem);
  if (problem !== undefined && problem !== known) {
    await update($, opencodeProblem, () => problem);
  }
};

// shortcut: Claude's by launch window alone, so an opencode session the person
// starts by hand while Claude runs opencode shows too; tag runs if that bites.
const pollOpencode = async ($: Engine, db: string, since: number) => {
  const list = await read($, launches);
  const known = await read($, opencode);
  const now = Date.now();
  const isLaunching = list.some(
    (one) =>
      one.tool === 'opencode' && (one.to === 0 || now - one.to < GRACE_MS),
  );
  // No sqlite3 run each second for a session that never ran opencode. False:
  // the database was not asked, so a problem with it stays as it was.
  if (!isLaunching && known.every((one) => one.isDone)) return false;

  const rows = oc.parseJson<oc.SessionRow>(
    await sqlite($, db, oc.sessionsSql(since)),
  );
  const ours = rows.filter((row) =>
    isLaunched(row.time_created, list, 'opencode'),
  );
  const updated = await Promise.all(
    ours.map(async (row) => {
      const session =
        known.find((one) => one.threadId === row.id) ?? oc.fresh(row);
      if (session.mtimeMs === row.time_updated) return session;

      const sql = oc.partsSql(row.id, session.offset);
      const parts = oc.parseJson<oc.PartRow>(await sqlite($, db, sql));

      return oc.apply(session, row, parts, MOST_ENTRIES);
    }),
  );
  const isSame =
    updated.length === known.length &&
    updated.every((one) => known.includes(one));
  if (isSame) return;

  const newest = kept(updated).sort((a, b) =>
    a.threadId < b.threadId ? 1 : -1,
  );
  await update($, opencode, () => newest);
};

const isRecent = (one: { isDone: boolean; mtimeMs: number }, now: number) =>
  !one.isDone || now - one.mtimeMs < DONE_READ_MS;

// A source is read while it runs or shortly after; a run whose process ended
// is done once the rest of its transcript is read.
const readClaude = async (
  $: Engine,
  session: CodexSession,
  source: cc.Source,
  owners: cc.Owners,
) => {
  const isSame =
    source.size <= session.offset && source.isDone === session.isDone;
  if (isSame) return session;

  const parse = cc.parseClaudeLine;
  const read = await readNew($, session, source, [], owners, parse);
  const activity = source.isDone ? SUCCEEDED : read.activity;

  return { ...read, isDone: source.isDone, activity };
};

const pollClaude = async ($: Engine, home: string, since: number) => {
  const self = await $.session.id();
  const known = await read($, claude);
  const owners = await ownersOf($, self);
  const io: cc.Io = {
    list: (path) => $.fs.list(path),
    read: (path) => $.fs.read(path),
    stat: (path) => $.fs.stat(path),
    run: (argv) => $.process.run(argv),
  };
  const runs = [...owners.claude];
  const found = await cc.findSources(
    io,
    home,
    self,
    since,
    owners.opencode,
    runs,
  );
  const now = Date.now();
  const isKnown = (path: string) => known.some((one) => one.path === path);
  const sources = found.filter(
    (one) => isRecent(one, now) || isKnown(one.path),
  );
  sources.push(...(await cc.endedSources(io, known, sources)));

  const updated = await Promise.all(
    sources.map((source) => {
      const session =
        known.find((one) => one.path === source.path) ?? cc.fresh(source);

      return readClaude($, session, source, owners);
    }),
  );
  const left = kept(updated);
  const isSame =
    left.length === known.length && left.every((one) => known.includes(one));
  if (!isSame) await update($, claude, () => left);
};

// A dismissed session, finished or stalled, comes back once it writes
// again: each CLI can resume a session in place.
const isShown = (session: CodexSession, gone: Dismissed[]) =>
  session.isOurs === true &&
  !gone.some(
    (one) => one.path === session.path && session.mtimeMs <= one.mtimeMs,
  );

type Shown = CodexSession & { tool: Tool };

const everyone = async ($: Engine): Promise<Shown[]> => {
  const of = (tool: Tool) => (one: CodexSession) => ({ ...one, tool });

  return [
    ...(await read($, sessions)).map(of('codex')),
    ...(await read($, opencode)).map(of('opencode')),
    ...(await read($, claude)).map(of('claude')),
  ];
};

const tick = async ($: Engine) => {
  const list = await everyone($);
  const isRunning = list.some((one) => one.isOurs === true && !one.isDone);
  if (isRunning) await update($, second, () => Math.floor(Date.now() / 1000));
};

let limitsSource = '';
let isAskingOpencode = false;
let namesSource = 0;

// session_index.jsonl: one line per rename, the last for a thread wins.
const pollNames = async ($: Engine, file: string) => {
  const stat = await $.fs.stat(file).catch(() => undefined);
  if (!stat || stat.mtimeMs === namesSource) return;

  namesSource = stat.mtimeMs;
  const found: { [threadId: string]: string } = {};
  for (const line of (await $.fs.read(file)).split('\n')) {
    try {
      const { id, thread_name } = JSON.parse(line);
      if (id && thread_name) found[id] = thread_name;
    } catch {
      // A line Codex is still writing: the next change of the file has it.
    }
  }
  await update($, names, () => found);
};

// Sticky: a CLI's limits stay in view after its cells leave.
const pollUsed = async ($: Engine) => {
  const ran = {
    codex: await read($, sessions),
    opencode: await read($, opencode),
    claude: await read($, claude),
  };
  const known = await read($, used);
  const found = TOOLS.filter(
    (tool) =>
      !known.includes(tool) && ran[tool].some((one) => one.isOurs === true),
  );
  if (found.length > 0) await update($, used, (list) => [...list, ...found]);
};

// Before its first reply a session has no reading: the last one stays.
const pollClaudeLimits = async ($: Engine) => {
  const { rateLimits } = await $.session.usage();
  const found = fromClaude(rateLimits, Date.now());
  const known = await read($, claudeLimits);
  const isSame =
    JSON.stringify(found?.windows) === JSON.stringify(known?.windows);
  if (found && !isSame) await update($, claudeLimits, () => found);
};

// Only for a session that ran opencode: the call may start its service.
const pollOpencodeLimits = async ($: Engine) => {
  if (!(await read($, used)).includes('opencode')) return;

  const argv = ['opencode', 'api', 'experimental.usage.limits'];
  const ran = await $.process.run(argv, { timeoutMs: OPENCODE_LIMITS_MS });
  if (ran.exitCode !== 0) return;

  const found = fromOpencode(ran.stdout, Date.now());
  await update($, opencodeLimits, () => found);
};

// Not awaited: the second's poll goes on while opencode answers.
const askOpencode = ($: Engine) => {
  if (isAskingOpencode) return;

  isAskingOpencode = true;
  pollOpencodeLimits($)
    .catch(() => {})
    .finally(() => {
      isAskingOpencode = false;
    });
};

// Codex limits are the account's: any session's newest rollout has them.
const pollLimits = async ($: Engine, root: string) => {
  const now = Math.floor(Date.now() / 60_000);
  if ((await read($, minute)) !== now) {
    await update($, minute, () => now);
    askOpencode($);
  }

  const all = await findRollouts($, root, 0);
  const newest = all.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
  const source = newest ? `${newest.path}:${newest.mtimeMs}` : '';
  if (!newest || source === limitsSource) return;

  limitsSource = source;
  const offset = Math.max(0, newest.size - LIMITS_TAIL);
  const tail = await $.fs.read(newest.path, {
    offset,
    length: newest.size - offset,
  });
  const found = lastLimits(tail);
  if (found) await update($, limits, () => found);
};

const quiet = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (seconds < 60) return `${seconds}s`;

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
};

// Finished ages redraw on the minute tick: no seconds, they would stand.
const ago = (ms: number) => (ms < 60_000 ? 'just now' : `${quiet(ms)} ago`);

// Cuts text to `room` columns with an ellipsis.
const fit = (text: string, room: number) => {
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
const promptRows = (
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

type Row = { kind: Entry['kind']; text: string; isFirst: boolean };
type LimitText = { window: Window; text: string; gap: string };

// A CLI's limits show once it ran an agent here, or when one nears its end.
// Its windows share a row when they fit, else take one each.
const limitRows = (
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
const tailRows = (entries: Entry[], width: number, room: number) => {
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

// A window in force goes bold, then red, as it fills; one past its reset
// is dim, however full it was when last seen.
const limitStyle = (window: Window, now: number) =>
  window.resetsAt <= now
    ? { dimColor: true }
    : {
        color:
          window.usedPercent >= NEAR_PERCENT ? ('red' as const) : undefined,
        bold: window.usedPercent >= WARN_PERCENT,
      };

type Status = {
  word: string;
  wait: string;
  isStalled: boolean;
  color: 'yellow' | 'green' | 'red';
  isFaded: boolean;
};

// A session header's state and color. A run that ended in trouble says
// how, in red; one that succeeded fades, so running ones lead. A running
// one whose log went quiet says for how long: a stuck agent stands out.
const status = (session: CodexSession, now: number): Status => {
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
const labelOf = (session: Shown) =>
  session.tool === 'claude' && session.path.includes('/subagents/')
    ? 'subagent'
    : session.tool;

// Lines under the limits: a lasting opencode problem, and the running
// sessions that got no cell.
const notesOf = (problem: string, unseen: number) => [
  ...(problem ? [`opencode sessions not shown: ${problem}`] : []),
  ...(unseen === 1 ? ['1 more running session not shown'] : []),
  ...(unseen > 1 ? [`${unseen} more running sessions not shown`] : []),
];

type Elements = ReturnType<Engine['ui']['resolve']>;

// What every cell of one drawing shares: its measures and the state read.
type CellView = {
  elements: Elements;
  now: number;
  opened: string[];
  named: { [threadId: string]: string };
  stores: Shown[];
  list: Shown[];
  width: number;
  height: number;
  padding: number;
};

const drawCell = ($: Engine, view: CellView, session: Shown) => {
  // Over 40 lines: one cell's header, prompt and entries share its measures.
  const { now, opened, named, stores, list, padding } = view;
  const { width: cellWidth, height: cellHeight } = view;
  const { Box, Text, Button } = view.elements;
  // VS Code and the mobile apps draw no Client: a still dot stands in.
  const Client = 'Client' in view.elements ? view.elements.Client : undefined;
  const model = [session.model, session.effort].filter(Boolean).join(' ');
  const isOpen = opened.includes(session.path);
  const most = isOpen
    ? Math.max(PROMPT_LINES, cellHeight - 1 - OPEN_ENTRY_ROWS)
    : PROMPT_LINES;
  const { rows: prompt, toggle: hint } = promptRows(
    session.prompt,
    cellWidth - padding - 2,
    most,
    isOpen,
  );
  const toggle = () =>
    update($, expanded, (list) =>
      list.includes(session.path)
        ? list.filter((one) => one !== session.path)
        : [...list, session.path],
    );
  const room = Math.max(1, cellHeight - 1 - prompt.length);
  const rows = tailRows(session.entries, cellWidth - padding - 2, room);
  const { word, wait, isStalled, color, isFaded } = status(session, now);
  const waited = wait && (
    <Text color={isStalled ? 'red' : undefined}> {wait}</Text>
  );
  // A narrow cell cuts what the session does before which session it is.
  const name = named[session.threadId] ?? session.id;
  const label = labelOf(session);
  const fixed = [...[label, wait, name].filter(Boolean).join(' ')].length + 1;
  const said = fit(
    word,
    Math.max(MIN_WORD, cellWidth - padding - LEAD - fixed),
  );
  const dismiss = () =>
    update($, dismissed, (list) => [
      ...list.filter(({ path }) => stores.some((one) => one.path === path)),
      { path: session.path, mtimeMs: session.mtimeMs },
    ]);
  const canDismiss = session.isDone || isStalled;
  const title = (
    <Text bold={!isFaded} color={color} wrap="truncate-end">
      {label} {said}
      {waited} {name}
      {model && ` [${model}]`} {session.cwd.split('/').pop()}
    </Text>
  );

  return (
    <Box
      flexDirection="column"
      width={cellWidth}
      height={cellHeight}
      overflow="hidden"
      paddingRight={padding}
    >
      <Box flexDirection="row" height={1}>
        {!canDismiss && (
          <Box width={LEAD}>
            {Client ? (
              <Client key={`spin-${session.path}`} module="./spinner.ts" />
            ) : (
              <Text color="yellow">•</Text>
            )}
          </Box>
        )}
        {canDismiss ? (
          // The engine draws its hotkey ahead, `n: `: the dismiss hint.
          <Button
            key={`dismiss-${session.path}`}
            plain
            hotkey={String(list.indexOf(session) + 1)}
            label={`Dismiss ${label} ${name}`}
            onPress={dismiss}
          >
            {title}
          </Button>
        ) : (
          title
        )}
      </Box>
      {prompt.map((line, at) => (
        <Button key={`prompt-${session.path}-${at}`} plain onPress={toggle}>
          <Text italic dimColor={isFaded}>
            {at === 0 ? '> ' : '  '}
            {line}
            {at === prompt.length - 1 && hint && <Text dimColor> {hint}</Text>}
          </Text>
        </Button>
      ))}
      {rows.map((row) => (
        <Text {...STYLES[row.kind]} dimColor={isFaded} wrap="truncate-end">
          {row.isFirst && row.kind === 'call' ? '$ ' : '  '}
          {row.text}
        </Text>
      ))}
    </Box>
  );
};

const renderPane = async ($: Engine, e: RenderInput<'Pane'>) => {
  // Over 40 lines: the cells share the measures of the pane's one tree.
  const elements = $.ui.resolve(e);
  const { Box, Text } = elements;
  await read($, second);
  const opened = await read($, expanded);
  const now = Date.now();
  const stores = await everyone($);
  const gone = await read($, dismissed);
  const shown = stores.filter((one) => isShown(one, gone));
  // Running, then the newest, get a cell; each keeps its place among them.
  const newest = [...shown].sort(byPriority).slice(0, MOST_SESSIONS);
  const list = shown.filter((one) => newest.includes(one));
  const unseen = shown.filter((one) => !one.isDone && !list.includes(one));
  const all = {
    codex: await read($, limits),
    claude: await read($, claudeLimits),
    opencode: await read($, opencodeLimits),
  };
  const ran = await read($, used);
  const named = await read($, names);
  const problem = await read($, opencodeProblem);
  const notes = notesOf(problem, unseen.length);
  await read($, minute);
  // The tree fits the body exactly: it never scrolls, so the limits and
  // each session's header and prompt stay in view, the newest entries below.
  const width = e.props.bodyColumns;
  const height = Math.max(4, e.props.scroll.bodyRows);
  const header = limitRows(all, ran, width, now);
  const free = height - header.length - notes.length;
  const { columns, rows } = grid(list.length, width, free);
  const cellWidth = Math.floor(width / columns);
  // A blank row between rows of cells keeps each session's rows together.
  const cellHeight = Math.floor((free - (rows - 1)) / rows);
  const padding = columns > 1 ? 2 : 0;

  const view: CellView = {
    elements,
    now,
    opened,
    named,
    stores,
    list,
    width: cellWidth,
    height: cellHeight,
    padding,
  };
  const cell = (session: Shown) => drawCell($, view, session);

  const lines = Array.from({ length: rows }, (_, row) =>
    list.slice(row * columns, (row + 1) * columns),
  );

  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      {header.map((row) => (
        <Box flexDirection="row">
          {row.map(({ window, text, gap }) => (
            <Text {...limitStyle(window, now)} wrap="truncate-end">
              {gap}
              {text}
            </Text>
          ))}
        </Box>
      ))}
      {notes.map((note) => (
        <Text dimColor wrap="truncate-end">
          {note}
        </Text>
      ))}
      {list.length === 0 && (
        <Text dimColor>
          No agents yet. When Claude runs Codex, opencode or claude -p, or
          starts a subagent, it shows here.
        </Text>
      )}
      <Box flexDirection="column" gap={1}>
        {lines.map((line) => (
          <Box flexDirection="row">{line.map(cell)}</Box>
        ))}
      </Box>
    </Box>
  );
};

export const register: Register = (on) => {
  // Over 40 lines: the module's hooks, each short, in one list.
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'open-pane',
      description: 'Show the agents this session started',
    });
    const home = (await $.env.get('HOME')) ?? '';
    const root = `${home}/.codex/sessions`;
    const data = (await $.env.get('XDG_DATA_HOME')) || `${home}/.local/share`;
    const db = `${data}/opencode/opencode.db`;
    if ((await read($, startedAt)) === 0) {
      await update($, startedAt, () => Date.now());
    }
    const since = await read($, startedAt);

    let isPolling = false;
    $.clock.every(POLL_MS, async () => {
      if (isPolling) return;
      isPolling = true;
      // Read each time: /clear goes on under a new id, with no session.start.
      const sessionId = await $.session.id().catch(() => '');
      await Promise.all([
        poll($, root, since, sessionId),
        pollLimits($, root),
        pollClaudeLimits($).catch(() => {}),
        pollUsed($),
        tick($),
        pollNames($, `${home}/.codex/session_index.jsonl`),
        // No sqlite3 or no opencode: the pane says so once opencode runs.
        noteProblem($, pollOpencode($, db, since)).catch(() => {}),
        pollClaude($, home, since).catch(() => {}),
      ]).finally(() => {
        isPolling = false;
      });
    });

    return next(e);
  });

  on('tool.call', async ($, e, next) => {
    const command = e.tool === 'Bash' ? e.command : '';
    const isCodex = CODEX_RE.test(command) || /codex/i.test(e.tool);
    const tool = OPENCODE_RE.test(command) ? 'opencode' : 'codex';
    if (tool === 'codex' && !isCodex) return next(e);

    const launch: Launch = { from: Date.now(), to: 0, tool };
    const { from } = launch;
    await update($, launches, (list) => [...list, launch]);
    const ran = await next(e);
    await update($, launches, (list) =>
      list.map((one) => (one.from === from ? { ...one, to: Date.now() } : one)),
    );

    return ran;
    // A failed launch record must never block or rerun the tool call.
  }).catch(($, e, next) => next(e));

  on('command.run', { command: 'open-pane' }, async ($) => {
    await $.ui.open({ id: PANE, title: TITLE });

    return { text: 'Subagents pane opened.' };
  });

  on('ui.render', { component: 'Pane', requestId: PANE }, renderPane);
};
