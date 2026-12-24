"""On-demand hardware snapshot of an SSH host. Reads only; deploys nothing.

The snapshot runs the SSH machine driver's read-only probe and reads it the same way, so a
machine added by hand and an SSH machine source agree on what "GPUs in use" means: GPUs with
visible compute processes or significant GPU memory use.
"""

import asyncio
import os
from typing import Any

from .drivers import ssh, ssh_host
from .drivers.base import now
from .errors import SourceError
from .host_identity import ssh_endpoint
from .ssh_config import validate_alias, validate_endpoint, validate_username


def parse_probe(output: str) -> dict[str, Any]:
    snapshot = ssh_host.read_output(output)
    readings, _, warnings = ssh_host.measure(snapshot)
    observed = now()
    return {
        **readings,
        # Processes and their users stay on the machine; the row keeps whether a GPU is taken.
        "gpus": readings["gpus"]
        and [{**gpu, "processes": None, "processes_omitted": 0} for gpu in readings["gpus"]],
        "gpus_observed_at": observed,
        "ssh_endpoint": ssh_endpoint(snapshot.get("ssh_connection")),
        "host_name": snapshot.get("hostname"),
        "metrics_scope": "host_visible",
        "observed_at": observed,
        "ssh_status": "reachable",
        # Why a reading is unknown, e.g. gpu_processes_unavailable on an AMD host.
        "probe_warnings": warnings,
    }


async def probe_instance(instance: dict[str, Any]) -> dict[str, Any]:
    if instance.get("existing_alias"):
        # The host field names an alias already defined in the user's SSH config.
        destination = validate_alias(instance["host"])
        # `login`: who logs in, where the connection says it instead of that config.
        login = instance.get("login")
        options = ["-l", validate_username(login)] if login else []
    else:
        validate_endpoint(instance)
        destination = instance["host"]
        options = ["-p", str(instance["port"])]
        if instance.get("username"):
            options.extend(["-l", instance["username"]])
        if instance.get("identity_file"):
            identity = await asyncio.to_thread(os.path.expanduser, instance["identity_file"])
            options.extend(["-i", identity])
    try:
        output = await ssh.run(destination, ssh_host.probe_command(), options)
    except (ssh.SSHError, TimeoutError, OSError) as error:
        cause = ssh.failure_cause(error)
        code = "ssh_failed" if cause == "unknown" else f"ssh_{cause}"
        raise SourceError(code, str(error)[:300] or None) from None
    result = parse_probe(output)
    # An absent GPU utility says nothing about inventory obtained from the provider.
    for key in ("gpu_count", "gpu_type"):
        if result[key] is None:
            result.pop(key)
    return result
