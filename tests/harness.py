"""Shared ephemeral-port HTTP server and Chrome session helpers for browser tests.

    from harness import serve_root, browser_session

Binds loopback port 0 for both the HTTP server and Chrome CDP so parallel UI
tests never collide on hardcoded ports.
"""
import contextlib
import functools
import http.server
import os
import shutil
import tempfile
import threading
import time

import cdp

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class _ThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def _make_handler(directory, routes=None, post_sink=None, quiet=True):
    route_map = dict(routes) if routes else {}

    class Handler(http.server.SimpleHTTPRequestHandler):
        def _send_route(self, entry):
            if isinstance(entry, tuple):
                body, ctype = entry
            else:
                body, ctype = entry, "text/html; charset=utf-8"
            if isinstance(body, str):
                body = body.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            path_only = self.path.split("?", 1)[0]
            if path_only in route_map:
                self._send_route(route_map[path_only])
                return
            super().do_GET()

        def do_POST(self):
            n = int(self.headers.get("Content-Length", "0") or "0")
            body = self.rfile.read(n) if n > 0 else b""
            if post_sink is not None:
                post_sink(self.path, body, self.headers)
            self.send_response(204)
            self.end_headers()

        def log_message(self, fmt, *args):
            if not quiet:
                super().log_message(fmt, *args)

    return functools.partial(Handler, directory=directory)


def serve_root(root=ROOT, routes=None, post_sink=None, quiet=True):
    """Start a ThreadingHTTPServer on loopback port 0.

    Returns (server, port, thread). Call server.shutdown(); server.server_close().
    """
    handler = _make_handler(root, routes=routes, post_sink=post_sink, quiet=quiet)
    srv = _ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    return srv, port, thread


class BrowserSession:
    def __init__(self, server, port, chrome, ws, profile, posts):
        self.server = server
        self.port = port
        self.base_url = f"http://127.0.0.1:{port}"
        self.chrome = chrome
        self.ws = ws
        self.profile = profile
        self.posts = posts

    def wait_for_posts(self, count=1, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            if len(self.posts) >= count:
                return True
            time.sleep(0.05)
        return False


@contextlib.contextmanager
def browser_session(
    root=ROOT,
    *,
    routes=None,
    post_sink=None,
    chrome_args=None,
    profile_prefix="py2dmol-test-",
    quiet=True,
):
    """Yield a BrowserSession with ephemeral HTTP + CDP ports and guaranteed cleanup."""
    posts = []

    def _sink(path, body, headers):
        posts.append((path, body, headers))
        if post_sink is not None:
            post_sink(path, body, headers)

    srv, port, _ = serve_root(root=root, routes=routes, post_sink=_sink, quiet=quiet)
    profile = tempfile.mkdtemp(prefix=profile_prefix)
    chrome = None
    ws = None
    try:
        chrome, ws = cdp.launch(0, profile, extra_args=chrome_args)
        yield BrowserSession(srv, port, chrome, ws, profile, posts)
    finally:
        if ws is not None:
            try:
                ws.close()
            except Exception:
                pass
        if chrome is not None:
            try:
                chrome.terminate()
                chrome.wait(timeout=5)
            except Exception:
                try:
                    chrome.kill()
                except Exception:
                    pass
        shutil.rmtree(profile, ignore_errors=True)
        try:
            srv.shutdown()
            srv.server_close()
        except Exception:
            pass
