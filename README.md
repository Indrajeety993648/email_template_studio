# Email Template Studio

A small web app to **browse, edit, and review Spotlit's transactional email
templates** — the 60 emails the product sends (welcome, billing, plan changes,
trials, cancellation, alerts, marketing). Each template is editable as HTML text
with a live preview and image insertion, and has an **approval workflow**
(For review → Approved / Rejected). An optional **MCP server** lets Claude do the
browsing, editing, and approving for you.

The browser UI is static (deploys to Vercel as-is). Run the small local
`serve.py` to turn on **shared approvals + content saving** and to back the MCP —
the browser and Claude then read/write one source of truth.

## What's in here

```
email-template-studio/
├── index.html          # the app
├── app.js              # editor logic (vanilla JS)
├── styles.css
├── manifest.json       # list of templates: name, subject, category, plan, source
├── templates/          # one <name>.html per template — the raw email HTML
├── status.json         # approval state: name -> {status, note, updated}
├── serve.py            # local server: static UI + JSON API over the files
├── mcp/server.py       # MCP server (stdio, zero deps) for Claude
├── mcp/claude_mcp_config.example.json
├── build_templates.py  # regenerates templates/ + manifest.json from the main repo
├── vercel.json         # static hosting config
└── README.md
```

The `templates/` HTML keeps its `{{placeholders}}` (e.g. `{{brand_name}}`,
`{{amount}}`) so you're editing the template, not one filled-in sample.

## Using the editor

- **Pick a template** on the left (grouped by category; search by name/subject).
- **Edit the content the easy way:** switch to **✎ Edit on page** — the rendered
  email becomes directly editable. Click any text, heading, or button label and
  type, like a document. Your changes are written straight back into the HTML, so
  **Download** / **Copy** give you the edited version. (Leave `{{placeholders}}`
  like `{{brand_name}}` in place — they're filled when the email is sent.)
- **Or edit the raw HTML** in the **Code** pane for full control; the preview
  updates live. Switch between **Split / Code / Preview / Edit on page**.
- **Edit the subject** line at the top.
- **Images, Word-style (in ✎ Edit on page):**
  - **Insert anywhere** — click where you want it, then **Insert image** (URL or
    file upload); it drops in at the cursor.
  - **Resize from any side** — click an image to select it (8 handles appear),
    then drag any corner or edge handle. The side you drag moves; the opposite
    side stays anchored. Aspect ratio is kept.
  - **Move** — press the image and drag; it follows the cursor and stays where
    you drop it.
  - Outside Edit mode, **Insert image** adds it into the raw HTML at the cursor.
- **Copy HTML** / **Download .html** to take your version out.
- **Reset to original** restores the shipped template.

Content edits are saved in your **browser's localStorage** (a `●` marks edited
templates). With `serve.py` running, **Save to server** writes them to the files
so Claude/MCP and other browsers see them.

## Adding and removing templates

With a backend (the live site, or `serve.py`) the team can add and remove
emails, not just edit them:

- **＋ New template** (top bar): give it a name (`letters_digits_-`), subject
  and category. Tick *Start from the open template's design* to copy the email
  you're viewing; otherwise it starts from a blank layout.
- **🗑 Delete template** (editor toolbar) removes the open template for everyone.
- Claude can do the same via MCP: `create_template`, `delete_template`.

On the live site added templates live in Redis (`ets:catalog`) and deletes hide
the committed file, so git is untouched — undo a delete by removing the name from
`ets:catalog.deleted`. With `serve.py`, add/delete write `templates/` and
`manifest.json` directly; commit them as usual.

## Team access (who can change things)

Set **`STUDIO_WRITE_TOKEN`** in the Vercel env (Production) and redeploy. Every
change — edit, approve, add, delete — then needs that code; viewing stays open.

- **Browser:** the first change asks for the *team access code*; it's remembered
  in that browser.
- **Hosted MCP:** add the header —
  `claude mcp add --transport http email-templates https://<app>/api/mcp --header "x-studio-token: <code>"`
  (the **🔌 Connect Claude** dialog shows this once the code is set).
- **Local MCP with `ETS_URL`:** pass `STUDIO_WRITE_TOKEN=<code>` in its env.

Share the code only with your team; rotate it by changing the env var.

## Approval workflow

Every template has a status: **For review** (default), **Approved**, or
**Rejected**.

- The sidebar tabs **All / For review / Approved / Rejected** filter the list,
  with live counts; each template shows a colored status dot.
- On a template, use **✓ Approve**, **✗ Reject**, or **↩ Mark for review** (with
  an optional note). It moves to that section immediately.
- With **`serve.py` running**, status is shared: it's written to `status.json`,
  so Claude (via MCP) and every browser see the same thing. Without the server,
  status is kept per-browser in localStorage.

## Run locally (with approvals + MCP)

```bash
cd email-template-studio
python3 serve.py            # http://localhost:8098/  (serves UI + the JSON API)
```
This is what makes approvals shared and backs the MCP. (A plain
`python3 -m http.server` also works for viewing/editing, but approvals then stay
per-browser and there's no API for the MCP to share.)

## Connect to Claude (MCP)

### Easiest — hosted MCP (deployed site, no install)

Once deployed with the Blob backend, there's a **remote MCP at `/api/mcp`** — so
connecting is just a URL. No clone, no Python, no path:

```
claude mcp add --transport http email-templates https://<your-app>.vercel.app/api/mcp
```
Claude Desktop / claude.ai: add that same URL as a **custom connector**. Claude
Code `.mcp.json` remote form:
```json
{ "mcpServers": { "email-templates": { "type": "http", "url": "https://<your-app>.vercel.app/api/mcp" } } }
```
This hosted MCP uses the same tools and the same Blob store as the live site, so
Claude and everyone's browser share one state. The in-app **🔌 Connect Claude**
dialog shows this exact command (with your real URL) when opened on the deployed
site.

### Local — stdio server (files on your machine)

`mcp/server.py` exposes the templates and status to a **local** Claude client
(Desktop / Code) over stdio — no extra packages, just Python 3. Tools:
`list_templates`, `get_template`, `update_template`, `review_template`,
`create_template`, `delete_template`, `stats`.
It reads/writes the same `templates/` + `status.json`, so it stays in sync with
the browser.

**Claude Code** — add a `.mcp.json` at your repo root (see
`mcp/claude_mcp_config.example.json`), with absolute paths:
```json
{
  "mcpServers": {
    "email-templates": {
      "command": "python3",
      "args": ["/ABS/PATH/email-template-studio/mcp/server.py"],
      "env": { "ETS_DIR": "/ABS/PATH/email-template-studio" }
    }
  }
}
```
Or: `claude mcp add email-templates -- python3 /ABS/PATH/email-template-studio/mcp/server.py`
(set `ETS_DIR` to the studio folder). **Claude Desktop** — paste the same block
into `claude_desktop_config.json`. Restart the client, then ask Claude things
like *"list templates still in review"*, *"show the payment_failed template"*,
*"shorten the intro line and approve it."*

Keep the browser (`serve.py`) and Claude (MCP) pointed at the **same** studio
folder and they share one state — approve in one, see it in the other.

**Point the MCP at the live site instead** (so Claude shares state with the
deployed Vercel app and your team): clone the repo for `mcp/server.py`, then set
**`ETS_URL`** to your site instead of `ETS_DIR`:
```
claude mcp add email-templates --env ETS_URL=https://your-app.vercel.app \
  -- python3 /ABS/PATH/email-template-studio/mcp/server.py
```
Now `list_templates` / `review_template` / `update_template` read and write the
live Blob store over HTTP. The in-app **🔌 Connect Claude** dialog shows this
exact command (with your real URL) when you open it on the deployed site.

## Deploy to Vercel (live shared backend)

The live site persists approvals + edits for everyone via **Vercel Functions
(`api/`) backed by Vercel Blob** — no local server needed once deployed.

1. Push this folder to GitHub and import it in Vercel (**Add New → Project**).
   Framework Preset **Other**; Root Directory = `email-template-studio` if it's a
   subfolder. Vercel installs `@vercel/blob` and turns `api/*.js` into functions.
2. **Create a Blob store** and connect it to the project: Vercel dashboard →
   **Storage → Create → Blob** → connect to this project. That sets
   `BLOB_READ_WRITE_TOKEN` automatically (the functions read it).
3. Redeploy. Approvals/edits made in the live app now persist for all visitors.

CLI alternative: `cd email-template-studio && npx vercel --prod`.

**Endpoints** (same shape as `serve.py`): `GET /api/state`,
`POST /api/status {name,status,note?}`, `GET|POST /api/template`
(`{create:true,…}` adds one), `DELETE /api/template?name=`. Template edits
are stored as Blob *overrides* on top of the committed `templates/*.html`, so the
live site shows them without a redeploy.

> ⚠️ Until `STUDIO_WRITE_TOKEN` is set, anyone with the URL can edit, add and
> **delete** templates. See *Team access* above.

## Committing changes back to the repo

`serve.py`'s **Save to server** and the MCP's `update_template` write the files
directly, so to publish you just **commit `templates/` + `status.json`** and push
(Vercel redeploys). Without the server, use **Download .html** and drop the file
into `templates/` before committing.

On Vercel (static, no `serve.py`) approvals and edits are per-browser only.
Shared server-side state there would need a small function + store — on Vercel a
[Marketplace Redis/Postgres](https://vercel.com/marketplace) or
[Blob](https://vercel.com/docs/vercel-blob). Not built here: the local `serve.py`
+ commit flow covers the team's needs.

## Regenerating templates from the source repo

The `templates/` files are generated from the main repo's rendered email
manifests (`infra/cdk/generated/*.json`). If those change, regenerate from the
repo root:

```bash
python email-template-studio/build_templates.py
```

This rewrites `templates/*.html` and `manifest.json`. The generated files are
committed so the studio stands alone — you don't need the main repo to deploy
it, only to regenerate.

## Note on sending

Editing here does **not** change what the product sends. The live emails are the
SES stored templates built from the main repo (`packages/a2z-emails` and
`infra/notifications/emailTemplates/`). This studio is for drafting and reviewing
copy/layout; applying a change means feeding the edited HTML back into that
pipeline.
