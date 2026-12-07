# codex-pane

A Claude Code mod: a pane beside the chat with the Codex CLI sessions that
the Claude session started. A Codex session is Claude's when the Codex
process writing it carries this Claude session's `CLAUDE_CODE_SESSION_ID` in
its environment, as every command Claude runs does. For a run that ended
before the pane saw it, it falls back to time: the rollout began while a
Claude tool call that runs Codex ran (a Bash command with the word `codex`,
or a tool whose name has `codex`), or up to 30 seconds after. Linux only
(`/proc`). It tails Codex's rollout files,
`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, once a second and shows, per
session, its state (runs or done), id, model, reasoning effort when recorded,
folder and prompt, then the replies,
tool calls (`$`) and the first lines of their output. Up to 6 sessions, newest
first. A rollout line over 4 MiB is skipped, with a note in its place.

Open it with `/codex`.

The plugin also adds the `codex-subagents` skill: Claude picks the Codex model
(`-m`) and reasoning effort (`-c model_reasoning_effort=`) for each
`codex exec` from the task, and runs a subagent that only starts Codex on
Haiku.

## Install

Run from this folder in every session: add it to `CLAUDE_CODE_PLUGIN_DIRS`
in the `env` block of `~/.claude/settings.json`. Or install it as a plugin:

```
/plugin install codex-pane --marketplace <owner>/<repo>
```

## Check

```
claude plugin validate .
claude plugin test .
```
