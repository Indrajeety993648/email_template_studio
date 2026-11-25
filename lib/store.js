// Shared Blob store for the Vercel Functions. Holds the approval status (one
// status.json blob) and per-template content overrides (overrides/<name>.json),
// so the live site persists approvals/edits for everyone.
//
// @vercel/blob reads BLOB_READ_WRITE_TOKEN from the environment automatically
// (set when you link a Blob store to the project).
import { list, put } from '@vercel/blob';

const STATUS = 'status.json';
export const NAME_RE = /^[A-Za-z0-9_-]+$/; // no path separators → no traversal

// Find the Blob read/write token. @vercel/blob only auto-reads the exact name
// BLOB_READ_WRITE_TOKEN, but Vercel sometimes stores it under a per-store name
// (e.g. email_template_studio_blob_READ_WRITE_TOKEN). Accept any of them, or an
// explicit ETS_BLOB_TOKEN override, and pass it to the SDK.
function blobToken() {
  const e = process.env;
  if (e.ETS_BLOB_TOKEN) return e.ETS_BLOB_TOKEN;
  if (e.BLOB_READ_WRITE_TOKEN) return e.BLOB_READ_WRITE_TOKEN;
  const key = Object.keys(e).find(
    (k) => /READ_WRITE_TOKEN$/.test(k) && typeof e[k] === 'string' && e[k].startsWith('vercel_blob_'));
  return key ? e[key] : undefined;
}
const opts = () => ({ token: blobToken() });

async function readJson(pathname) {
  const { blobs } = await list({ prefix: pathname, ...opts() });
  const b = blobs.find((x) => x.pathname === pathname);
  if (!b) return null;
  // Blob public URLs are CDN-cached; after an overwrite the edge can serve a
  // stale copy. Bust it with a unique query so a read always sees the latest.
  const bust = (b.url.includes('?') ? '&' : '?') + 'cb=' + Date.now();
  const r = await fetch(b.url + bust, { cache: 'no-store' });
  return r.ok ? r.json() : null;
}

async function writeJson(pathname, obj) {
  await put(pathname, JSON.stringify(obj, null, 2), {
    access: 'public',
    contentType: 'application/json',
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 0,   // mutable store: don't let the edge cache overwrites (default is 1yr)
    ...opts(),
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
