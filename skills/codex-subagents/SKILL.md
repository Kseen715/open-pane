---
name: codex-subagents
description: Pick the Codex model and reasoning effort for each Codex run, and the Claude model for the subagent that runs it. Use whenever you start `codex exec`, yourself or through a subagent, including several in parallel.
---

# Codex subagents

Choose per run, from the task, never one setting for all. Pass both flags on
every `codex exec`:

```
codex exec -m <model> -c model_reasoning_effort=<effort> '<task>' < /dev/null
```

## Model

The account's models change. Read the current list before choosing:

```
python3 -c "import json,os;h=os.environ.get('CODEX_HOME') or os.path.expanduser('~/.codex');[print(m['slug'],'-',m['description']) for m in json.load(open(h+'/models_cache.json'))['models'] if m.get('visibility')=='list']"
```

Pick by the description, newest generation first:

- "Fast and affordable", "easier tasks": lookups, renames, formatting, one-file edits with an obvious fix.
- "Fast, go-to", "everyday work": the default. Normal features, bug fixes, tests, refactors in a few files.
- "Most capable", "complex": unclear bugs, design across many files, security, concurrency, migrations.
- "Visual understanding", "computer use": screenshots, images, UI checks.

Skip "Previous generation", "Legacy" and hidden models unless the person names one.

## Effort

| Effort | When |
| --- | --- |
| `low` | Mechanical work: the steps are known, only typing remains. |
| `medium` | Default: normal coding with some judgement. |
| `high` | Root cause unknown, several files interact, or a wrong answer costs a lot. |
| `xhigh` | Hard reasoning: algorithms, subtle concurrency, a bug earlier runs did not fix. |
| `max` | Only when the person asks, or `xhigh` already failed on the same task. |

Raise one step after a failed run on the same task. Do not raise both model
and effort at once without a reason.

## The Claude subagent that runs Codex

A subagent that only starts `codex exec` and reports its output does no
reasoning of its own: start it with the Agent tool's `model: "haiku"`. Give
it the full command, with model and effort already chosen, and a Bash timeout
that fits the task (up to 600000 ms). Use a stronger subagent model only when
the subagent must itself judge or check Codex's result.

Name each choice in one line when you start the run, for example
`codex: gpt-x-sol, medium (two-file bug fix)`, so the person can correct it.
