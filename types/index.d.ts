export type Entry = {
  kind: 'say' | 'think' | 'call' | 'output';
  text: string;
};

// A Claude tool call that runs Codex or opencode: `to` is 0 while it runs.
export type Launch = { from: number; to: number; tool: 'codex' | 'opencode' };

export type CodexSession = {
  id: string;
  path: string;
  threadId: string;
  model: string;
  effort: string;
  cwd: string;
  prompt: string;
  entries: Entry[];
  isDone: boolean;
  // What it does now: starting, thinking, writing, running <tool>. Once
  // done, how it ended: succeeded, or the CLI's word for a run that did not
  // (interrupted, failed). Claude Code reports no such word.
  activity: string;
  // Started by this Claude session; undefined until its first line is read.
  isOurs: boolean | undefined;
  isSkipping: boolean;
  offset: number;
  mtimeMs: number;
};

// One rate limit window of an account, times in ms since the epoch. `name`
// labels a window its length cannot, as opencode's rolling one.
export type Window = {
  minutes: number;
  name?: string;
  usedPercent: number;
  resetsAt: number;
};

// An account's limits as its CLI reported them `at`.
export type Limits = { windows: Window[]; at: number };

export type Tool = 'codex' | 'opencode' | 'claude';

// A finished or stalled session the person dismissed, as last written then.
export type Dismissed = { path: string; mtimeMs: number };

declare module 'claude-code' {
  interface PluginState {
    'open-pane': {
      sessions: Shaped<CodexSession[]>;
      startedAt: Shaped<number>;
      launches: Shaped<Launch[]>;
      // opencode sessions in the same shape: path is opencode:<id>, offset
      // the last message seq read, threadId the opencode session id.
      opencode: Shaped<CodexSession[]>;
      // Claude Code agents: path is the transcript, threadId the agent or
      // session id.
      claude: Shaped<CodexSession[]>;
      // Codex's limits, from its newest rollout.
      limits: Shaped<Limits | null>;
      claudeLimits: Shaped<Limits | null>;
      opencodeLimits: Shaped<Limits | null>;
      // Why opencode's sessions cannot be read, while that lasts; else ''.
      opencodeProblem: Shaped<string>;
      // The CLIs that ran an agent for this session, in the order seen.
      used: Shaped<Tool[]>;
      minute: Shaped<number>;
      second: Shaped<number>;
      expanded: Shaped<string[]>;
      dismissed: Shaped<Dismissed[]>;
      names: Shaped<{ [threadId: string]: string }>;
    };
  }
}
