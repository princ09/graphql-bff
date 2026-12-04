import http from 'node:http';
import { Gateway } from './docs/engine.js';
const gw = new Gateway({ ttlMs: 5000 });
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
const send = (res, c, o) => { res.writeHead(c, { 'content-type': 'application/json', ...CORS }); res.end(JSON.stringify(o)); };
export const handler = (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (u.pathname === '/health') return send(res, 200, { ok: true });
  if (u.pathname === '/stats') return send(res, 200, { ...gw.stats, persisted: gw.persisted.size, cached: gw.cache.size, backendCallsTotal: gw.backends.calls, ttlMs: gw.ttlMs });
  if (u.pathname === '/admin' && req.method === 'POST') return body(req, res, b => { if (b.ttlMs >= 0 && b.ttlMs <= 60000) gw.ttlMs = b.ttlMs; if (b.clearCache) gw.cache.clear(); send(res, 200, { ttlMs: gw.ttlMs }); });
  if (u.pathname === '/graphql' && req.method === 'POST') return body(req, res, async b => send(res, 200, await gw.handle({ query: b.query, variables: b.variables, extensions: b.extensions, loader: req.headers['x-loader'] !== 'off' })));
  send(res, 404, { error: 'not found' });
};
function body(req, res, fn) { let d = '', n = 0; req.on('data', c => { n += c.length; if (n > 20000) req.destroy(); else d += c; }); req.on('end', () => { if (n > 20000) return; try { fn(JSON.parse(d || '{}')); } catch { send(res, 400, { error: 'invalid JSON' }); } }); }
if (process.argv[1] === new URL(import.meta.url).pathname) http.createServer(handler).listen(process.env.PORT || 3000, () => console.log('listening'));
