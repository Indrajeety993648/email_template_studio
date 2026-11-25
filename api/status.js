// POST /api/status  {name, status, note?}  → set approve/reject/review
import { readStatus, writeStatus, authOk, NAME_RE } from '../lib/store.js';

const VALID = ['review', 'approved', 'rejected'];

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!authOk(req)) return res.status(401).json({ error: 'unauthorized' });
  const { name, status, note } = req.body || {};
  if (!VALID.includes(status)) return res.status(400).json({ error: `status must be ${VALID.join('|')}` });
  if (!NAME_RE.test(name || '')) return res.status(400).json({ error: 'bad template name' });
  try {
    const s = await readStatus();
    s[name] = { status, note: note || '', updated: new Date().toISOString() };
    await writeStatus(s);
    res.status(200).json({ ok: true, name, status });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
