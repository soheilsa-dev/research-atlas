// HTTP for the plugin: build.py puts this file where lib/sources.js expects lib/get.js. Same interface, but no disk cache, no keys
// and no contact email, so nothing about the user is sent. No custom headers either: they would trigger a CORS preflight.
export const env = {};
export const CONTACT = '';
export class SourceError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

const TIMEOUT_MS = 12000, RETRY_MS = 1200;
const GAP_MS = { 'eutils.ncbi.nlm.nih.gov': 350, 'api.crossref.org': 220 }; // published or observed keyless limits
const NO_CORS = new Set(['api.core.ac.uk', 'api.econbiz.de']); // these do not let web pages read their answers, so Zotero itself asks (bootstrap.js)
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const gates = new Map();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// These hosts refuse parallel calls, so theirs run one after another. (A refusal comes without a CORS header and looks like a network error.)
function inTurn(host, call) {
  if (!GAP_MS[host]) return call();
  const mine = (gates.get(host) || Promise.resolve()).then(call);
  gates.set(host, mine.catch(() => {}).then(() => sleep(GAP_MS[host])));
  return mine;
}

async function attempt(url) {
  if (NO_CORS.has(new URL(url).hostname) && globalThis.atlasFetch) {
    try { return new Response(await globalThis.atlasFetch(url)); }
    catch (e) { throw Object.assign(new SourceError(String(e).slice(0, 80)), { retry: !/HTTP 4/.test(e) }); } // CORE is slow when it was idle; the second try is quick
  }
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit' }); }
  catch (e) { throw Object.assign(new SourceError(e.name === 'TimeoutError' ? 'took too long to answer' : 'could not be reached'), { retry: true }); }
  if (!res.ok) throw Object.assign(new SourceError(res.status === 429 ? 'too busy, or its daily limit is used up' : `HTTP ${res.status}`, res.status), { retry: RETRYABLE.has(res.status) });
  return res;
}

export async function get(url, { type = 'json' } = {}) {
  const { hostname } = new URL(url);
  const res = await inTurn(hostname, () => attempt(url)).catch(async e => {
    if (!e.retry) throw e;
    await sleep(RETRY_MS);
    return inTurn(hostname, () => attempt(url));
  });
  try { return type === 'json' ? await res.json() : await res.text(); }
  catch (e) { throw new SourceError(e.name === 'TimeoutError' ? 'took too long to answer' : 'sent an unreadable answer'); }
}
