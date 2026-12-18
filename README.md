# open-pane

A Claude Code mod: a pane beside the chat with the sessions of other agent
CLIs that the Claude session started as subagents. It shows Codex and
opencode now; Claude Code and AGY are planned.

## Codex

A Codex session is Claude's when the Codex process writing it carries this
Claude session's `CLAUDE_CODE_SESSION_ID` in its environment, as every command
Claude runs does. For a run that ended before the pane saw it, it falls back to
time: the rollout began while a Claude tool call that runs Codex ran (a Bash
command with the word `codex`, or a tool whose name has `codex`), or up to 30
seconds after. Linux only (`/proc`). It tails Codex's rollout files,
`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, once a second and shows, per
session, its state (runs or done), id, model, reasoning effort when recorded,
folder and prompt, then the replies, tool calls (`$`) and the first lines of
their output. Up to 6 sessions, newest first. A rollout line over 4 MiB is
skipped, with a note in its place.

## opencode

An opencode session (`opencode run`) is Claude's when it was created while a
Claude Bash command with `opencode run` ran, or up to 30 seconds after. opencode
runs them in its background service and keeps them in SQLite, so the pane reads
`~/.local/share/opencode/opencode.db` read-only with the `sqlite3` CLI, which
must be on PATH, and shows a step once opencode has written it.

## Use

Open the pane with `/open-pane`. Up to 6 sessions share it.

The plugin also adds the `cli-subagents` skill: Claude picks the Codex model
(`-m`) and reasoning effort (`-c model_reasoning_effort=`) for each
`codex exec` from the task, the opencode model from the person's opencode
config for each `opencode run` (at most 3 at once), and runs a subagent that
only starts them on Haiku.

## Install

Run from this folder in every session: add it to `CLAUDE_CODE_PLUGIN_DIRS`
in the `env` block of `~/.claude/settings.json`. Or install it as a plugin:

```
/plugin install open-pane --marketplace Kseen715/open-pane
```

## Check

```
npm install
npm run format:check
npm run lint
npm test
```

AGENTS.md has the code style.
