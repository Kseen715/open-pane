import { expect, test } from 'claude-code/testing';

import { footer } from '../hosts/codex/footer';
import type { Node } from '../hosts/codex/footer';
import type { Shown, View } from '../hooks/view';

const NOW = Date.UTC(2026, 0, 1, 12);
const LONG = 'x'.repeat(4000);
const KINDS = ['say', 'think', 'call', 'output'] as const;

const session = (at: number, isDone: boolean): Shown => ({
  tool: 'codex',
  id: `s${at}`,
  path: `/r/rollout-${at}.jsonl`,
  threadId: `t${at}`,
  model: 'gpt-6.3-astra',
  effort: 'xhigh',
  cwd: '/home/me/project',
  prompt: `${LONG}\n${LONG}`,
  entries: Array.from({ length: 300 }, (_, k) => ({
    kind: KINDS[k % KINDS.length] ?? 'say',
    text: LONG,
  })),
  isDone,
  activity: 'running exec',
  isOurs: true,
  isSkipping: false,
  offset: 0,
  mtimeMs: NOW - 400_000,
});

const windows = [300, 10080].map((minutes) => ({
  minutes,
  usedPercent: 95,
  resetsAt: NOW + 60_000,
}));
const limits = { windows, at: NOW };

const view = (count: number, isDone = false): View => ({
  list: Array.from({ length: count }, (_, at) => session(at, isDone)),
  unseen: [session(9, false)],
  limits: { codex: limits, claude: limits, opencode: limits },
  used: ['codex', 'claude', 'opencode'],
  names: {},
  problem: 'its database cannot be opened',
});

const SNAPSHOT = {
  thread: {
    id: 't',
    model: { display_name: 'gpt-6.3-astra', reasoning_level: 'xhigh' },
    workspace: { cwd: '/home/me/project' },
    usage: { context: { used_percentage: 40 } },
  },
};

type Size = { nodes: number; depth: number; text: number };

// Codex's limits on a footer tree: nodes, depth, JSON and leaf text.
const measure = (node: Node | null, depth = 0): Size => {
  if (node === null) return { nodes: 0, depth, text: 0 };
  if (typeof node === 'string') {
    return { nodes: 1, depth, text: new TextEncoder().encode(node).length };
  }

  const inner = (node.children ?? []).map((one) => measure(one, depth + 1));

  return {
    nodes: 1 + inner.reduce((sum, one) => sum + one.nodes, 0),
    depth: Math.max(depth, ...inner.map((one) => one.depth)),
    text: inner.reduce((sum, one) => sum + one.text, 0),
  };
};

test('the fullest footer stays within what Codex accepts', () => {
  for (const shown of [view(4), view(1), view(4, true)]) {
    const tree = footer(SNAPSHOT, shown, NOW);
    const size = measure(tree);
    expect(size.nodes).toBeLessThanOrEqual(256);
    expect(size.depth).toBeLessThanOrEqual(16);
    expect(size.text).toBeLessThanOrEqual(16 * 1024);
    expect(JSON.stringify(tree).length).toBeLessThanOrEqual(64 * 1024);
  }
});

test('running sessions share the rows the headers leave', () => {
  const rows = (shown: View) => {
    const tree = footer(SNAPSHOT, shown, NOW);
    const children = typeof tree === 'string' ? [] : (tree.children ?? []);

    return children.filter((one) => one !== null).length;
  };

  // Essentials, limits, the two notes, then the sessions.
  const above = 1 + 1 + 2;
  expect(rows(view(1))).toBe(above + 1 + 3);
  expect(rows(view(4))).toBe(above + 4 + 4);
  expect(rows(view(4, true))).toBe(above + 4);
});
