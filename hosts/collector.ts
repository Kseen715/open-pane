import { execFile } from 'node:child_process';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import * as collect from '../hooks/collect';
import type { Io, Seed, State, Store } from '../hooks/collect';
import type { Tool } from '../types';
import { pick } from '../hooks/view';
import type { View } from '../hooks/view';

// The Claude Code mod's polls for a host outside Claude Code (the Codex
// status line, the opencode plugin): node:fs and child_process in place of
// $, state in memory. Each of the host's sessions (a Codex thread, an
// opencode session) keeps its own, as what is whose differs by session;
// the account-wide limits and Codex's thread names are kept once.

const MAX_BUFFER = 8 * 1024 * 1024;
const SHARED = ['limits', 'opencodeLimits', 'names', 'minute'] as const;

type Shared = (typeof SHARED)[number];

const readBytes = async (path: string, offset: number, length: number) => {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, offset);

    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
};

// A file gone between the listing and its stat reads as empty: the next
// poll lists it no more.
const list = async (path: string) => {
  const entries = await readdir(path, { withFileTypes: true });

  return Promise.all(
    entries.map(async (entry) => {
      const info = await stat(join(path, entry.name)).catch(() => undefined);

      return {
        name: entry.name,
        kind: entry.isDirectory() ? 'directory' : 'file',
        size: info?.size ?? 0,
        mtimeMs: info?.mtimeMs ?? 0,
      };
    }),
  );
};

// Exits with a code resolve, as $.process.run does; a command that cannot
// start rejects.
const run = (argv: string[], timeoutMs?: number) =>
  new Promise<{ stdout: string; stderr: string; exitCode: number }>(
    (resolve, reject) => {
      const [file = '', ...args] = argv;
      const options = { maxBuffer: MAX_BUFFER, timeout: timeoutMs ?? 0 };
      execFile(file, args, options, (error, stdout, stderr) => {
        const code = error?.code;
        if (typeof code === 'string') reject(error);
        else resolve({ stdout, stderr, exitCode: code ?? 0 });
      });
    },
  );

export const nodeIo: Io = {
  list,
  read: (path) => readFile(path, 'utf8'),
  readRange: async (path, offset, length) =>
    (await readBytes(path, offset, length)).toString('utf8'),
  readBase64: async (path, offset, length) =>
    (await readBytes(path, offset, length)).toString('base64'),
  stat: (path) => stat(path),
  run,
  now: async () => Date.now(),
};

const initial = (): State => ({
  sessions: [],
  launches: [],
  opencode: [],
  claude: [],
  limits: null,
  opencodeLimits: null,
  opencodeProblem: '',
  used: [],
  minute: 0,
  names: {},
});

export const createCollector = (most?: number) => {
  // Over 40 lines: the collector's state and the two calls that share it.
  const home = homedir();
  const data = process.env.XDG_DATA_HOME || `${home}/.local/share`;
  const root = `${home}/.codex/sessions`;
  const where = {
    home,
    root,
    db: `${data}/opencode/opencode.db`,
    since: Date.now(),
  };
  const shared = initial();
  const owned = new Map<string, State>();
  let isPolling = false;

  const storeOf = (owner: string): Store => {
    const mine = owned.get(owner) ?? initial();
    owned.set(owner, mine);
    const isShared = (key: keyof State): key is Shared =>
      (SHARED as readonly string[]).includes(key);
    const of = (key: keyof State) => (isShared(key) ? shared : mine);

    return {
      read: async (key) => of(key)[key],
      update: async (key, change) => {
        of(key)[key] = change(of(key)[key]);
      },
    };
  };

  // A failed poll leaves what the last one found.
  const poll = async (owner: string, seed: Seed) => {
    if (isPolling) return;
    isPolling = true;
    const store = storeOf(owner);
    const io = nodeIo;
    await Promise.all([
      collect.pollLaunches(io, store, seed).catch(() => {}),
      collect.pollCodex(io, store, where, seed).catch(() => {}),
      collect.pollLimits(io, store, root).catch(() => {}),
      collect.pollUsed(store).catch(() => {}),
      collect.pollNames(io, store, `${home}/.codex/session_index.jsonl`),
      collect.pollOpencode(io, store, where).catch(() => {}),
      collect.pollClaude(io, store, where, seed).catch(() => {}),
    ])
      .catch(() => {})
      .finally(() => {
        isPolling = false;
      });
  };

  const view = (owner: string): View => {
    const state = owned.get(owner) ?? initial();
    const of = (tool: Tool) => (one: State['sessions'][number]) => ({
      ...one,
      tool,
    });
    const stores = [
      ...state.sessions.map(of('codex')),
      ...state.opencode.map(of('opencode')),
      ...state.claude.map(of('claude')),
    ];
    const limits = {
      codex: shared.limits,
      claude: null,
      opencode: shared.opencodeLimits,
    };

    const problem = state.opencodeProblem;

    return {
      ...pick(stores, [], most),
      limits,
      used: state.used,
      names: shared.names,
      problem,
    };
  };

  return { poll, view };
};
