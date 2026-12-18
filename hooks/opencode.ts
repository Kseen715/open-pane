import type { CodexSession, Entry } from '../types';

// opencode keeps its sessions in SQLite; its background service runs them, so
// no process of Claude's holds them: they are Claude's by launch time alone.
// The pane reads them with the sqlite3 CLI, read-only. opencode writes an
// assistant row when a step ends, so the pane follows step by step.

export const PATH_PREFIX = 'opencode:';
const ID_RE = /^ses_[A-Za-z0-9]+$/;
const OUTPUT_LINES = 2;
const CALL_LINES = 3;

export type SessionRow = {
  id: string;
  directory: string;
  title: string | null;
  model: string | null;
  time_created: number;
  time_updated: number;
  time_busy: number | null;
  time_idle: number | null;
  idle_outcome: string | null;
};

// One part of one message: a user prompt has no part, an idle row neither.
export type PartRow = {
  seq: number;
  type: string;
  text: string | null;
  variant: string | null;
  part: string | null;
  name: string | null;
  input: string | null;
  body: string | null;
};

export const sessionsSql = (since: number) => `
select id, directory, title, model->>'$.id' as model, time_created,
  time_updated, time_busy, time_idle, idle_outcome
from session_v2
where parent_id is null and time_created >= ${Math.floor(since)}`;

// Tool text is cut in SQL: one large output must not fill stdout's 4 MiB.
export const partsSql = (id: string, after: number) => {
  if (!ID_RE.test(id)) throw new Error(`bad opencode session id: ${id}`);

  return `
select m.seq as seq, m.type as type,
  substr(m.data->>'$.text', 1, 4000) as text,
  m.data->>'$.model.variant' as variant,
  p.value->>'$.type' as part, p.value->>'$.name' as name,
  substr(coalesce(p.value->>'$.state.input.command',
    p.value->>'$.state.input'), 1, 1000) as input,
  substr(coalesce(p.value->>'$.text', (select group_concat(c.value->>'$.text',
    char(10)) from json_each(p.value, '$.state.content') c)), 1, 4000) as body
from session_message m left join json_each(m.data, '$.content') p
where m.session_id = '${id}' and m.seq > ${Math.floor(after)}
order by m.seq, p.key`;
};

const lines = (text: string, most: number): Entry['text'][] =>
  text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .slice(0, most);

const entriesOf = (row: PartRow): Entry[] => {
  const body = row.body ?? '';
  const as = (kind: Entry['kind'], text: string, most: number) =>
    lines(text, most).map((line) => ({ kind, text: line }));
  if (row.part === 'text') return as('say', body, Infinity);
  if (row.part === 'reasoning') return as('think', body, Infinity);
  if (row.part !== 'tool') return [];

  const call = as(
    'call',
    `${row.name ?? 'tool'}: ${row.input ?? ''}`,
    CALL_LINES,
  );

  return [...call, ...as('output', body, OUTPUT_LINES)];
};

export const isDone = (row: SessionRow) =>
  row.time_idle !== null && row.time_idle >= (row.time_busy ?? 0);

export const fresh = (row: SessionRow): CodexSession => ({
  id: row.title || row.id.slice(-8),
  path: `${PATH_PREFIX}${row.id}`,
  threadId: row.id,
  model: row.model ?? '',
  effort: '',
  cwd: row.directory,
  prompt: '',
  entries: [],
  isDone: false,
  activity: 'starting',
  isOurs: true,
  isSkipping: false,
  // The seq of the last message read.
  offset: 0,
  mtimeMs: 0,
});

// The session after its row and the parts written since `session.offset`.
export const apply = (
  session: CodexSession,
  row: SessionRow,
  parts: PartRow[],
  most: number,
): CodexSession => {
  let { prompt, effort, offset } = session;
  const added: Entry[] = [];
  for (const part of parts) {
    offset = Math.max(offset, part.seq);
    if (part.type === 'user' && part.text) prompt = part.text;
    if (part.variant && part.variant !== 'default') effort = part.variant;
    if (part.type === 'assistant') added.push(...entriesOf(part));
  }
  const done = isDone(row);
  const outcome = row.idle_outcome ?? 'succeeded';
  const activity = done
    ? outcome
    : added.length > 0 || session.entries.length > 0
      ? 'working'
      : 'starting';
  if (done && outcome !== 'succeeded') {
    added.push({ kind: 'output', text: `(${outcome})` });
  }

  return {
    ...session,
    id: row.title || session.id,
    model: row.model ?? session.model,
    cwd: row.directory,
    prompt,
    effort,
    offset,
    entries: [...session.entries, ...added].slice(-most),
    isDone: done,
    activity,
    mtimeMs: row.time_updated,
  };
};

// Why sqlite3 failed, when it will go on failing until the person acts:
// opencode moved its database to a version this pane cannot read, or the
// file cannot be opened. Anything else may pass by the next poll.
export const lastingProblem = (stderr: string): string | undefined => {
  if (/no such (table|column)/.test(stderr)) {
    return 'its database is a version this pane cannot read';
  }
  if (/unable to open database/.test(stderr)) {
    return 'its database cannot be opened';
  }

  return undefined;
};

// sqlite3 -json prints nothing, not [], for no rows.
export const parseJson = <T>(stdout: string): T[] =>
  stdout.trim() === '' ? [] : (JSON.parse(stdout) as T[]);
