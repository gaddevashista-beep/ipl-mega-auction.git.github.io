"""Zero-dependency HTTP server for the IPL Mega Auction website.

Run with:
    python server.py
Then open:
    http://localhost:8000
"""

from __future__ import annotations

import json
import mimetypes
import os
import socket
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from auction import AuctionError, manager

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"


def get_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "localhost"


class AuctionHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        # Keep logs quiet for frequent polling requests.
        if args and isinstance(args[0], str) and "/state" in args[0]:
            return
        super().log_message(format, *args)

    def _send_json(self, data: dict | list, status: int = 200) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path) -> None:
        if not path.is_file():
            self.send_error(404, "Not found")
            return
        data = path.read_bytes()
        ctype, _ = mimetypes.guess_type(str(path))
        if path.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif path.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif path.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        elif path.suffix == ".svg":
            ctype = "image/svg+xml"
        elif not ctype:
            ctype = "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            raise AuctionError("Invalid JSON request body", 400)

    def _handle_api_error(self, err: AuctionError) -> None:
        self._send_json({"error": err.message}, err.status)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        try:
            if path == "/api/health":
                return self._send_json({"ok": True})

            if path == "/robots.txt":
                data = b"User-agent: *\nAllow: /\n"
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

            if path == "/api/config":
                return self._send_json(manager.get_public_config())

            if path.startswith("/api/rooms/") and path.endswith("/state"):
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    code = parts[2]
                    token = qs.get("token", [None])[0]
                    return self._send_json(manager.get_snapshot(code, token))

            if path.startswith("/api/rooms/") and path.endswith("/revealed-players"):
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    code = parts[2]
                    return self._send_json({"players": manager.get_all_players_by_id(code)})

            if path.startswith("/static/"):
                rel = path[len("/static/"):]
                target = (STATIC_DIR / rel).resolve()
                if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve():
                    return self._send_json({"error": "Forbidden"}, 403)
                return self._send_file(target)

            # SPA routes: /, /play/ai, /play/friends, /room/CODE
            if path == "/" or path.startswith("/play/") or path.startswith("/room/") or path == "/favicon.ico":
                if path == "/favicon.ico":
                    self.send_response(204)
                    self.end_headers()
                    return
                return self._send_file(STATIC_DIR / "index.html")

            return self._send_json({"error": "Not found"}, 404)
        except AuctionError as err:
            self._handle_api_error(err)
        except Exception as exc:
            self._send_json({"error": f"Server error: {exc}"}, 500)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")

        try:
            body = self._read_json()

            if path == "/api/rooms":
                res = manager.create_room(
                    mode=body.get("mode", "ai"),
                    name=body.get("name", ""),
                    team_code=body.get("teamCode", ""),
                    token=body.get("token", ""),
                    pool_size=int(body.get("poolSize", 0) or 0),
                    shuffle_mode=body.get("shuffleMode", "sets"),
                )
                return self._send_json(res, 201)

            parts = path.strip("/").split("/")
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "rooms":
                code, action = parts[2], parts[3]
                token = body.get("token", "")

                if action == "join":
                    snap = manager.join_room(code, body.get("name", ""), body.get("teamCode", ""), token)
                    return self._send_json(snap)

                if action == "start":
                    snap = manager.start_room(code, token)
                    return self._send_json(snap)

                if action == "bid":
                    amount = body.get("amount", None)
                    if amount is not None:
                        amount = int(amount)
                    snap = manager.place_bid(code, token, amount)
                    return self._send_json(snap)

                if action == "pause":
                    snap = manager.toggle_pause(code, token)
                    return self._send_json(snap)

                if action == "drop":
                    snap = manager.drop_hammer_now(code, token)
                    return self._send_json(snap)

                if action == "finish":
                    snap = manager.finish_auction_early(code, token)
                    return self._send_json(snap)

            return self._send_json({"error": "Not found"}, 404)
        except AuctionError as err:
            self._handle_api_error(err)
        except ValueError:
            self._send_json({"error": "Invalid numeric value"}, 400)
        except Exception as exc:
            self._send_json({"error": f"Server error: {exc}"}, 500)


def main() -> None:
    port = int(os.environ.get("PORT", "8000"))
    host = os.environ.get("HOST", "0.0.0.0")
    server = ThreadingHTTPServer((host, port), AuctionHandler)
    lan_ip = get_lan_ip()
    print("=" * 56)
    print("  IPL MEGA AUCTION SERVER RUNNING")
    print("=" * 56)
    print(f"  Local:    http://localhost:{port}")
    if lan_ip != "localhost":
        print(f"  Network:  http://{lan_ip}:{port}  (share with friends!)")
    print("  Press Ctrl+C to stop.")
    print("=" * 56)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
