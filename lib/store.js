// Shared state store for the Vercel Functions. Holds the approval status (one
// `ets:status` key) and per-template content overrides (`ets:override:<name>`),
// so the live site persists approvals/edits for everyone.
//
// Backed by Upstash Redis (Vercel Marketplace, free tier). The integration
// injects the REST URL/token into the env; we accept either the Upstash-style
// (UPSTASH_REDIS_REST_*) or Vercel-KV-style (KV_REST_API_*) names.
import { Redis } from '@upstash/redis';
import committed from '../manifest.json' with { type: 'json' };

export const NAME_RE = /^[A-Za-z0-9_-]+$/; // no path separators → no traversal

const redis = new Redis({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});

const STATUS = 'ets:status';
const overrideKey = (name) => `ets:override:${name}`;

// @upstash/redis JSON-serializes on set and parses on get, so these pass/return
// plain objects. get() returns null for a missing key.
export const readStatus = async () => (await redis.get(STATUS)) || {};
export const writeStatus = (obj) => redis.set(STATUS, obj);
export const readOverride = (name) => redis.get(overrideKey(name));
export const writeOverride = (name, data) => redis.set(overrideKey(name), data);

// Team access: set STUDIO_WRITE_TOKEN in the Vercel env and every write (edit,
// approve, add, delete) needs it as the `x-studio-token` header. Unset = open.
export function authOk(req) {
  const need = process.env.STUDIO_WRITE_TOKEN;
  if (!need) return true;
  return (req.headers['x-studio-token'] || '') === need;
}

// ---------- adding / removing templates ----------
// The committed manifest.json + templates/ are the base list. Templates added in
// the app live in `ets:catalog.added` (HTML in their override); removing a
// committed template records its name in `ets:catalog.deleted`. Nothing in git
// changes, so a mistaken delete is undone by deleting the name from that list.
const CATALOG = 'ets:catalog';
const readCatalog = async () => ({ added: {}, deleted: [], ...((await redis.get(CATALOG)) || {}) });
const writeCatalog = (c) => redis.set(CATALOG, c);

export const STARTER = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f5f5f7;font-family:Arial,sans-serif;">
  <table role="presentation" width="100%" style="max-width:600px;margin:0 auto;background:#fff;border-radius:8px;">
    <tr><td style="padding:32px;">
      <h1 style="margin:0 0 16px;font-size:22px;">Hi {{first_name}},</h1>
      <p style="margin:0;line-height:1.6;">Write your email here.</p>
    </td></tr>
  </table>
</body></html>
`;

export function baseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

// The live template list: committed manifest, minus removed, plus added.
// The committed list is bundled into the function (not fetched over HTTP, which
// breaks behind Vercel Deployment Protection).
export async function manifest() {
  const c = await readCatalog();
  const hide = new Set([...c.deleted, ...Object.keys(c.added)]);
  return committed.filter((x) => !hide.has(x.name)).concat(Object.values(c.added));
}

// Returns an error message, or null on success.
export async function createTemplate(req, { name, subject, html, category, plan }) {
  if (!NAME_RE.test(name || '')) return 'name may only use letters, digits, _ and -';
  if (!subject) return 'subject is required';
  if ((await manifest()).some((x) => x.name === name)) return `template ${name} already exists`;
  const c = await readCatalog();
  c.added[name] = { name, subject, category: category || 'Custom', plan: plan || null, source: 'studio' };
  c.deleted = c.deleted.filter((n) => n !== name);
  await writeOverride(name, { html: typeof html === 'string' && html ? html : STARTER, subject,
    updated: new Date().toISOString() });
  await writeCatalog(c);
  return null;
}

export async function deleteTemplate(req, name) {
  if (!(await manifest()).some((x) => x.name === name)) return `unknown template ${name}`;
  const c = await readCatalog();
  delete c.added[name];
  if (committed.some((x) => x.name === name) && !c.deleted.includes(name)) c.deleted.push(name);
  await writeCatalog(c);
  await redis.del(overrideKey(name));
  const st = await readStatus();
  if (st[name]) { delete st[name]; await writeStatus(st); }
  return null;
}
