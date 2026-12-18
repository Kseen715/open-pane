import type { CodexSession, Entry } from '../types';
import type { Parsed } from './rollout';

// Claude Code agents: the Agent tool's subagents of this session (and of the
// `claude` runs it owns), and `claude` runs started from a command by Claude,
// by Codex or by opencode. Each writes a transcript under ~/.claude/projects;
// a running `claude` also has ~/.claude/sessions/<pid>.json.

type Found = { path: string; size: number; mtimeMs: number };
type Listed = { name: string; kind: string; size: number; mtimeMs: number };

// What the engine's $ does for this module: a hooks module hands $ to no
// other module, so register.tsx passes these.
export type Io = {
  list: (path: string) => Promise<Listed[]>;
  read: (path: string) => Promise<string>;
  stat: (path: string) => Promise<{ size: number; mtimeMs: number }>;
  run: (argv: string[]) => Promise<{ stdout: string }>;
};

const OUTPUT_LINES = 2;
const CALL_LINES = 3;
// Prints "<pid> <CLAUDE_CODE_SESSION_ID> <OPENCODE_SESSION_ID>
// <CODEX_THREAD_ID>" for each pid given, "-" for a variable the process
// lacks: whose command started it.
const ENV_SH = `
for p in "$@"; do
  e=/proc/$p/environ
  [ -r "$e" ] || continue
  c=$(tr '\\0' '\\n' < "$e" | sed -n 's/^CLAUDE_CODE_SESSION_ID=//p')
  o=$(tr '\\0' '\\n' < "$e" | sed -n 's/^OPENCODE_SESSION_ID=//p')
  x=$(tr '\\0' '\\n' < "$e" | sed -n 's/^CODEX_THREAD_ID=//p')
  echo "$p \${c:--} \${o:--} \${x:--}"
done`;

type Part = {
  type?: string;
  text?: string | null;
  thinking?: string | null;
  name?: string;
  input?: {
    command?: string;
    description?: string;
    prompt?: string;
    message?: string;
  };
  content?: string | { text?: string }[];
};
type Line = {
  type?: string;
  isMeta?: boolean;
  message?: { model?: string; content?: string | Part[] };
};

// One running `claude`, from its ~/.claude/sessions/<pid>.json.
export type Process = {
  pid: number;
  sessionId: string;
  cwd: string;
  startedAt: number;
  name?: string;
  status?: string;
  procStart?: string;
};

// The environment a `claude` was started with: who started it.
export type Origin = { claude: string; opencode: string; codex: string };

const lines = (text: string, most: number) =>
  text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .slice(0, most);

const entries = (
  kind: Entry['kind'],
  text: string,
  most: number,
  activity: string,
): Parsed => ({
  kind: 'entries',
  entries: lines(text, most).map((line) => ({ kind, text: line })),
  activity,
});

const partOf = (part: Part): Parsed => {
  if (part.type === 'text') {
    return entries('say', part.text ?? '', Infinity, 'writing');
  }
  if (part.type === 'thinking' && part.thinking) {
    return entries('think', part.thinking, Infinity, 'thinking');
  }
  if (part.type === 'tool_use') {
    const input = part.input ?? {};
    const what =
      input.command ??
      input.description ??
      input.prompt ??
      input.message ??
      JSON.stringify(input);
    const name = part.name ?? 'tool';

    return entries('call', `${name}: ${what}`, CALL_LINES, `running ${name}`);
  }
  if (part.type === 'tool_result') {
    const { content } = part;
    const text =
      typeof content === 'string'
        ? content
        : (content ?? []).map((one) => one.text ?? '').join('\n');

    return entries('output', text, OUTPUT_LINES, 'thinking');
  }

  return undefined;
};

// A transcript line as the pane's entries, prompt and model.
export const parseClaudeLine = (text: string): Parsed[] => {
  let line: Line;
  try {
    line = JSON.parse(text);
  } catch {
    return [];
  }

  const content = line.message?.content;
  if (line.type === 'user' && typeof content === 'string') {
    return line.isMeta ? [] : [{ kind: 'prompt', text: content }];
  }
  if (line.type !== 'user' && line.type !== 'assistant') return [];
  if (!Array.isArray(content)) return [];

  const parts = content.map(partOf);
  const model = line.message?.model;
  const isModel = line.type === 'assistant' && model && model !== '<synthetic>';

  return isModel ? [{ kind: 'model', model, effort: '' }, ...parts] : parts;
};

// shortcut: Claude Code hashes a folder name over 200 characters; such a
// folder's agents are not found. Read its own algorithm if that shows.
export const projectDir = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

// The Claude, opencode and Codex sessions that are this session's.
export type Owners = {
  claude: Set<string>;
  opencode: Set<string>;
  codex: Set<string>;
};

// Whether a process started with this environment is this session's. A
// process opencode started carries opencode's session id, and opencode's
// service keeps the environment of whoever started it: that id decides.
// Codex's daemon keeps a stale Claude id the same way, but a Claude session
// started inside Codex carries a stale Codex id: a Codex thread id only adds.
export const isOwner = (origin: Origin, owners: Owners) =>
  origin.opencode
    ? owners.opencode.has(origin.opencode)
    : owners.codex.has(origin.codex) || owners.claude.has(origin.claude);

// The session ids that are this session's: its own, those of the `claude`
// runs its commands started, and of runs those started in turn.
export const ownedIds = (
  seed: string[],
  processes: (Process & Origin)[],
  opencodeIds: Set<string>,
  codexIds = new Set<string>(),
): Set<string> => {
  const owned = new Set(seed);
  const owners = { claude: owned, opencode: opencodeIds, codex: codexIds };
  let isGrowing = true;
  while (isGrowing) {
    isGrowing = false;
    for (const one of processes) {
      if (owned.has(one.sessionId)) continue;

      if (isOwner(one, owners)) {
        owned.add(one.sessionId);
        isGrowing = true;
      }
    }
  }

  return owned;
};

export const parseOrigins = (stdout: string): Map<number, Origin> => {
  const found = new Map<number, Origin>();
  for (const line of stdout.split('\n')) {
    const [pid, claude, opencode, codex = '-'] = line.trim().split(' ');
    if (!pid || !claude || !opencode) continue;

    const value = (text: string) => (text === '-' ? '' : text);
    found.set(Number(pid), {
      claude: value(claude),
      opencode: value(opencode),
      codex: value(codex),
    });
  }

  return found;
};

const NO_ORIGIN: Origin = { claude: '', opencode: '', codex: '' };

// Who started each of these processes, by its environment.
export const originsOf = async (
  io: Io,
  pids: number[],
): Promise<Map<number, Origin>> => {
  if (pids.length === 0) return new Map();

  const ran = await io.run(['sh', '-c', ENV_SH, 'env', ...pids.map(String)]);

  return parseOrigins(ran.stdout);
};

// A process's environment never changes: read once per process.
const origins = new Map<string, Origin>();
const processKey = (one: Process) => `${one.pid}:${one.procStart ?? ''}`;

const readProcesses = async (io: Io, dir: string) => {
  const list = await io.list(dir).catch(() => []);
  const files = list.filter(
    (entry) => entry.kind === 'file' && /^\d+\.json$/.test(entry.name),
  );
  const read = await Promise.all(
    files.map(async (entry) => {
      try {
        return JSON.parse(await io.read(`${dir}/${entry.name}`)) as Process;
      } catch {
        // Written as the process starts or ends: the next poll reads it.
        return undefined;
      }
    }),
  );
  const processes = read.filter((one): one is Process => !!one?.sessionId);
  const unknown = processes.filter((one) => !origins.has(processKey(one)));
  if (unknown.length > 0) {
    const found = await originsOf(
      io,
      unknown.map((one) => one.pid),
    );
    for (const one of unknown) {
      origins.set(processKey(one), found.get(one.pid) ?? NO_ORIGIN);
    }
  }

  return processes.map((one) => ({
    ...one,
    ...(origins.get(processKey(one)) as Origin),
  }));
};

// A transcript the pane shows, with what the files around it say.
export type Source = Found & {
  name: string;
  threadId: string;
  cwd: string;
  isDone: boolean;
};

const agentsOf = async (
  io: Io,
  dir: string,
  cwd: string,
  since: number,
): Promise<Source[]> => {
  const list = await io.list(dir).catch(() => []);
  const transcripts = list.filter(
    (entry) =>
      entry.kind === 'file' &&
      /^agent-.*\.jsonl$/.test(entry.name) &&
      entry.mtimeMs >= since,
  );

  return Promise.all(
    transcripts.map(async (entry) => {
      const base = entry.name.replace(/\.jsonl$/, '');
      const meta = await io
        .read(`${dir}/${base}.meta.json`)
        .then((text) => JSON.parse(text))
        .catch(() => ({}));

      return {
        path: `${dir}/${entry.name}`,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        name: meta.description || base.slice(-8),
        threadId: base.replace(/^agent-/, ''),
        cwd,
        isDone: meta.finished === true,
      };
    }),
  );
};

const runOf = async (
  io: Io,
  projects: string,
  one: Process,
): Promise<Source | undefined> => {
  const path = `${projects}/${projectDir(one.cwd)}/${one.sessionId}.jsonl`;
  const stat = await io.stat(path).catch(() => undefined);
  if (!stat) return undefined;

  return {
    path,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    name: one.name || one.sessionId.slice(0, 8),
    threadId: one.sessionId,
    cwd: one.cwd,
    isDone: one.status === 'idle',
  };
};

// Known runs no longer found: their process ended. The rest of the
// transcript is still read, then they are done.
export const endedSources = async (
  io: Io,
  known: CodexSession[],
  found: Source[],
): Promise<Source[]> => {
  const ended = known.filter(
    (one) => !one.isDone && !found.some((source) => source.path === one.path),
  );

  return Promise.all(
    ended.map(async (one) => {
      const stat = await io.stat(one.path).catch(() => undefined);
      const size = stat?.size ?? one.offset;
      const mtimeMs = stat?.mtimeMs ?? one.mtimeMs;

      return { ...one, name: one.id, size, mtimeMs, isDone: true };
    }),
  );
};

// Every transcript of this session's Claude Code agents. `known` holds the
// runs found before, so a run started by one that has ended stays ours.
export const findSources = async (
  io: Io,
  home: string,
  self: string,
  since: number,
  opencodeIds: Set<string>,
  known: string[],
  codexIds = new Set<string>(),
): Promise<Source[]> => {
  const processes = await readProcesses(io, `${home}/.claude/sessions`);
  const seed = [self, ...known].filter((id) => id !== '');
  const owned = ownedIds(seed, processes, opencodeIds, codexIds);
  const projects = `${home}/.claude/projects`;
  const mine = processes.filter((one) => owned.has(one.sessionId));

  const runs = await Promise.all(
    mine
      .filter((one) => one.sessionId !== self && one.startedAt >= since)
      .map((one) => runOf(io, projects, one)),
  );
  const agents = await Promise.all(
    mine.map((one) => {
      const dir = `${projects}/${projectDir(one.cwd)}/${one.sessionId}`;

      return agentsOf(io, `${dir}/subagents`, one.cwd, since);
    }),
  );

  return [...runs.filter((one) => one !== undefined), ...agents.flat()];
};

export const fresh = (source: Source): CodexSession => ({
  id: source.name,
  path: source.path,
  threadId: source.threadId,
  model: '',
  effort: '',
  cwd: source.cwd,
  prompt: '',
  entries: [],
  isDone: false,
  activity: 'starting',
  isOurs: true,
  isSkipping: false,
  offset: 0,
  mtimeMs: source.mtimeMs,
});
