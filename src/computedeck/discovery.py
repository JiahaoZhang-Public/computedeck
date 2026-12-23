"""What each host of the user's SSH configuration is, as sources ready to add.

One read-only command per host, over the strict non-interactive SSH of collection, says which
scheduler or GPUs the login node has. Its output is untrusted text: only marked lines are
read, and only values of a narrow shape are kept. Nothing is saved here.
"""

import asyncio
import os
import re
import shlex
from collections.abc import AsyncGenerator, Callable, Iterable
from contextlib import AbstractAsyncContextManager
from pathlib import Path
from typing import Any

from . import drivers, ssh_hosts
from .doctor import LOGIN_HINTS, ssh_config
from .drivers import ssh
from .records import slug
from .ssh_config import validate_alias, validate_username

MAX_ALIASES = 50
_MARK = "computedeck:"
# Run by sh, whatever the login shell is, and on one line so that csh can quote it.
_SCRIPT = "; ".join(
    [
        'have() { command -v "$1" >/dev/null 2>&1; }',
        f"say() {{ echo '{_MARK}'\"$@\"; }}",
        "if have squeue && have scontrol; then say slurm",
        "scontrol show config 2>/dev/null | grep -E '^(ClusterName|SlurmctldHost)' | head -n 4 "
        f"| sed 's/^/{_MARK}conf /'",
        "elif have qstat && have pbsnodes; then say pbs",
        "elif have bjobs && have bhosts; then say lsf",
        f"lsid 2>/dev/null | sed -n 's/^My cluster name is /{_MARK}cluster /p' | head -n 1",
        "else if have nvidia-smi; then say nvidia",
        "nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 64 "
        f"| sed 's/^/{_MARK}gpu /'",
        "elif have rocm-smi; then say rocm",
        "rocm-smi --showproductname 2>/dev/null "
        f"| sed -n 's/.*Card [Ss]eries:[[:space:]]*/{_MARK}gpu /p' | head -n 64",
        "fi",
        "have python3 && say python",
        'if have kubectl; then c=$(kubectl config current-context 2>/dev/null) && say "context $c"',
        "n=$(kubectl config view --minify -o 'jsonpath={..namespace}' 2>/dev/null) "
        '&& say "namespace $n"',
        "fi",
        "fi",
        "say done",
    ]
)
COMMAND = shlex.join(["sh", "-c", _SCRIPT])
_CLUSTER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,39}")
# Names many sites leave unchanged: two such clusters are not the same cluster.
_GENERIC = {"cluster", "default", "linux", "slurm"}
_GPU = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ()_.+/-]{0,59}")
_CONTEXT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:@/-]{0,252}")
_NAMESPACE = re.compile(r"[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?")
_CODE_HOST = re.compile(
    r"(^|\.)(github|gitlab|bitbucket|codeberg|gitee)(\.|$)|^git[.-]|"
    r"(^|\.)(ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com|hf\.co)$",
    re.I,
)

Slot = Callable[[str], AbstractAsyncContextManager[Any]]


def is_code_host(host: dict[str, Any]) -> bool:
    """A Git server: it has no jobs or GPUs, so it is never chosen unless the user does."""
    names = (host["alias"], host.get("hostname") or "")
    return host.get("user") == "git" or any(_CODE_HOST.search(name) for name in names)


def hosts(ssh_dir: Path) -> list[dict[str, Any]]:
    """The configured hosts, those that are Git servers marked and last."""
    found = [
        {**host, "code_host": is_code_host(host)} for host in ssh_hosts.discover(ssh_dir)["hosts"]
    ]
    return sorted(found, key=lambda host: host["code_host"])


def cloud_credentials(sources: list[dict[str, Any]]) -> list[dict[str, str]]:
    """Cloud drivers whose usual environment variable is set. Names only, never values."""
    found = []
    for name in drivers.names():
        for field in drivers.describe(name)["fields"]:  # type: ignore[attr-defined]
            reference = field["default"]
            if (
                field["key"] == "credential"
                and reference.startswith("env:")
                and os.environ.get(reference[4:])
                and not any(
                    source["driver"] == name and source.get("credential") == reference
                    for source in sources
                )
            ):
                label = drivers.describe(name)["label"]["en"]  # type: ignore[index]
                found.append({"driver": name, "name": label, "credential": reference})
    return found


def _proposal(alias: str, **values: Any) -> dict[str, Any]:
    return {
        "alias": alias,
        "status": "nothing",
        "driver": None,
        "name": alias,
        "username": "",
        "options": {},
        "cluster_id": None,
        "cluster_name": None,
        "controller": None,
        "gpus": [],
        "context": None,
        "needs_python": False,
        "exists": False,
        "same_as": None,
        **values,
    }


def _failed(alias: str, error: BaseException, username: str = "") -> dict[str, Any]:
    cause = ssh.failure_cause(error)
    en, zh = LOGIN_HINTS.get(cause, LOGIN_HINTS["unknown"])
    # Only ssh's own words are shown, and as one printable line.
    text = str(error) if isinstance(error, ssh.SSHError) else ""
    detail = "".join(char if char.isprintable() else " " for char in text)[:300]
    return _proposal(
        alias,
        status="failed",
        username=username,
        cause=cause,
        advice={"en": en, "zh-CN": zh},
        detail=detail,
    )


def parse(alias: str, username: str, output: str) -> dict[str, Any]:
    """The proposal for one host from the output of ``COMMAND``."""
    facts: dict[str, list[str]] = {}
    for line in output[:65536].splitlines():
        if line.startswith(_MARK):
            key, _, value = line[len(_MARK) :].partition(" ")
            facts.setdefault(key, []).append(value.strip())
    if "done" not in facts:
        return _failed(alias, ValueError("Unexpected output"), username)
    proposal = _proposal(alias, username=username)
    conf = dict(
        (key.strip().partition("[")[0], value.strip())
        for key, _, value in (line.partition("=") for line in facts.get("conf", []))
    )
    cluster = conf.get("ClusterName") or next(iter(facts.get("cluster", [])), "")
    if _CLUSTER.fullmatch(cluster):
        proposal["cluster_name"] = cluster
    controller = conf.get("SlurmctldHost", "")
    proposal["controller"] = controller[:200] if controller.isprintable() else None
    for scheduler in ("slurm", "pbs", "lsf"):
        if scheduler in facts:
            if cluster and cluster.lower() not in _GENERIC and proposal["cluster_name"]:
                proposal["name"] = cluster
            return {**proposal, "status": "found", "driver": scheduler}
    if "nvidia" in facts or "rocm" in facts:
        names = [name for name in facts.get("gpu", []) if _GPU.fullmatch(name)]
        gpus = [{"name": name, "count": names.count(name)} for name in dict.fromkeys(names)]
        python = "python" in facts
        return {
            **proposal,
            "status": "found",
            # The machine driver runs a Python script there.
            "driver": "ssh" if python else None,
            "needs_python": not python,
            "username": "",
            "gpus": gpus,
        }
    context = next(iter(facts.get("context", [])), "")
    if _CONTEXT.fullmatch(context):
        namespace = next(iter(facts.get("namespace", [])), "")
        return {
            **proposal,
            "status": "found",
            "driver": "kubernetes",
            "username": namespace if _NAMESPACE.fullmatch(namespace) else "default",
            "options": {"context": context},
            "context": context,
        }
    return {**proposal, "username": ""}


async def probe(alias: str) -> dict[str, Any]:
    """Look at one host once. Never prompts, never changes anything there."""
    username = ""
    try:
        validate_alias(alias)
        resolved = (await ssh_config(alias, [])).get("user", "")
        try:
            username = validate_username(resolved)
        except ValueError:
            username = ""
        output = await ssh.run(alias, COMMAND)
    except (ssh.SSHError, OSError, TimeoutError, ValueError) as error:
        return _failed(alias, error, username)
    return parse(alias, username, output)


class Proposals:
    """Fits proposals to the sources there are and to each other."""

    def __init__(self, sources: list[dict[str, Any]]) -> None:
        self.sources = sources
        # Source id -> alias, and cluster id -> controller, of what was proposed so far.
        self.taken: dict[str, str] = {}
        self.controllers: dict[str, str | None] = {}

    def fit(self, proposal: dict[str, Any]) -> dict[str, Any]:
        alias = proposal["alias"]
        if any(source.get("ssh_alias") == alias for source in self.sources):
            return {**proposal, "exists": True}
        if not proposal["driver"]:
            return proposal
        result = dict(proposal)
        try:
            cluster = slug(result["name"])
        except ValueError:
            cluster = slug(f"host-{alias}")
        members = [source for source in self.sources if source["cluster_id"] == cluster]
        other_machine = self.controllers.get(cluster, result["controller"]) != result["controller"]
        if other_machine or any(source["driver"] != result["driver"] for source in members):
            # Another cluster under the same name.
            result["name"] = f"{result['name']} ({alias})"
            cluster, members = slug(result["name"]), []
        elif members:
            result.update(name=members[0]["name"], cluster_id=cluster)
        source_id = f"{cluster}-{slug(result['username'] or result['driver'])}"
        same = next((source for source in self.sources if source["id"] == source_id), None)
        if same:
            # Through another alias. Sources keep no controller, so say which login it matches.
            return {**result, "same_as": same.get("ssh_alias") or same["name"]}
        if source_id in self.taken:
            return {**result, "same_as": self.taken[source_id]}
        self.taken[source_id] = alias
        self.controllers[cluster] = result["controller"]
        return result


async def discover(
    aliases: Iterable[str], sources: list[dict[str, Any]], slot: Slot
) -> AsyncGenerator[dict[str, Any], None]:
    """Proposals as the hosts answer. ``slot(alias)`` bounds how many are asked at once."""
    fitted = Proposals(sources)

    async def one(alias: str) -> dict[str, Any]:
        async with slot(alias):
            return await probe(alias)

    tasks = [asyncio.create_task(one(alias)) for alias in dict.fromkeys(aliases)]
    try:
        for next_done in asyncio.as_completed(tasks):
            yield fitted.fit(await next_done)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
