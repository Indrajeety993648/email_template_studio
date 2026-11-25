// GET /api/state  → { statuses, backend }
// Same shape the browser and the MCP expect from serve.py locally.
import { readStatus } from '../lib/store.js';

export default async function handler(req, res) {
  try {
    const statuses = await readStatus();
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ statuses, backend: 'vercel-blob' });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
