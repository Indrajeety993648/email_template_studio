// GET  /api/template?name=<name>   → {html, subject, updated} override, or 404
// POST /api/template  {name, html?, subject?}  → save an edit (overlay)
// POST /api/template  {create: true, name, subject, html?, category?, plan?}  → add a template
// DELETE /api/template?name=<name>  → remove a template
//
// Edits are stored as a Blob "override" on top of the committed templates/<name>.html,
// so the live site reflects in-app edits without a redeploy. The browser falls
// back to the static file when there's no override.
import { readOverride, writeOverride, authOk, NAME_RE, createTemplate, deleteTemplate } from '../lib/store.js';

export default async function handler(req, res) {
  if (req.method === 'GET') {
    const name = req.query.name || '';
    if (!NAME_RE.test(name)) return res.status(400).json({ error: 'bad template name' });
    try {
      const o = await readOverride(name);
      if (!o) return res.status(404).json({ error: 'no override' });
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(o);
    } catch (e) {
      return res.status(500).json({ error: String(e) });
    }
  }
  if (req.method === 'POST') {
    if (!authOk(req)) return res.status(401).json({ error: 'unauthorized' });
    const { name, html, subject } = req.body || {};
    if (req.body && req.body.create) {
      try {
        const err = await createTemplate(req, req.body);
        return err ? res.status(400).json({ error: err }) : res.status(200).json({ ok: true, name });
      } catch (e) {
        return res.status(500).json({ error: String(e) });
      }
    }
    if (!NAME_RE.test(name || '')) return res.status(400).json({ error: 'bad template name' });
    try {
      const o = (await readOverride(name)) || {};
      if (typeof html === 'string') o.html = html;
      if (subject) o.subject = subject;
      o.updated = new Date().toISOString();
      await writeOverride(name, o);
      return res.status(200).json({ ok: true, name });
    } catch (e) {
      return res.status(500).json({ error: String(e) });
    }
  }
  if (req.method === 'DELETE') {
    if (!authOk(req)) return res.status(401).json({ error: 'unauthorized' });
    try {
      const err = await deleteTemplate(req, req.query.name || '');
      return err ? res.status(404).json({ error: err }) : res.status(200).json({ ok: true });
    } catch (e) {
      return res.status(500).json({ error: String(e) });
    }
  }
  res.status(405).json({ error: 'GET, POST or DELETE' });
}
