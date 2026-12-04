// A small GraphQL gateway (BFF): parser, executor, DataLoader batching, persisted queries, response cache.
// ---- parser (queries only: fields, aliases, arguments, variables, nested selections)
function lex(src) {
  const toks = [], re = /\s+|#[^\n]*|([{}():,$!=\[\]])|("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?)|([A-Za-z_]\w*)/gy; let m, pos = 0;
  while (pos < src.length) { re.lastIndex = pos; m = re.exec(src); if (!m) throw new Error(`Syntax error at ${pos}: unexpected "${src[pos]}"`); pos = re.lastIndex; if (m[1]) toks.push({ t: m[1] }); else if (m[2]) toks.push({ t: 'str', v: JSON.parse(m[2]) }); else if (m[3]) toks.push({ t: 'num', v: Number(m[3]) }); else if (m[4]) toks.push({ t: 'name', v: m[4] }); }
  return toks;
}
export function parse(src) {
  const toks = lex(src); let i = 0; const peek = () => toks[i], next = () => toks[i++];
  const eat = t => { const k = next(); if (!k || k.t !== t) throw new Error(`Syntax error: expected ${t}`); return k; };
  const value = () => { const k = next(); if (!k) throw new Error('Syntax error: unexpected end'); if (k.t === '$') return { var: eat('name').v }; if (k.t === 'str' || k.t === 'num') return k.v; if (k.t === 'name') { if (k.v === 'true') return true; if (k.v === 'false') return false; if (k.v === 'null') return null; return k.v; } if (k.t === '[') { const a = []; while (peek() && peek().t !== ']') a.push(value()); eat(']'); return a; } throw new Error('Syntax error: bad value'); };
  const selSet = () => { eat('{'); const out = []; while (peek() && peek().t !== '}') { let name = eat('name').v, alias = name; if (peek()?.t === ':') { next(); name = eat('name').v; } const args = {}; if (peek()?.t === '(') { next(); while (peek() && peek().t !== ')') { const k = eat('name').v; eat(':'); args[k] = value(); if (peek()?.t === ',') next(); } eat(')'); } const sel = peek()?.t === '{' ? selSet() : null; out.push({ alias, name, args, sel }); if (peek()?.t === ',') next(); } eat('}'); if (!out.length) throw new Error('Syntax error: empty selection'); return out; };
  if (peek()?.v === 'query') { next(); if (peek()?.t === 'name') next(); if (peek()?.t === '(') { next(); let d = 0; while (peek() && !(peek().t === ')' && d === 0)) { if (peek().t === '(') d++; if (peek().t === ')') d--; next(); } eat(')'); } } else if (peek()?.v === 'mutation' || peek()?.v === 'subscription') throw new Error('Only queries are supported');
  const sel = selSet(); if (i < toks.length) throw new Error('Syntax error: trailing input'); return sel;
}
// ---- fake backend services with call counters (stand-ins for REST/gRPC services)
const rnd = seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
export class Backends {
  constructor() { const r = rnd(5); this.users = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, name: ['Asha', 'Ben', 'Chitra', 'Dev', 'Esha'][i % 5] + ' ' + String.fromCharCode(65 + i), email: `user${i + 1}@example.com` })); this.products = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: 'Product ' + (i + 1), price: 5 + Math.floor(r() * 95) })); this.orders = []; let id = 1; for (const u of this.users) for (let k = 0; k < 1 + Math.floor(r() * 3); k++) this.orders.push({ id: id++, userId: u.id, items: Array.from({ length: 1 + Math.floor(r() * 3) }, () => ({ productId: 1 + Math.floor(r() * 30), qty: 1 + Math.floor(r() * 3) })) }); this.calls = { users: 0, orders: 0, products: 0 }; }
  resetCounters() { this.calls = { users: 0, orders: 0, products: 0 }; }
  userGet(ids) { this.calls.users++; return ids.map(id => this.users.find(u => u.id === id) || null); }
  userList(limit) { this.calls.users++; return this.users.slice(0, limit); }
  ordersByUsers(ids) { this.calls.orders++; return ids.map(id => this.orders.filter(o => o.userId === id)); }
  productsGet(ids) { this.calls.products++; return ids.map(id => this.products.find(p => p.id === id) || null); }
}
// ---- DataLoader: collects keys loaded in the same tick into one batch call; per-request cache
export class Loader {
  constructor(batchFn, enabled = true) { this.batchFn = batchFn; this.enabled = enabled; this.cache = new Map(); this.pending = []; this.scheduled = false; }
  load(key) {
    if (!this.enabled) return Promise.resolve(this.batchFn([key])[0]);
    if (this.cache.has(key)) return this.cache.get(key);
    const p = new Promise(res => this.pending.push({ key, res })); this.cache.set(key, p);
    if (!this.scheduled) { this.scheduled = true; setTimeout(() => { const batch = this.pending; this.pending = []; this.scheduled = false; const keys = batch.map(b => b.key); const vals = this.batchFn(keys); batch.forEach((b, i) => b.res(vals[i])); }, 0); }
    return p;
  }
}
// ---- schema: type -> field -> { t: type, resolve }
const S = { scalar: ['Int', 'String', 'Float'] };
export const schema = {
  Query: {
    user: { t: 'User', resolve: (_, a, c) => c.loaders.user.load(a.id) },
    users: { t: '[User]', resolve: (_, a, c) => c.backends.userList(Math.min(a.limit ?? 10, 25)) },
    product: { t: 'Product', resolve: (_, a, c) => c.loaders.product.load(a.id) },
  },
  User: { id: {}, name: {}, email: {}, orders: { t: '[Order]', resolve: (u, _, c) => c.loaders.orders.load(u.id) } },
  Order: { id: {}, items: { t: '[Item]' }, total: { resolve: async (o, _, c) => { const ps = await Promise.all(o.items.map(i => c.loaders.product.load(i.productId))); return o.items.reduce((s, i, k) => s + i.qty * ps[k].price, 0); } } },
  Item: { qty: {}, product: { t: 'Product', resolve: (i, _, c) => c.loaders.product.load(i.productId) } },
  Product: { id: {}, name: {}, price: {} },
};
const MAX_DEPTH = 6, MAX_FIELDS = 300;
export async function execute(sel, vars, ctx) {
  const errors = []; let count = 0;
  const arg = v => v && typeof v === 'object' && !Array.isArray(v) && 'var' in v ? vars[v.var] : v;
  async function run(selection, parent, type, depth, path) {
    if (depth > MAX_DEPTH) throw new Error(`query too deep (max ${MAX_DEPTH})`);
    const out = {}; const fields = schema[type];
    await Promise.all(selection.map(async f => {
      if (++count > MAX_FIELDS) throw new Error(`query too large (max ${MAX_FIELDS} fields)`);
      const def = fields[f.name]; const p = [...path, f.alias];
      if (f.name === '__typename') { out[f.alias] = type; return; }
      if (!def) { errors.push({ path: p, message: `Cannot query field "${f.name}" on type "${type}"` }); out[f.alias] = null; return; }
      try {
        const args = Object.fromEntries(Object.entries(f.args).map(([k, v]) => [k, arg(v)]));
        let v = def.resolve ? await def.resolve(parent, args, ctx) : parent[f.name];
        if (v == null) { out[f.alias] = null; return; }
        if (!def.t) { if (f.sel) throw new Error(`Field "${f.name}" must not have a selection`); out[f.alias] = v; return; }
        if (!f.sel) throw new Error(`Field "${f.name}" needs a selection`);
        const list = def.t.startsWith('['), base = def.t.replace(/[\[\]]/g, '');
        out[f.alias] = list ? await Promise.all(v.map(x => run(f.sel, x, base, depth + 1, p))) : await run(f.sel, v, base, depth + 1, p);
      } catch (e) { if (/too (deep|large)/.test(e.message)) throw e; errors.push({ path: p, message: e.message }); out[f.alias] = null; }
    }));
    return out;
  }
  const data = await run(sel, {}, 'Query', 1, []); return errors.length ? { data, errors } : { data };
}
export async function sha256(s) { const b = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
export class Gateway {
  constructor({ ttlMs = 5000, now = () => Date.now() } = {}) { this.backends = new Backends(); this.persisted = new Map(); this.cache = new Map(); this.ttlMs = ttlMs; this.now = now; this.stats = { requests: 0, cacheHits: 0, persistedHits: 0, persistedMisses: 0, errors: 0 }; }
  async handle({ query, variables = {}, extensions, loader = true }) {
    this.stats.requests++;
    try {
      const h = extensions?.persistedQuery?.sha256Hash;
      if (h && !query) { query = this.persisted.get(h); if (!query) { this.stats.persistedMisses++; return { errors: [{ message: 'PersistedQueryNotFound' }] }; } this.stats.persistedHits++; }
      else if (h && query) { if ((await sha256(query)) !== h) return { errors: [{ message: 'provided sha does not match query' }] }; if (this.persisted.size < 500) this.persisted.set(h, query); }
      if (!query) return { errors: [{ message: 'query required' }] };
      const key = (await sha256(query + '|' + JSON.stringify(variables))) + (loader ? 'L' : 'N'); const hit = this.cache.get(key);
      if (hit && hit.exp > this.now()) { this.stats.cacheHits++; return { ...hit.res, extensions: { cache: 'hit' } }; }
      const sel = parse(query); const loaders = { user: new Loader(ids => this.backends.userGet(ids), loader), orders: new Loader(ids => this.backends.ordersByUsers(ids), loader), product: new Loader(ids => this.backends.productsGet(ids), loader) };
      const before = { ...this.backends.calls }; const res = await execute(sel, variables, { backends: this.backends, loaders });
      const calls = Object.fromEntries(Object.keys(before).map(k => [k, this.backends.calls[k] - before[k]]));
      if (!res.errors && this.ttlMs > 0) { if (this.cache.size > 200) this.cache.clear(); this.cache.set(key, { res, exp: this.now() + this.ttlMs }); }
      if (res.errors) this.stats.errors++; return { ...res, extensions: { cache: 'miss', backendCalls: calls, loader } };
    } catch (e) { this.stats.errors++; return { errors: [{ message: e.message }] }; }
  }
}
