# ComputeDeck in the terminal

Four commands answer from the figures ComputeDeck has already collected. They read this
computer's database, so they work with the service running or stopped, and they never
contact a cluster. Add `--example` to try them without a source.

| Command | Answers |
|---|---|
| `computedeck status` | what you use now, how fresh each source is, and what needs attention |
| `computedeck jobs` | your running and queued jobs on every cluster |
| `computedeck gpus` | where GPUs are free, most free first |
| `computedeck wait <job>` | nothing until the job ends; then how it ended |

An unknown figure is `-` and never zero. `4+` is a total that misses something, and old
data shows its age. `status` counts each task of an array, where the app lists the array once.

## Jobs

```bash
computedeck jobs llama
```

```bash
computedeck jobs --state failed --cluster "Cluster A"
```

The word can be part of a name, id, user, partition or node. Failed jobs are those of the
last 24 hours. Elements of an array that share a state and outcome are one line, with their
GPUs added up; `varies` marks a node, reason or time that differs between them.

## Free GPUs

```bash
computedeck gpus --model h100 --count 8
```

`--count` lists only the places with that many free, and exits with 1 when there are none.
Free means free on the machines; your own limits may allow less. **Where to run** in the app
takes them into account.

A machine added by hand goes by its own last check. The last column says `not current` where
that check no longer holds, and `automatic reading off` where nothing reads the machine;
`--json` gives `automatic_reading` for these rows. `--count` lists no figure that is not current.

## Wait for a job

```bash
computedeck wait 48210 && ./next-step.sh
```

This needs the service running, because the service sees the job end. For an array, give the
array's id: the command returns when its last element has ended. `--timeout 90` gives up after
90 minutes, and `--quiet` prints only the result. A job that has left the queue counts as
running until the scheduler's accounting says how it ended.

| Exit status | Meaning |
|---|---|
| 0 | completed |
| 1 | failed, cancelled or ended by the scheduler; for an array, at least one element |
| 2 | no such job, or more than one with that id: name the cluster |
| 3 | unknown: it ended without a recorded outcome, a collection failed, or the data cannot be read |
| 124 | the time given was up |

To be told in the app instead, open the job and choose **Tell me when it ends**. If the job
leaves the list without a recorded ending, for example after you change the source's
connection, the message says that the outcome is unknown.

## Use in scripts

`status`, `jobs` and `gpus` take `--json`. A figure that is not fully known is `null`, with the
known part beside it: `"gpus_in_use": null, "gpus_in_use_known": 27`. Each row has the time of
its observation.

```bash
computedeck jobs --state running --json | jq -r '.[] | [.id, .name, .node] | @tsv'
```

With ComputeDeck on a server, run these commands there, for example `ssh my-server computedeck
status`.
