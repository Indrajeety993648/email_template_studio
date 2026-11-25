// GET /api/state  → { statuses, backend }
// Same shape the browser and the MCP expect from serve.py locally.
import { readStatus } from '../lib/store.js';

export default async function handler(req, res) {
  // Names-only diagnostic (no secret values) to see which Blob token env var exists.
  if (req.query && req.query.debug) {
    const names = Object.keys(process.env).filter((k) => /BLOB|_TOKEN$/i.test(k)).sort();
    return res.status(200).json({ token_env_names: names, has_default: !!process.env.BLOB_READ_WRITE_TOKEN });
  }
  try {
    const statuses = await readStatus();
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ statuses, backend: 'vercel-blob' });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
