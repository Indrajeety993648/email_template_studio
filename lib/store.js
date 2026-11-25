// Shared state store for the Vercel Functions. Holds the approval status (one
// `ets:status` key) and per-template content overrides (`ets:override:<name>`),
// so the live site persists approvals/edits for everyone.
//
// Backed by Upstash Redis (Vercel Marketplace, free tier). The integration
// injects the REST URL/token into the env; we accept either the Upstash-style
// (UPSTASH_REDIS_REST_*) or Vercel-KV-style (KV_REST_API_*) names.
import { Redis } from '@upstash/redis';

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

// ponytail: no write auth yet (single user). Set STUDIO_WRITE_TOKEN in the
// Vercel env to require an `x-studio-token` header on writes — no code change.
export function authOk(req) {
  const need = process.env.STUDIO_WRITE_TOKEN;
  if (!need) return true;
  return (req.headers['x-studio-token'] || '') === need;
}
