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
  activity: 'running exec',
  isOurs: true,
  isSkipping: false,
  offset: 0,
  mtimeMs: Date.now(),
});

const STORED: { [key: string]: unknown } = {
  sessions: {
    shape: 'sessions-6',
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
  expect(running?.text).toMatch(/running exec .*Named thread \[gpt-x\] repo/);
  const done = await ui.find({ type: 'Text', text: /^done bbbb/ });
  expect(done?.text).toBe('done bbbb [gpt-x high] repo');
  expect((await ui.find({ type: 'Text', text: /task aaaa/ }))?.text).toBe(
    '> task aaaa',
  );
  await ui.unmount();
});

test('a session done over 30 s ago leaves the pane', async ($, on) => {
  const old = { ...session('cccc', true), mtimeMs: Date.now() - 31_000 };
  on('state.get', (_, e) => {
    const value =
      e.key === 'sessions' ? { shape: 'sessions-6', value: [old] } : undefined;
    return { value: { value, version: value === undefined ? 0 : 1 } };
  });

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' });

  expect(await ui.find({ type: 'Text', text: /cccc/ })).toBe(undefined);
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
