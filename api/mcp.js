// Remote MCP server (Streamable HTTP) on the deployed site — so Claude can
// connect with just a URL, no local install. Same tools and the same Blob store
// as the browser UI. JSON-RPC 2.0 over POST, plain JSON responses.
//
// Connect (Claude Code):  claude mcp add --transport http email-templates <site>/api/mcp
import { readStatus, writeStatus, readOverride, writeOverride, authOk, NAME_RE, baseUrl, manifest,
  createTemplate, deleteTemplate } from '../lib/store.js';

const VALID = ['review', 'approved', 'rejected'];
const PROTOCOL = '2024-11-05';

async function readHtml(req, name) {
  const o = await readOverride(name);
  if (o && typeof o.html === 'string') return o.html;
  const r = await fetch(baseUrl(req) + '/templates/' + name + '.html', { cache: 'no-store' });
  return r.ok ? r.text() : '';
}
async function exists(req, name) {
  if (!NAME_RE.test(name || '')) return false;
  return (await manifest()).some((x) => x.name === name);
}
const statusOf = (st, name) => (st[name] || {}).status || 'review';

const TOOLS = [
  { name: 'list_templates',
    description: 'List email templates with approval status. Filter by status (review|approved|rejected), category, or a text query.',
    inputSchema: { type: 'object', properties: {
      status: { type: 'string', enum: VALID }, category: { type: 'string' }, query: { type: 'string' } } } },
  { name: 'get_template',
    description: "Get a template's subject, category, approval status, note, and full HTML body.",
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'update_template',
    description: 'Edit a template: replace its HTML and/or subject. Keep {{placeholders}} intact.',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string' }, html: { type: 'string' }, subject: { type: 'string' } }, required: ['name'] } },
  { name: 'review_template',
    description: 'Set a template decision: approved, rejected, or review. Optional note.',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string' }, decision: { type: 'string', enum: VALID }, note: { type: 'string' } },
      required: ['name', 'decision'] } },
  { name: 'create_template',
    description: 'Add a new email template. name: letters/digits/_/- (e.g. a2zreach_my_email_v1). ' +
      'html is the full email HTML (a starter layout is used if omitted); keep {{placeholders}} for dynamic values.',
    inputSchema: { type: 'object', properties: {
      name: { type: 'string' }, subject: { type: 'string' }, html: { type: 'string' },
      category: { type: 'string' }, plan: { type: 'string' } }, required: ['name', 'subject'] } },
  { name: 'delete_template',
    description: 'Remove a template from the studio for everyone. Confirm with the user first.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'stats', description: 'Counts of templates by approval status.',
    inputSchema: { type: 'object', properties: {} } },
];

async function callTool(req, name, a = {}) {
  if (name === 'list_templates') {
    const st = await readStatus(); const rows = await manifest(); const out = [];
    for (const r of rows) {
      const s = statusOf(st, r.name);
      if (a.status && s !== a.status) continue;
      if (a.category && r.category !== a.category) continue;
      if (a.query && !(`${r.name} ${r.subject}`).toLowerCase().includes(a.query.toLowerCase())) continue;
      out.push(`[${s}] ${r.name} — ${r.subject} (${r.category})`);
    }
    const head = `${out.length} template(s)` + (a.status ? ` with status=${a.status}` : '');
    return out.length ? head + ':\n' + out.join('\n') : head + ' — none.';
  }
  if (name === 'get_template') {
    if (!(await exists(req, a.name))) return 'ERROR: unknown template ' + a.name;
    const meta = (await manifest()).find((x) => x.name === a.name) || {};
    const rec = (await readStatus())[a.name] || {};
    const html = await readHtml(req, a.name);
    const info = { name: a.name, subject: meta.subject, category: meta.category, plan: meta.plan,
      status: rec.status || 'review', note: rec.note || '', updated: rec.updated || null };
    return JSON.stringify(info, null, 2) + '\n\n--- HTML ---\n' + html;
  }
  if (name === 'update_template') {
    if (!authOk(req)) return 'ERROR: unauthorized';
    if (!(await exists(req, a.name))) return 'ERROR: unknown template ' + a.name;
    const o = (await readOverride(a.name)) || {};
    if (typeof a.html === 'string') o.html = a.html;
    if (a.subject) o.subject = a.subject;
    o.updated = new Date().toISOString();
    await writeOverride(a.name, o);
    return `updated ${a.name}`;
  }
  if (name === 'review_template') {
    if (!authOk(req)) return 'ERROR: unauthorized';
    if (!VALID.includes(a.decision)) return 'ERROR: decision must be ' + VALID.join('|');
    if (!(await exists(req, a.name))) return 'ERROR: unknown template ' + a.name;
    const st = await readStatus();
    st[a.name] = { status: a.decision, note: a.note || '', updated: new Date().toISOString() };
    await writeStatus(st);
    return `${a.name} → ${a.decision}` + (a.note ? ` (${a.note})` : '');
  }
  if (name === 'create_template') {
    if (!authOk(req)) return 'ERROR: unauthorized';
    const err = await createTemplate(req, a);
    return err ? 'ERROR: ' + err : `created ${a.name}`;
  }
  if (name === 'delete_template') {
    if (!authOk(req)) return 'ERROR: unauthorized';
    const err = await deleteTemplate(req, a.name);
    return err ? 'ERROR: ' + err : `deleted ${a.name}`;
  }
  if (name === 'stats') {
    const st = await readStatus(); const rows = await manifest();
    const c = { review: 0, approved: 0, rejected: 0 };
    rows.forEach((r) => c[statusOf(st, r.name)]++);
    return `${rows.length} templates (live)\nreview: ${c.review}\napproved: ${c.approved}\nrejected: ${c.rejected}`;
  }
  return 'ERROR: unknown tool ' + name;
}

async function handleRpc(req, msg) {
  const { id, method, params } = msg || {};
  if (method === 'initialize') {
    return { jsonrpc: '2.0', id, result: {
      protocolVersion: (params && params.protocolVersion) || PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'email-template-studio', version: '1.0.0' } } };
  }
  if (method === 'notifications/initialized' || method === 'initialized') return undefined;
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === (params && params.name));
    if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown tool' } };
    let text; try { text = await callTool(req, params.name, params.arguments || {}); }
    catch (e) { text = 'ERROR: ' + String(e); }
    return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: String(text).startsWith('ERROR:') } };
  }
  if (id !== undefined) return { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } };
  return undefined;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, mcp-session-id, mcp-protocol-version, authorization, x-studio-token');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'MCP Streamable HTTP: POST only' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'bad json' }); } }
  res.setHeader('Content-Type', 'application/json');
  if (Array.isArray(body)) {
    const out = [];
    for (const m of body) { const r = await handleRpc(req, m); if (r !== undefined) out.push(r); }
    return res.status(200).json(out);
  }
  const reply = await handleRpc(req, body);
  if (reply === undefined) return res.status(202).end();
  return res.status(200).json(reply);
}
