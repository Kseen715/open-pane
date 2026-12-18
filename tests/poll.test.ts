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
