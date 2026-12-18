import { createSignal, For, Show } from 'solid-js';

import { grid } from '../../hooks/layout';
import {
  fit,
  labelOf,
  limitRows,
  notesOf,
  promptRows,
  status,
  tailRows,
} from '../../hooks/view';
import type { Shown, View } from '../../hooks/view';
import { createCollector } from '../collector';

// The pane as an opencode TUI plugin (opencode 2): `/open-pane` opens it as
// the session's side panel, as opencode's own diff viewer opens. opencode
// compiles this file with Solid for its opentui renderer and hands it
// solid-js; the shared modules it imports are plain TypeScript.

const ID = 'open-pane';
const POLL_MS = 1000;
const PROMPT_LINES = 2;
// Columns a header keeps for what its session does, however narrow.
const MIN_WORD = 4;
// Columns before a header's text: the state dot.
const LEAD = 2;
const FALLBACK_ROWS = 40;

// The parts of opencode's plugin API this plugin uses.
type Color = unknown;
type Theme = {
  text: {
    base: Color;
    muted: Color;
    feedback: {
      [kind in 'error' | 'warning' | 'success' | 'info']: { base: Color };
    };
  };
};
type Panel = { name: string; sessionID: string; width: number };
type Api = {
  theme: Theme;
  renderer?: { height?: number };
  data: {
    session: {
      root: (id: string) => string;
      family: (id: string) => string[];
    };
  };
  keymap: { layer: (make: () => object) => void };
  ui: {
    slot: (claim: object) => () => void;
    router: { current: () => { type: string; sessionID?: string } };
    panel: {
      open: (name: string) => boolean;
      close: () => void;
      current: () => { name: string; sessionID: string } | undefined;
    };
  };
};

const collector = createCollector();
const [tick, setTick] = createSignal(0);

// The family of the session the person looks at: a command a subagent
// session runs is the session's too. Polled while the panel is closed as
// well, so a run that ends meanwhile is still known as its.
const poll = async (api: Api) => {
  const route = api.ui.router.current();
  if (route.type === 'session' && route.sessionID) {
    const root = api.data.session.root(route.sessionID);
    const family = api.data.session.family(root);
    await collector.poll(root, { claude: [], opencode: family, codex: [] });
  }
  setTick(Date.now());
};

const colorOf = (api: Api, color: 'yellow' | 'green' | 'red') => {
  const { feedback } = api.theme.text;
  if (color === 'red') return feedback.error.base;

  return color === 'green' ? feedback.success.base : feedback.warning.base;
};

const entryColor = (api: Api, kind: string) => {
  if (kind === 'call') return api.theme.text.feedback.info.base;

  return kind === 'say' ? api.theme.text.base : api.theme.text.muted;
};

type Cell = { session: Shown; view: View; width: number; height: number };

const Cell = (props: { api: Api; cell: Cell; now: number }) => {
  // Over 40 lines: one cell's header, prompt and entries share its measures.
  const { api, now } = props;
  const { session, view, width, height } = props.cell;
  const { word, wait, isStalled, color, isFaded } = status(session, now);
  const name = view.names[session.threadId] ?? session.id;
  const label = labelOf(session);
  const model = [session.model, session.effort].filter(Boolean).join(' ');
  const folder = session.cwd.split('/').pop() ?? '';
  const tag = model && `[${model}]`;
  const fixed = [...[label, wait, tag].filter(Boolean).join(' ')].length + 1;
  const said = fit(word, Math.max(MIN_WORD, width - LEAD - fixed));
  const prompt = promptRows(session.prompt, width, PROMPT_LINES, false).rows;
  const room = Math.max(1, height - 1 - prompt.length);
  const rows = tailRows(session.entries, width - 2, room);
  const muted = api.theme.text.muted;

  return (
    <box flexDirection="column" width={width} height={height} overflow="hidden">
      <text wrapMode="none" fg={colorOf(api, color)}>
        {session.isDone ? '  ' : '• '}
        <Show when={!isFaded} fallback={`${label} ${said}`}>
          <b>
            {label} {said}
          </b>
        </Show>
        <span
          style={{ fg: isStalled ? api.theme.text.feedback.error.base : muted }}
        >
          {wait ? ` ${wait}` : ''}
        </span>
        <span style={{ fg: muted }}>{tag ? ` ${tag}` : ''}</span> {name}
        <span style={{ fg: muted }}> {folder}</span>
      </text>
      <For each={prompt}>
        {(line, at) => (
          <text wrapMode="none" fg={muted}>
            <i>
              {at() === 0 ? '> ' : '  '}
              {line}
            </i>
          </text>
        )}
      </For>
      <For each={rows}>
        {(row) => (
          <text
            wrapMode="none"
            fg={isFaded ? muted : entryColor(api, row.kind)}
          >
            {row.isFirst && row.kind === 'call' ? '$ ' : '  '}
            <Show when={row.kind === 'think'} fallback={row.text}>
              <i>{row.text}</i>
            </Show>
          </text>
        )}
      </For>
    </box>
  );
};

const Pane = (props: { api: Api; panel: Panel }) => {
  // Over 40 lines: the cells share the measures of the panel's one tree.
  const { api } = props;
  const draw = () => {
    const now = tick() || Date.now();
    const view = collector.view(api.data.session.root(props.panel.sessionID));
    const width = Math.max(20, props.panel.width - 2);
    const height = Math.max(6, (api.renderer?.height ?? FALLBACK_ROWS) - 4);
    const header = limitRows(view.limits, view.used, width, now);
    const notes = notesOf(view.problem, view.unseen.length);
    const free = height - header.length - notes.length;
    const { columns, rows } = grid(view.list.length, width, free);
    const cellWidth = Math.floor(width / columns);
    const cellHeight = Math.floor((free - (rows - 1)) / rows);
    const padding = columns > 1 ? 2 : 0;
    const lines = Array.from({ length: rows }, (_, at) =>
      view.list.slice(at * columns, (at + 1) * columns),
    );
    const cell = (session: Shown) => ({
      session,
      view,
      width: cellWidth - padding,
      height: cellHeight,
    });

    return (
      <box flexDirection="column" paddingLeft={1} paddingRight={1}>
        <For each={header}>
          {(windows) => (
            <text wrapMode="none" fg={api.theme.text.muted}>
              {windows.map((one) => `${one.gap}${one.text}`).join('')}
            </text>
          )}
        </For>
        <For each={notes}>
          {(note) => (
            <text wrapMode="none" fg={api.theme.text.muted}>
              {note}
            </text>
          )}
        </For>
        <Show when={view.list.length === 0}>
          <text fg={api.theme.text.muted}>
            No agents yet. When this session runs Codex, opencode run or claude
            -p, it shows here.
          </text>
        </Show>
        <box flexDirection="column" gap={1}>
          <For each={lines}>
            {(line) => (
              <box flexDirection="row" gap={padding}>
                <For each={line}>
                  {(session) => (
                    <Cell api={api} cell={cell(session)} now={now} />
                  )}
                </For>
              </box>
            )}
          </For>
        </box>
      </box>
    );
  };

  return <>{draw()}</>;
};

// The `/open-pane` command, also in the command palette: toggles the panel.
const Commands = (props: { api: Api }) => {
  const { api } = props;
  api.keymap.layer(() => ({
    mode: 'global',
    commands: [
      {
        id: 'open-pane.toggle',
        title: 'Show the agents this session started',
        slash: { name: 'open-pane' },
        group: 'View',
        palette: true,
        run() {
          if (api.ui.panel.current()?.name === ID) api.ui.panel.close();
          else api.ui.panel.open(ID);
        },
      },
    ],
  }));

  return null;
};

export default {
  id: ID,
  setup(api: Api) {
    const timer = setInterval(() => {
      poll(api).catch(() => {});
    }, POLL_MS);
    api.ui.slot({ append: 'app', render: () => <Commands api={api} /> });
    api.ui.slot({
      append: 'session.panel',
      render: (panel: Panel) => (
        <Show when={panel.name === ID}>
          <Pane api={api} panel={panel} />
        </Show>
      ),
    });

    return () => clearInterval(timer);
  },
};
