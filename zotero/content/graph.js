// Data layer of the Zotero plugin: find the paper in OpenAlex, collect related papers from every database, rank them, place them.
// No Zotero or DOM code here, so test/zotero.js can run it in Node. Free OpenAlex budget: ~20 of 1000 daily credits per graph.
import { fromOpenAlex, cleanDoi, dedupe, prep, OA_SELECT } from '../../lib/record.js';
import { cosineTo, keyphrases, normTitle, titleSim, DOI_RE } from '../../lib/text.js';
import { DATABASES, PREPRINTS } from './databases.js';
import { SITES } from './sites.js';
import { countriesIn } from './countries.js';

const API = 'https://api.openalex.org/works';
const TIMEOUT_MS = 20000;
const MAX_REFS = 300, MAX_CITING = 100, MAX_SIMILAR = 50, IDS_PER_CALL = 50;
const TITLE_MATCH = 0.85;       // same measure as the app's title lookup, slightly stricter: nobody confirms the match here
const MAX_LOOKUPS = 200;        // papers from other databases whose reference lists are looked up in OpenAlex
const DIRECT_LINK = 1.5;        // a citation to or from the centre
const SHARED_LIST = 3;          // identical reference lists; partly shared ones count in proportion
const COPY = 0.8;               // this much of the reference list shared without a citation: a copy of the centre, not a related paper
const DATABASE_LIMIT_MS = 12000; // one slow database must not hold up the graph
const NO_ABSTRACT = 0.6;        // a title alone is weak evidence of similar content
const WORDS = 0.7;              // share of the content score from the words; the rest is OpenAlex's and PubMed's own similarity order
const BUSY_MAX_S = 600;         // a longer Retry-After means the daily budget is gone, not a busy moment
const CITED_WEIGHT = 0.1;       // being well cited helps a little; relatedness (0..4) decides
const NEAREST = 0.5;            // distance of the most related paper; the least related one is at 1

let doFetch = (...a) => fetch(...a);
export const setFetch = f => { doFetch = f; };
let databases = DATABASES;
export const setDatabases = list => { databases = list; };

export class ApiError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

async function get(path, params) {
  let res;
  try { res = await doFetch(`${API}${path}?${new URLSearchParams({ select: OA_SELECT, ...params })}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch (e) { throw new ApiError(e.name === 'TimeoutError' ? 'OpenAlex took too long to answer' : 'could not reach OpenAlex'); }
  if (res.status === 429) {
    const wait = +res.headers.get('retry-after');
    throw new ApiError(wait > BUSY_MAX_S ? `the free daily OpenAlex limit for your network is used up; try again in about ${wait < 5400 ? `${Math.ceil(wait / 60)} minutes` : `${Math.round(wait / 3600)} hours`}`
      : 'OpenAlex is busy right now; try again in a minute', 429);
  }
  if (!res.ok) throw new ApiError(`OpenAlex answered with HTTP ${res.status}`, res.status);
  return res.json();
}
async function list(params) {
  const d = await get('', params);
  return { total: d.meta?.count ?? null, papers: d.results.map(fromOpenAlex).filter(p => p.title) };
}
async function byIds(ids, field = 'openalex_id') {
  const chunks = Array.from({ length: Math.ceil(ids.length / IDS_PER_CALL) }, (_, i) => ids.slice(i * IDS_PER_CALL, (i + 1) * IDS_PER_CALL));
  return (await Promise.all(chunks.map(c => list({ filter: `${field}:${c.join('|')}`, per_page: IDS_PER_CALL })))).flatMap(r => r.papers);
}

// The best identifier in a Zotero item: DOI field, a DOI in Extra or the URL, else an arXiv number (arXiv registers DOIs).
export function identify({ doi, extra, url } = {}) {
  const found = [doi, extra, url].map(s => String(s || '').match(DOI_RE)?.[1]).find(Boolean);
  if (found) return cleanDoi(found);
  const arxiv = `${url || ''}\n${extra || ''}`.match(/arxiv(?:\.org\/(?:abs|pdf)\/|:\s*)(\d{4}\.\d{4,5})/i)?.[1];
  return arxiv ? `10.48550/arxiv.${arxiv}` : null;
}

async function findSeed(item) {
  if (item.id) return fromOpenAlex(await get(`/${item.id}`)); // re-centring on a paper already in the graph
  const doi = identify(item);
  if (doi) {
    try { return fromOpenAlex(await get(`/doi:${encodeURIComponent(doi)}`)); }
    catch (e) { if (e.status !== 404) throw e; }
  }
  if (!item.title) return null;
  const { papers } = await list({ filter: `title.search:${item.title.replace(/[,:|!"()]/g, ' ')}`, per_page: 10 });
  // many papers share a title: a wrong year or first author costs points, and a paper wrong in both is not accepted
  const best = papers.filter(p => titleSim(p.title, item.title) >= TITLE_MATCH).map(p => [misfits(p, item), p])
    .filter(([n]) => n < 2).sort((a, b) => a[0] - b[0] || b[1].citedBy - a[1].citedBy)[0];
  return best ? { ...best[1], byTitle: true } : null;
}
const surname = p => normTitle(p.authors?.[0]).split(' ').pop();
const misfits = (p, item) => [item.year && p.year && Math.abs(item.year - p.year) > 1, surname(item) && surname(p) && surname(item) !== surname(p)].filter(Boolean).length;

// Search by meaning; OpenAlex rations that for free use under load, so key phrases are the fallback.
async function findSimilar(seed) {
  try { return await list({ 'search.semantic': `${seed.title}. ${seed.abstract || ''}`.slice(0, 1500), per_page: MAX_SIMILAR }); }
  catch (e) {
    const words = phrasesOf(seed).slice(0, 3).join(' ');
    if (!words) throw e;
    return list({ filter: `title_and_abstract.search:${words}`, per_page: MAX_SIMILAR });
  }
}
const phrasesOf = p => keyphrases(`${p.title} ${p.title} ${p.abstract || ''}`, 6);

const fromItem = item => ({ title: item.title, abstract: item.abstract || '', doi: identify(item), year: item.year || null, authors: item.authors || [],
  venue: item.venue || '', citedBy: 0, refs: [], related: [], links: [], ids: { openalex: 'zotero-item' } });

// Ask every other database at once. One that fails or is slow is reported and costs nothing else.
const queryOf = seed => ({ title: seed.title, phrases: phrasesOf(seed), pmid: seed.ids.pmid, domain: seed.domain });
async function within(ms, work) {
  let timer;
  const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('took too long to answer')), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}
async function searchDatabases(seed) {
  const query = queryOf(seed);
  return Promise.all(databases.map(async db => {
    try { return { ...db, papers: prep(await within(DATABASE_LIMIT_MS, db.find(query)), db.label), compared: !!db.compares?.(query) }; }
    catch (e) { return { ...db, papers: [], error: e.message }; }
  }));
}

/** Search one site for papers like the centre, about one country if given. Throws when the site does not answer. */
export async function searchSite({ seed }, site, country) {
  const found = prep(await site.find({ ...queryOf(seed), country }), site.via).map(p => ({ ...p, provenance: [site.via, site.id] }));
  return withReferences(found).catch(() => found); // without OpenAlex the papers still show, only without their citation links
}

// Only OpenAlex holds reference lists, so papers found elsewhere are looked up there; without that they could not show a citation link.
async function withReferences(papers) {
  const dois = papers.filter(p => !p.ids.openalex && p.doi && !/[|,]/.test(p.doi)).map(p => p.doi).slice(0, MAX_LOOKUPS);
  return dois.length ? dedupe([...papers, ...prep(await byIds(dois, 'doi'), 'OpenAlex')]) : papers;
}

/** Collect and rank everything related to one paper. Throws only when nothing could be loaded. */
export async function collect(item) {
  const warnings = [];
  const known = await findSeed(item);
  if (!known && !item.title) throw new ApiError('this item has no DOI and no title to search with');
  const seed = known || fromItem(item);
  if (!known) warnings.push('This paper was not found in OpenAlex, so only papers with similar text are shown, without its citations.');
  if (seed.byTitle) warnings.push('This item has no DOI that OpenAlex knows, so it was matched by title. Check that the paper above is the right one.');
  const seedRefs = seed.refs.slice(0, MAX_REFS);
  if (known && !seedRefs.length) warnings.push('OpenAlex has no reference list for this paper.');
  if (seed.refs.length > MAX_REFS) warnings.push(`Only the first ${MAX_REFS} of its ${seed.refs.length} references are loaded.`);

  const errors = [];
  const part = async (label, fn) => { try { return await fn(); } catch (e) { errors.push(e); warnings.push(`The ${label} could not be loaded: ${e.message}.`); return null; } };
  const [refs, citing, related, similar, others] = await Promise.all([
    part('references', () => byIds(seedRefs)),
    known ? part('citing papers', () => list({ filter: `cites:${seed.ids.openalex}`, sort: 'cited_by_count:desc', per_page: MAX_CITING })) : null,
    part('related papers', () => byIds(seed.related)),
    part('similar papers', () => findSimilar(seed)),
    searchDatabases(seed),
  ]);
  const fromOa = [...(refs || []), ...(citing?.papers || []), ...(similar?.papers || []), ...(related || [])];
  const merged = dedupe([...prep(fromOa, 'OpenAlex'), ...others.flatMap(o => o.papers)]);
  const papers = (await part('citation links of papers from the other databases', () => withReferences(merged)) || merged).filter(p => !isSame(p, seed));
  if (!papers.length && errors.length) throw errors[0];

  // the two similarity orders that compare whole papers rather than match a query
  const orders = [similar?.papers || [], ...others.filter(o => o.compared).map(o => o.papers)];
  const sources = [{ label: 'OpenAlex', found: new Set(fromOa.filter(p => !isSame(p, seed)).map(p => p.ids.openalex)).size, error: fromOa.length ? undefined : errors[0]?.message },
    ...others.map(({ label, papers: found, error }) => ({ label, found: found.length, error }))];
  const basis = { papers, orders, citing: citing?.papers || [] };
  return { seed, papers: described(seed, basis), basis, citingTotal: citing?.total ?? null, warnings, sources };
}

const described = (seed, { papers, orders, citing }) => rank(seed, papers, orders, citing).map(p => ({ ...p, databases: databasesOf(p), journalKey: journalKey(p),
  sites: SITES.filter(s => p.provenance.includes(s.id) || s.holds?.(p)).map(s => s.id), about: countriesIn(textOf(p)) }));

/** The same result with more papers in it, all ranked again together. The original stays as it was. */
export function extend(result, found) {
  const papers = dedupe([...result.basis.papers, ...found].map(p => ({ ...p }))).filter(p => !isSame(p, result.seed));
  return { ...result, papers: described(result.seed, { ...result.basis, papers }) };
}

/** "Ann B Brown" and "Brown AB" (as Europe PMC and PubMed Central write it) -> "Brown". */
export function surnameOf(name) {
  const parts = (name || '').trim().split(/\s+/);
  return (parts.length > 1 && /^(\p{Lu}\.?-?){1,3}$/u.test(parts.at(-1)) ? parts.slice(0, -1).join(' ') : parts.at(-1)).replace(/,$/, '');
}

/** A review, a systematic review or a meta-analysis. */
export const isReview = p => /review|meta-analysis/i.test(`${p.type} ${(p.pubTypes || []).join(' ')}`) || /\b(review|meta-analysis)\b/i.test(p.title);
export const citationsPerYear = p => (p.citedBy || 0) / Math.max(1, new Date().getFullYear() - (p.year || 0) + 1);

const longTitle = p => { const t = normTitle(p.title); return t.length > 15 ? t : null; };
const isSame = (p, seed) => p.ids.openalex === seed.ids.openalex || (p.doi && p.doi === seed.doi) || (longTitle(p) && longTitle(p) === longTitle(seed));
const textOf = p => `${p.title} ${p.abstract || ''} ${(p.topics || []).join(' ')}`;
const scaled = vals => { const max = Math.max(...vals, 0); return vals.map(v => (max ? v / max : 0)); };

// How strongly each paper is tied to the centre by citations: a direct citation, shared references (as a share of both lists, so a
// huge review does not win by size), and being cited together by later papers.
function citationTies(seed, papers, citing) {
  const seedRefs = new Set(seed.refs);
  const together = new Map();
  for (const c of citing) for (const r of c.refs) together.set(r, (together.get(r) || 0) + 1);
  return papers.map(p => {
    const refs = p.refs || [], id = p.ids.openalex;
    const relation = seedRefs.has(id) ? 'cited' : refs.includes(seed.ids.openalex) ? 'citing' : 'similar';
    const shared = refs.filter(r => seedRefs.has(r)).length, coCited = together.get(id) || 0;
    const tie = (relation === 'similar' ? 0 : DIRECT_LINK) + (shared && SHARED_LIST * shared / Math.sqrt(refs.length * seedRefs.size)) + Math.log2(1 + coCited) / 2;
    const copy = relation === 'similar' && shared > 5 && shared / Math.max(refs.length, seedRefs.size) > COPY;
    return { relation, shared, coCited, tie, copy };
  });
}

// How alike the texts are: words of title, abstract and topics, plus the place in OpenAlex's and PubMed's similarity orders.
function contentLikeness(seed, papers, orders) {
  const words = scaled(cosineTo(textOf(seed), papers.map(textOf)).map((v, i) => (papers[i].abstract ? v : v * NO_ABSTRACT)));
  const places = orders.map(list => new Map(list.flatMap((p, i) => [p.doi, p.ids.openalex, p.ids.pmid].filter(Boolean).map(k => [k, 1 - i / list.length]))));
  return papers.map((p, i) => {
    const place = Math.max(0, ...places.map(m => m.get(p.ids.openalex) || m.get(p.doi) || m.get(p.ids.pmid) || 0));
    return { likeness: WORDS * words[i] + (1 - WORDS) * place, sharesWords: words[i] > 0 };
  });
}

// (sqrt(tie) + sqrt(likeness))^2: a paper that is close in both citations and content beats one that is strong in only one of them.
function rank(seed, papers, orders, citing) {
  const ties = citationTies(seed, papers, citing), texts = contentLikeness(seed, papers, orders);
  const tie = scaled(ties.map(t => Math.log1p(t.tie))), fame = scaled(papers.map(p => Math.log1p(p.citedBy || 0)));
  const titles = new Map();
  return papers.map((p, i) => ({ ...p, ...ties[i], likeness: texts[i].likeness, sharesWords: texts[i].sharesWords,
    score: (Math.sqrt(tie[i]) + Math.sqrt(texts[i].likeness)) ** 2 + CITED_WEIGHT * fame[i] }))
    // OpenAlex also holds re-uploads and test records that copy a famous paper's reference list
    .filter(p => !p.copy && (p.relation !== 'similar' || p.sharesWords || p.citedBy))
    .sort((a, b) => b.score - a.score || b.citedBy - a.citedBy)
    .filter(p => { // preprint and journal versions share a title; the one that stays is also in the places of the other
      const t = longTitle(p), twin = t && titles.get(t);
      if (t && !twin) titles.set(t, [p]); else if (twin) twin.push(p);
      return !twin;
    })
    .map((p, i) => ({ ...p, rank: i + 1, provenance: [...new Set((titles.get(longTitle(p)) || [p]).flatMap(v => v.provenance))] }));
}

// The databases that hold a paper: those that returned it, plus those OpenAlex or its identifiers say it is in.
export function databasesOf(p) {
  const holds = { Crossref: p.indexedIn?.includes('crossref'), PubMed: p.ids.pmid, 'Europe PMC': p.ids.pmid || p.ids.pmcid, // Europe PMC contains all of PubMed
    'PubMed Central': p.ids.pmcid, DOAJ: p.indexedIn?.includes('doaj'), arXiv: p.indexedIn?.includes('arxiv') || p.ids.arxiv, [PREPRINTS]: /^10\.(2139|31234|31235)\//.test(p.doi || '') };
  return [...new Set([...p.provenance.filter(v => !/^(site|country):/.test(v)), ...Object.keys(holds).filter(k => holds[k])])];
}

// The same journal is written in several ways ("Tobacco control", "Nicotine & tobacco research : official journal of ...").
// Empty for repositories, which are not journals and are in the list of databases.
const REPOSITORIES = new Set(['hal', 'zenodo', 'eric', 'ssrn', 'psyarxiv', 'socarxiv', 'biorxiv', 'medrxiv', 'arxiv', 'pubmed']);
export function journalKey(p) {
  if (p.journal?.kind === 'repository') return '';
  const key = (p.venue || '').toLowerCase().split(/ [:=] | \(/)[0].replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '');
  return REPOSITORIES.has(key) ? '' : key;
}

/** A PDF that OpenAlex reports as free to download, or undefined. */
export const freePdf = p => p.links.find(l => l.kind === 'pdf' && l.oa && l.via.startsWith('OpenAlex'))?.url;

/** Places for n papers around the centre, most related first: x and y in -1..1, each one farther out than the one before. */
export function placeAround(n) {
  // consecutive papers go about a third of a turn apart, so the near ones never crowd each other
  let step = Math.max(1, Math.round(n * 0.3));
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  while (gcd(step, n) > 1) step++;
  return Array.from({ length: n }, (_, i) => {
    const distance = n > 1 ? NEAREST + (1 - NEAREST) * i / (n - 1) : NEAREST, angle = 2 * Math.PI * (i * step % n) / n;
    return { x: distance * Math.sin(angle), y: -distance * Math.cos(angle), distance };
  });
}
