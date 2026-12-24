"""Command line: run the service, manage configuration, install a login service, connect."""

import argparse
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import webbrowser
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import paths, plugin_cli, setup_cli, terminal


def _with_data_dir(args: argparse.Namespace) -> None:
    if args.data_dir:
        # Absolute, because service files run from a different working directory.
        os.environ["COMPUTEDECK_DATA_DIR"] = str(Path(args.data_dir).expanduser().resolve())


def _port(value: str) -> int:
    try:
        port = int(value)
    except ValueError:
        port = 0
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError(f"{value} is not a port number (1-65535)")
    return port


def _open_page(
    port: int, token: str | None, *, next_path: str = "/", name: str, nonce: str | None = None
) -> bool:
    """Open the web app; a token travels only inside a private launcher file.

    With ``nonce``, only when the listener is the service process that has it.
    """
    from . import auth

    if token is None:
        if nonce is not None and not auth.matches(nonce, auth.service_nonce(port)):
            print(f"Another program answers on port {port}; not opening it.", file=sys.stderr)
            return False
        webbrowser.open(f"http://127.0.0.1:{port}{next_path}")
        return True
    try:
        session_token = auth.browser_session(port, token, nonce)
    except ValueError as error:
        print(error, file=sys.stderr)
        return False
    if session_token is None:
        webbrowser.open(f"http://127.0.0.1:{port}{next_path}")
        return True
    page = auth.launcher(paths.data_dir(), port, session_token, next_path=next_path, name=name)
    webbrowser.open(page.as_uri())
    # The browser reads the file right away; do not leave the token lying around.
    timer = threading.Timer(60, lambda: page.unlink(missing_ok=True))
    timer.daemon = True
    timer.start()
    return True


def _wait_for_port(port: int, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with socket.socket() as probe:
            probe.settimeout(0.5)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(0.2)
    return False


def serve(args: argparse.Namespace) -> int:
    _with_data_dir(args)
    from . import auth
    from .app import serve as run

    port = args.port or paths.port()
    if paths.web_dir() is None:
        print(
            "The web app is missing, so only the API will answer. Install a release, or build "
            "it in a checkout: npm --prefix web ci && npm --prefix web run build",
            file=sys.stderr,
        )

    def ready(nonce: str) -> None:
        print(f"ComputeDeck runs at http://127.0.0.1:{port}  (Ctrl+C stops it)", flush=True)
        print(f"Data and log: {paths.data_dir()}", flush=True)
        if args.open:
            # Only this process: never whatever else may answer on the port.
            data_dir = paths.data_dir()
            token = auth.ensure_token(data_dir) if auth.required(data_dir) else None
            _open_page(port, token, name="open.html", nonce=nonce)

    if not run(port=port, ready=ready):
        print(f"ComputeDeck did not start on 127.0.0.1:{port}.", file=sys.stderr)
        return 1
    return 0


def open_running(args: argparse.Namespace) -> int:
    """Open the service that already runs, signed in when it asks for the token."""
    _with_data_dir(args)
    from . import auth

    port = args.port or paths.port()
    if auth.service_nonce(port) is None:
        print(
            f"ComputeDeck does not answer on port {port}. Start it: computedeck serve --open",
            file=sys.stderr,
        )
        return 1
    page = paths.data_dir() / "open.html"
    page.unlink(missing_ok=True)
    # The service says whether it asks, and first proves that it holds this token.
    if not _open_page(port, auth.ensure_token(paths.data_dir()), name=page.name):
        return 1
    if page.exists():
        # This command ends, so it waits here for the browser to read the page.
        try:
            time.sleep(10)
        except KeyboardInterrupt:
            pass
        page.unlink(missing_ok=True)
    return 0


def restore(args: argparse.Namespace) -> int:
    from . import backups
    from .store import SCHEMA_VERSION
    from .terminal import age, table

    directory = paths.data_dir()
    folder = directory / "backups"
    if args.backup is None:
        found = backups.copies(folder)
        if not found:
            print(f"There are no backups in {folder}.")
            return 1
        rows = []
        for copy in found:
            sound = backups.problem(copy.path) is None
            rows.append(
                [
                    copy.path.name,
                    "clock was ahead"
                    if backups.ahead(copy.at)
                    else age(copy.at.isoformat(), datetime.now(UTC)),
                    str(backups.source_count(copy.path)) if sound else "-",
                    "ok" if sound else "damaged",
                ]
            )
        print(table(["BACKUP", "WRITTEN", "SOURCES", "STATE"], rows, right=(2,)))
        print("\nPut one back with ComputeDeck stopped: computedeck restore latest (or its name)")
        return 0
    try:
        chosen = backups.choose(folder, args.backup)
        kept = backups.restore(directory, chosen, SCHEMA_VERSION)
    except backups.RestoreError as error:
        print(error, file=sys.stderr)
        return 1
    print(f"Restored {chosen.name}. Start ComputeDeck again: computedeck serve --open")
    if kept is not None:
        print(f"The database it replaced is kept: {kept}")
    print("So that nothing is announced twice, the first collection sends no job messages.")
    return 0


def doctor(args: argparse.Namespace) -> int:
    from .doctor import run

    return run(paths.data_dir(), args.port or paths.port(), args.source, args.json, args.language)


def _remote_export(alias: str, command: str) -> str:
    """``computedeck export`` run on another server over strict, non-interactive SSH."""
    import asyncio

    from .drivers import ssh
    from .nodes import remote_command
    from .ssh_config import validate_alias

    remote = remote_command(command, "export")
    destination = validate_alias(alias)

    async def run() -> str:
        async with asyncio.timeout(60):
            return await ssh.ssh_command(destination, remote)

    output = asyncio.run(run())
    # Anything a login script printed before the file.
    start = output.find("# ComputeDeck configuration")
    return output[start:] if start > 0 else output


def _confirm_adoption(store: Any, parsed: dict[str, Any], alias: str, assume_yes: bool) -> bool:
    """Show what another server's export would create here, and ask before applying it.

    The export is that server's word. It names the SSH aliases this computer would open and,
    for sources collected here, the local credential each one would read and send to its
    provider, and it can replace a source that already exists. Nothing is applied until the
    list has been shown and accepted.
    """
    from .records import source_record

    # The other server wrote these: no escape sequence may redraw or hide the list.
    plain = terminal.plain
    kinds = {node["id"]: node["mode"] for node in parsed["nodes"]}
    print(f"{alias} exports {len(parsed['sources'])} sources:")
    for body in parsed["sources"]:
        kind = kinds.get(body.node or "")
        where = {"collect": f"collected on {alias}", "jump": f"through {alias}"}.get(
            kind or "", "from this computer"
        )
        facts = [plain(body.driver), plain(body.ssh_alias), where]
        if body.credential and kind != "collect":
            facts.append(f"reads this computer's {plain(body.credential)}")
        if store.source(source_record(body)["id"]):
            facts.append("replaces the existing source")
        print(f"  {plain(body.name)}: " + ", ".join(fact for fact in facts if fact))
    if assume_yes:
        return True
    if not sys.stdin.isatty():
        print("Nothing was imported. Review the list, then run again with --yes.", file=sys.stderr)
        return False
    if input("Import these sources? [y/N] ").strip().lower() in ("y", "yes"):
        return True
    print("Nothing was imported.", file=sys.stderr)
    return False


def import_config(args: argparse.Namespace) -> int:
    _with_data_dir(args)
    from .config import ConfigError, apply, apply_parsed, migrated
    from .drivers import ssh
    from .plugins import Runtime, discover, load
    from .store import Store

    if (args.file is None) == (args.source_alias is None):
        print("Import a FILE or --from SSH_ALIAS, one of the two.", file=sys.stderr)
        return 2
    if args.source_alias is not None:
        alias = args.source_alias
        try:
            text = _remote_export(alias, args.remote_command)
        except ValueError:
            print("Import failed: the alias or --command is not plain text.", file=sys.stderr)
            return 1
        except (ssh.SSHError, OSError, TimeoutError) as error:
            print(f"Could not run export on {alias}: {error or 'timed out'}", file=sys.stderr)
            return 1
    store = Store(paths.data_dir() / "computedeck.sqlite")
    runtime = Runtime(paths.data_dir())
    runtime.store = store
    # Plugins that are on may register credential schemes that the file refers to.
    load(discover(paths.data_dir()), runtime)
    try:
        if args.source_alias is None:
            counts = apply(store, Path(args.file).read_text(encoding="utf-8"))
        else:
            parsed = migrated(text, alias, args.route, args.remote_command)
            if not _confirm_adoption(store, parsed, alias, args.yes):
                return 1
            counts = apply_parsed(store, parsed)
            routed = sum(1 for body in parsed["sources"] if body.node)
    except (ConfigError, OSError, UnicodeError) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1
    finally:
        store.db.close()
    if args.source_alias is None:
        print(f"Imported {counts['sources']} sources and {counts['instances']} instances.")
        return 0
    how = {
        "collect": f"{routed} are collected on {alias}.",
        "jump": f"{routed} connect through {alias}, the rest directly; their SSH aliases "
        "must be in this computer's ~/.ssh/config.",
        "direct": "All are reached directly; their SSH aliases must be in this computer's "
        "~/.ssh/config.",
    }[args.route]
    print(
        f"Imported {counts['sources']} sources from {alias}. {how} Its settings and "
        "hand-added machines stay there. Stop its service once this computer has taken over."
    )
    return 0


def export_config(args: argparse.Namespace) -> int:
    _with_data_dir(args)
    from .config import export
    from .store import Store

    store = Store(paths.data_dir() / "computedeck.sqlite")
    try:
        sys.stdout.write(export(store))
    finally:
        store.db.close()
    return 0


def service(args: argparse.Namespace) -> int:
    _with_data_dir(args)
    from . import service as login_service

    try:
        if args.action == "install":
            print(login_service.install(args.port or paths.port(), paths.data_dir()))
        else:
            print(login_service.uninstall())
    except login_service.ServiceError as error:
        print(error, file=sys.stderr)
        return 1
    return 0


def token(args: argparse.Namespace) -> int:
    """Print the API token of this data directory, for the page's token form or scripts."""
    _with_data_dir(args)
    from . import auth

    print(auth.ensure_token(paths.data_dir()))
    if not auth.required(paths.data_dir()):
        print(
            "The service does not ask for it unless it is turned on in Settings "
            "or with COMPUTEDECK_AUTH=token.",
            file=sys.stderr,
        )
    return 0


def _remote_token(host: str, command: str) -> str | None:
    """Ask the server for its token over SSH; None if that is not possible."""
    try:
        result = subprocess.run(
            ["ssh", "-T", "-o", "BatchMode=yes", "--", host, command],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    value = result.stdout.strip()
    return value if result.returncode == 0 and value and value.isprintable() else None


def connect(args: argparse.Namespace) -> int:
    """Forward a remote ComputeDeck service to this computer over SSH and open it."""
    if not shutil.which("ssh"):
        print("OpenSSH client (ssh) is required.", file=sys.stderr)
        return 1
    if _wait_for_port(args.local_port, 0.1):
        print(f"Local port {args.local_port} is already in use.", file=sys.stderr)
        return 1
    forward = f"127.0.0.1:{args.local_port}:127.0.0.1:{args.remote_port}"
    tunnel = subprocess.Popen(
        ["ssh", "-N", "-T", "-o", "ExitOnForwardFailure=yes", "-L", forward, "--", args.host]
    )
    try:
        if not _wait_for_port(args.local_port, 20) or tunnel.poll() is not None:
            print("The SSH tunnel did not start.", file=sys.stderr)
            return 1
        secret = (
            args.token
            or os.environ.get("COMPUTEDECK_TOKEN")
            or _remote_token(args.host, args.token_command)
        )
        if tunnel.poll() is not None:
            print("The SSH tunnel stopped while reading its token.", file=sys.stderr)
            return 1
        url = f"http://127.0.0.1:{args.local_port}/?remote=1"
        if secret:
            print(f"Connected to {args.host}. Open {url}  (Ctrl-C to disconnect)")
        else:
            print(
                f"Connected to {args.host}, but its access token could not be read with "
                f"`{args.token_command}`. Run `computedeck token` on the server and paste it "
                f"into the page. Open {url}  (Ctrl-C to disconnect)"
            )
        if not args.no_browser:
            if not _open_page(
                args.local_port,
                secret,
                next_path="/?remote=1",
                name=f"connect-{args.local_port}.html",
            ):
                return 1
        return tunnel.wait()
    except KeyboardInterrupt:
        return 0
    finally:
        if tunnel.poll() is None:
            tunnel.terminate()
            tunnel.wait(timeout=5)


def collect(args: argparse.Namespace) -> int:
    """Answer one request from a hub on standard input; used over SSH, not by people."""
    from . import nodes
    from .plugins import Runtime, discover, load
    from .store import Store

    _with_data_dir(args)
    try:
        runtime = Runtime(paths.data_dir())
        database = paths.data_dir() / "computedeck.sqlite"
        if database.is_file():
            # Tools switched off in this machine's own Toolbox stay off here too.
            runtime.store = Store(database)
        # Plugins may add credential schemes (e.g. shell:) that sources on this node use.
        load(discover(paths.data_dir()), runtime)
    except Exception as error:
        print(f"Plugins not loaded: {error}", file=sys.stderr)
    try:
        request = sys.stdin.read()
    except UnicodeDecodeError:
        request = ""  # answered as a request that was not understood
    print(json.dumps(nodes.answer(request)))
    return 0


def parser() -> argparse.ArgumentParser:
    from .versions import core_version

    root = argparse.ArgumentParser(prog="computedeck", description=__doc__)
    root.add_argument("--version", action="version", version=f"computedeck {core_version()}")
    root.add_argument("--data-dir", help="data directory (default: platform user data dir)")
    commands = root.add_subparsers(dest="command")

    run = commands.add_parser("serve", help="run the service on 127.0.0.1 (default command)")
    run.add_argument("--port", type=_port, help=f"port (default {paths.DEFAULT_PORT})")
    run.add_argument("--open", action="store_true", help="open the web app in a browser")
    run.set_defaults(handler=serve)

    show = commands.add_parser("open", help="open the running service in a browser, signed in")
    show.add_argument("--port", type=_port, help=f"port (default {paths.DEFAULT_PORT})")
    show.set_defaults(handler=open_running)

    terminal.add_parsers(commands, _with_data_dir)

    load = commands.add_parser(
        "import", help="create or update sources from a TOML file or another server"
    )
    load.add_argument("file", nargs="?")
    load.add_argument(
        "--from",
        dest="source_alias",
        metavar="SSH_ALIAS",
        help="read the sources of the ComputeDeck server at this SSH alias instead of a file",
    )
    load.add_argument(
        "--route",
        choices=["collect", "jump", "direct"],
        default="collect",
        help="with --from: collect them on that server (default), connect through it as an "
        "SSH jump host, or connect directly",
    )
    load.add_argument(
        "--command",
        dest="remote_command",
        default="computedeck",
        help="with --from: how to run ComputeDeck there (default: %(default)s)",
    )
    load.add_argument(
        "--yes",
        action="store_true",
        help="with --from: import after showing the list, without asking",
    )
    load.set_defaults(handler=import_config)

    setup_cli.add_parser(commands)

    dump = commands.add_parser("export", help="print sources and settings as TOML")
    dump.set_defaults(handler=export_config)

    recover = commands.add_parser(
        "restore",
        help="list the backups of the database, or put one back",
        description="Without an argument, list the backups. With one, replace the database "
        "with it; the replaced database is kept beside the backups.",
    )
    recover.add_argument("backup", nargs="?", help="latest, a listed name, or a file")
    recover.set_defaults(handler=restore)

    diagnose = commands.add_parser(
        "doctor", help="check connections, permissions and plugin compatibility"
    )
    diagnose.add_argument("--source", help="check one configured source id")
    diagnose.add_argument("--port", type=_port)
    diagnose.add_argument("--json", action="store_true")
    diagnose.add_argument("--language", choices=["en", "zh-CN"], default="en")
    diagnose.set_defaults(handler=doctor)

    login = commands.add_parser("service", help="run at login (launchd or systemd --user)")
    login.add_argument("action", choices=["install", "uninstall"])
    login.add_argument("--port", type=_port)
    login.set_defaults(handler=service)

    remote = commands.add_parser("connect", help="open a remote service through an SSH tunnel")
    remote.add_argument("host", help="SSH host or alias of the server")
    remote.add_argument("--remote-port", type=_port, default=paths.DEFAULT_PORT)
    remote.add_argument("--local-port", type=_port, default=paths.DEFAULT_PORT + 1)
    remote.add_argument("--no-browser", action="store_true")
    remote.add_argument(
        "--token",
        help="the server's API token (default: $COMPUTEDECK_TOKEN, else read over SSH); "
        "other local users can see command-line arguments, so prefer the default",
    )
    remote.add_argument(
        "--token-command",
        default="computedeck token",
        help="command run on the server to print its token (default: %(default)s)",
    )
    remote.set_defaults(handler=connect)

    secret = commands.add_parser("token", help="print the API token of this data directory")
    secret.set_defaults(handler=token)

    node = commands.add_parser(
        "collect", help="answer a collection request from a hub on stdin (used over SSH)"
    )
    node.set_defaults(handler=collect)

    def plugin_handler(handler: Any) -> Any:
        guarded = plugin_cli.guarded(handler)

        def call(args: argparse.Namespace) -> int:
            _with_data_dir(args)
            return int(guarded(args))

        return call

    plugin_cli.add_parser(commands, plugin_handler)
    return root


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    args = parser().parse_args(argv)
    if args.command is None:
        args = parser().parse_args([*argv, "serve"])
    from . import auth

    try:
        auth.from_environment()
    except ValueError as error:
        print(f"computedeck: {error}", file=sys.stderr)
        return 2
    if args.command != "plugin":
        # Files and folders the service and these commands create are the user's alone.
        # Not for `plugin`: its installer writes into the Python environment.
        os.umask(0o077)
    from .store import DatabaseVersionError

    _with_data_dir(args)
    if paths.data_dir().exists() and not paths.data_dir().is_dir():
        print(f"computedeck: the data directory {paths.data_dir()} is a file", file=sys.stderr)
        return 1
    try:
        return int(args.handler(args))
    except (OSError, sqlite3.Error, DatabaseVersionError) as error:
        # A file or database that cannot be used: say which, without a traceback.
        print(f"computedeck: {error}", file=sys.stderr)
        return 1
