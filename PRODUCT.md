# Product

<!-- impeccable:product-schema 1 -->

## Platform

terminal

The schema knows only web, ios, android and adaptive. open-pane is none of
them: it is a terminal UI pane drawn inside Claude Code with Ink-style `Box`
and `Text` elements and the terminal's own colors.

## Users

The author first, in their own multi-CLI workflow; then any Claude Code user
who has Claude delegate work to other agent CLIs (Codex, opencode,
`claude -p`, the Agent tool's subagents) and installs the plugin from the
`Kseen715/open-pane` marketplace.

They sit in a Claude Code chat while Claude runs those agents in the
background, and they want to know what the agents are doing without leaving
the chat or tailing log files.

## Product Purpose

A pane beside the chat that shows, live, the sessions of other agent CLIs
that this Claude session started, and the rate limits of each CLI. Its jobs:

- Watch progress: which agents run, what they say and do, when they finish.
- Catch problems early: a stuck, looping or off-course agent is visible in
  time to stop it.
- Track rate limits: how close each CLI is to its limits before Claude starts
  more runs.
- Audit model choice: which model and reasoning effort each run got.

Success: the person trusts the pane enough that they never open a rollout
file or the opencode database to find out what a subagent is doing.

## Positioning

It shows only this Claude session's agents, decided from the process
environment (`CLAUDE_CODE_SESSION_ID`, `OPENCODE_SESSION_ID`) with launch
time as the fallback, and reads each CLI's own records read-only: Codex
rollouts, opencode's SQLite database, Claude transcripts. Nothing is wrapped
or proxied; the CLIs run as they normally would.

## Operating Context

- Lives in the Claude Code terminal, opened with `/open-pane`, polled once a
  second.
- Sources: `~/.codex/sessions/**.jsonl`,
  `~/.local/share/opencode/opencode.db` (via the `sqlite3` CLI),
  `~/.claude/sessions/<pid>.json`, `~/.claude/projects/**` transcripts and
  `/proc`.
- Paired with the `cli-subagents` skill, which tells Claude how to start
  Codex, opencode and `claude -p` runs and pick their models.

## Capabilities and Constraints

- Up to 6 sessions, running ones first, then the newest; running ones past
  the sixth are counted. A finished one stays, with its age, until a running
  or newer one needs its cell or the person dismisses it (a stalled one
  too, by click or by the digit of its cell). Per session: the
  CLI (`subagent` for the Agent tool's), its state (what it does now, then
  done, interrupted, failed, or lost for a Codex run killed mid-turn), id,
  model,
  reasoning effort when recorded, folder, prompt, then replies, tool calls
  (`$`) and the first lines of their output.
- Limits row above the sessions: Codex from its newest rollout, Claude as the
  status line has them, opencode's OpenCode Go allowance. A CLI that ran no
  agent shows its limits only at 90% or more.
- Linux only (`/proc`, `pgrep`); opencode support needs `sqlite3` on PATH.
- A failed poll leaves the pane working and shows nothing; a source that
  stays unavailable shows one dim line.
- No DOM and no Node in the hooks module; everything goes through `$`.
- Terminology: a "session" is one agent run; "Claude's" means started by
  this Claude session.
- Planned: AGY support.

## Brand Commitments

- Name: open-pane, lowercase.
- Voice: plain, short, literal sentences. No em dashes and no middle dots in
  any UI text or doc.

## Evidence on Hand

README.md and the tests in `tests/`. No screenshots, testimonials or usage
numbers exist; do not invent them.

## Product Principles

- Only this session's agents: attribution is exact before it is complete.
- Read, never interfere: the pane observes the CLIs and never changes their
  files or runs.
- Glanceable at one-second refresh: state and progress readable in a narrow
  terminal column.
- Never break the chat: a failed poll shows nothing rather than an error. A
  source that stays broken (no `sqlite3`, say) gets one dim line naming it.
