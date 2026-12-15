#!/usr/bin/env python3
"""Email Template Studio — MCP server (stdio, zero dependencies).

Exposes the studio's templates and their approval status to an MCP client
(Claude) so you can browse, edit, and approve/reject templates. Reads and writes
the SAME files the web UI uses (templates/, status.json, manifest.json), so the
two stay in sync.

Tools:
    list_templates(status?, category?, query?)   browse / filter
    get_template(name)                            subject, status, note, full HTML
    update_template(name, html?, subject?)        edit content
    review_template(name, decision, note?)        approve | reject | review
    create_template(name, subject, html?, category?, plan?)   add a new template
    delete_template(name)                         remove a template
    stats()                                       counts per status and category

Run by an MCP client via stdio. Point ETS_DIR at the studio folder (defaults to
this file's parent's parent). Speaks line-delimited JSON-RPC 2.0 (MCP stdio);
nothing but protocol goes to stdout — logs go to stderr.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ETS_DIR = os.environ.get("ETS_DIR") or os.path.dirname(HERE)
TEMPLATES = os.path.join(ETS_DIR, "templates")
STATUS = os.path.join(ETS_DIR, "status.json")
MANIFEST = os.path.join(ETS_DIR, "manifest.json")
VALID = {"review", "approved", "rejected"}
NAME_RE = re.compile(r"^[A-Za-z0-9_\-]+$")
PROTOCOL = "2024-11-05"

# If ETS_URL is set, talk to the live site's API (Vercel + Blob) over HTTP so
# Claude shares state with the deployed app; otherwise read/write local files.
ETS_URL = os.environ.get("ETS_URL", "").rstrip("/")
LIVE = bool(ETS_URL)
TOKEN = os.environ.get("STUDIO_WRITE_TOKEN")


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------- data access (local files, or HTTP when ETS_URL is set) ----------
def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _http(url, data=None, method=None):
    req = urllib.request.Request(
        url,
        data=(json.dumps(data).encode() if data is not None else None),
        method=method or ("POST" if data is not None else "GET"),
        headers={"Content-Type": "application/json"},
    )
    if TOKEN:
        req.add_header("x-studio-token", TOKEN)
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read().decode()


def _http_json(url, data=None):
    body = _http(url, data)
    return json.loads(body) if body else {}


def manifest():
    if LIVE:  # /api/state has the live list (committed + added − deleted)
        return _http_json(ETS_URL + "/api/state").get("manifest") or _http_json(ETS_URL + "/manifest.json")
    with open(MANIFEST, encoding="utf-8") as f:
        return json.load(f)


def status_all():
    if LIVE:
        try:
            return _http_json(ETS_URL + "/api/state").get("statuses", {})
        except Exception:
            return {}
    try:
        with open(STATUS, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def status_of(name, st=None):
    st = status_all() if st is None else st
    return (st.get(name) or {}).get("status", "review")


def tpl_exists(name):
    if not NAME_RE.match(name or ""):
        return False
    if LIVE:
        return any(r["name"] == name for r in manifest())
    return os.path.isfile(os.path.join(TEMPLATES, name + ".html"))


def read_html(name):
    if LIVE:
        try:                                     # a saved override wins over the committed file
            o = _http_json(ETS_URL + "/api/template?name=" + name)
            if isinstance(o.get("html"), str):
                return o["html"]
        except Exception:
            pass
        return _http(ETS_URL + "/templates/" + name + ".html")
    with open(os.path.join(TEMPLATES, name + ".html"), encoding="utf-8") as f:
        return f.read()


def write_content(name, html=None, subject=None):
    if LIVE:
        _http_json(ETS_URL + "/api/template", {"name": name, "html": html, "subject": subject})
        return
    if isinstance(html, str):
        with open(os.path.join(TEMPLATES, name + ".html"), "w", encoding="utf-8") as f:
            f.write(html)
    if subject:
        rows = manifest()
        for r in rows:
            if r["name"] == name:
                r["subject"] = subject
        with open(MANIFEST, "w", encoding="utf-8") as f:
            json.dump(rows, f, indent=2, ensure_ascii=False)
            f.write("\n")


def set_status(name, decision, note):
    if LIVE:
        _http_json(ETS_URL + "/api/status", {"name": name, "status": decision, "note": note or ""})
        return
    st = status_all()
    st[name] = {"status": decision, "note": note or "", "updated": _now()}
    with open(STATUS, "w", encoding="utf-8") as f:
        json.dump(st, f, indent=2, sort_keys=True)
        f.write("\n")


def _local():
    """serve.py in the studio folder owns the file-based create/delete logic."""
    sys.path.insert(0, ETS_DIR)
    import serve
    return serve


def _http_error(exc):
    try:
        return json.loads(exc.read().decode()).get("error") or str(exc)
    except Exception:
        return str(exc)


# ---------- tool implementations ----------
def t_list_templates(status=None, category=None, query=None):
    st = status_all()
    rows = manifest()
    out = []
    for r in rows:
        s = status_of(r["name"], st)
        if status and s != status:
            continue
        if category and r.get("category") != category:
            continue
        if query and query.lower() not in (r["name"] + " " + r["subject"]).lower():
            continue
        out.append(f'[{s:^8}] {r["name"]}  —  {r["subject"]}  ({r.get("category")})')
    head = f"{len(out)} template(s)" + (f" with status={status}" if status else "")
    return head + ":\n" + "\n".join(out) if out else head + " — none."


def t_get_template(name):
    if not tpl_exists(name):
        return _err(f"unknown template {name!r}")
    meta = next((r for r in manifest() if r["name"] == name), {})
    rec = status_all().get(name, {})
    html = read_html(name)
    info = {
        "name": name,
        "subject": meta.get("subject"),
        "category": meta.get("category"),
        "plan": meta.get("plan"),
        "status": rec.get("status", "review"),
        "note": rec.get("note", ""),
        "updated": rec.get("updated"),
    }
    return json.dumps(info, indent=2) + "\n\n--- HTML ---\n" + html


def t_update_template(name, html=None, subject=None):
    if not tpl_exists(name):
        return _err(f"unknown template {name!r}")
    write_content(name, html, subject)
    changed = [k for k, v in (("html", html), ("subject", subject)) if v]
    return f"updated {name}: {', '.join(changed) or 'nothing'}"


def t_review_template(name, decision, note=""):
    if decision not in VALID:
        return _err(f"decision must be one of {sorted(VALID)}")
    if not tpl_exists(name):
        return _err(f"unknown template {name!r}")
    set_status(name, decision, note)
    return f"{name} → {decision}" + (f" ({note})" if note else "")


def t_create_template(a):
    if LIVE:
        try:
            _http_json(ETS_URL + "/api/template", {**a, "create": True})
        except urllib.error.HTTPError as exc:
            return _err(_http_error(exc))
        return f"created {a.get('name')}"
    err = _local().create_template(a)
    return _err(err) if err else f"created {a.get('name')}"


def t_delete_template(name):
    if LIVE:
        try:
            _http(ETS_URL + "/api/template?name=" + urllib.parse.quote(name or ""), method="DELETE")
        except urllib.error.HTTPError as exc:
            return _err(_http_error(exc))
        return f"deleted {name}"
    err = _local().delete_template(name)
    return _err(err) if err else f"deleted {name}"


def t_stats():
    st = status_all()
    rows = manifest()
    by_status = {"review": 0, "approved": 0, "rejected": 0}
    for r in rows:
        by_status[status_of(r["name"], st)] += 1
    lines = [f"{k}: {v}" for k, v in by_status.items()]
    return f"{len(rows)} templates ({'live: ' + ETS_URL if LIVE else 'local'})\n" + "\n".join(lines)


def _err(msg):
    return "ERROR: " + msg


TOOLS = [
    {
        "name": "list_templates",
        "description": "List email templates with their approval status. Optionally filter by status (review|approved|rejected), category, or a text query.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["review", "approved", "rejected"]},
                "category": {"type": "string"},
                "query": {"type": "string"},
            },
        },
        "_fn": lambda a: t_list_templates(a.get("status"), a.get("category"), a.get("query")),
    },
    {
        "name": "get_template",
        "description": "Get one template's subject, category, approval status, note, and full HTML body.",
        "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]},
        "_fn": lambda a: t_get_template(a["name"]),
    },
    {
        "name": "update_template",
        "description": "Edit a template: replace its HTML and/or its subject line. Keep {{placeholders}} intact.",
        "inputSchema": {
            "type": "object",
            "properties": {"name": {"type": "string"}, "html": {"type": "string"}, "subject": {"type": "string"}},
            "required": ["name"],
        },
        "_fn": lambda a: t_update_template(a["name"], a.get("html"), a.get("subject")),
    },
    {
        "name": "review_template",
        "description": "Set a template's review decision: approved, rejected, or review (back to pending). Optional note.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "decision": {"type": "string", "enum": ["approved", "rejected", "review"]},
                "note": {"type": "string"},
            },
            "required": ["name", "decision"],
        },
        "_fn": lambda a: t_review_template(a["name"], a["decision"], a.get("note", "")),
    },
    {
        "name": "create_template",
        "description": "Add a new email template. name: letters/digits/_/- (e.g. a2zreach_my_email_v1). html is the full email HTML (a starter layout is used if omitted); keep {{placeholders}} for dynamic values.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"}, "subject": {"type": "string"}, "html": {"type": "string"},
                "category": {"type": "string"}, "plan": {"type": "string"},
            },
            "required": ["name", "subject"],
        },
        "_fn": t_create_template,
    },
    {
        "name": "delete_template",
        "description": "Remove a template from the studio for everyone. Confirm with the user first.",
        "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]},
        "_fn": lambda a: t_delete_template(a["name"]),
    },
    {
        "name": "stats",
        "description": "Counts of templates by approval status.",
        "inputSchema": {"type": "object", "properties": {}},
        "_fn": lambda a: t_stats(),
    },
]
TOOL_BY_NAME = {t["name"]: t for t in TOOLS}


# ---------- JSON-RPC / MCP stdio loop ----------
def reply(msg_id, result=None, error=None):
    out = {"jsonrpc": "2.0", "id": msg_id}
    if error is not None:
        out["error"] = error
    else:
        out["result"] = result
    sys.stdout.write(json.dumps(out) + "\n")
    sys.stdout.flush()


def handle(req):
    method = req.get("method")
    msg_id = req.get("id")
    if method == "initialize":
        ver = (req.get("params") or {}).get("protocolVersion") or PROTOCOL
        return reply(msg_id, {
            "protocolVersion": ver,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "email-template-studio", "version": "1.0.0"},
        })
    if method in ("notifications/initialized", "initialized"):
        return  # notification, no reply
    if method == "ping":
        return reply(msg_id, {})
    if method == "tools/list":
        tools = [{"name": t["name"], "description": t["description"], "inputSchema": t["inputSchema"]}
                 for t in TOOLS]
        return reply(msg_id, {"tools": tools})
    if method == "tools/call":
        params = req.get("params") or {}
        tool = TOOL_BY_NAME.get(params.get("name"))
        if not tool:
            return reply(msg_id, error={"code": -32602, "message": f"unknown tool {params.get('name')!r}"})
        try:
            text = tool["_fn"](params.get("arguments") or {})
        except Exception as exc:  # surface tool errors to the model, don't crash
            text = f"ERROR: {type(exc).__name__}: {exc}"
        is_err = isinstance(text, str) and text.startswith("ERROR:")
        return reply(msg_id, {"content": [{"type": "text", "text": text}], "isError": is_err})
    if msg_id is not None:
        return reply(msg_id, error={"code": -32601, "message": f"method not found: {method}"})


def main():
    log("email-template-studio MCP: " + (f"ETS_URL={ETS_URL}" if LIVE else f"ETS_DIR={ETS_DIR}"))
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        try:
            handle(req)
        except Exception as exc:
            log("handler error:", exc)


if __name__ == "__main__":
    main()
