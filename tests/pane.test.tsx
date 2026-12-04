import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'codex-pane',
  component: 'Pane',
  requestId: 'codex',
  props: {
    title: 'Codex',
    isFocused: false,
    bodyColumns: 160,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
  viewport: { columns: 160, rows: 40 },
} as const

const session = (id: string, isDone: boolean) => ({
  id,
  path: `/r/${id}.jsonl`,
  threadId: `thread-${id}`,
  model: 'gpt-x',
  cwd: '/p/repo',
  prompt: `task ${id}`,
  entries: [{ kind: 'call', text: 'exec: ls' }],
  isDone,
  activity: 'running exec',
  isOurs: true,
  isSkipping: false,
  offset: 0,
  mtimeMs: Date.now(),
})

const STORED: { [key: string]: unknown } = {
  sessions: {
    shape: 'sessions-4',
    value: [session('aaaa', false), session('bbbb', true)],
  },
  names: { shape: 'names-1', value: { 'thread-aaaa': 'Named thread' } },
}

test('each session gets a cell with state, name, model and prompt', async ($, on) => {
  on('state.get', (_, e) => {
    const value = STORED[e.key]
    // A key never written is held at version 0.
    return { value: { value, version: value === undefined ? 0 : 1 } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  const running = await ui.find({ type: 'Text', text: /Named thread/ })
  expect(running?.text).toMatch(/running exec .*Named thread \[gpt-x\] repo/)
  const done = await ui.find({ type: 'Text', text: /^done bbbb/ })
  expect(done?.text).toBe('done bbbb [gpt-x] repo')
  expect((await ui.find({ type: 'Text', text: /task aaaa/ }))?.text).toBe(
    '> task aaaa',
  )
  await ui.unmount()
})

test('a session done over 30 s ago leaves the pane', async ($, on) => {
  const old = { ...session('cccc', true), mtimeMs: Date.now() - 31_000 }
  on('state.get', (_, e) => {
    const value =
      e.key === 'sessions' ? { shape: 'sessions-4', value: [old] } : undefined
    return { value: { value, version: value === undefined ? 0 : 1 } }
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /cccc/ })).toBe(undefined)
  await ui.unmount()
})
