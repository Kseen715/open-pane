import { expect, mock, test } from 'claude-code/testing';

import { apply, fresh, partsSql } from '../hooks/opencode';
import type { PartRow, SessionRow } from '../hooks/opencode';

const ID = 'ses_d77564ef2ffeTFOJpqLCqFnbE2';

const row = (over: Partial<SessionRow> = {}): SessionRow => ({
  id: ID,
  directory: '/p/repo',
  title: 'fix-tests',
  model: 'qwen4-200k',
  time_created: 1000,
  time_updated: 2000,
  time_busy: 1000,
  time_idle: null,
  idle_outcome: null,
  ...over,
});

// Rows as the pane's SQL returns them from a real opencode run.
const PARTS: PartRow[] = [
  {
    seq: 5,
    type: 'user',
    text: 'run ls',
    variant: null,
    part: null,
    name: null,
    input: null,
    body: null,
  },
  {
    seq: 6,
    type: 'assistant',
    text: null,
    variant: 'high',
    part: 'tool',
    name: 'shell',
    input: 'ls /etc',
    body: 'a\nb\nc\n',
  },
  {
    seq: 14,
    type: 'assistant',
    text: null,
    variant: 'high',
    part: 'text',
    name: null,
    input: null,
    body: 'Done',
  },
];

test('message parts become entries, prompt, effort and a seq cursor', () => {
  const running = apply(fresh(row()), row(), PARTS.slice(0, 2), 300);
  expect(running.prompt).toBe('run ls');
  expect(running.effort).toBe('high');
  expect(running.offset).toBe(6);
  expect(running.isDone).toBe(false);
  expect(running.activity).toBe('working');
  expect(running.entries).toEqual([
    { kind: 'call', text: 'shell: ls /etc' },
    { kind: 'output', text: 'a' },
    { kind: 'output', text: 'b' },
  ]);

  const idle = row({
    time_idle: 3000,
    time_updated: 3000,
    idle_outcome: 'failed',
  });
  const done = apply(running, idle, PARTS.slice(2), 300);
  expect(done.isDone).toBe(true);
  expect(done.offset).toBe(14);
  expect(done.entries.slice(-2)).toEqual([
    { kind: 'say', text: 'Done' },
    { kind: 'output', text: '(failed)' },
  ]);
  expect(() => partsSql("x' or 1=1 --", 0)).toThrow();
});

test('an opencode run from Bash gets a cell from sqlite', async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() });
  mock.env(on, { HOME: '/h' });
  const stored: { [key: string]: { value: unknown; version: number } } = {};
  on('state.get', (_, e) => ({
    value: stored[e.key] ?? { value: undefined, version: 0 },
  }));
  on('state.set', (_, e) => {
    const version = (stored[e.key]?.version ?? 0) + 1;
    stored[e.key] = { value: e.value, version };
    return { value: { isSet: true, version } };
  });
  on('command.register', () => ({ value: { command: 'open-pane' } }));
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('session.id', () => ({ value: 'me' }));
  on('fs.list', () => ({ value: [] }));
  on('fs.stat', () => ({
    value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false },
  }));
  const dbs: string[] = [];
  on('process.run', (_, e) => {
    const isSessions =
      e.argv[0] === 'sqlite3' && /from session_v2/.test(e.argv[4] ?? '');
    const isParts = e.argv[0] === 'sqlite3' && !isSessions;
    if (e.argv[0] === 'sqlite3') dbs.push(e.argv[3] ?? '');
    const created = { time_created: Date.now(), time_updated: Date.now() + 1 };
    const stdout = isSessions
      ? JSON.stringify([row(created)])
      : isParts
        ? JSON.stringify(PARTS)
        : '';
    return {
      value: {
        exitCode: 0,
        stdout,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  on('tool.call', () => ({
    result: { stdout: '', stderr: '', interrupted: false },
  }));

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true });
  await $.tool.call({
    tool: 'Bash',
    command: "opencode run -m p/m --title fix-tests 'run ls' < /dev/null",
  });
  await clock.advance(1000);

  expect(dbs[0]).toBe('/h/.local/share/opencode/opencode.db');
  const ui = await $.ui.mount({
    plugin: 'open-pane',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'subagents',
    props: {
      title: 'Subagents',
      isFocused: false,
      bodyColumns: 120,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
    viewport: { columns: 120, rows: 30 },
  });
  const header = await ui.find({ type: 'Text', text: /fix-tests/ });
  expect(header?.text).toMatch(/working .*fix-tests \[qwen4-200k high\] repo/);
  expect((await ui.find({ type: 'Text', text: /run ls/ }))?.text).toBe(
    '> run ls',
  );
  expect((await ui.find({ type: 'Text', text: /shell: ls/ }))?.text).toBe(
    '$ shell: ls /etc',
  );
  await ui.unmount();
});
