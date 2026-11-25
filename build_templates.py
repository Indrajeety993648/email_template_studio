#!/usr/bin/env python3
"""Regenerate templates/ and manifest.json from the repo's rendered email HTML.

The studio ships the generated files committed, so it runs standalone on Vercel
without this script or the parent repo. Re-run only when the source templates
change:

    python email-template-studio/build_templates.py

Sources (all committed, already-rendered HTML with {{placeholders}} intact):
  infra/cdk/generated/email-templates.a2z-emails.json          billing + plan base
  infra/cdk/generated/feature/...-feature.json                 welcomes, agent intros
  infra/cdk/generated/plan/...-plan.json                       per-plan variants
  infra/cdk/generated/email-templates.legacy.json              alerts, reports, marketing
"""
from __future__ import annotations

import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
GEN = REPO / "infra" / "cdk" / "generated"

MANIFESTS = [
    GEN / "email-templates.a2z-emails.json",
    GEN / "feature" / "email-templates.a2z-emails-feature.json",
    GEN / "plan" / "email-templates.a2z-emails-plan.json",
    GEN / "email-templates.legacy.json",
]

#: Category rules, first match wins. Keep broad → specific order.
CATEGORY_RULES: list[tuple[str, str]] = [
    (r"agent_intro", "Agent intros"),
    (r"welcome", "Welcome"),
    (r"trial", "Trials"),
    (r"subscription_(canceled|ended|resumed)", "Subscription lifecycle"),
    (r"plan_(upgraded|downgrade)", "Plan changes"),
    (r"(payment_|refund_|card_expiring|renewal_upcoming)", "Payments"),
    (r"(password_changed|account_exists|org_invitation)", "Auth & account"),
    (r"quota_reached", "Usage & limits"),
    (r"(marketing_)", "Marketing"),
    (r"(alert|visibility_drop|action_available|report_ready|weekly_report|daily_digest|actions_digest)",
     "Alerts & reports"),
]

PLAN_RE = re.compile(r"_(starter|growth|agency|enterprise|free)_v\d+$")


def category_for(name: str) -> str:
    for pattern, label in CATEGORY_RULES:
        if re.search(pattern, name):
            return label
    return "Other"


def plan_for(name: str) -> str | None:
    m = PLAN_RE.search(name)
    return m.group(1) if m else None


def main() -> None:
    out_dir = HERE / "templates"
    out_dir.mkdir(exist_ok=True)
    seen: dict[str, dict] = {}

    for path in MANIFESTS:
        if not path.exists():
            print(f"  ! missing {path} — skipped")
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        source = data.get("source", path.stem)
        for t in data.get("templates", []):
            name = t["name"]
            if name in seen:  # first manifest wins; names are unique in practice
                continue
            (out_dir / f"{name}.html").write_text(t["html"], encoding="utf-8")
            seen[name] = {
                "name": name,
                "subject": t["subject"],
                "category": category_for(name),
                "plan": plan_for(name),
                "source": source,
            }

    manifest = sorted(seen.values(), key=lambda r: (r["category"], r["name"]))
    (HERE / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    by_cat: dict[str, int] = {}
    for r in manifest:
        by_cat[r["category"]] = by_cat.get(r["category"], 0) + 1
    print(f"wrote {len(manifest)} templates → {out_dir}/")
    for cat, n in sorted(by_cat.items()):
        print(f"  {n:>2}  {cat}")


if __name__ == "__main__":
    main()
