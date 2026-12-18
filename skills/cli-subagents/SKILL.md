---
name: cli-subagents
description: Run other agent CLIs (Codex, opencode) as subagents. Pick the model, and for Codex the reasoning effort, for each run, and the Claude model for the subagent that starts it. Use whenever you start `codex exec` or `opencode run`, yourself or through a subagent, including several in parallel.
---

# CLI subagents

Choose per run, from the task, never one setting for all. Each CLI has its
own section; the Claude subagent that starts any of them is the last one.

## Codex

Pass both flags on every `codex exec`:

```
codex exec -m <model> -c model_reasoning_effort=<effort> '<task>' < /dev/null
```

### Model

The account's models change. Read the current list before choosing:

```
python3 -c "import json,os;h=os.environ.get('CODEX_HOME') or os.path.expanduser('~/.codex');[print(m['slug'],'-',m['description']) for m in json.load(open(h+'/models_cache.json'))['models'] if m.get('visibility')=='list']"
```

Pick by the description, newest generation first:

- "Fast and affordable", "easier tasks": lookups, renames, formatting, one-file edits with an obvious fix.
- "Fast, go-to", "everyday work": the default. Normal features, bug fixes, tests, refactors in a few files.
- "Most capable", "complex": unclear bugs, design across many files, security, concurrency, migrations.
- "Visual understanding", "computer use": screenshots, images, UI checks.

Skip "Previous generation", "Legacy" and hidden models unless the person
names one.

### Effort

| Effort   | When                                                                            |
| -------- | ------------------------------------------------------------------------------- |
| `low`    | Mechanical work: the steps are known, only typing remains.                      |
| `medium` | Default: normal coding with some judgement.                                     |
| `high`   | Root cause unknown, several files interact, or a wrong answer costs a lot.      |
| `xhigh`  | Hard reasoning: algorithms, subtle concurrency, a bug earlier runs did not fix. |
| `max`    | Only when the person asks, or `xhigh` already failed on the same task.          |

Raise one step after a failed run on the same task. Do not raise both model
and effort at once without a reason.

## opencode

Start each run in the folder it works on, with a short title the pane shows:

```
opencode run --auto -m <provider/model> --title '<short-name>' '<task>' < /dev/null
```

`--auto` approves the permissions not denied, so the run never waits on a
question nobody sees. The final reply comes on stdout, the steps on stderr.

Model: the person's choice in `~/.config/opencode/opencode.json`,
`small_model` for subagent work, `model` when the task is hard or needs a
long context. Read them, and the list from `opencode models`, before
choosing:

```
python3 -c "import json,os;c=json.load(open(os.path.expanduser('~/.config/opencode/opencode.json')));print('model',c.get('model'));print('small_model',c.get('small_model'))"
```

Pass a variant (`-m <provider/model>#<variant>`) only when the person names
one.

At most 3 opencode runs at once, unless the person allows more: start the
rest as earlier ones end. Start each run in a Bash command with the words
`opencode run`, so the pane counts it as Claude's.

## The Claude subagent that starts a run

A subagent that only starts a run (`codex exec`, `opencode run`) and reports
its output does no reasoning of its own: start it with the Agent tool's `model: "haiku"`. Give
it the full command, with model and effort already chosen, and a Bash timeout
that fits the task (up to 600000 ms). Use a stronger subagent model only when
the subagent must itself judge or check the run's result.

Name each choice in one line when you start the run, for example
`codex: gpt-x-sol, medium (two-file bug fix)` or
`opencode: provider/model (rename in 4 files)`, so the person can correct
it.
