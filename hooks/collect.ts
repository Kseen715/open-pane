import type { CodexSession, Entry, Launch, Limits, Tool } from '../types';
import { fromOpencode, lastLimits } from './limits';
import * as cc from './claude';
import * as oc from './opencode';
import { firstNewline, parseLine, utf8Length } from './rollout';
import type { Parsed } from './rollout';

// The polls every host runs once a second: the Claude Code mod through $,
// the Codex status line and the opencode plugin through node:fs. A host
// hands in what it reads and runs with (Io) and where it keeps what it found
// (Store), and the ids of its own session (Owners).

const CHUNK = 4 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MOST_SESSIONS = 6;
const MOST_ENTRIES = 300;
// A Claude agent found finished longer ago than this was never shown here.
const DONE_READ_MS = 30_000;
// How a done session that met no trouble ended.
export const SUCCEEDED = 'succeeded';
// A running session's log quiet this long is stalled.
export const STALLED_MS = 3 * 60_000;
// How a Codex run ended that went quiet with no process holding its rollout:
// killed mid-turn, it wrote no end. A new write brings it back.
const LOST = 'lost';
// The holder of a stalled rollout is asked at most this often.
const LOST_CHECK_MS = 15_000;
export const TOOLS: Tool[] = ['codex', 'claude', 'opencode'];
// opencode asks its Console over the network: it must not hold the poll.
const OPENCODE_LIMITS_MS = 15_000;
// The newest token_count sits near a rollout's end.
const LIMITS_TAIL = 256 * 1024;
// Codex writes its first line a moment after the command starts, or after a
// background command already returned.
const GRACE_MS = 30_000;
// A launch found by its process began at most this long before the poll
// that saw it.
const SEEN_MS = 2000;
// Prints the Claude, opencode and Codex session ids in the environment of
// the Codex process that holds the rollout ($1) open: Claude's commands
// inherit the first, opencode's the second, Codex's the third. "-" for one
// it lacks, nothing when no process holds the rollout.
const OWNER_SH = `
for p in $(pgrep codex); do
  for fd in /proc/$p/fd/*; do
    [ "$(readlink "$fd")" = "$1" ] || continue
    e=/proc/$p/environ
    c=$(tr '\\0' '\\n' < "$e" | sed -n 's/^CLAUDE_CODE_SESSION_ID=//p')
    o=$(tr '\\0' '\\n' < "$e" | sed -n 's/^OPENCODE_SESSION_ID=//p')
    x=$(tr '\\0' '\\n' < "$e" | sed -n 's/^CODEX_THREAD_ID=//p')
    echo "\${c:--} \${o:--} \${x:--}"
    exit
  done
done`;

type Found = { path: string; size: number; mtimeMs: number };
type Ran = { stdout: string; stderr: string; exitCode: number };

// What a host reads and runs with.
export type Io = Omit<cc.Io, 'run'> & {
  readRange: (path: string, offset: number, length: number) => Promise<string>;
  // The bytes, base64: a text read cannot tell where a cut character began.
  readBase64: (path: string, offset: number, length: number) => Promise<string>;
  run: (argv: string[], timeoutMs?: number) => Promise<Ran>;
  now: () => Promise<number>;
};

// What the polls keep between seconds.
export type State = {
  sessions: CodexSession[];
  launches: Launch[];
  // opencode sessions in the same shape: path is opencode:<id>, offset the
  // last message seq read, threadId the opencode session id.
  opencode: CodexSession[];
  // Claude Code agents: path is the transcript, threadId the agent or
  // session id.
  claude: CodexSession[];
  // Codex's limits, from its newest rollout.
  limits: Limits | null;
  opencodeLimits: Limits | null;
  // Why opencode's sessions cannot be read, while that lasts; else ''.
  opencodeProblem: string;
  // The CLIs that ran an agent for this session, in the order seen.
  used: Tool[];
  minute: number;
  // Thread names Codex keeps for named threads, by thread id.
  names: { [threadId: string]: string };
};

export type Store = {
  read: <K extends keyof State>(key: K) => Promise<State[K]>;
  update: <K extends keyof State>(
    key: K,
    change: (value: State[K]) => State[K],
  ) => Promise<void>;
};

// Where a host finds what it polls, and from when.
export type Places = { home: string; root: string; db: string; since: number };

// The ids of the host's own session, per CLI; the rest is found.
export type Seed = { claude: string[]; opencode: string[]; codex: string[] };

const pad = (n: number) => String(n).padStart(2, '0');

// Codex files a rollout under the local date the session started on.
const dayDirs = (root: string, now: number): string[] =>
  [now, now - DAY_MS].map((ms) => {
    const d = new Date(ms);
    const month = pad(d.getMonth() + 1);

    return `${root}/${d.getFullYear()}/${month}/${pad(d.getDate())}`;
  });

const findRollouts = async (io: Io, root: string, since: number) => {
  const found: Found[] = [];
  for (const dir of dayDirs(root, Date.now())) {
    const list = await io.list(dir).catch(() => []);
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
const isOwnedBy = async (io: Io, path: string, owners: cc.Owners) => {
  const { stdout } = await io
    .run(['sh', '-c', OWNER_SH, 'owner', path])
    .catch(() => ({ stdout: '' }));
  const owner = stdout.trim();
  if (owner === '') return undefined;

  const [claude = '', opencode = '', codex = ''] = owner
    .split(' ')
    .map((one) => (one === '-' ? '' : one));

  return cc.isOwner({ claude, opencode, codex }, owners);
};

// The host's own sessions, the `claude` runs and Codex threads found its
// (a Codex they start is its too) and its opencode sessions.
export const ownersOf = async (
  store: Store,
  seed: Seed,
): Promise<cc.Owners> => {
  // The Codex store also lists rollouts found not ours, so they are not read
  // again; the other stores hold only the host's.
  const ids = async (key: 'claude' | 'opencode' | 'sessions') =>
    (await store.read(key))
      .filter((one) => key !== 'sessions' || one.isOurs === true)
      .map((one) => one.threadId);
  const set = (list: string[]) => new Set(list.filter((id) => id !== ''));

  return {
    claude: set([...seed.claude, ...(await ids('claude'))]),
    opencode: set([...seed.opencode, ...(await ids('opencode'))]),
    codex: set([...seed.codex, ...(await ids('sessions'))]),
  };
};

// Running sessions first, then the most recently written: a finished one
// keeps its cell until a running or newer session needs it.
export const byPriority = (a: CodexSession, b: CodexSession) =>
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
      // A rollout no process holds open any more: the host's if it began
      // during a tool call of the host that runs Codex.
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

const skipLine = async (io: Io, session: CodexSession, length: number) => {
  const base64 = await io.readBase64(session.path, session.offset, length);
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
  io: Io,
  session: CodexSession,
  file: Found,
  list: Launch[],
  owners: cc.Owners,
  parse: (line: string) => Parsed | Parsed[] = parseLine,
) => {
  let next = { ...session, mtimeMs: file.mtimeMs };
  if (next.isOurs === undefined) {
    next.isOurs = await isOwnedBy(io, file.path, owners);
  }
  while (next.offset < file.size && next.isOurs !== false) {
    const length = Math.min(file.size - next.offset, CHUNK);
    if (next.isSkipping) {
      next = await skipLine(io, next, length);
      continue;
    }

    const chunk = await io.readRange(file.path, next.offset, length);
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
const markLost = async (io: Io, session: CodexSession) => {
  const now = await io.now();
  const isStalled =
    !session.isDone &&
    session.isOurs === true &&
    now - session.mtimeMs >= STALLED_MS;
  const last = lostChecked.get(session.path) ?? 0;
  if (!isStalled || now - last < LOST_CHECK_MS) return session;

  lostChecked.set(session.path, now);
  const { stdout } = await io
    .run(['sh', '-c', OWNER_SH, 'owner', session.path])
    .catch(() => ({ stdout: '?' }));

  return stdout.trim() === ''
    ? { ...session, isDone: true, activity: LOST }
    : session;
};

export const pollCodex = async (
  io: Io,
  store: Store,
  where: Places,
  seed: Seed,
) => {
  const found = await findRollouts(io, where.root, where.since);
  const known = await store.read('sessions');
  const list = await store.read('launches');
  const owners = await ownersOf(store, seed);
  const updated = await Promise.all(
    found.map(async (file) => {
      const session =
        known.find((one) => one.path === file.path) ?? fresh(file);
      const isNew = file.size > session.offset && session.isOurs !== false;
      if (!isNew) return markLost(io, session);

      const isLost = session.isDone && session.activity === LOST;
      const base = isLost
        ? { ...session, isDone: false, activity: 'starting' }
        : session;

      return readNew(io, base, file, list, owners);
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
  await store.update('sessions', () => [...newest, ...theirs]);
};

// A failure that lasts until the person fixes it: the pane names it.
class Lasting extends Error {}

const sqlite = async (io: Io, db: string, sql: string) => {
  const ran = await io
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
const noteProblem = async (store: Store, polled: Promise<boolean | void>) => {
  const problem = await polled.then(
    (asked) => (asked === false ? undefined : ''),
    (error) => (error instanceof Lasting ? error.message : undefined),
  );
  const known = await store.read('opencodeProblem');
  if (problem !== undefined && problem !== known) {
    await store.update('opencodeProblem', () => problem);
  }
};

// shortcut: the host's by launch window alone, so an opencode session the
// person starts by hand while the host runs opencode shows too; tag runs if
// that bites.
const readOpencode = async (io: Io, store: Store, where: Places) => {
  const list = await store.read('launches');
  const known = await store.read('opencode');
  const now = Date.now();
  const isLaunching = list.some(
    (one) =>
      one.tool === 'opencode' && (one.to === 0 || now - one.to < GRACE_MS),
  );
  // No sqlite3 run each second for a session that never ran opencode. False:
  // the database was not asked, so a problem with it stays as it was.
  if (!isLaunching && known.every((one) => one.isDone)) return false;

  const { db, since } = where;
  const rows = oc.parseJson<oc.SessionRow>(
    await sqlite(io, db, oc.sessionsSql(since)),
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
      const parts = oc.parseJson<oc.PartRow>(await sqlite(io, db, sql));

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
  await store.update('opencode', () => newest);
};

// No sqlite3 or no opencode: the pane says so once opencode runs.
export const pollOpencode = (io: Io, store: Store, where: Places) =>
  noteProblem(store, readOpencode(io, store, where));

const isRecent = (one: { isDone: boolean; mtimeMs: number }, now: number) =>
  !one.isDone || now - one.mtimeMs < DONE_READ_MS;

// A source is read while it runs or shortly after; a run whose process ended
// is done once the rest of its transcript is read.
const readClaude = async (
  io: Io,
  session: CodexSession,
  source: cc.Source,
  owners: cc.Owners,
) => {
  const isSame =
    source.size <= session.offset && source.isDone === session.isDone;
  if (isSame) return session;

  const parse = cc.parseClaudeLine;
  const read = await readNew(io, session, source, [], owners, parse);
  const activity = source.isDone ? SUCCEEDED : read.activity;

  return { ...read, isDone: source.isDone, activity };
};

// `self` is the host's own Claude session, if the host is Claude Code: its
// subagents show, not its own transcript.
export const pollClaude = async (
  io: Io,
  store: Store,
  where: Places,
  seed: Seed,
  self = '',
) => {
  // Over 40 lines: finding, reading and keeping agents share their owners.
  const known = await store.read('claude');
  const owners = await ownersOf(store, seed);
  const runs = [...owners.claude];
  const found = await cc.findSources(
    io,
    where.home,
    self,
    where.since,
    owners.opencode,
    runs,
    owners.codex,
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

      return readClaude(io, session, source, owners);
    }),
  );
  // A finished run whose process ended is found no more: it stays, done,
  // until a running or newer session needs its cell.
  const gone = known.filter(
    (one) => one.isDone && !sources.some(({ path }) => path === one.path),
  );
  const left = kept([...updated, ...gone]);
  const isSame =
    left.length === known.length && left.every((one) => known.includes(one));
  if (!isSame) await store.update('claude', () => left);
};

let limitsSource = '';
let isAskingOpencode = false;
let namesSource = 0;

// session_index.jsonl: one line per rename, the last for a thread wins.
export const pollNames = async (io: Io, store: Store, file: string) => {
  const stat = await io.stat(file).catch(() => undefined);
  if (!stat || stat.mtimeMs === namesSource) return;

  namesSource = stat.mtimeMs;
  const found: { [threadId: string]: string } = {};
  for (const line of (await io.read(file)).split('\n')) {
    try {
      const { id, thread_name } = JSON.parse(line);
      if (id && thread_name) found[id] = thread_name;
    } catch {
      // A line Codex is still writing: the next change of the file has it.
    }
  }
  await store.update('names', () => found);
};

// Sticky: a CLI's limits stay in view after its cells leave.
export const pollUsed = async (store: Store) => {
  const ran = {
    codex: await store.read('sessions'),
    opencode: await store.read('opencode'),
    claude: await store.read('claude'),
  };
  const known = await store.read('used');
  const found = TOOLS.filter(
    (tool) =>
      !known.includes(tool) && ran[tool].some((one) => one.isOurs === true),
  );
  if (found.length > 0)
    await store.update('used', (list) => [...list, ...found]);
};

// Only for a session that ran opencode: the call may start its service.
const pollOpencodeLimits = async (io: Io, store: Store) => {
  if (!(await store.read('used')).includes('opencode')) return;

  const argv = ['opencode', 'api', 'experimental.usage.limits'];
  const ran = await io.run(argv, OPENCODE_LIMITS_MS);
  if (ran.exitCode !== 0) return;

  const found = fromOpencode(ran.stdout, Date.now());
  await store.update('opencodeLimits', () => found);
};

// Not awaited: the second's poll goes on while opencode answers.
const askOpencode = (io: Io, store: Store) => {
  if (isAskingOpencode) return;

  isAskingOpencode = true;
  pollOpencodeLimits(io, store)
    .catch(() => {})
    .finally(() => {
      isAskingOpencode = false;
    });
};

// Codex limits are the account's: any session's newest rollout has them.
export const pollLimits = async (io: Io, store: Store, root: string) => {
  const now = Math.floor(Date.now() / 60_000);
  if ((await store.read('minute')) !== now) {
    await store.update('minute', () => now);
    askOpencode(io, store);
  }

  const all = await findRollouts(io, root, 0);
  const newest = all.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
  const source = newest ? `${newest.path}:${newest.mtimeMs}` : '';
  if (!newest || source === limitsSource) return;

  limitsSource = source;
  const offset = Math.max(0, newest.size - LIMITS_TAIL);
  const tail = await io.readRange(newest.path, offset, newest.size - offset);
  const found = lastLimits(tail);
  if (found) await store.update('limits', () => found);
};

// A host with no hook on its own tool calls (Codex, opencode) finds its
// `opencode run` launches by their processes: one whose environment is the
// host's opens a launch, none closes it. A poll sees a run within a second
// of its start, before which opencode created no session.
export const pollLaunches = async (io: Io, store: Store, seed: Seed) => {
  const { stdout } = await io
    .run(['pgrep', '-f', 'opencode run'])
    .catch(() => ({ stdout: '' }));
  const pids = stdout.split('\n').filter(Boolean).map(Number);
  const owners = await ownersOf(store, seed);
  const origins = await cc.originsOf(io, pids);
  const isRunning = [...origins.values()].some((one) =>
    cc.isOwner(one, owners),
  );

  const now = Date.now();
  const list = await store.read('launches');
  const open = list.find((one) => one.tool === 'opencode' && one.to === 0);
  if (isRunning && !open) {
    const launch: Launch = { from: now - SEEN_MS, to: 0, tool: 'opencode' };
    await store.update('launches', (all) => [...all, launch]);
  }
  if (!isRunning && open) {
    await store.update('launches', (all) =>
      all.map((one) => (one === open ? { ...one, to: now } : one)),
    );
  }
};
