# The review test

Which bugs do AI review agents find in Rhythm's own code, and which do they miss?

There are 50 pull requests, written for Rhythm as it was on 22 December 2026. 40 of
them have exactly one bug, put in on purpose. 10 have nothing wrong, to see who cries
wolf. The agents don't know any of this.

## Running it

From the project folder:

```bash
node review-lab/lab.mjs prepare            # makes ~/rhythm-review-lab, takes seconds
node review-lab/lab.mjs run claude 1-10    # start with ten
node review-lab/lab.mjs judge
node review-lab/lab.mjs report
```

Leave out `1-10` for all 50. Every review is saved in `results/` as soon as it's
done, so you can stop and start again. `node review-lab/lab.mjs show 7` prints one
pull request with its bug and what everyone said about it.

## The agents

| Name | What it is | What it sees | What it needs |
|---|---|---|---|
| `claude` | Claude Code, with our own instructions in `prompt.md` | the change, and any file it opens | `claude`, signed in. `--model opus` for another model |
| `coderabbit` | CodeRabbit's command-line reviewer | the change, and the files around it (up to 95 KB, chosen by the test) | `coderabbit auth login`. Free: 3 reviews an hour; the test waits by itself |
| `pr-agent` | PR-Agent 0.51.0 with your private model | only the change | `uv`, and Ollama |
| `own` | our own agent, in `agent.mjs`, with the same private model and the same `prompt.md` as Claude Code | the change, and any file it opens | Ollama |

All four also get the project's rules, `AGENTS.md`.

The last two look for Ollama at 10.10.20.40, the `ai` container. To use another one, for
example on your Mac, add `--ollama http://127.0.0.1:11434`. Start that one with
`OLLAMA_CONTEXT_LENGTH=16384 ollama serve`, or PR-Agent sees only a part of each change.

Useful options: `--parallel 3` does three reviews at a time, `--as claude-opus` keeps a
second run apart, and `--no-rules` leaves out `AGENTS.md`, to see whether those rules help.

## Our own agent

`agent.mjs` is written to be read. An agent is a model, instructions, something to read and
a fixed form for the answer, and those are its four parts. In between is a loop: the model
says what it wants to look at, the program shows it, until the model has seen enough. It can
only read, and only files that Git knows. A comment that quotes code which doesn't exist is
left out, because small models sometimes make things up.

It also works outside the test, on whatever you changed since `main`:

```bash
node review-lab/agent.mjs
```

To make it better, change `prompt.md` or `agent.mjs` and compare the two:

```bash
node review-lab/lab.mjs run own --as own-2
node review-lab/lab.mjs judge
node review-lab/lab.mjs report --only own,own-2
```

`--think` lets the model think before every step. That's slower, and worth a try.

**Another agent** is one more function in `lab.mjs`, under `agents`. It gets the pull
request, the diff and a folder with the project, and returns its comments:
`{ model, comments: [{ file, line, text }] }`.

## How it's scored

`judge` goes through every comment and gives it a verdict: it found the bug, it's
another real problem, it's wrong, or it's only an opinion. Claude does that without
seeing who wrote the comment. With `--by-hand` you do it yourself. The verdicts are in
`results/verdicts.json`, and you can change them there.

## The pull requests

Each folder in `cases/` has:

- `pr.md` and `change.patch`: what the agents see
- `answer.json`: the bug, what it does to people, how bad it is, and what you need to
  see it: the changed lines (15 bugs), a rule in `AGENTS.md` (12) or another file (13)
- `fix.patch`: the few lines that take the bug out
- `proof.mjs`: a check on the running app that fails with the bug and passes without it

`node review-lab/lab.mjs check` runs all the proofs, and Rhythm's own tests and type
checks, which stay green with every bug in place: that's the point of a review. It needs
`docker compose up -d postgres cache queue` and takes about half an hour for all 50.

`base.tar.gz` is the code the pull requests start from, so the test keeps working when
Rhythm changes.
