import { expect, mock, test } from 'claude-code/testing';

const pad = (n: number) => String(n).padStart(2, '0');
const today = new Date();
const month = pad(today.getMonth() + 1);
const day = [today.getFullYear(), month, pad(today.getDate())].join('/');
const DIR = `/h/.codex/sessions/${day}`;
const EARLY = 'rollout-2026-01-01T10-00-00-aaaa.jsonl';
const LATE = 'rollout-2026-01-01T11-00-00-bbbb.jsonl';

test('a write does not move a session to another cell', async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() });
  mock.env(on, { HOME: '/h' });
  // Writes after the pane started; the session that started first wrote last.
  const at = Date.now() + 60_000;
  let written = { [EARLY]: at, [LATE]: at - 500 };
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
  on('fs.list', (_, e) => ({
    value:
      e.path === DIR
        ? Object.entries(written).map(([name, mtimeMs]) => ({
            name,
            kind: 'file' as const,
            size: 0,
            mtimeMs,
            isLink: false,
          }))
        : [],
  }));
  on('fs.read', () => ({ value: '' }));
  // No thread names: the stat the pane starts from.
  on('fs.stat', () => ({
    value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false },
  }));
  on('process.run', () => ({
    value: {
      exitCode: 0,
      stdout: 'me\n',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }));

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true });
  const order = () => {
    const wrapped = stored.sessions?.value as { value: { path: string }[] };
    return (wrapped?.value ?? []).map((one) => one.path.split('/').pop());
  };

  await clock.advance(1000);
  expect(order()).toEqual([LATE, EARLY]);

  written = { [EARLY]: at + 500, [LATE]: at + 1000 };
  await clock.advance(1000);
  expect(order()).toEqual([LATE, EARLY]);
});

const ORIGINS: { [name: string]: string } = {
  // opencode's service was started from this session: its env still names it.
  [EARLY]: 'me ses_theirs',
  [LATE]: 'other ses_ours',
  'rollout-2026-01-01T12-00-00-cccc.jsonl': 'cli-1 -',
};

test('an opencode session decides whose its Codex is', async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() });
  mock.env(on, { HOME: '/h' });
  const at = Date.now() + 60_000;
  const stored: { [key: string]: { value: unknown; version: number } } = {
    opencode: {
      value: {
        shape: 'opencode-2',
        value: [{ threadId: 'ses_ours', isDone: true }],
      },
      version: 1,
    },
    claude: {
      value: { shape: 'claude-2', value: [{ threadId: 'cli-1' }] },
      version: 1,
    },
  };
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
  on('fs.list', (_, e) => ({
    value:
      e.path === DIR
        ? Object.keys(ORIGINS).map((name) => ({
            name,
            kind: 'file' as const,
            size: 10,
            mtimeMs: at,
            isLink: false,
          }))
        : [],
  }));
  on('fs.read', () => ({ value: '' }));
  on('fs.stat', () => ({
    value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false },
  }));
  on('process.run', (_, e) => {
    const path = e.argv[4] ?? '';
    const name = path.slice(path.lastIndexOf('/') + 1);
    return {
      value: {
        exitCode: 0,
        stdout: e.argv[3] === 'owner' ? `${ORIGINS[name] ?? ''}\n` : '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true });
  await clock.advance(1000);

  const wrapped = stored.sessions?.value as {
    value: { path: string; isOurs?: boolean }[];
  };
  const verdicts = Object.fromEntries(
    wrapped.value.map((one) => [one.path.split('/').pop(), one.isOurs]),
  );
  expect(verdicts).toEqual({
    [EARLY]: false,
    [LATE]: true,
    'rollout-2026-01-01T12-00-00-cccc.jsonl': true,
  });
});

const line = (type: string, payload: object) =>
  `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`;

test('an unheld quiet rollout is lost until it writes again', async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() });
  mock.env(on, { HOME: '/h' });
  const meta = { id: 'aaaa', cwd: '/p', timestamp: new Date().toISOString() };
  const call = { type: 'function_call', name: 'exec_command', arguments: 'ls' };
  let text = line('session_meta', meta) + line('response_item', call);
  let mtimeMs = Date.now() + 1000;
  let holder = 'me -';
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
  on('fs.list', (_, e) => ({
    value:
      e.path === DIR
        ? [{ name: EARLY, kind: 'file' as const, size: text.length, mtimeMs }]
        : [],
  }));
  on('fs.read', (_, e) => ({
    value: text.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? 1e9)),
  }));
  on('fs.stat', () => ({
    value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false },
  }));
  on('process.run', () => ({
    value: {
      exitCode: 0,
      stdout: holder,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }));
  const state = () => {
    const wrapped = stored.sessions?.value as {
      value: { isDone: boolean; activity: string }[];
    };
    const [one] = wrapped?.value ?? [];
    return one && { isDone: one.isDone, activity: one.activity };
  };

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true });
  await clock.advance(1000);
  expect(state()).toEqual({ isDone: false, activity: 'running exec_command' });

  // Quiet past the stall mark, its Codex gone: nothing holds the rollout.
  holder = '';
  await clock.advance(4 * 60_000);
  expect(state()).toEqual({ isDone: true, activity: 'lost' });

  text += line('response_item', { ...call, arguments: 'pwd' });
  mtimeMs = Date.now() + 1000;
  await clock.advance(1000);
  expect(state()).toEqual({ isDone: false, activity: 'running exec_command' });
});
