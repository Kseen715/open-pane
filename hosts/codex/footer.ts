import { NEAR_PERCENT } from '../../hooks/limits';
import {
  labelOf,
  limitRows,
  notesOf,
  status,
  tailRows,
} from '../../hooks/view';
import type { Shown, View } from '../../hooks/view';
import type { Window } from '../../types';

// The pane as the Codex footer: Codex's own essentials first, as a custom
// status line takes the place of its built-in one, then the limits, then
// one header row per session and, under each running one, its latest
// entries. Rows are counted: a footer that grows past BUDGET would push
// the chat up.

// Rows for the sessions, their headers and entries together.
const BUDGET = 8;
const MOST_ENTRY_ROWS = 3;
// Columns an entry or prompt keeps before Codex clamps it to one line;
// the tree's text is capped at 16 KiB.
const MOST_TEXT = 200;
const WARN_PERCENT = 75;
const BADGE = { yellow: 'warning', green: 'success', red: 'danger' } as const;
const ENTRY = {
  say: {},
  think: { color: 'status-metadata', italic: true },
  call: { color: 'cyan' },
  output: { color: 'status-metadata' },
} as const;

export type Node =
  string | { type: string; props?: object; children?: (Node | null)[] };

// What Codex hands the provider with each read; fields may be absent.
export type Snapshot = {
  thread?: {
    id?: string;
    model?: { display_name?: string; reasoning_level?: string };
    workspace?: { cwd?: string };
    usage?: { context?: { used_percentage?: number } };
  };
};

const text = (props: object, ...children: (Node | null)[]): Node => ({
  type: 'text',
  props,
  children,
});

const row = (children: (Node | null)[]): Node => ({
  type: 'row',
  props: { gap: 1, rowGap: 0, wrap: 'wrap' },
  children,
});

const cut = (line: string) => [...line].slice(0, MOST_TEXT).join('');

const essentials = (snapshot: Snapshot, view: View): Node => {
  const thread = snapshot.thread ?? {};
  const model = [thread.model?.display_name, thread.model?.reasoning_level]
    .filter(Boolean)
    .join(' ');
  const used = thread.usage?.context?.used_percentage;
  const left = used === undefined ? '' : `${Math.round(100 - used)}% left`;
  const folder = thread.workspace?.cwd?.split('/').pop() ?? '';
  const running = view.list.filter((one) => !one.isDone).length;
  const agents = [
    running + view.unseen.length > 0
      ? `${running + view.unseen.length} running`
      : '',
    view.list.length > running ? `${view.list.length - running} done` : '',
  ]
    .filter(Boolean)
    .join(', ');

  // An empty string would still take a slot in the row: null takes none.
  return row([
    model ? text({ color: 'status-model' }, model) : null,
    left ? text({ color: 'status-usage' }, left) : null,
    folder ? text({ color: 'status-path' }, folder) : null,
    agents ? { type: 'spacer' } : null,
    agents ? text({ color: 'status-state' }, `agents: ${agents}`) : null,
  ]);
};

const limitColor = (window: Window, now: number) => {
  if (window.resetsAt <= now) return { color: 'status-metadata' };
  if (window.usedPercent >= NEAR_PERCENT) return { color: 'red' };

  return window.usedPercent >= WARN_PERCENT ? { weight: 'bold' } : {};
};

const limits = (view: View, now: number): Node | null => {
  const windows = limitRows(view.limits, view.used, Infinity, now).flat();
  if (windows.length === 0) return null;

  return {
    type: 'row',
    props: { gap: 3, rowGap: 0, wrap: 'wrap' },
    children: windows.map(({ window, text: words }) =>
      text(limitColor(window, now), words),
    ),
  };
};

const header = (session: Shown, view: View, now: number): Node => {
  const { word, wait, isStalled, color, isFaded } = status(session, now);
  const name = view.names[session.threadId] ?? session.id;
  const model = [session.model, session.effort].filter(Boolean).join(' ');
  const folder = session.cwd.split('/').pop() ?? '';
  const prompt = session.prompt.split('\n').find((line) => line.trim());
  const title = `${labelOf(session)} ${name}`;

  return row([
    { type: 'badge', props: { color: BADGE[color] }, children: [word] },
    text(
      { maxLines: 1 },
      isFaded ? title : { type: 'bold', children: [title] },
      wait
        ? text({ color: isStalled ? 'red' : 'status-metadata' }, ` ${wait}`)
        : null,
      model ? text({ color: 'status-model' }, ` [${model}]`) : null,
      folder ? text({ color: 'status-path' }, ` ${folder}`) : null,
      prompt
        ? text({ color: 'status-metadata', italic: true }, ` > ${cut(prompt)}`)
        : null,
    ),
  ]);
};

// The latest entries of a running session, each clamped to one row.
const entries = (session: Shown, rows: number): Node[] =>
  tailRows(session.entries, MOST_TEXT, rows).map((one) =>
    text(
      { ...ENTRY[one.kind], maxLines: 1 },
      `  ${one.isFirst && one.kind === 'call' ? '$ ' : ''}${one.text}`,
    ),
  );

// Rows left after the headers go to the running sessions, evenly.
export const footer = (snapshot: Snapshot, view: View, now: number): Node => {
  const running = view.list.filter((one) => !one.isDone).length;
  const spare = Math.max(0, BUDGET - view.list.length);
  const each = Math.min(
    MOST_ENTRY_ROWS,
    running > 0 ? Math.floor(spare / running) : 0,
  );
  const notes = notesOf(view.problem, view.unseen.length);

  const sessions = view.list.flatMap((session) => [
    header(session, view, now),
    ...(session.isDone ? [] : entries(session, each)),
  ]);

  return {
    type: 'col',
    props: { gap: 0 },
    children: [
      essentials(snapshot, view),
      limits(view, now),
      ...notes.map((note) => text({ color: 'status-metadata' }, note)),
      ...sessions,
    ],
  };
};
