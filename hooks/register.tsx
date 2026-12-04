import { atom, read, update } from 'claude-code'
import type { Hook, Register } from 'claude-code'

import type { CodexSession, Entry, Launch } from '../types'
import { firstNewline, parseLine, utf8Length } from './rollout'

const PANE = 'codex'
const TITLE = 'Codex'
const POLL_MS = 1000
const CHUNK = 4 * 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000
const MOST_SESSIONS = 6
const MOST_ENTRIES = 300
// Codex writes its first line a moment after the command starts, or after a
// background command already returned.
const GRACE_MS = 30_000
const LAUNCH_RE = /\bcodex\b/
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
done`

// Change a tag when its value's fields change: a reload keeps old values.
const sessions = atom({ plugin: 'codex-pane', key: 'sessions' } as const, [], {
  shape: 'sessions-2',
})
const startedAt = atom({ plugin: 'codex-pane', key: 'startedAt' } as const, 0, {
  shape: 'startedAt-1',
})
const launches = atom({ plugin: 'codex-pane', key: 'launches' } as const, [], {
  shape: 'launches-1',
})

type Engine = Parameters<Hook<'session.start'>>[0]
type Found = { path: string; size: number; mtimeMs: number }

const pad = (n: number) => String(n).padStart(2, '0')

// Codex files a rollout under the local date the session started on.
const dayDirs = (root: string, now: number): string[] =>
  [now, now - DAY_MS].map(ms => {
    const d = new Date(ms)
    const month = pad(d.getMonth() + 1)

    return `${root}/${d.getFullYear()}/${month}/${pad(d.getDate())}`
  })

const findRollouts = async ($: Engine, root: string, since: number) => {
  const found: Found[] = []
  for (const dir of dayDirs(root, Date.now())) {
    const list = await $.fs.list(dir).catch(() => [])
    for (const entry of list) {
      const isRollout =
        entry.kind === 'file' && /^rollout-.*\.jsonl$/.test(entry.name)
      if (isRollout && entry.mtimeMs >= since) {
        found.push({ path: `${dir}/${entry.name}`, ...entry })
      }
    }
  }

  return found
}

const fresh = (file: Found): CodexSession => ({
  id: file.path.replace(/\.jsonl$/, '').slice(-8),
  path: file.path,
  cwd: '',
  prompt: '',
  entries: [],
  isDone: false,
  isOurs: undefined,
  isSkipping: false,
  offset: 0,
  mtimeMs: file.mtimeMs,
})

// True or false when the holding process says whose it is, else undefined.
const isOwnedBy = async ($: Engine, path: string, sessionId: string) => {
  const { stdout } = await $.process
    .run(['sh', '-c', OWNER_SH, 'owner', path])
    .catch(() => ({ stdout: '' }))
  const owner = stdout.trim()

  return owner === '' ? undefined : owner === sessionId
}

const isLaunched = (startedAt: number, list: Launch[]) =>
  list.some(
    one =>
      startedAt >= one.from && (one.to === 0 || startedAt <= one.to + GRACE_MS),
  )

const apply = (
  session: CodexSession,
  text: string,
  list: Launch[],
): CodexSession => {
  const added: Entry[] = []
  let { cwd, prompt, isDone, isOurs } = session
  for (const line of text.split('\n')) {
    const parsed = parseLine(line)
    if (parsed?.kind === 'entries') added.push(...parsed.entries)
    if (parsed?.kind === 'meta') {
      cwd = parsed.cwd
      // A rollout no process holds open any more: Claude's if it began
      // during a Claude tool call that runs Codex.
      isOurs ??= isLaunched(parsed.startedAt, list)
    }
    if (parsed?.kind === 'prompt' && prompt === '') prompt = parsed.text
    if (parsed?.kind === 'prompt') isDone = false
    if (parsed?.kind === 'done') isDone = true
  }
  const entries = [...session.entries, ...added].slice(-MOST_ENTRIES)

  return { ...session, cwd, prompt, isDone, isOurs, entries }
}

const skipLine = async ($: Engine, session: CodexSession, length: number) => {
  const { base64 } = await $.fs.read(session.path, {
    as: 'bytes',
    offset: session.offset,
    length,
  })
  const at = firstNewline(base64)
  if (at < 0) return { ...session, offset: session.offset + length }

  const note: Entry = { kind: 'output', text: '(skipped a line over 4 MiB)' }
  const entries = [...session.entries, note].slice(-MOST_ENTRIES)

  return {
    ...session,
    offset: session.offset + at + 1,
    isSkipping: false,
    entries,
  }
}

const readNew = async (
  $: Engine,
  session: CodexSession,
  file: Found,
  list: Launch[],
  sessionId: string,
) => {
  let next = { ...session, mtimeMs: file.mtimeMs }
  if (next.isOurs === undefined) {
    next.isOurs = await isOwnedBy($, file.path, sessionId)
  }
  while (next.offset < file.size && next.isOurs !== false) {
    const length = Math.min(file.size - next.offset, CHUNK)
    if (next.isSkipping) {
      next = await skipLine($, next, length)
      continue
    }

    const chunk = await $.fs.read(file.path, { offset: next.offset, length })
    const end = chunk.lastIndexOf('\n')
    if (end < 0 && length === CHUNK) next = { ...next, isSkipping: true }
    if (end < 0) {
      if (length < CHUNK) break
      continue
    }

    const whole = chunk.slice(0, end + 1)
    const offset = next.offset + utf8Length(whole)
    next = apply({ ...next, offset }, whole, list)
  }

  return next
}

const poll = async (
  $: Engine,
  root: string,
  since: number,
  sessionId: string,
) => {
  const found = await findRollouts($, root, since)
  const known = await read($, sessions)
  const list = await read($, launches)
  const updated = await Promise.all(
    found.map(file => {
      const session = known.find(one => one.path === file.path) ?? fresh(file)
      const isNew = file.size > session.offset && session.isOurs !== false

      return isNew ? readNew($, session, file, list, sessionId) : session
    }),
  )
  const isSame =
    updated.length === known.length && updated.every(one => known.includes(one))
  if (isSame) return

  // Sessions found not ours stay listed, unread, so they are not read again.
  const theirs = updated.filter(one => one.isOurs === false)
  const newest = updated
    .filter(one => one.isOurs !== false)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MOST_SESSIONS)
  await update($, sessions, () => [...newest, ...theirs])
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'codex',
      description: 'Show the Codex sessions started in this session',
    })
    const home = (await $.env.get('HOME')) ?? ''
    const root = `${home}/.codex/sessions`
    if ((await read($, startedAt)) === 0) {
      await update($, startedAt, () => Date.now())
    }
    const since = await read($, startedAt)
    const { CLAUDE_CODE_SESSION_ID: sessionId = '' } = await $.process.hookEnv()

    let isPolling = false
    $.clock.every(POLL_MS, async () => {
      if (isPolling) return
      isPolling = true
      await poll($, root, since, sessionId).finally(() => {
        isPolling = false
      })
    })

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const command = e.tool === 'Bash' ? e.command : ''
    const isCodex = LAUNCH_RE.test(command) || /codex/i.test(e.tool)
    if (!isCodex) return next(e)

    const from = Date.now()
    await update($, launches, list => [...list, { from, to: 0 }])
    const ran = await next(e)
    await update($, launches, list =>
      list.map(one => (one.from === from ? { ...one, to: Date.now() } : one)),
    )

    return ran
    // A failed launch record must never block or rerun the tool call.
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'codex' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: 'Codex pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const list = (await read($, sessions)).filter(one => one.isOurs)
    const rows = Math.max(4, (e.viewport?.rows ?? 24) - 2)
    const room = Math.max(2, Math.floor(rows / Math.max(1, list.length)) - 1)
    const colors = {
      say: undefined,
      think: 'gray',
      call: 'cyan',
      output: 'gray',
    }

    return (
      <Box flexDirection="column">
        {list.length === 0 && (
          <Text dimColor>No Codex sessions started by this session.</Text>
        )}
        {list.map(session => (
          <Box flexDirection="column">
            <Text
              bold
              color={session.isDone ? 'green' : 'yellow'}
              wrap="truncate-end"
            >
              {session.isDone ? 'done' : 'runs'} {session.id}{' '}
              {session.cwd.split('/').pop()}: {session.prompt.split('\n')[0]}
            </Text>
            {session.entries.slice(-room).map(entry => (
              <Text color={colors[entry.kind]} wrap="truncate-end">
                {entry.kind === 'call' ? '$ ' : '  '}
                {entry.text}
              </Text>
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}
