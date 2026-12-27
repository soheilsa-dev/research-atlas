// Offline tests for the Zotero plugin's data layer. Run: node test/zotero.js
import assert from 'node:assert/strict';
import { identify, collect, extend, isReview, surnameOf, placeAround, freePdf, databasesOf, journalKey, setFetch, setDatabases } from '../zotero/content/graph.js';
import { countriesIn, COUNTRIES } from '../zotero/content/countries.js';
import { SITES } from '../zotero/content/sites.js';

const W = (n, o = {}) => ({ id: `https://openalex.org/W${n}`, title: `Paper number ${n} about coral reef bleaching`, publication_year: 2000 + n, cited_by_count: n,
  referenced_works: (o.refs || []).map(r => `https://openalex.org/W${r}`), related_works: (o.related || []).map(r => `https://openalex.org/W${r}`), doi: `https://doi.org/10.1000/p${n}`, ...o.raw });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
let passed = 0;
const t = async (name, fn) => { try { await fn(); passed++; } catch (e) { e.message = `${name}: ${e.message}`; throw e; } };

// Seed W1 cites W2 and W3; W4 cites W1; W5 only has similar text; W3 cites W2.
const world = { 1: W(1, { refs: [2, 3], related: [5] }), 2: W(2), 3: W(3, { refs: [2] }), 4: W(4, { refs: [1, 2, 3] }), 5: W(5) };
setDatabases([]);
let calls;
const router = (over = {}) => { calls = []; setFetch(async url => {
  const u = new URL(url), f = u.searchParams.get('filter') || ''; calls.push(u);
  for (const [k, h] of Object.entries(over)) if (url.includes(k)) return h(u);
  if (u.pathname.startsWith('/works/doi:')) return json(world[1]);
  if (f.startsWith('openalex_id:')) return json({ results: f.slice(12).split('|').map(id => world[id.slice(1)]).filter(Boolean) });
  if (f.startsWith('cites:')) return json({ meta: { count: 900 }, results: [world[4]] });
  if (u.searchParams.has('search.semantic')) return json({ results: [world[1], world[5]] });
  return json({ results: [] });
}); };
const ids = r => r.papers.map(p => p.ids.openalex).sort().join();
const rel = (r, id) => r.papers.find(p => p.ids.openalex === id).relation;

await t('identify reads DOI field, Extra, URL and arXiv', () => {
  assert.equal(identify({ doi: 'https://doi.org/10.1000/ABC' }), '10.1000/abc');
  assert.equal(identify({ extra: 'PMID: 3\nDOI: 10.5000/x.y' }), '10.5000/x.y');
  assert.equal(identify({ url: 'https://arxiv.org/abs/1706.03762v5' }), '10.48550/arxiv.1706.03762');
  assert.equal(identify({ extra: 'arXiv:1706.03762 [cs]' }), '10.48550/arxiv.1706.03762');
  assert.equal(identify({ title: 'Report 2017.12345', url: 'https://x.org/2017.12345' }), null);
});
await t('collects references, citing and similar papers with their relation', async () => {
  router();
  const r = await collect({ doi: '10.1000/p1' });
  assert.equal(r.seed.ids.openalex, 'W1');
  assert.equal(ids(r), 'W2,W3,W4,W5');
  assert.equal(rel(r, 'W2'), 'cited'); assert.equal(rel(r, 'W4'), 'citing'); assert.equal(rel(r, 'W5'), 'similar');
  assert.equal(r.citingTotal, 900);
  assert.deepEqual(r.warnings, []);
  assert.ok(r.papers[0].score >= r.papers.at(-1).score);
  assert.deepEqual(r.papers.map(p => p.rank), [1, 2, 3, 4]);
});
await t('when search by meaning is rationed, key phrases are used instead', async () => {
  router({ 'search.semantic': () => json({}, 429), 'title_and_abstract.search': () => json({ results: [{ ...W(6), title: 'Coral reef bleaching again' }] }) });
  const r = await collect({ doi: '10.1000/p1' });
  assert.equal(rel(r, 'W6'), 'similar');
  assert.deepEqual(r.warnings, []);
});
await t('uncited records sharing no word with the paper are dropped', async () => {
  router({ 'search.semantic': () => json({ results: [{ ...W(8, { refs: [2, 3] }), title: 'TTT', cited_by_count: 0 }] }) });
  assert.ok(!ids(await collect({ doi: '10.1000/p1' })).includes('W8'));
});
await t('one failing source is reported and the rest still shows', async () => {
  const daily = () => new Response('{}', { status: 429, headers: { 'retry-after': '40000' } });
  router({ 'search.semantic': daily, 'title_and_abstract.search': daily });
  const r = await collect({ doi: '10.1000/p1' });
  assert.equal(ids(r), 'W2,W3,W4,W5'); // W5 still arrives through related_works
  assert.match(r.warnings.join(), /similar.*limit.*about 11 hours/i);
});
await t('everything failing throws instead of showing an empty graph', async () => {
  setFetch(async () => { throw new TypeError('offline'); });
  await assert.rejects(collect({ doi: '10.1000/p1', title: 'Something about corals' }), /reach OpenAlex/);
});
await t('without a DOI only a close title match is accepted', async () => {
  router({ 'title.search': () => json({ results: [world[1]] }) });
  assert.equal((await collect({ title: 'Paper number 1 about coral reef bleaching' })).seed.ids.openalex, 'W1');
  const r = await collect({ title: 'Medieval tax records of Genoa', authors: ['A B'], year: 1999 });
  assert.equal(r.seed.title, 'Medieval tax records of Genoa');
  assert.equal(rel(r, 'W5'), 'similar');
  assert.match(r.warnings.join(), /not found in OpenAlex/);
});
await t('several papers with the same title: year and author decide, and the title match is stated', async () => {
  const same = (n, year, name, cites) => ({ ...W(n), title: 'Deep learning', publication_year: year, cited_by_count: cites, authorships: [{ author: { display_name: name } }] });
  router({ 'title.search': () => json({ results: [same(1, 2015, 'Yann LeCun', 99999), same(3, 2019, 'John D. Kelleher', 10)] }) });
  const r = await collect({ title: 'Deep Learning', year: 2019, authors: ['John Kelleher'] });
  assert.equal(r.seed.ids.openalex, 'W3');
  assert.match(r.warnings.join(), /matched by title/i);
  // known year and author that fit no candidate: do not pretend it is the famous one
  assert.equal((await collect({ title: 'Deep Learning', year: 1990, authors: ['Ann Other'] })).seed.ids.openalex, 'zotero-item');
});
await t('an unknown DOI falls back to the title', async () => {
  router({ '/works/doi:': () => json({}, 404), 'title.search': () => json({ results: [world[1]] }) });
  assert.equal((await collect({ doi: '10.9000/none', title: world[1].title })).seed.ids.openalex, 'W1');
});
await t('the same paper under two ids is listed once', async () => {
  router({ 'search.semantic': () => json({ results: [{ ...W(77), title: world[2].title }] }) });
  assert.ok(!ids(await collect({ doi: '10.1000/p1' })).includes('W77'));
});
const rec = (title, o = {}) => ({ title, abstract: '', doi: null, authors: [], refs: [], ids: {}, topics: [], links: [], citedBy: 0, ...o });
const db = (label, find) => ({ id: label, label, find });
await t('other databases are searched, merged by DOI, given their references, and a failing one is only reported', async () => {
  router({ 'doi%3A10.1000': () => json({ results: [W(9, { refs: [2, 3] })] }) });
  setDatabases([db('PubMed', async () => [rec('Paper number 2 about coral reef bleaching', { doi: '10.1000/p2' }), rec('Reef recovery', { doi: '10.1000/p9' }), rec('Coral reef heat stress without any identifier')]),
    db('DOAJ', async () => { throw new Error('too busy'); })]);
  const r = await collect({ doi: '10.1000/p1' });
  setDatabases([]);
  assert.deepEqual(r.papers.find(p => p.doi === '10.1000/p2').provenance, ['OpenAlex', 'PubMed']);
  assert.equal(r.papers.find(p => p.doi === '10.1000/p9').shared, 2);
  assert.ok(r.papers.some(p => /without any identifier/.test(p.title)));
  assert.deepEqual(r.sources.map(s => [s.label, s.found, s.error]), [['OpenAlex', 4, undefined], ['PubMed', 3, undefined], ['DOAJ', 0, 'too busy']]);
});
await t('most relevant needs citations and content together, not a similar title', async () => {
  const abstract = 'Thermal stress expels symbiotic algae from corals; we measured zooxanthellae density, sea temperature and mortality across reefs';
  const inv = s => Object.fromEntries(s.split(' ').map((w, i) => [w, [i]]));
  const seed = W(1, { refs: [2, 3], raw: { title: 'Coral bleaching under heat', abstract_inverted_index: inv(abstract) } });
  router({ '/works/doi:': () => json(seed), 'cites%3A': () => json({ meta: { count: 0 }, results: [] }), 'search.semantic': () => json({ results: [] }),
    'openalex_id%3A': () => json({ results: [
      W(2, { refs: [3], raw: { title: 'Zooxanthellae loss and mortality', abstract_inverted_index: inv('Sea temperature and thermal stress reduce zooxanthellae density in corals') } }),
      W(3, { raw: { title: 'Statistical tables', abstract_inverted_index: inv('Tables of quantiles for the normal distribution') } })] }) });
  setDatabases([db('Crossref', async () => [rec('Coral bleaching under heat lamps', { abstract: 'A buying guide for aquarium lamp prices and shipping' })])]);
  const r = await collect({ doi: '10.1000/p1' });
  setDatabases([]);
  assert.equal(r.papers[0].ids.openalex, 'W2');
});
await t('countries survive merging; databases and journals are recognised', async () => {
  router({ 'doi%3A10.1000': () => json({ results: [W(9, { raw: { authorships: [{ countries: ['GB'], institutions: [{ country_code: 'US' }] }, { countries: ['GB'] }] } })] }) });
  setDatabases([db('Crossref', async () => [rec('Reef recovery', { doi: '10.1000/p9', venue: 'Reefs' })])]);
  const r = await collect({ doi: '10.1000/p1' });
  setDatabases([]);
  assert.deepEqual(r.papers.find(p => p.doi === '10.1000/p9').countries, ['GB', 'US']);
  assert.deepEqual(databasesOf({ provenance: ['OpenAlex'], ids: { pmid: '1' }, indexedIn: ['crossref', 'arxiv'] }), ['OpenAlex', 'Crossref', 'PubMed', 'Europe PMC', 'arXiv']);
  const key = (venue, kind) => journalKey({ venue, journal: kind && { kind } });
  assert.equal(key('Nicotine & Tobacco Research'), key('Nicotine & tobacco research : official journal of the Society'));
  assert.equal(key('The Lancet'), key('Lancet (London, England)'));
  assert.equal(key('bioRxiv (Cold Spring Harbor Laboratory)'), '');
  assert.equal(key('Oxford University Research Archive', 'repository'), '');
});
await t('a country is what the text is about, by any of its names', () => {
  const about = s => countriesIn(s).join();
  assert.equal(about('Web use among Romanian students and in the UK'), 'RO,GB');
  assert.equal(about('let us compare turkey meat and Guinea pigs in Latin America'), '');
  assert.equal(about('Northern Ireland, Papua New Guinea, DR Congo, South Sudan'), 'GB,PG,CD,SS');
  assert.equal(about('U.S. adults; HEALTH IN CHINA; St. Lucia'), 'US,CN,LC');
  assert.ok(COUNTRIES.length >= 245 && COUNTRIES.every(c => c.name !== c.code));
});
await t('papers of a ticked site join the ranking and are marked; the first result stays as it was', async () => {
  router();
  const first = await collect({ doi: '10.1000/p1' }), site = SITES.find(s => s.label === 'Frontiers');
  const more = extend(first, [rec('Coral reef bleaching in Kenya', { doi: '10.3389/x', provenance: ['Crossref', site.id] }), rec(world[5].title, { doi: '10.3389/twin', provenance: ['Crossref', site.id] })]);
  const added = more.papers.find(p => p.doi === '10.3389/x');
  assert.deepEqual([added.sites, added.about, added.databases], [[site.id], ['KE'], ['Crossref']]);
  assert.ok(more.papers.find(p => p.title === world[5].title).sites.includes(site.id)); // another version of a paper already there
  assert.equal(first.papers.length, 4);
  assert.deepEqual(more.papers.map(p => p.rank), [1, 2, 3, 4, 5]);
  assert.equal(new Set(SITES.map(s => s.id)).size, SITES.length);
});
await t('surnames are read in both orders', () => {
  assert.deepEqual(['Ann B Brown', 'Brown AB', 'van den Berg J.', 'Brown', 'WHO', undefined].map(surnameOf), ['Brown', 'Brown', 'van den Berg', 'Brown', 'WHO', '']);
});
await t('reviews are recognised by type or title', () => {
  assert.ok(isReview({ type: 'review', title: 'x' }) && isReview({ type: 'article', title: 'Vaping: a meta-analysis' }) && isReview({ pubTypes: ['Systematic Review'], title: 'x' }));
  assert.ok(!isReview({ type: 'article', title: 'Peer reviewers and bias' }));
});
await t('free download means a PDF that OpenAlex reports as open', () => {
  const l = (via, oa, kind = 'pdf') => ({ links: [{ url: 'https://x.org/a.pdf', kind, oa, via }] });
  assert.equal(freePdf(l('OpenAlex (PLoS ONE)', true)), 'https://x.org/a.pdf');
  for (const p of [l('OpenAlex (Elsevier)', false), l('Zenodo', true), l('OpenAlex (PLoS ONE)', true, 'html')]) assert.equal(freePdf(p), undefined);
});
await t('plugin requests: one at a time to strict hosts, one retry, clear errors', async () => {
  const { get } = await import('../zotero/content/get.js');
  const real = globalThis.fetch;
  let running = 0, most = 0, tries = 0;
  globalThis.fetch = async url => {
    if (url.includes('gone')) return json({}, 404);
    if (url.includes('flaky') && !tries++) throw new TypeError('blocked');
    most = Math.max(most, ++running); await new Promise(r => setTimeout(r, 5)); running--;
    return json({ ok: 1 });
  };
  try {
    await Promise.all([1, 2, 3].map(n => get(`https://api.crossref.org/${n}`)));
    assert.equal(most, 1);
    assert.deepEqual(await get('https://doaj.org/flaky'), { ok: 1 });
    await assert.rejects(get('https://doaj.org/gone'), /HTTP 404/);
  } finally { globalThis.fetch = real; }
});
await t('graph places: the more related, the nearer, and nobody shares a direction', () => {
  for (const n of [1, 2, 3, 6, 9, 10]) {
    const spots = placeAround(n);
    assert.equal(spots.length, n);
    spots.slice(1).forEach((s, i) => assert.ok(s.distance > spots[i].distance));
    assert.equal(new Set(spots.map(s => Math.atan2(s.y, s.x).toFixed(3))).size, n);
    assert.ok(spots.every(s => Math.hypot(s.x, s.y) <= 1.0001));
  }
  assert.deepEqual(placeAround(0), []);
});
console.log(`zotero plugin tests passed (${passed})`);
