// Shared Blob store for the Vercel Functions. Holds the approval status (one
// status.json blob) and per-template content overrides (overrides/<name>.json),
// so the live site persists approvals/edits for everyone.
//
// @vercel/blob reads BLOB_READ_WRITE_TOKEN from the environment automatically
// (set when you link a Blob store to the project).
import { list, put } from '@vercel/blob';

const STATUS = 'status.json';
export const NAME_RE = /^[A-Za-z0-9_-]+$/; // no path separators → no traversal

async function readJson(pathname) {
  const { blobs } = await list({ prefix: pathname });
  const b = blobs.find((x) => x.pathname === pathname);
  if (!b) return null;
  const r = await fetch(b.url, { cache: 'no-store' });
  return r.ok ? r.json() : null;
}

async function writeJson(pathname, obj) {
  await put(pathname, JSON.stringify(obj, null, 2), {
    access: 'public',
    contentType: 'application/json',
    addRandomSuffix: false,
    allowOverwrite: true,
  });
}

export const readStatus = async () => (await readJson(STATUS)) || {};
export const writeStatus = (obj) => writeJson(STATUS, obj);
export const readOverride = (name) => readJson(`overrides/${name}.json`);
export const writeOverride = (name, data) => writeJson(`overrides/${name}.json`, data);

// ponytail: no write auth yet (single user). Set STUDIO_WRITE_TOKEN in the
// Vercel env to require an `x-studio-token` header on writes — no code change.
export function authOk(req) {
  const need = process.env.STUDIO_WRITE_TOKEN;
  if (!need) return true;
  return (req.headers['x-studio-token'] || '') === need;
}
