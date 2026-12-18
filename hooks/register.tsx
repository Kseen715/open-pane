import { atom, read, update } from 'claude-code';
import type { Hook, Register, RenderInput } from 'claude-code';

import type { CodexSession, Entry, Launch } from '../types';
import { grid, wrap } from './layout';
import { describe, lastLimits } from './limits';
import * as oc from './opencode';
import { firstNewline, parseLine, utf8Length } from './rollout';

const PANE = 'subagents';
const TITLE = 'Subagents';
const POLL_MS = 1000;
const CHUNK = 4 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const MOST_SESSIONS = 6;
const MOST_ENTRIES = 300;
const PROMPT_LINES = 2;
// Rows one call, output or thought may take; Codex's replies wrap whole.
const MOST_ROWS = 3;
// A finished session stays in view this long after its last write.
const DONE_SHOWN_MS = 30_000;
const LIMITS_GAP = '   ';
const COLORS = {
  say: undefined,
  think: 'gray',
  call: 'cyan',
  output: 'gray',
} as const;
// The newest token_count sits near a rollout's end.
const LIMITS_TAIL = 256 * 1024;
// Codex writes its first line a moment after the command starts, or after a
// background command already returned.
const GRACE_MS = 30_000;
const CODEX_RE = /\bcodex\b/;
// Only a run: reading opencode's config or models starts no session.
const OPENCODE_RE = /\bopencode\s+run\b/;
// Prints the Claude session id in the environment of the Codex process that
// holds the rollout ($1) open: Claude's commands inherit it, a terminal's do
// not. Prints "none" for a holder without one, nothing when none holds it.
const OWNER_SH = `
for p in $(pgrep codex); do
  for fd in /proc/$p/fd/*; do
    [ "$(readlink "$fd")" = "$1" ] || continue
    id=$(tr '\\0' '\\n' < /proc/$p/environ |
      sed -n 's/^CLAUDE_CODE_SESSION_ID=//p')
    echo "\${id:-none}"
    exit
  done
done`;

// Change a tag when its value's fields change: a reload keeps old values.
const sessions = atom({ plugin: 'open-pane', key: 'sessions' } as const, [], {
  shape: 'sessions-6',
});
const startedAt = atom({ plugin: 'open-pane', key: 'startedAt' } as const, 0, {
  shape: 'startedAt-1',
});
const limits = atom({ plugin: 'open-pane', key: 'limits' } as const, null, {
  shape: 'limits-1',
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
  shape: 'opencode-1',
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
const isOwnedBy = async ($: Engine, path: string, sessionId: string) => {
  const { stdout } = await $.process
    .run(['sh', '-c', OWNER_SH, 'owner', path])
    .catch(() => ({ stdout: '' }));
  const owner = stdout.trim();

  return owner === '' ? undefined : owner === sessionId;
};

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
): CodexSession => {
  // Over 40 lines: one pass over the lines, each kind sets its own fields.
  const added: Entry[] = [];
  let { threadId, cwd, prompt, isDone, activity, isOurs } = session;
  let { model, effort } = session;
  for (const line of text.split('\n')) {
    const parsed = parseLine(line);
    if (parsed?.kind === 'entries') {
      added.push(...parsed.entries);
      activity = parsed.activity;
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
    if (parsed?.kind === 'done') isDone = true;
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
  sessionId: string,
) => {
  let next = { ...session, mtimeMs: file.mtimeMs };
  if (next.isOurs === undefined) {
    next.isOurs = await isOwnedBy($, file.path, sessionId);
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
    next = apply({ ...next, offset }, whole, list);
  }

  return next;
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
  const updated = await Promise.all(
    found.map((file) => {
      const session =
        known.find((one) => one.path === file.path) ?? fresh(file);
      const isNew = file.size > session.offset && session.isOurs !== false;

      return isNew ? readNew($, session, file, list, sessionId) : session;
    }),
  );
  const isSame =
    updated.length === known.length &&
    updated.every((one) => known.includes(one));
  if (isSame) return;

  // Sessions found not ours stay listed, unread, so they are not read again.
  const theirs = updated.filter((one) => one.isOurs === false);
  // The most recently written keep a cell; cells go in start order (the path
  // holds the start time), so a write does not move a session to another cell.
  const newest = updated
    .filter((one) => one.isOurs !== false)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MOST_SESSIONS)
    .sort((a, b) => (a.path < b.path ? 1 : -1));
  await update($, sessions, () => [...newest, ...theirs]);
};

const sqlite = async ($: Engine, db: string, sql: string) => {
  const ran = await $.process.run(['sqlite3', '-readonly', '-json', db, sql]);
  if (ran.exitCode !== 0) throw new Error(ran.stderr);

  return ran.stdout;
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
  // No sqlite3 run each second for a session that never ran opencode.
  if (!isLaunching && known.every((one) => one.isDone)) return;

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

  const newest = updated
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MOST_SESSIONS)
    .sort((a, b) => (a.threadId < b.threadId ? 1 : -1));
  await update($, opencode, () => newest);
};

const isShown = (session: CodexSession, now: number) =>
  session.isOurs === true &&
  (!session.isDone || now - session.mtimeMs < DONE_SHOWN_MS);

const tick = async ($: Engine) => {
  const list = [...(await read($, sessions)), ...(await read($, opencode))];
  const now = Date.now();
  const isRunning = list.some((one) => isShown(one, now) && !one.isDone);
  const isLeaving = list.some((one) => isShown(one, now) && one.isDone);
  if (isRunning || isLeaving)
    await update($, second, () => Math.floor(Date.now() / 1000));
};

let limitsSource = '';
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

// Limits are the account's: any Codex session's newest rollout has them.
const pollLimits = async ($: Engine, root: string) => {
  const now = Math.floor(Date.now() / 60_000);
  if ((await read($, minute)) !== now) await update($, minute, () => now);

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

// How long the log has been quiet: a long wait on one step stands out.
const quiet = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));

  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m`;
};

// The prompt's rows: closed, its first non-empty lines cut at the edge;
// open, all of it wrapped, as far as `most` rows go.
const promptRows = (
  prompt: string,
  width: number,
  most: number,
  isOpen: boolean,
): string[] => {
  const lines = prompt.split('\n').filter((line) => line.trim() !== '');
  const rows = isOpen
    ? lines.flatMap((line) => wrap(line, width))
    : lines.map((line) =>
        [...line].length > width
          ? `${[...line].slice(0, width - 1).join('')}…`
          : line,
      );
  const kept = rows.slice(0, most);
  const isCut = rows.length > most || (!isOpen && lines.length > most);
  if (isCut && kept.length > 0) {
    const last = [...(kept[kept.length - 1] ?? '')];
    kept[kept.length - 1] = `${last.slice(0, width - 1).join('')}…`;
  }

  return kept;
};

type Row = { kind: Entry['kind']; text: string; isFirst: boolean };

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

const renderPane = async ($: Engine, e: RenderInput<'Pane'>) => {
  // Over 40 lines: the cells share the measures of the pane's one tree.
  const elements = $.ui.resolve(e);
  const { Box, Text, Button } = elements;
  // VS Code and the mobile apps draw no Client: a still dot stands in.
  const Client = 'Client' in elements ? elements.Client : undefined;
  await read($, second);
  const opened = await read($, expanded);
  const now = Date.now();
  const all = [...(await read($, sessions)), ...(await read($, opencode))];
  const list = all.filter((one) => isShown(one, now)).slice(0, MOST_SESSIONS);
  const account = await read($, limits);
  const named = await read($, names);
  await read($, minute);
  // The tree fits the body exactly: it never scrolls, so the limits and
  // each session's header and prompt stay in view, the newest entries below.
  const width = e.props.bodyColumns;
  const height = Math.max(4, e.props.scroll.bodyRows);
  const windows = account?.windows ?? [];
  const texts = windows.map((one) => describe(one, now));
  const together = texts.join(LIMITS_GAP);
  const isOneLine = [...together].length <= width;
  const free =
    height - (isOneLine ? Math.min(1, windows.length) : windows.length);
  const { columns, rows } = grid(list.length, width, free);
  const cellWidth = Math.floor(width / columns);
  const cellHeight = Math.floor(free / rows);
  const padding = columns > 1 ? 1 : 0;

  const state = (session: CodexSession) =>
    session.isDone
      ? 'done'
      : `${session.activity} ${quiet(now - session.mtimeMs)}`;

  const cell = (session: CodexSession) => {
    const model = [session.model, session.effort].filter(Boolean).join(' ');
    const isOpen = opened.includes(session.path);
    const prompt = promptRows(
      session.prompt,
      cellWidth - padding - 2,
      isOpen ? Math.max(1, cellHeight - 2) : PROMPT_LINES,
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

    return (
      <Box
        flexDirection="column"
        width={cellWidth}
        height={cellHeight}
        overflow="hidden"
        paddingRight={padding}
      >
        <Box flexDirection="row" height={1}>
          {!session.isDone && (
            <Box width={2}>
              {Client ? (
                <Client key={`spin-${session.path}`} module="./spinner.ts" />
              ) : (
                <Text color="yellow">•</Text>
              )}
            </Box>
          )}
          <Text
            bold
            color={session.isDone ? 'green' : 'yellow'}
            wrap="truncate-end"
          >
            {state(session)} {named[session.threadId] ?? session.id}
            {model && ` [${model}]`} {session.cwd.split('/').pop()}
          </Text>
        </Box>
        {prompt.map((line, at) => (
          <Button key={`prompt-${session.path}-${at}`} plain onPress={toggle}>
            <Text italic>
              {at === 0 ? '> ' : '  '}
              {line}
            </Text>
          </Button>
        ))}
        {rows.map((row) => (
          <Text color={COLORS[row.kind]} wrap="truncate-end">
            {row.isFirst && row.kind === 'call' ? '$ ' : '  '}
            {row.text}
          </Text>
        ))}
      </Box>
    );
  };

  const lines = Array.from({ length: rows }, (_, row) =>
    list.slice(row * columns, (row + 1) * columns),
  );

  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      <Box flexDirection={isOneLine ? 'row' : 'column'}>
        {windows.map((one, at) => (
          <Text
            color={one.usedPercent >= 90 ? 'red' : undefined}
            dimColor={one.resetsAt <= now}
            wrap="truncate-end"
          >
            {isOneLine && at > 0 ? LIMITS_GAP : ''}
            {texts[at]}
          </Text>
        ))}
      </Box>
      {list.length === 0 && (
        <Text dimColor>
          No running Codex or opencode sessions started by this session.
        </Text>
      )}
      {lines.map((line) => (
        <Box flexDirection="row">{line.map(cell)}</Box>
      ))}
    </Box>
  );
};

export const register: Register = (on) => {
  // Over 40 lines: the module's hooks, each short, in one list.
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'open-pane',
      description: 'Show the Codex and opencode sessions this session started',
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
        tick($),
        pollNames($, `${home}/.codex/session_index.jsonl`),
        // No sqlite3 or no opencode: the pane shows Codex alone.
        pollOpencode($, db, since).catch(() => {}),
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
