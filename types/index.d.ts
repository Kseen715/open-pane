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
  // What Codex does now: starting, thinking, writing, running <tool>.
  activity: string;
  // Started by this Claude session; undefined until its first line is read.
  isOurs: boolean | undefined;
  isSkipping: boolean;
  offset: number;
  mtimeMs: number;
};

// One rate limit window of the Codex account, times in ms since the epoch.
export type Window = { minutes: number; usedPercent: number; resetsAt: number };

// The account's limits as the newest rollout reported them `at`.
export type Limits = { windows: Window[]; at: number };

declare module 'claude-code' {
  interface PluginState {
    'open-pane': {
      sessions: Shaped<CodexSession[]>;
      startedAt: Shaped<number>;
      launches: Shaped<Launch[]>;
      // opencode sessions in the same shape: path is opencode:<id>, offset
      // the last message seq read, threadId the opencode session id.
      opencode: Shaped<CodexSession[]>;
      limits: Shaped<Limits | null>;
      minute: Shaped<number>;
      second: Shaped<number>;
      expanded: Shaped<string[]>;
      names: Shaped<{ [threadId: string]: string }>;
    };
  }
}
