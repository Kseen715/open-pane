import { expect, test } from 'claude-code/testing';

import { pollLaunches } from '../hooks/collect';
import type { Io, State, Store } from '../hooks/collect';

const SEED = { claude: [], opencode: ['ses_ours'], codex: [] };

// The processes `opencode run` matches, and the session ids each carries.
let running: { [pid: number]: string } = {};

const io = {
  run: async (argv: string[]) => {
    const pids = Object.keys(running);
    const stdout =
      argv[0] === 'pgrep'
        ? pids.join('\n')
        : argv
            .slice(4)
            .map((pid) => `${pid} - ${running[Number(pid)]} -`)
            .join('\n');

    return { stdout, stderr: '', exitCode: 0 };
  },
} as Io;

const storeOf = (state: Partial<State>): Store => ({
  read: async (key) => state[key] ?? ([] as never),
  update: async (key, change) => {
    state[key] = change(state[key] ?? ([] as never));
  },
});

test('a run of ours opens a launch, its end closes it', async () => {
  const state: Partial<State> = {};
  const store = storeOf(state);

  running = { 10: 'ses_theirs' };
  await pollLaunches(io, store, SEED);
  expect(state.launches ?? []).toEqual([]);

  running = { 10: 'ses_theirs', 11: 'ses_ours' };
  await pollLaunches(io, store, SEED);
  await pollLaunches(io, store, SEED);
  expect(state.launches?.length).toBe(1);
  expect(state.launches?.[0]?.to).toBe(0);

  running = { 10: 'ses_theirs' };
  await pollLaunches(io, store, SEED);
  const [launch] = state.launches ?? [];
  expect(launch?.to).toBeGreaterThanOrEqual(launch?.from ?? Infinity);
});
