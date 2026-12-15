"""Start the offline presentation on a loopback-only HTTP server."""

import os
from pathlib import Path
import signal
import subprocess
import sys
import webbrowser


ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
PORT = "8878"
URL = f"http://{HOST}:{PORT}/presentation/index.html"


def stop_server(server):
    if server.poll() is None:
        server.terminate()
        try:
            server.wait(timeout=2)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


def register_console_close(server):
    """Windows sends a console close event instead of KeyboardInterrupt for ×."""
    import ctypes
    from ctypes import wintypes

    handler_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.DWORD)
    set_handler = ctypes.WinDLL("kernel32", use_last_error=True).SetConsoleCtrlHandler
    set_handler.argtypes = (handler_type, wintypes.BOOL)
    set_handler.restype = wintypes.BOOL

    @handler_type
    def on_console_event(event):
        if event != 2:  # CTRL_CLOSE_EVENT
            return False
        stop_server(server)
        return True

    if not set_handler(on_console_event, True):
        raise ctypes.WinError(ctypes.get_last_error())

    return lambda: set_handler(on_console_event, False)


def main():
    windows = sys.platform == "win32"
    server = None
    unregister = None
    previous_sigterm = None
    terminating = False

    def request_termination(signum, _frame):
        nonlocal terminating
        if terminating:
            return
        terminating = True
        # Finish capturing Popen's handle if the signal arrives during startup.
        if server is not None:
            raise SystemExit(128 + signum)

    try:
        if not windows:
            previous_sigterm = signal.signal(signal.SIGTERM, request_termination)
        server = subprocess.Popen(
            [sys.executable, "-m", "http.server", PORT, "--bind", HOST],
            cwd=ROOT,
            env={**os.environ, "PYTHONUNBUFFERED": "1"},
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            creationflags=subprocess.CREATE_NO_WINDOW if windows else 0,
        )
        if windows:
            unregister = register_console_close(server)
        if terminating:
            return 128 + signal.SIGTERM
        # http.server prints this after its own socket has bound and started listening.
        if not server.stdout.readline().startswith("Serving HTTP on "):
            print(f"Could not start the local server at {HOST}:{PORT}.", file=sys.stderr)
            return 1
        print(URL, flush=True)
        if not webbrowser.open(URL):
            print("Open the address above in your browser.", flush=True)
        input("Press Enter to stop the local server.\n")
    except (KeyboardInterrupt, EOFError):
        pass
    except OSError as error:
        print(f"Could not launch the local presentation: {error}", file=sys.stderr)
        return 1
    finally:
        terminating = True
        try:
            if server is not None:
                stop_server(server)
                server.stdout.close()
        finally:
            if previous_sigterm is not None:
                signal.signal(signal.SIGTERM, previous_sigterm)
            if unregister is not None:
                unregister()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
