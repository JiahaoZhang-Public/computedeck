"""Strict, non-interactive OpenSSH execution using the user's existing configuration.

Inside ``through(jump)`` every connection goes through that SSH jump host, as with
``ssh -J``. The route travels in a context variable, so drivers and plugins that call
``ssh_command`` or ``run`` are routed without knowing it, including in tasks they start.
"""

import asyncio
import os
import re
import shlex
import signal
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager, suppress
from contextvars import ContextVar

from ..errors import SourceError
from ..ssh_config import validate_alias

# OpenSSH lines that say nothing to the user: banner rules around host-key warnings, and
# the placeholder endpoint it prints when a ProxyCommand or ProxyJump connection fails.
_NOISE = re.compile(r"^[@*=#-]+$|^Connection to UNKNOWN port \d+ ")
# Every connection, and the jump hop of a routed one: no prompts, verified host keys, no
# forwarding, no terminal and nothing run locally or by the configuration.
STRICT = (
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ClearAllForwardings=yes",
    "-o",
    "RequestTTY=no",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "RemoteCommand=none",
)
# The SSH jump host (an alias) that connections in the current context go through.
_JUMP: ContextVar[str | None] = ContextVar("computedeck_ssh_jump", default=None)

# One in-flight command per SSH destination; different destinations run in parallel.
_LOCKS: dict[str, asyncio.Lock] = {}
# Listings of large clusters stay far below this. A command that keeps printing is
# stopped instead of filling the service's memory.
MAX_OUTPUT = 64 * 1024 * 1024
MAX_ERROR = 256 * 1024
REAP_SECONDS = 5


class SSHBusyError(RuntimeError):
    """A non-queued check found the destination's SSH budget occupied."""


class SSHError(RuntimeError):
    """The remote command or connection failed. The message is untranslated remote text."""

    def __init__(self, message: str, returncode: int | None = None) -> None:
        super().__init__(message)
        self.returncode = returncode


def failure_cause(error: BaseException) -> str:
    """Classify OpenSSH diagnostics without guessing a cause for unknown failures."""
    if isinstance(error, SSHError) and error.returncode != 255:
        return "unknown"
    text = str(error).lower()
    if "permission denied" in text or "authentication failed" in text:
        return "authentication"
    if "host key" in text or "remote host identification has changed" in text:
        return "host_key"
    if isinstance(error, TimeoutError) or "timed out" in text or "timeout" in text:
        return "timeout"
    if (
        "no route" in text
        or "network is unreachable" in text
        or "could not resolve hostname" in text
    ):
        return "network"
    if "connection refused" in text:
        return "refused"
    if "connection closed" in text or "connection reset" in text:
        return "closed"
    return "unknown"


def source_error(error: SSHError) -> SourceError:
    """A source's failure, coded by its cause when OpenSSH's own words say which."""
    cause = failure_cause(error)
    return SourceError("ssh_failed" if cause == "unknown" else f"ssh_{cause}", str(error))


def through(jump: str | None) -> AbstractContextManager[None]:
    """Make every SSH connection in this context go through the jump host alias ``jump``.

    ``None`` connects directly. Tasks and threads started inside inherit the route. An alias
    that is not a plain SSH alias raises ValueError here, before anything connects.
    """
    return _route(validate_alias(jump) if jump else None)


@contextmanager
def _route(jump: str | None) -> Iterator[None]:
    token = _JUMP.set(jump)
    try:
        yield
    finally:
        _JUMP.reset(token)


def route_options() -> list[str]:
    """The options that send a connection through the current jump host, if any.

    OpenSSH does not pass command-line options on to a ProxyJump connection, so the hop is
    an explicit ``ssh -W`` ProxyCommand with the same strict options. Given on the command
    line, it also replaces any ProxyJump or ProxyCommand of the destination's Host block:
    the chosen route is the only one. The alias was validated, so it is one plain word.
    """
    jump = _JUMP.get()
    if jump is None:
        return []
    hop = shlex.join(["ssh", *STRICT, "-W", "[%h]:%p", "--", validate_alias(jump)])
    return ["-o", f"ProxyCommand={hop}"]


def _lock(destination: str) -> asyncio.Lock:
    return _LOCKS.setdefault(destination, asyncio.Lock())


def _kill(process: asyncio.subprocess.Process) -> None:
    # ProxyCommand/ProxyJump children can keep our pipes open after SSH exits.
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)


async def _read(
    stream: asyncio.StreamReader, limit: int, process: asyncio.subprocess.Process, over: list[int]
) -> bytes:
    """Up to ``limit`` bytes. Past it the command is killed and the rest discarded, since
    the process is only reaped once both pipes reach end of file."""
    data = bytearray()
    while chunk := await stream.read(1 << 16):
        if over:
            continue
        if len(data) + len(chunk) > limit:
            over.append(limit)
            _kill(process)
            continue
        data.extend(chunk)
    return bytes(data)


async def _feed(process: asyncio.subprocess.Process, data: bytes | None) -> None:
    if data is None or process.stdin is None:
        return
    try:
        process.stdin.write(data)
        await process.stdin.drain()
    except (BrokenPipeError, ConnectionResetError):
        pass
    finally:
        process.stdin.close()


async def ssh_command(
    destination: str,
    command: str,
    options: list[str] | None = None,
    *,
    wait: bool = True,
    input: bytes | None = None,
) -> str:
    """Run one command; callers set an operation-appropriate asyncio timeout."""
    args = ["ssh", "-T", *STRICT, *route_options(), *(options or []), "--", destination, command]
    # Per destination, routed or not: the same login node is never asked twice at once.
    lock = _lock(destination)
    try:
        # A zero wait also respects callers already queued when the lock is released.
        async with asyncio.timeout(None if wait else 0):
            await lock.acquire()
    except TimeoutError:
        raise SSHBusyError("SSH collection is in progress") from None
    try:
        process = await asyncio.create_subprocess_exec(
            *args,
            stdin=asyncio.subprocess.PIPE if input is not None else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
        over: list[int] = []
        try:
            assert process.stdout is not None and process.stderr is not None
            stdout, stderr, _ = await asyncio.gather(
                _read(process.stdout, MAX_OUTPUT, process, over),
                _read(process.stderr, MAX_ERROR, process, over),
                _feed(process, input),
            )
            await process.wait()
        except (TimeoutError, asyncio.CancelledError):
            _kill(process)
            with suppress(TimeoutError):
                await asyncio.wait_for(process.communicate(), REAP_SECONDS)
            raise
    finally:
        lock.release()
    if over:
        size = f"{over[0] >> 20} MiB" if over[0] >= 1 << 20 else f"{over[0] >> 10} KiB"
        raise SSHError(f"The remote command printed more than {size} and was stopped")
    if process.returncode:
        lines = stderr.decode("utf-8", errors="replace").splitlines()
        detail = "\n".join(
            line.strip() for line in lines if line.strip() and not _NOISE.match(line.strip())
        )
        raise SSHError(detail[:300] or "remote command failed", process.returncode)
    return stdout.decode("utf-8", errors="replace")


async def run(destination: str, command: str, options: list[str] | None = None) -> str:
    async with asyncio.timeout(25):
        return await ssh_command(destination, command, options)
