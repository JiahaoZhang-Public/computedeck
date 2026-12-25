"""What a Slurm job left behind, read on request: the end of its output, its memory use and
where it was submitted from.

Nothing read here is stored or logged: job output may hold secrets.
"""

import asyncio
import re
import shlex
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from . import routes
from .drivers import ssh
from .ssh_config import validate_alias, validate_username
from .store import Store, now

LOG_LINES = 60
# Only the end of a log is read. A progress bar can put gigabytes on one line, so the
# bytes are bounded before the lines, and what is shown is bounded once more.
LOG_BYTES = 65536
LOG_CHARS = 8000
# One click waits this long at most, a collection of the same cluster included.
INSPECT_SECONDS = 60

_PATH = re.compile(r"/[^\x00-\x1f]{1,1000}")
_JOB_ID = re.compile(r"[0-9]+(_[0-9]+)?")
# Terminal escape sequences, then every other control character but tab and newline.
_ESCAPES = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b\n]*(?:\x07|\x1b\\)?|[@-_])")
_CONTROLS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")
_MEMORY = re.compile(r"([0-9]+(?:\.[0-9]+)?)([KMGT]?)([nc]?)")
_UNITS = {"K": 1 / 1024, "": 1, "M": 1, "G": 1024, "T": 1024**2}
_SACCT_FIELDS = (
    "JobID",
    "State",
    "ExitCode",
    "Elapsed",
    "Timelimit",
    "ReqMem",
    "MaxRSS",
    "ReqTRES",
    "NNodes",
    "NTasks",
)

Run = Callable[[str], Awaitable[str]]
Part = tuple[dict[str, Any] | None, str | None]


class InspectInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_id: str = Field(max_length=200)
    job_id: str = Field(max_length=200)


def scheduler_id(job_id: str) -> str | None:
    """Slurm's own id at the end of a row id, only if it is safe to put in a command."""
    value = job_id.rsplit(":", 1)[-1]
    return value if _JOB_ID.fullmatch(value) else None


def reported(store: Store, source_id: str, job_id: str) -> bool:
    """Whether this source has reported the job: listed now, failed lately or in an event."""
    snapshot = store.snapshot(source_id) or {}
    return any(
        job["id"] == job_id for key in ("jobs", "failures") for job in snapshot.get(key, [])
    ) or bool(store.query_events(1, source_id=source_id, job=job_id))


def _as_shown(text: str) -> str:
    """Each line as a terminal leaves it: a progress bar's carriage returns overwrite it."""
    return "\n".join(line.rstrip("\r").rsplit("\r", 1)[-1] for line in text.split("\n"))


def _output_paths(details: str) -> list[str]:
    # scontrol prints these fields on dedicated indented lines. Never interpret
    # key-looking text embedded in JobName, Comment or another field as a path.
    paths = []
    for line in details.splitlines():
        line = line.strip()
        if line.startswith(("StdOut=", "StdErr=")):
            path = line.split("=", 1)[1]
            if _PATH.fullmatch(path):
                paths.append(path)
    return list(dict.fromkeys(paths))


def _plain(path: str) -> bool:
    return bool(_PATH.fullmatch(path)) and path.isprintable()


def _cores(details: str) -> int | None:
    """The cores of a job that ran one task on each node. ``sbatch -c`` counts them for each
    task: of a job with several, its script says how they are shared, and nothing is added."""
    lines = {line.strip() for line in details.splitlines()}
    counts = [line for line in lines if line.startswith("NumNodes=")]
    if len(counts) != 1:
        return None
    fields = dict(word.split("=", 1) for word in counts[0].split() if "=" in word)
    cores = fields.get("CPUs/Task", "")
    return (
        int(cores) if cores.isdecimal() and fields.get("NumTasks") == fields["NumNodes"] else None
    )


def _submitted(details: str) -> dict[str, str]:
    """The folder a job was submitted from, and its script where ``Command=`` is that alone.

    A command with arguments may hold a secret, and a space in a path cannot be told from the
    one before an argument, so neither is passed on. Only a line that starts with the key
    counts, and two such lines that disagree say nothing: a name may hold a line break.
    """
    lines = [line.strip() for line in details.splitlines()]

    def only(key: str) -> str:
        values = {line.removeprefix(key) for line in lines if line.startswith(key)}
        value = values.pop() if len(values) == 1 else ""
        return value if _plain(value) else ""

    folder, script = only("WorkDir="), only("Command=")
    if not folder:
        return {}
    # What srun or salloc ran is a program, which sbatch does not take.
    interactive = any(line.startswith("Requeue=") and " BatchFlag=0 " in line for line in lines)
    if script.split() != [script] or interactive:
        return {"folder": folder}
    return {"folder": folder, "script": script}


def _sh(script: str) -> str:
    """Run by sh: csh reads ``2>`` as an argument and a redirection of stdout."""
    return shlex.join(["sh", "-c", script])


def _show_job(job_id: str) -> str:
    return _sh(f"scontrol show job {job_id} 2>/dev/null || true")


def _tail(path: str, lines: int) -> str:
    return f"tail -c {LOG_BYTES} -- {shlex.quote(path)} | tail -n {lines}"


async def job_log(store: Store, event: dict[str, Any]) -> str | None:
    """The last lines of a Slurm job's output, read over the source's SSH alias."""
    source = store.source(event.get("source_id") or "")
    job = (event.get("data") or {}).get("job") or {}
    if not source or source.get("driver") != "slurm" or not job.get("id"):
        return None
    job_id = scheduler_id(str(job["id"]))
    if job_id is None:
        return None
    # A source collected through an SSH jump host is read through it as well.
    jump = routes.jump_alias(store.node(source.get("node") or ""))
    try:
        alias = validate_alias(source.get("ssh_alias") or "")
        if jump is not None:
            validate_alias(jump)
    except ValueError:
        return None
    with ssh.through(jump):
        # Slurm keeps a finished job in scontrol for a few minutes (MinJobAge). OSError covers
        # a timeout and an ssh that cannot be started; the message is then sent without a log.
        try:
            details = await ssh.run(alias, _show_job(job_id))
        except (ssh.SSHError, OSError):
            return None
        for path in _output_paths(details):
            try:
                text = await ssh.run(alias, _tail(path, LOG_LINES))
            except (ssh.SSHError, OSError):
                continue
            if text.strip():
                return _as_shown(text[-LOG_BYTES:])[-LOG_CHARS:]
    return None


async def _why_empty(run: Run, path: str) -> str:
    """A tail that printed nothing: an empty file, or one that cannot be read."""
    script = f"LC_ALL=C head -c 0 -- {shlex.quote(path)} 2>&1 || true"
    error = (await run(_sh(script))).strip()
    if not error:
        return "empty"
    if error.endswith("No such file or directory"):
        return "file_gone"
    return "permission_denied" if error.endswith("Permission denied") else "unreadable"


async def _read_log(run: Run, job_id: str, submitted: dict[str, Any]) -> Part:
    details = await run(_show_job(job_id))
    if "JobId=" not in details:
        return None, "job_forgotten"
    submitted.update(_submitted(details))
    if cores := _cores(details):
        submitted["cpus"] = cores
    reason = None
    for path in _output_paths(details):
        # One line more than is shown tells whether the file has more.
        text = await run(_tail(path, LOG_LINES + 1))
        lines = _as_shown(text[-LOG_BYTES:]).removesuffix("\n").split("\n")
        shown = _CONTROLS.sub("", _ESCAPES.sub("", "\n".join(lines[-LOG_LINES:])))
        if shown.strip():
            truncated = (
                len(lines) > LOG_LINES or len(shown) > LOG_CHARS or len(text.encode()) >= LOG_BYTES
            )
            return {"text": shown[-LOG_CHARS:], "path": path, "truncated": truncated}, None
        reason = reason or await _why_empty(run, path)
    return None, reason or "no_output_file"


def _megabytes(value: str) -> float | None:
    match = _MEMORY.fullmatch(value)
    return float(match[1]) * _UNITS[match[2]] if match else None


def _requested(job: dict[str, str]) -> float | None:
    """Memory requested for the whole job. ReqTRES is a total; older Slurm prints ReqMem
    per node (``n``) or per CPU (``c``)."""
    tres = dict(part.split("=", 1) for part in job["ReqTRES"].split(",") if "=" in part)
    if "mem" in tres:
        return _megabytes(tres["mem"]) or None
    match = _MEMORY.fullmatch(job["ReqMem"])
    if not match:
        return None
    each = float(match[1]) * _UNITS[match[2]]
    count = {"": "1", "n": job["NNodes"], "c": tres.get("cpu", "")}[match[3]]
    return each * int(count) or None if count.isdigit() else None


def _rows(output: str) -> list[dict[str, str]]:
    """``sacct``'s rows by field. WorkDir is asked last: a folder's name may hold the ``|``."""
    fields = (*_SACCT_FIELDS, "WorkDir")
    return [
        dict(zip(fields, columns, strict=False))
        for line in output.splitlines()
        if len(columns := line.split("|", len(_SACCT_FIELDS))) >= len(_SACCT_FIELDS)
    ]


def parse_memory(output: str, job_id: str) -> Part:
    """Requested and peak memory from one job's ``sacct`` rows.

    MaxRSS is the largest single task of a step. It compares with the job's request only
    when the job ran one task on one node (``basis`` "job", otherwise "task").
    """
    rows = _rows(output)
    job = next((row for row in rows if row["JobID"] == job_id), None)
    if job is None:
        return None, "no_accounting"
    steps = [row for row in rows if row["JobID"].startswith(f"{job_id}.")]
    running = job["State"].startswith("RUNNING")
    # While a job runs, only its finished steps have a figure, which is not its peak.
    peak = None if running else max((_megabytes(s["MaxRSS"]) or 0 for s in steps), default=0)
    requested = _requested(job)
    reason = None if peak else "still_running" if running else "not_sampled"
    if not peak and requested is None:
        return None, reason
    single = job["NNodes"] == "1" and all(step["NTasks"] == "1" for step in steps)
    memory = {
        "requested_mb": None if requested is None else round(requested),
        "peak_mb": round(peak) if peak else None,
        "basis": "job" if single else "task",
    }
    return memory, reason


async def _read_memory(run: Run, job_id: str, submitted: dict[str, Any]) -> Part:
    # WorkDir tells the folder of a job Slurm has forgotten. An sacct that does not know the
    # field refuses the whole query, which is then asked without it.
    for fields in ((*_SACCT_FIELDS, "WorkDir"), _SACCT_FIELDS):
        command = shlex.join(
            [
                "sacct",
                "-j",
                job_id,
                "--parsable2",
                "--noheader",
                "--units=M",
                "--format=" + ",".join(fields),
            ]
        )
        try:
            output = await run(command)
        except ssh.SSHError as error:
            # 255 is ssh's own failure; any other status is sacct's.
            if error.returncode == 255:
                raise
            continue
        folder = next(
            (row.get("WorkDir", "") for row in _rows(output) if row["JobID"] == job_id), ""
        )
        if _plain(folder):
            submitted.setdefault("folder", folder)
        return parse_memory(output, job_id)
    return None, "no_accounting"


async def _attempt(reading: Awaitable[Part]) -> Part:
    try:
        return await reading
    except TimeoutError:
        return None, "timeout"
    except (ssh.SSHError, OSError):
        return None, "unreachable"


def answer(log: Part, memory: Part, submitted: dict[str, Any] | None = None) -> dict[str, Any]:
    """``folder``, ``script`` and ``cpus`` are there only where Slurm told them."""
    return {
        "log": log[0],
        "log_reason": log[1],
        "memory": memory[0],
        "memory_reason": memory[1],
        "observed_at": now(),
        **(submitted or {}),
    }


def unavailable(reason: str) -> dict[str, Any]:
    return answer((None, reason), (None, reason))


async def inspect(store: Store, source: dict[str, Any], job_id: str) -> dict[str, Any]:
    """Read one reported job's output and memory; ``job_id`` is Slurm's own, validated."""
    if source.get("driver") != "slurm":
        return unavailable("not_slurm")
    node = store.node(source.get("node") or "")
    if source.get("node") and (node is None or routes.mode(node) == "collect"):
        # That machine's SSH configuration reaches the cluster; this one's may not.
        return unavailable("collected_by_node")
    try:
        alias = validate_alias(source.get("ssh_alias") or "")
        username = validate_username(source.get("username") or "")
        route = ssh.through(routes.jump_alias(node))
    except ValueError:
        return unavailable("unreachable")
    run = partial(ssh.run, alias, options=["-l", username])
    submitted: dict[str, Any] = {}
    with route:
        log = await _attempt(_read_log(run, job_id, submitted))
        # A host that did not answer is not asked again.
        if log[1] in ("timeout", "unreachable"):
            return answer(log, log, submitted)
        memory = await _attempt(_read_memory(run, job_id, submitted))
        return answer(log, memory, submitted)


async def read(
    store: Store,
    source: dict[str, Any],
    job_id: str,
    slots: asyncio.Semaphore,
    cluster: asyncio.Lock,
) -> dict[str, Any]:
    """``inspect`` within the limits collection keeps, and one deadline for all of it."""
    try:
        async with asyncio.timeout(INSPECT_SECONDS):
            # The cluster first, as collection does: the other order could block both.
            async with cluster, slots:
                return await inspect(store, source, job_id)
    except TimeoutError:
        return unavailable("timeout")
