# open-pane

A Claude Code mod: the pane beside the chat with the sessions of other agent
CLIs this Claude session started (Codex, opencode and Claude Code; AGY
planned), and the `cli-subagents` skill. The same pane runs in Codex, as its
status line, and in opencode, as a TUI plugin's side panel, from `hosts/`.
A new CLI gets its own module in `hooks/` (like `opencode.ts`), its own atom
of `CodexSession` values and its own section in the skill.
README.md says what it does for a user; this file is how to change it.

## Layout

- `hooks/register.tsx`: the hooks module. Polls once a second, records the
  Claude tool calls that run `codex` or `opencode run` (`launches`), draws
  the pane (`/open-pane`).
- `hooks/collect.ts`: the polls every host runs, given an `Io` (what it
  reads and runs with), a `Store` (where it keeps what it found) and a
  `Seed` (its own session's ids). `register.tsx` passes closures over `$`
  and its atoms.
- `hooks/view.ts`: what every host draws from that state: which sessions
  get a cell, their header, prompt and entry rows, the limits.
- `hooks/rollout.ts`: Codex rollout lines (`~/.codex/sessions/**.jsonl`) to
  pane entries.
- `hooks/opencode.ts`: opencode sessions, read from its SQLite database
  (`~/.local/share/opencode/opencode.db`) with the `sqlite3` CLI,
  read-only.
- `hooks/claude.ts`: Claude Code agents: the Agent tool's subagents and
  `claude -p` runs, found from `~/.claude/sessions/<pid>.json` and each
  process's environment, read from their transcripts. It gets file and
  process access as an `io` object: the engine refuses a module that hands
  `$` to another module.
- `hooks/limits.ts`, `hooks/layout.ts`, `hooks/spinner.ts`: the limits of
  Codex, Claude and opencode, the cell grid, the spinner (a `Client`
  module).
- `hosts/collector.ts`: the polls for a host outside Claude Code, on
  `node:fs` and `child_process`, its state in memory per host session.
- `hosts/codex/`: the Codex status line provider, an MCP server over stdio
  (`run.mjs` starts it under Node). `footer.ts` builds Codex's UI tree.
- `hosts/opencode/tui.tsx`: the opencode 2 TUI plugin, compiled by opencode
  with Solid for opentui.
- `types/index.d.ts`: the `$.state` contract. Every atom is declared there.
- `skills/cli-subagents/SKILL.md`: how Claude starts Codex and opencode
  runs.
- `tests/`: `claude plugin test .` runs them against the engine.

## Rules of this mod

- The hooks module has no DOM and no Node: everything outside it goes
  through `$` (`$.fs`, `$.process`, `$.clock`). The API's types are written
  by Claude Code into `.claude-plugin/types/` when the mod loads. Only
  `hosts/` uses Node, and `hooks/` never imports from it.
- Modules import each other without a file extension, as the engine and
  opencode's Bun resolve them; `hosts/codex/run.mjs` adds `.ts` for Node.
- A host knows its own sessions by the id its commands inherit: Claude
  `CLAUDE_CODE_SESSION_ID`, opencode `OPENCODE_SESSION_ID`, Codex
  `CODEX_THREAD_ID`. A Codex thread id only adds to what is a session's: a
  Claude session started inside Codex carries a stale one.
- A stored value outlives a reload: when the fields of an atom's value
  change, bump its `shape` tag (`sessions-6` to `sessions-7`).
- A poll that fails must leave the pane working: catch it, show nothing.
  A failure that lasts until the person acts (no `sqlite3`, an opencode
  database this pane cannot read) gets one dim line naming it.
- Linux only (`/proc`, `pgrep`). opencode support needs `sqlite3` on PATH.
- opencode's background service keeps the environment of whoever started
  it, a Claude session's `CLAUDE_CODE_SESSION_ID` included: for a process
  opencode started, its `OPENCODE_SESSION_ID` decides whose it is.
- opencode runs its sessions in a shared background service, so a session
  is Claude's by launch time alone, and the database gets a step only when
  it ends.

## Code style

Code should be pristine, look-first: human-readable, human-editable,
human-expandable.

- Lines are at most 80 columns.
- A function fits in 40 lines. Longer is an exception (up to 120-150 lines,
  more only when it must be) and says why in a comment at the top of its
  body: `// Over 40 lines: <reason>`.
- Separate the logical blocks of a function with an empty line, e.g.
  reading the state, then doing the work, then writing the state.
- A block used in several files moves into its own module, imported by
  each.
- Comments say why the code is written this way, only where it does
  something unusual for common code; never what the code does. The code
  itself is self-explanatory. Keep it DRY.
- Constants and shared variables go at the top of the file, under the
  imports, where possible.
- No em dashes and no middle dots (U+00B7) anywhere: code, comments, UI
  texts, docs, commits. Use a comma, colon or period; a regular hyphen (-)
  is allowed where needed.

## Formatters and checks

- Prettier: `printWidth: 80`, `singleQuote`, in `package.json`.
  `npm run format`, `npm run format:check`. Prettier does not wrap
  comments and strings: wrap them by hand.
- ESLint: `eslint.config.js`, typescript-eslint's recommended rules.
  `npm run lint`.
- `npm test`: `claude plugin validate .` and `claude plugin test .`.
- Type-check with `tsc` against the types Claude Code writes into
  `.claude-plugin/types/` (see its `tsconfig.json`).

## Changing code

- Behavior stays exactly as it was unless the task says otherwise: run
  `npm run format:check`, `npm run lint` and `npm test` after changes.
- Tests are the record of behavior: when refactoring, change only their
  formatting and references to code that moved, not what they check.
