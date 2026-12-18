import { expect, test } from 'claude-code/testing';

const PANE = {
  plugin: 'open-pane',
  component: 'Pane',
  requestId: 'subagents',
  props: {
    title: 'Codex',
    isFocused: false,
    bodyColumns: 160,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
  viewport: { columns: 160, rows: 40 },
} as const;

const session = (id: string, isDone: boolean, effort = '') => ({
  id,
  path: `/r/${id}.jsonl`,
  threadId: `thread-${id}`,
  model: 'gpt-x',
  effort,
  cwd: '/p/repo',
  prompt: `task ${id}`,
  entries: [{ kind: 'call', text: 'exec: ls' }],
  isDone,
  activity: isDone ? 'succeeded' : 'running exec',
  isOurs: true,
  isSkipping: false,
  offset: 0,
  mtimeMs: Date.now(),
});

const STORED: { [key: string]: unknown } = {
  sessions: {
    shape: 'sessions-7',
    value: [session('aaaa', false), session('bbbb', true, 'high')],
  },
  names: { shape: 'names-1', value: { 'thread-aaaa': 'Named thread' } },
};

test('a cell shows state, name, model, effort and prompt', async ($, on) => {
  on('state.get', (_, e) => {
    const value = STORED[e.key];
    // A key never written is held at version 0.
    return { value: { value, version: value === undefined ? 0 : 1 } };
  });

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' });

  const running = await ui.find({ type: 'Text', text: /Named thread/ });
  expect(running?.text).toMatch(/running exec \[gpt-x\] Named thread repo/);
  const done = await ui.find({
    type: 'Text',
    text: /^codex done just now \[gpt-x high\] bbbb/,
  });
  expect(done?.text).toBe('codex done just now [gpt-x high] bbbb repo');
  expect((await ui.find({ type: 'Text', text: /task aaaa/ }))?.text).toBe(
    '> task aaaa',
  );
  await ui.unmount();
});

const mountWith = async (
  $: Parameters<Parameters<typeof test>[1]>[0],
  on: Parameters<Parameters<typeof test>[1]>[1],
  stored: { [key: string]: unknown },
) => {
  on('state.get', (_, e) => {
    const value = stored[e.key];
    return { value: { value, version: value === undefined ? 0 : 1 } };
  });

  return $.ui.mount({ ...PANE, surface: 'terminal' });
};

const OLD_DONE = { ...session('cccc', true), mtimeMs: Date.now() - 600_000 };

test('a finished session stays while there is room', async ($, on) => {
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [OLD_DONE] },
  });

  expect((await ui.find({ type: 'Text', text: /cccc/ }))?.text).toBe(
    'codex done 10m ago [gpt-x] cccc repo',
  );
  await ui.unmount();
});

test('running sessions take the cell of a finished one', async ($, on) => {
  // Six running sessions, older than it, take every cell.
  const running = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((id) => ({
    ...session(id, false),
    mtimeMs: Date.now() - 900_000,
  }));
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [...running, OLD_DONE] },
  });

  expect(await ui.find({ type: 'Text', text: /cccc/ })).toBe(undefined);
  expect(await ui.find({ type: 'Text', text: /r6/ })).not.toBe(undefined);
  await ui.unmount();
});

test('a run that ended in trouble says how', async ($, on) => {
  const stopped = { ...session('dddd', true), activity: 'interrupted' };
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [stopped] },
  });

  const header = await ui.find({ type: 'Text', text: /dddd/ });
  expect(header?.text).toBe('codex interrupted just now [gpt-x] dddd repo');
  await ui.unmount();
});

test('a running session quiet for minutes says so', async ($, on) => {
  const stuck = { ...session('eeee', false), mtimeMs: Date.now() - 200_000 };
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [stuck] },
  });

  const header = await ui.find({ type: 'Text', text: /eeee/ });
  expect(header?.text).toBe('codex running exec (quiet 3m) [gpt-x] eeee repo');
  await ui.unmount();
});

const LONG = { ...session('ffff', false), prompt: 'one\ntwo\nthree' };

test('a cut prompt offers more', async ($, on) => {
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [LONG] },
  });

  const last = await ui.find({ type: 'Text', text: /two/ });
  expect(last?.text).toBe('  two… more');
  await ui.unmount();
});

test('an open prompt offers less', async ($, on) => {
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [LONG] },
    expanded: { shape: 'expanded-1', value: [LONG.path] },
  });

  const last = await ui.find({ type: 'Text', text: /three/ });
  expect(last?.text).toBe('  three less');
  await ui.unmount();
});

test('a click on a finished header dismisses it', async ($, on) => {
  let gone: unknown;
  on('state.set', (_, e) => {
    if (e.key === 'dismissed') gone = e.value;
    return { value: { isSet: true, version: 2 } };
  });
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [OLD_DONE] },
  });

  await ui.press({ key: 'dismiss-/r/cccc.jsonl' });
  expect(gone).toEqual({
    shape: 'dismissed-2',
    value: [{ path: '/r/cccc.jsonl', mtimeMs: OLD_DONE.mtimeMs }],
  });
  await ui.unmount();
});

test('a dismissed session shows again once it writes again', async ($, on) => {
  const resumed = session('gggg', true);
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [OLD_DONE, resumed] },
    dismissed: {
      shape: 'dismissed-2',
      value: [
        { path: '/r/cccc.jsonl', mtimeMs: OLD_DONE.mtimeMs },
        { path: '/r/gggg.jsonl', mtimeMs: resumed.mtimeMs - 60_000 },
      ],
    },
  });

  expect(await ui.find({ type: 'Text', text: /cccc/ })).toBe(undefined);
  expect(await ui.find({ type: 'Text', text: /gggg/ })).not.toBe(undefined);
  await ui.unmount();
});

test('running sessions without a cell are counted', async ($, on) => {
  const running = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'].map((id) =>
    session(id, false),
  );
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: running },
  });

  const note = await ui.find({ type: 'Text', text: /not shown/ });
  expect(note?.text).toBe('1 more running session not shown');
  await ui.unmount();
});

test('a narrow cell cuts the activity, not the model', async ($, on) => {
  // Six sessions in 120 columns: three cells of 40, 35 for header text.
  const others = ['n1', 'n2', 'n3', 'n4', 'n5'].map((id) => session(id, false));
  const stuck = {
    ...session('bbbb2222', false),
    activity: 'running exec_command',
    mtimeMs: Date.now() - 240_000,
  };
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [...others, stuck] },
  });
  await ui.redraw({
    ...PANE.props,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 24 },
  });

  const header = (await ui.find({ type: 'Text', text: /bbbb2222/ }))?.text;
  expect(header).toMatch(/^codex running e… \(quiet 4m\) \[gpt-x\]/);
  expect((header ?? '').indexOf('[gpt-x]') + 7).toBeLessThanOrEqual(35);
  await ui.unmount();
});

test('a stalled header can be dismissed, by hotkey too', async ($, on) => {
  const stalled = { ...session('ssss', false), mtimeMs: Date.now() - 600_000 };
  const ui = await mountWith($, on, {
    sessions: { shape: 'sessions-7', value: [session('live', false), stalled] },
  });

  const button = await ui.find({ key: 'dismiss-/r/ssss.jsonl' });
  expect(button?.props.hotkey).toBe('2');
  expect(await ui.find({ key: 'dismiss-/r/live.jsonl' })).toBe(undefined);
  await ui.unmount();
});

test('a lasting opencode problem takes one line', async ($, on) => {
  const ui = await mountWith($, on, {
    opencodeProblem: {
      shape: 'opencodeProblem-1',
      value: 'sqlite3 could not run',
    },
  });

  const note = await ui.find({ type: 'Text', text: /opencode sessions/ });
  expect(note?.text).toBe('opencode sessions not shown: sqlite3 could not run');
  await ui.unmount();
});

const LIMITS = {
  shape: 'limits-1',
  value: {
    windows: [
      { minutes: 300, usedPercent: 39, resetsAt: Date.now() + 3_600_000 },
      { minutes: 10080, usedPercent: 39, resetsAt: Date.now() + 86_400_000 },
    ],
    at: 0,
  },
};

test('a click opens the prompt whole, a second closes it', async ($, on) => {
  let opened: unknown = { shape: 'expanded-1', value: [] };
  on('state.get', (_, e) => {
    const stored: { [key: string]: unknown } = { ...STORED, expanded: opened };
    const value = stored[e.key];
    return { value: { value, version: value === undefined ? 0 : 1 } };
  });
  on('state.set', (_, e) => {
    if (e.key === 'expanded') opened = e.value;
    return { value: { isSet: true, version: 2 } };
  });

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' });
  await ui.press({ key: 'prompt-/r/aaaa.jsonl-0' });
  expect(opened).toEqual({ shape: 'expanded-1', value: ['/r/aaaa.jsonl'] });
  await ui.press({ key: 'prompt-/r/aaaa.jsonl-0' });
  expect(opened).toEqual({ shape: 'expanded-1', value: [] });
  await ui.unmount();
});

const USED = { shape: 'used-1', value: ['codex'] };

test('both limits share one line when it fits', async ($, on) => {
  on('state.get', (_, e) => {
    const stored: { [key: string]: unknown } = {
      ...STORED,
      limits: LIMITS,
      used: USED,
    };
    const value = stored[e.key];
    return { value: { value, version: value === undefined ? 0 : 1 } };
  });

  const wide = await $.ui.mount({ ...PANE, surface: 'terminal' });
  const week = await wide.find({ type: 'Text', text: /week 39%/ });
  expect(week?.text.startsWith('   week')).toBe(true);
  await wide.unmount();

  const narrow = await $.ui.mount({
    ...PANE,
    surface: 'terminal',
    props: { ...PANE.props, bodyColumns: 50 },
  });
  const alone = await narrow.find({ type: 'Text', text: /week 39%/ });
  expect(alone?.text.startsWith('week')).toBe(true);
  await narrow.unmount();
});

test('limits show for a CLI that ran here or nears one', async ($, on) => {
  const near = {
    shape: 'claudeLimits-1',
    value: {
      windows: [
        { minutes: 300, usedPercent: 93, resetsAt: Date.now() + 3_600_000 },
      ],
      at: 0,
    },
  };
  const calm = {
    shape: 'opencodeLimits-1',
    value: {
      windows: [
        {
          minutes: 0,
          name: 'month',
          usedPercent: 12,
          resetsAt: Date.now() + 86_400_000,
        },
      ],
      at: 0,
    },
  };
  on('state.get', (_, e) => {
    const stored: { [key: string]: unknown } = {
      ...STORED,
      limits: LIMITS,
      claudeLimits: near,
      opencodeLimits: calm,
      used: USED,
    };
    const value = stored[e.key];
    return { value: { value, version: value === undefined ? 0 : 1 } };
  });

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' });

  const codex = await ui.find({ type: 'Text', text: /^codex 5h 39%/ });
  expect(codex).not.toBe(undefined);
  const claude = await ui.find({ type: 'Text', text: /^claude 5h 93%/ });
  expect(claude).not.toBe(undefined);
  expect(await ui.find({ type: 'Text', text: /opencode/ })).toBe(undefined);
  await ui.unmount();
});
