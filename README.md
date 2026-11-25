# Email Template Studio

A small, static web app to **browse and edit Spotlit's transactional email
templates** — the 60 emails the product sends (welcome, billing, plan changes,
trials, cancellation, alerts, marketing). Each template is editable as HTML text
with a live preview and image insertion. No build step, no backend, no
dependencies — it deploys to Vercel as-is.

![layout: sidebar of templates · HTML editor · live preview]

## What's in here

```
email-template-studio/
├── index.html          # the app
├── app.js              # editor logic (vanilla JS)
├── styles.css
├── manifest.json       # list of templates: name, subject, category, plan, source
├── templates/          # one <name>.html per template — the raw email HTML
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

Edits are saved in your **browser's localStorage** (a `●` marks edited
templates). They are per-browser, not shared — see "Saving changes" below.

## Deploy to Vercel

This is a plain static site, so there's nothing to configure.

**Option A — dashboard:** push this folder to a GitHub repo, then in Vercel
"Add New → Project", import the repo. If the studio is the repo root, Framework
Preset = **Other**, leave build/output empty, Deploy. If it's a subfolder, set
**Root Directory** to `email-template-studio`.

**Option B — CLI:**
```bash
cd email-template-studio
npx vercel          # preview
npx vercel --prod   # production
```

## Run locally

Open it over HTTP (not `file://`, or the `fetch()` calls are blocked):
```bash
cd email-template-studio
python -m http.server 8000
# open http://localhost:8000/
```

## Saving changes for everyone (not just your browser)

Edits live in localStorage, so to make a change **stick for all users** you
commit the new HTML back:

1. Edit a template, click **Download .html**.
2. Replace the matching file in `templates/` with it.
3. Commit and push — Vercel redeploys and everyone sees the new version.

Want in-app shared saving instead (so edits persist server-side without a
commit)? That needs a small backend + store — on Vercel use a
[Marketplace Redis/Postgres](https://vercel.com/marketplace) or
[Blob](https://vercel.com/docs/vercel-blob), with a serverless function to
read/write each template. Not built here on purpose: it's only worth adding once
non-developers need to save without GitHub.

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
