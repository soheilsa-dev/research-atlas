// HTTP for the server: 24 h file cache, spacing per host, retries. The Zotero plugin ships its own version of this module
// (zotero/content/get.js), so the adapters in sources.js run in both places.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

export const env = process.env;
export const CONTACT = env.CONTACT_EMAIL || '';
const UA = `ResearchAtlas/0.1${CONTACT ? ` (mailto:${CONTACT})` : ''}`;
const CACHE_DIR = new URL('../.cache/', import.meta.url);
const TTL = 24 * 3600e3;

export class SourceError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Minimum spacing between calls to hosts that publish a rate limit (arXiv: 1 per 3 s; NCBI keyless: 3 per s).
// Crossref's public pool refuses bursts (20 parallel integrity checks got 12 x 429), so its calls are spaced too.
const GAP_MS = { 'export.arxiv.org': 3000, 'eutils.ncbi.nlm.nih.gov': env.NCBI_API_KEY ? 110 : 350, 'api.core.ac.uk': 200, 'api.crossref.org': CONTACT ? 110 : 220 };
const gates = new Map();
function throttle(host) {
  if (!GAP_MS[host]) return;
  const prev = gates.get(host) || Promise.resolve();
  gates.set(host, prev.then(() => sleep(GAP_MS[host])));
  return prev;
}
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

// GET with a 24 h file cache, per-host spacing, and retries with backoff for 429/5xx and network errors.
// Error messages never include the URL, so API keys in query strings can't leak into responses or logs.
// ponytail: flat-file cache keyed by URL hash, no eviction; swap for Redis/SQLite if it grows.
export async function get(url, { type = 'json', headers = {}, timeout = 20000, retries = 2 } = {}) {
  const key = createHash('sha1').update(url).digest('hex');
  const file = new URL(key, CACHE_DIR);
  try {
    const hit = JSON.parse(await readFile(file, 'utf8'));
    if (Date.now() - hit.t < TTL) return hit.body;
  } catch {}
  let res;
  for (let attempt = 0; ; attempt++) {
    let err;
    res = null;
    try {
      await throttle(new URL(url).hostname);
      res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(timeout) });
      if (res.ok) break;
      err = new SourceError(res.status === 429 ? 'rate limited' : res.status === 401 || res.status === 403 ? `access denied (HTTP ${res.status}); check the API key` : `HTTP ${res.status}`, res.status);
      if (!RETRYABLE.has(res.status)) throw err;
    } catch (e) {
      if (e === err && !RETRYABLE.has(e.status)) throw e;
      if (e.name === 'TimeoutError') throw new SourceError(`timed out after ${timeout / 1000} s`); // already waited long; not retried
      err ??= e instanceof SourceError ? e : new SourceError(`network error (${e.cause?.code || e.message})`);
    }
    if (attempt >= retries) throw err;
    const retryAfter = +res?.headers.get('retry-after');
    await sleep(Math.min(5000, retryAfter > 0 ? retryAfter * 1000 : 700 * 2 ** attempt));
  }
  let body;
  try { body = type === 'json' ? await res.json() : await res.text(); } catch { throw new SourceError('malformed response (not valid JSON)'); }
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(file, JSON.stringify({ t: Date.now(), body })).catch(() => {});
  return body;
}
