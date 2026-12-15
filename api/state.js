// GET /api/state  → { statuses, manifest, auth, backend }
// Same shape the browser and the MCP expect from serve.py locally.
import { readStatus, manifest } from '../lib/store.js';

export default async function handler(req, res) {
  // Names-only diagnostic (no secret values) to confirm the Redis REST env exists.
  if (req.query && req.query.debug) {
    const names = Object.keys(process.env).filter((k) => /REDIS|KV_REST/i.test(k)).sort();
    const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    return res.status(200).json({ redis_env_names: names, has_url: !!url, has_token: !!token });
  }
  try {
    const [statuses, rows] = await Promise.all([readStatus(), manifest()]);
    res.setHeader('Cache-Control', 'no-store');
    // auth: true when writes need the team access code (x-studio-token).
    res.status(200).json({ statuses, manifest: rows, auth: !!process.env.STUDIO_WRITE_TOKEN,
      backend: 'upstash-redis' });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
