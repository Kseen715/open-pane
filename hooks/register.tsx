import { atom, read, update } from 'claude-code';
import type { Hook, Register, RenderInput } from 'claude-code';

import type { CodexSession, Launch, Window } from '../types';
import * as collect from './collect';
import { grid } from './layout';
import { fromClaude, NEAR_PERCENT } from './limits';
import {
  fit,
  labelOf,
  limitRows,
  notesOf,
  pick,
  promptRows,
  status,
  tailRows,
} from './view';
import type { Shown } from './view';

const PANE = 'subagents';
const TITLE = 'Subagents';
const POLL_MS = 1000;
const PROMPT_LINES = 2;
// Entry rows an open prompt leaves below it.
const OPEN_ENTRY_ROWS = 2;
// Columns a header keeps for what its session does, however narrow.
const MIN_WORD = 4;
// Columns before a header's text: the spinner, or the `n: ` the engine
// draws ahead of a Button with a hotkey.
const LEAD = 3;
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
const CODEX_RE = /\bcodex\b/;
// Only a run: reading opencode's config or models starts no session.
const OPENCODE_RE = /\bopencode\s+run\b/;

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

type Atom<K extends keyof collect.State> = {
  read: () => Promise<collect.State[K]>;
  update: (
    change: (value: collect.State[K]) => collect.State[K],
  ) => Promise<unknown>;
};

// The engine reads only an atom named where it is read: each key of the
// shared polls' state gets its own pair.
const atomsOf = ($: Engine): { [K in keyof collect.State]: Atom<K> } => ({
  // Over 40 lines: one short pair per key, a table.
  sessions: {
    read: () => read($, sessions),
    update: (change) => update($, sessions, change),
  },
  launches: {
    read: () => read($, launches),
    update: (change) => update($, launches, change),
  },
  opencode: {
    read: () => read($, opencode),
    update: (change) => update($, opencode, change),
  },
  claude: {
    read: () => read($, claude),
    update: (change) => update($, claude, change),
  },
  limits: {
    read: () => read($, limits),
    update: (change) => update($, limits, change),
  },
  opencodeLimits: {
    read: () => read($, opencodeLimits),
    update: (change) => update($, opencodeLimits, change),
  },
  opencodeProblem: {
    read: () => read($, opencodeProblem),
    update: (change) => update($, opencodeProblem, change),
  },
  used: {
    read: () => read($, used),
    update: (change) => update($, used, change),
  },
  minute: {
    read: () => read($, minute),
    update: (change) => update($, minute, change),
  },
  names: {
    read: () => read($, names),
    update: (change) => update($, names, change),
  },
});

// The engine refuses a module that hands $ to another: the shared polls get
// closures over it.
const ioOf = ($: Engine): collect.Io => ({
  list: (path) => $.fs.list(path),
  read: (path) => $.fs.read(path),
  readRange: (path, offset, length) => $.fs.read(path, { offset, length }),
  readBase64: async (path, offset, length) => {
    const read = await $.fs.read(path, { as: 'bytes', offset, length });

    return read.base64;
  },
  stat: (path) => $.fs.stat(path),
  run: (argv, timeoutMs) =>
    $.process.run(argv, timeoutMs ? { timeoutMs } : undefined),
  now: () => $.clock.now(),
});

const storeOf = ($: Engine): collect.Store => {
  const atoms = atomsOf($);

  return {
    read: (key) => atoms[key].read(),
    update: async (key, change) => {
      await atoms[key].update(change);
    },
  };
};

const tick = async ($: Engine) => {
  const list = await everyone($);
  const isRunning = list.some((one) => one.isOurs === true && !one.isDone);
  if (isRunning) await update($, second, () => Math.floor(Date.now() / 1000));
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

const everyone = async ($: Engine): Promise<Shown[]> => {
  const of = (tool: Shown['tool']) => (one: CodexSession) => ({ ...one, tool });

  return [
    ...(await read($, sessions)).map(of('codex')),
    ...(await read($, opencode)).map(of('opencode')),
    ...(await read($, claude)).map(of('claude')),
  ];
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
  // A narrow cell cuts what the session does before its model, and the edge
  // cuts which session it is: its cell number and prompt tell that too.
  const name = named[session.threadId] ?? session.id;
  const label = labelOf(session);
  const tag = model && `[${model}]`;
  const fixed = [...[label, wait, tag].filter(Boolean).join(' ')].length + 1;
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
      {waited}
      {tag && ` ${tag}`} {name} {session.cwd.split('/').pop()}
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
  const { list, unseen } = pick(stores, gone);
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
    const where = { home, root, db, since: await read($, startedAt) };
    const io = ioOf($);
    const store = storeOf($);

    let isPolling = false;
    $.clock.every(POLL_MS, async () => {
      if (isPolling) return;
      isPolling = true;
      // Read each time: /clear goes on under a new id, with no session.start.
      const sessionId = await $.session.id().catch(() => '');
      const seed = { claude: [sessionId], opencode: [], codex: [] };
      // Without its own id, no Claude agent can be told to be this session's.
      const claudeAgents = sessionId
        ? collect.pollClaude(io, store, where, seed, sessionId)
        : Promise.resolve();
      await Promise.all([
        collect.pollCodex(io, store, where, seed),
        collect.pollLimits(io, store, root),
        pollClaudeLimits($).catch(() => {}),
        collect.pollUsed(store),
        tick($),
        collect.pollNames(io, store, `${home}/.codex/session_index.jsonl`),
        collect.pollOpencode(io, store, where).catch(() => {}),
        claudeAgents.catch(() => {}),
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
