"""Run the browser workflow against a disposable database and loopback server."""
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
import uvicorn

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root.parent))
with tempfile.TemporaryDirectory() as directory, socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    url = f"http://127.0.0.1:{sock.getsockname()[1]}"
    os.environ.update(MONITOR_DATA=directory, DEVICE_API_KEY=secrets.token_hex(24), VON_BASE_URL="")
    os.environ.pop("DATABASE_URL", None)
    from monitor.app import app
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    thread = threading.Thread(target=server.run, kwargs={"sockets":[sock]})
    thread.start()
    try:
        for _ in range(100):
            if server.started: break
            time.sleep(.1)
        if not server.started: raise RuntimeError("Test server did not become ready")
        env = dict(os.environ, RELAY_TEST_URL=url, RELAY_TEST_KEY=os.environ["DEVICE_API_KEY"])
        subprocess.run(["node","check.mjs"],cwd=root/"frontend",env=env,check=True)
        subprocess.run(["node","workflow.mjs"],cwd=root/"frontend",env=env,check=True)
    finally:
        server.should_exit=True
        thread.join()
