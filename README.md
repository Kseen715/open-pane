# open-pane

A Claude Code mod: a pane beside the chat with the sessions of other agent
CLIs that the Claude session started as subagents. It shows Codex, opencode
and Claude Code agents now; AGY is planned.

## Codex

A Codex session is Claude's when the Codex process writing it carries this
Claude session's `CLAUDE_CODE_SESSION_ID` in its environment, as every command
Claude runs does. It is also Claude's when that environment names a `claude` run
that is Claude's, or a Codex thread that is (`CODEX_THREAD_ID`: runs started by
runs). A Codex that opencode started is Claude's only when its
`OPENCODE_SESSION_ID` names one of Claude's opencode sessions: opencode's
service keeps the environment of the session that started it. For a run that
ended before the pane saw it, it falls back to time: the rollout began while a
Claude tool call that runs Codex ran (a Bash command with the word `codex`, or a
tool whose name has `codex`), or up to 30 seconds after. Linux only (`/proc`).
It tails Codex's rollout files, `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`,
once a second and shows, per session, its state (runs; done; interrupted
when a turn was stopped; lost when it went quiet for 3 minutes and no Codex
process holds its rollout any more, as after a kill), id, model, reasoning
effort when recorded, folder and prompt, then the replies, tool calls (`$`)
and the first lines of their output.
A rollout line over 4 MiB is skipped, with a note in its place.

## opencode

An opencode session (`opencode run`) is Claude's when it was created while a
Claude Bash command with `opencode run` ran, or up to 30 seconds after. opencode
runs them in its background service and keeps them in SQLite, so the pane reads
`~/.local/share/opencode/opencode.db` read-only with the `sqlite3` CLI, which
must be on PATH, and shows a step once opencode has written it. A session that
ended `interrupted` or `failed` says so in its header. When `sqlite3` is
missing or the database is a version the pane cannot read, one dim line says
so once opencode ran.

## Claude Code

The pane shows the Agent tool's subagents of this session by themselves,
from `~/.claude/projects/<folder>/<session>/subagents/agent-*.jsonl`, done
when their `.meta.json` says `finished`. It also shows `claude` runs started
from a command (`claude -p`): each running `claude` has
`~/.claude/sessions/<pid>.json`, and one is Claude's when the environment it
was started with names this session (`CLAUDE_CODE_SESSION_ID`), a `claude`
run or a Codex thread that is Claude's (runs started by runs), or, for a run
opencode started, one of Claude's opencode sessions (`OPENCODE_SESSION_ID`).
Such a run is done when its process ends; its own subagents show too.

## Use

Open the pane with `/open-pane`. Up to 6 sessions share it: running ones
first, then the most recent. Running sessions past the sixth are counted in a
line above the cells. A finished session stays, dimmed, with its age (`done
12m ago`), until a running or newer one needs its cell. Its header starts
with the digit of its cell (`2: codex done …`): click the header, or press
the digit while the pane has the focus, to dismiss it. A running session
quiet for 3 minutes can be dismissed the same way. A dismissed
session comes back when it writes again. A run that ended in trouble shows how
in red.

Each header starts with its CLI's name, `subagent` for the Agent tool's
subagents. A running session whose log has been quiet for 10 seconds says for
how long, in red after 3 minutes; a narrow cell cuts what the session does
before its name. A prompt cut short ends with `more`: click it to read it
whole. Without a mouse, ctrl+x tab focuses the pane and Enter presses the
prompt or header under the focus.

Above the sessions the pane shows the rate limits of each CLI that ran an
agent for this session: Codex's from its newest rollout, Claude's as the
status line has them, and opencode's OpenCode Go allowance when opencode is
signed in to an OpenCode Console workspace. A CLI that ran none shows its
limits only once a window is at 90% or more.

The plugin also adds the `cli-subagents` skill: Claude picks the Codex model
(`-m`) and reasoning effort (`-c model_reasoning_effort=`) for each
`codex exec` from the task, the opencode model from the person's opencode
config for each `opencode run`, and runs a subagent that only starts them on
Haiku.

## Install

Run from this folder in every session: add it to `CLAUDE_CODE_PLUGIN_DIRS`
in the `env` block of `~/.claude/settings.json`. Or install it as a plugin:

```
/plugin install open-pane --marketplace Kseen715/open-pane
```

## In Codex

The same sessions show in the Codex CLI's footer, as a custom status line:
the agents the thread on screen started (`codex exec`, `claude -p`,
`opencode run` from its commands, which carry its `CODEX_THREAD_ID`). The
footer keeps Codex's model, context left and folder on its first row and
counts the agents at its right, then the limits, then a row per session,
up to 4, its state as a badge. Under the running ones go their latest
entries, as many as 8 rows hold. Codex has no clicks in its footer: a
finished session leaves when a newer one needs its row.

Needs Node 22.18 or later. Register the provider and turn on Codex's
experimental custom status line:

```
codex mcp add open-pane -- "$(command -v node)" \
  /path/to/open-pane/hosts/codex/run.mjs
codex features enable tui_extensions_statusline
```

The absolute path to node keeps the provider working when Codex's
background service starts without your shell's PATH. Then restart Codex,
open `/statusline`, choose `Choose a status line provider` and pick
`open-pane`. To go back, pick `Default status line` there.

## In opencode

The pane opens in opencode 2's terminal UI as the session's side panel:
type `/open-pane` (also in the command palette), again to close it. It
shows the agents the session and its subagent sessions started, by the
`OPENCODE_SESSION_ID` their commands carry, in the same cells as in
Claude Code; dismissing and opening a prompt are Claude Code only. Add the
plugin folder to `plugins` in `~/.config/opencode/cli.json`:

```
"plugins": ["/path/to/open-pane/hosts/opencode"]
```

Outside Claude Code the pane shows no Claude limits: Claude Code alone
reports them.

## Check

```
npm install
npm run format:check
npm run lint
npm test
```

AGENTS.md has the code style.
