import { expect, mock, test } from 'claude-code/testing';

import { ownedIds, parseClaudeLine, projectDir } from '../hooks/claude';

const line = (value: object) => JSON.stringify(value);
const PROMPT = line({
  type: 'user',
  message: { role: 'user', content: 'list hooks' },
});
const REMINDER = line({
  type: 'user',
  isMeta: true,
  message: { role: 'user', content: '<system-reminder>x</system-reminder>' },
});
const CALL = line({
  type: 'assistant',
  message: {
    model: 'claude-haiku-5-5',
    content: [
      { type: 'thinking', thinking: null },
      { type: 'tool_use', name: 'Bash', input: { command: 'ls hooks' } },
    ],
  },
});
const RESULT = line({
  type: 'user',
  message: {
    content: [{ type: 'tool_result', content: 'a.ts\nb.ts\nc.ts' }],
  },
});
const REPLY = line({
  type: 'assistant',
  message: {
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text: 'ok' }],
  },
});
const TRANSCRIPT = [PROMPT, REMINDER, CALL, RESULT, REPLY].join('\n') + '\n';

test('transcript lines become prompt, model and entries', () => {
  expect(parseClaudeLine(PROMPT)).toEqual([
    { kind: 'prompt', text: 'list hooks' },
  ]);
  expect(parseClaudeLine(REMINDER)).toEqual([]);
  const [model, thought, call] = parseClaudeLine(CALL);
  expect(model).toEqual({
    kind: 'model',
    model: 'claude-haiku-5-5',
    effort: '',
  });
  expect(thought).toBeUndefined();
  expect(call).toEqual({
    kind: 'entries',
    entries: [{ kind: 'call', text: 'Bash: ls hooks' }],
    activity: 'running Bash',
  });
  expect(parseClaudeLine(RESULT)[0]).toMatchObject({
    entries: [
      { kind: 'output', text: 'a.ts' },
      { kind: 'output', text: 'b.ts' },
    ],
  });
  expect(parseClaudeLine('not json')).toEqual([]);
  expect(projectDir('/home/me/open-pane')).toBe('-home-me-open-pane');
});

const run = (sessionId: string, claude: string, opencode = '', codex = '') => ({
  pid: 1,
  sessionId,
  cwd: '/p',
  startedAt: 0,
  claude,
  opencode,
  codex,
});

test('ownership follows the launch chain, opencode first', () => {
  const owned = ownedIds(
    ['me'],
    [
      run('grandchild', 'child'),
      run('child', 'me'),
      // opencode's service keeps the env of whoever started it: not proof.
      run('their-oc', 'me', 'ses_theirs'),
      run('our-oc', 'other', 'ses_ours'),
      run('foreign', 'other'),
    ],
    new Set(['ses_ours']),
  );
  expect([...owned].sort()).toEqual(['child', 'grandchild', 'me', 'our-oc']);
});

test('a Codex thread id adds to what is ours, opencode still first', () => {
  const owned = ownedIds(
    [],
    [
      // Codex's daemon keeps the Claude id of whoever started it.
      run('from-thread', 'stale', '', 'thread-1'),
      run('their-thread', 'stale', '', 'thread-2'),
      run('oc-in-thread', 'stale', 'ses_theirs', 'thread-1'),
    ],
    new Set(),
    new Set(['thread-1']),
  );
  expect([...owned]).toEqual(['from-thread']);
});

const SESSIONS = '/h/.claude/sessions';
const PROJECT = '/h/.claude/projects/-p-repo';
const AGENTS = `${PROJECT}/me/subagents`;
const PROCESSES: { [name: string]: object } = {
  '100.json': { pid: 100, sessionId: 'me', cwd: '/p/repo', startedAt: 1 },
  '200.json': {
    pid: 200,
    sessionId: 'cli-1',
    cwd: '/p/repo',
    startedAt: Date.now() + 60_000,
    name: 'cli-run',
    status: 'busy',
  },
  '300.json': {
    pid: 300,
    sessionId: 'oc-1',
    cwd: '/p/repo',
    startedAt: Date.now() + 60_000,
    name: 'oc-run',
  },
  '400.json': {
    pid: 400,
    sessionId: 'theirs',
    cwd: '/p/repo',
    startedAt: Date.now() + 60_000,
    name: 'their-run',
  },
};
const ENV = '100 - -\n200 me -\n300 me ses_not_ours\n400 other -\n';
const FILES: { [path: string]: string } = {
  [`${AGENTS}/agent-a1.jsonl`]: TRANSCRIPT,
  [`${AGENTS}/agent-a1.meta.json`]: line({ description: 'probe agent' }),
  [`${PROJECT}/cli-1.jsonl`]: TRANSCRIPT,
  [`${PROJECT}/oc-1.jsonl`]: TRANSCRIPT,
  [`${PROJECT}/theirs.jsonl`]: TRANSCRIPT,
};
const fileEntry = (name: string, text: string) => ({
  name,
  kind: 'file' as const,
  size: new TextEncoder().encode(text).length,
  mtimeMs: Date.now(),
  isLink: false,
});

const PANE_MOUNT = {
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
} as const;

test('agents of this session and its claude runs get cells', async ($, on) => {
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
  on('fs.list', (_, e) => {
    if (e.path === SESSIONS) {
      return {
        value: Object.entries(PROCESSES).map(([name, value]) =>
          fileEntry(name, line(value)),
        ),
      };
    }
    const inside = Object.entries(FILES).filter(
      ([path]) => path.slice(0, path.lastIndexOf('/')) === e.path,
    );
    return {
      value: inside.map(([path, text]) =>
        fileEntry(path.slice(path.lastIndexOf('/') + 1), text),
      ),
    };
  });
  on('fs.read', (_, e) => {
    const name = e.path.slice(SESSIONS.length + 1);
    const process = PROCESSES[name];
    if (e.path.startsWith(SESSIONS) && process) {
      return { value: line(process) };
    }
    const text = FILES[e.path];
    if (text === undefined) throw new Error(`no file ${e.path}`);
    return { value: text };
  });
  on('fs.stat', (_, e) => {
    const text = FILES[e.path];
    if (text === undefined) throw new Error(`no file ${e.path}`);
    return { value: fileEntry(e.path, text) };
  });
  on('process.run', (_, e) => ({
    value: {
      exitCode: 0,
      stdout: e.argv.includes('env') ? ENV : '',
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }));

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true });
  await clock.advance(1000);

  const ui = await $.ui.mount({ ...PANE_MOUNT });
  const agent = await ui.find({ type: 'Text', text: /probe agent/ });
  expect(agent?.text).toMatch(
    /^subagent writing \[claude-haiku-5-5\] probe agent repo/,
  );
  expect((await ui.find({ type: 'Text', text: /cli-run/ }))?.text).toMatch(
    /\[claude-haiku-5-5\] cli-run/,
  );
  expect(await ui.find({ type: 'Text', text: /oc-run/ })).toBeUndefined();
  expect(await ui.find({ type: 'Text', text: /their-run/ })).toBeUndefined();
  expect((await ui.find({ type: 'Text', text: /Bash: ls/ }))?.text).toBe(
    '$ Bash: ls hooks',
  );
  await ui.unmount();

  // `claude -p` exits: its pid file goes, its cell says done.
  delete PROCESSES['200.json'];
  await clock.advance(1000);
  const after = await $.ui.mount({ ...PANE_MOUNT });
  expect((await after.find({ type: 'Text', text: /cli-run/ }))?.text).toMatch(
    /^claude done just now \[claude-haiku-5-5\] cli-run/,
  );
  await after.unmount();

  // Found no more, it stays done until a session needs its cell.
  await clock.advance(1000);
  const later = await $.ui.mount({ ...PANE_MOUNT });
  expect((await later.find({ type: 'Text', text: /cli-run/ }))?.text).toMatch(
    /^claude done just now \[claude-haiku-5-5\] cli-run/,
  );
  await later.unmount();
});
