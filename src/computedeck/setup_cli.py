"""``computedeck setup``: find the clusters and GPU machines of ~/.ssh/config and add them.

It writes to the data directory as ``computedeck import`` does, so it works whether or not the
service is running; a running service collects new sources on its next cycle.
"""

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any

from . import paths

_WHAT = {"slurm": "Slurm", "pbs": "PBS", "lsf": "LSF", "kubernetes": "Kubernetes"}


def describe(proposal: dict[str, Any]) -> str:
    """One line saying what a host is."""
    if proposal["status"] == "failed":
        return f"failed: {proposal['advice']['en']}" + (
            f" ({proposal['detail']})" if proposal["detail"] else ""
        )
    if proposal["gpus"] or proposal["driver"] == "ssh" or proposal["needs_python"]:
        gpus = ", ".join(f"{gpu['count']} x {gpu['name']}" for gpu in proposal["gpus"])
        parts = ["GPU machine", gpus or "GPUs not read"]
        if proposal["needs_python"]:
            parts.append("needs python3 to be read")
    elif proposal["driver"]:
        parts = [_WHAT[proposal["driver"]]]
        if proposal["driver"] == "kubernetes":
            parts += [proposal["context"], f"namespace {proposal['username']}"]
        else:
            parts += [proposal["cluster_name"], proposal["username"]]
    else:
        parts = ["no scheduler or GPU found"]
    if proposal["exists"]:
        parts.append("already added")
    if proposal["same_as"]:
        parts.append(f"same login as {proposal['same_as']}")
    elif proposal["cluster_id"] and not proposal["exists"]:
        parts.append(f"joins {proposal['name']}")
    return " · ".join(part for part in parts if part)


def _choose(listed: list[dict[str, Any]], added: set[str]) -> list[str]:
    """Ask which hosts to look at: numbers, aliases or ``all``."""
    for number, host in enumerate(listed, 1):
        note = " (added)" if host["alias"] in added else " (Git server)" * host["code_host"]
        print(f"{number:3}  {host['alias']}  {host['hostname'] or ''}{note}")
    answer = input("Look at which hosts? Numbers, names or all: ").replace(",", " ").split()
    chosen: list[str] = []
    for word in answer:
        if word == "all":
            chosen += [h["alias"] for h in listed if not h["code_host"] and h["alias"] not in added]
        elif word.isdigit() and 0 < int(word) <= len(listed):
            chosen.append(listed[int(word) - 1]["alias"])
        elif any(host["alias"] == word for host in listed):
            chosen.append(word)
        else:
            raise ValueError(f"No such host: {word}")
    return chosen


async def _look(aliases: list[str], sources: list[dict[str, Any]]) -> list[dict[str, Any]]:
    from . import discovery

    limit = asyncio.Semaphore(3)
    found = {
        row["alias"]: row async for row in discovery.discover(aliases, sources, lambda alias: limit)
    }
    return [found[alias] for alias in dict.fromkeys(aliases)]


def _source(proposal: dict[str, Any]) -> dict[str, Any]:
    body = {
        "name": proposal["name"],
        "driver": proposal["driver"],
        "ssh_alias": proposal["alias"],
        "options": proposal["options"],
    }
    if proposal["username"]:
        body["username"] = proposal["username"]
    if proposal["cluster_id"]:
        body["cluster_id"] = proposal["cluster_id"]
    return body


def setup(args: argparse.Namespace) -> int:
    from . import discovery
    from .ssh_config import validate_alias
    from .store import Store

    database = paths.data_dir() / "computedeck.sqlite"
    sources: list[dict[str, Any]] = []
    if database.is_file():
        reader = Store(database, readonly=True)
        try:
            sources = reader.sources()
        finally:
            reader.db.close()
    try:
        aliases = [validate_alias(alias) for alias in args.alias]
        if not aliases:
            listed = discovery.hosts(Path.home() / ".ssh")
            added = {source.get("ssh_alias") or "" for source in sources}
            if not listed:
                print("No hosts found in ~/.ssh/config.", file=sys.stderr)
                return 1
            if args.yes or args.json:
                aliases = [
                    host["alias"]
                    for host in listed
                    if not host["code_host"] and host["alias"] not in added
                ]
            elif sys.stdin.isatty():
                aliases = _choose(listed, added)
            else:
                print("Name the hosts to look at, or use --yes for all.", file=sys.stderr)
                return 2
    except ValueError as error:
        print(error, file=sys.stderr)
        return 2
    proposals = asyncio.run(_look(aliases, sources))
    if args.json:
        print(json.dumps(proposals, ensure_ascii=False, indent=2))
        return 0
    for proposal in proposals:
        print(f"{proposal['alias']}: {describe(proposal)}")
    addable = [p for p in proposals if p["driver"] and not p["exists"] and p["same_as"] is None]
    if not addable:
        print("Nothing to add.")
        return 0
    noun = "source" if len(addable) == 1 else "sources"
    if not args.yes:
        if not sys.stdin.isatty():
            print("Nothing was added. Run again with --yes.", file=sys.stderr)
            return 1
        names = ", ".join(p["name"] for p in addable)
        if input(f"Add {len(addable)} {noun} ({names})? [y/N] ").strip().lower() not in (
            "y",
            "yes",
        ):
            print("Nothing was added.")
            return 0
    return _add(database, [_source(proposal) for proposal in addable])


def _add(database: Path, bodies: list[dict[str, Any]]) -> int:
    from fastapi import HTTPException
    from pydantic import ValidationError

    from .app import create_source
    from .records import SourceInput
    from .store import Store

    store = Store(database)
    added = 0
    try:
        for body in bodies:
            try:
                create_source(store, SourceInput.model_validate(body))
                added += 1
            except (HTTPException, ValidationError) as error:
                reason = error.detail if isinstance(error, HTTPException) else error
                if isinstance(reason, dict):
                    reason = str(reason["code"]).replace("_", " ")
                print(f"{body['name']} was not added: {reason}", file=sys.stderr)
    finally:
        store.db.close()
    print(f"Added {added} of {len(bodies)}. A running ComputeDeck collects them shortly.")
    return int(added < len(bodies))


def add_parser(commands: Any) -> None:
    setup_command = commands.add_parser(
        "setup", help="find clusters and GPU machines in ~/.ssh/config and add them"
    )
    setup_command.add_argument("alias", nargs="*", help="SSH aliases to look at")
    setup_command.add_argument("--yes", action="store_true", help="add without asking")
    setup_command.add_argument("--json", action="store_true", help="only print what was found")
    setup_command.set_defaults(handler=setup)
