#!/usr/bin/env python3
"""Local server for Email Template Studio.

Serves the static UI AND a tiny JSON API over the shared files (templates/,
status.json, manifest.json) so the browser and the MCP server operate on one
source of truth — approvals made in the browser are visible to Claude via MCP,
and vice-versa.

    python3 serve.py [port]        # default 8098, open http://localhost:8098/

API:
    GET  /api/state                -> {"statuses": { "<name>": {status,note,updated} }}
    POST /api/status  {name,status,note?}   -> set approve/reject/review
    POST /api/template {name,html?,subject?} -> save edited content
    POST /api/template {create:true,name,subject,html?,category?,plan?} -> add a template
    DELETE /api/template?name=<name>         -> remove a template (file + manifest row)

Single local user, so status.json is read-modify-written without locking.
ponytail: file store + no lock; add a real store only if this goes multi-user.
"""
from __future__ import annotations

import json
import os
import re
import sys
from urllib.parse import parse_qs, urlparse
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
STATUS = os.path.join(HERE, "status.json")
MANIFEST = os.path.join(HERE, "manifest.json")
TEMPLATES = os.path.join(HERE, "templates")
VALID = {"review", "approved", "rejected"}
NAME_RE = re.compile(r"^[A-Za-z0-9_\-]+$")   # no path separators → no traversal


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load_status() -> dict:
    try:
        with open(STATUS, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def save_status(d: dict) -> None:
    with open(STATUS, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=2, sort_keys=True)
        f.write("\n")


def tpl_path(name: str) -> str | None:
    if not NAME_RE.match(name or ""):
        return None
    p = os.path.join(TEMPLATES, name + ".html")
    return p if os.path.isfile(p) else None


def load_manifest() -> list:
    try:
        with open(MANIFEST, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []


def save_manifest(rows: list) -> None:
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(rows, f, indent=2, ensure_ascii=False)
        f.write("\n")


def set_subject(name: str, subject: str) -> None:
    rows = load_manifest()
    for r in rows:
        if r.get("name") == name:
            r["subject"] = subject
    save_manifest(rows)


STARTER = """<!doctype html>
<html><body style="margin:0;padding:24px;background:#f5f5f7;font-family:Arial,sans-serif;">
  <table role="presentation" width="100%" style="max-width:600px;margin:0 auto;background:#fff;border-radius:8px;">
    <tr><td style="padding:32px;">
      <h1 style="margin:0 0 16px;font-size:22px;">Hi {{first_name}},</h1>
      <p style="margin:0;line-height:1.6;">Write your email here.</p>
    </td></tr>
  </table>
</body></html>
"""


def create_template(d: dict) -> str | None:
    """Add templates/<name>.html + a manifest row. Returns an error message or None."""
    name = d.get("name") or ""
    if not NAME_RE.match(name):
        return "name may only use letters, digits, _ and -"
    if not d.get("subject"):
        return "subject is required"
    rows = load_manifest()
    if tpl_path(name) or any(r.get("name") == name for r in rows):
        return f"template {name} already exists"
    with open(os.path.join(TEMPLATES, name + ".html"), "w", encoding="utf-8") as f:
        f.write(d.get("html") or STARTER)
    rows.append({"name": name, "subject": d["subject"], "category": d.get("category") or "Custom",
                 "plan": d.get("plan") or None, "source": "studio"})
    save_manifest(rows)
    return None


def delete_template(name: str) -> str | None:
    p = tpl_path(name)
    if not p:
        return f"unknown template {name}"
    os.remove(p)
    save_manifest([r for r in load_manifest() if r.get("name") != name])
    s = load_status()
    if s.pop(name, None) is not None:
        save_status(s)
    return None


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=HERE, **k)

    def log_message(self, *a):  # quieter
        pass

    def _json(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.split("?")[0] == "/api/state":
            return self._json({
                "statuses": load_status(),
                "dir": HERE,                                   # abs path to studio folder
                "mcp": os.path.join(HERE, "mcp", "server.py"),  # abs path to MCP server
            })
        return super().do_GET()

    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0") or 0)
        try:
            data = json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            return self._json({"error": "bad json"}, 400)
        path = self.path.split("?")[0]
        name = data.get("name", "")

        if path == "/api/status":
            if data.get("status") not in VALID:
                return self._json({"error": f"status must be one of {sorted(VALID)}"}, 400)
            if not tpl_path(name):
                return self._json({"error": "unknown template"}, 404)
            s = load_status()
            s[name] = {"status": data["status"], "note": data.get("note", ""), "updated": _now()}
            save_status(s)
            return self._json({"ok": True, "name": name, "status": data["status"]})

        if path == "/api/template" and data.get("create"):
            err = create_template(data)
            return self._json({"error": err}, 400) if err else self._json({"ok": True, "name": name})

        if path == "/api/template":
            p = tpl_path(name)
            if not p:
                return self._json({"error": "unknown template"}, 404)
            if isinstance(data.get("html"), str):
                with open(p, "w", encoding="utf-8") as f:
                    f.write(data["html"])
            if data.get("subject"):
                set_subject(name, data["subject"])
            return self._json({"ok": True, "name": name})

        return self._json({"error": "not found"}, 404)

    def do_DELETE(self):
        u = urlparse(self.path)
        if u.path != "/api/template":
            return self._json({"error": "not found"}, 404)
        err = delete_template((parse_qs(u.query).get("name") or [""])[0])
        return self._json({"error": err}, 404) if err else self._json({"ok": True})


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8098
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Email Template Studio → http://localhost:{port}/  (Ctrl-C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        srv.shutdown()


if __name__ == "__main__":
    main()
