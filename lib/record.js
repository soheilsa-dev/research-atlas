// Record cleaning, merging of duplicates, and the OpenAlex work -> record mapping. No Node imports: the server and the Zotero plugin both use it.
import { normTitle } from './text.js';

// Accepts 10.x/y, doi:10.x/y, https://doi.org/10.x/y, dx.doi.org URLs and percent-encoded forms.
export const cleanDoi = d => {
  if (!d) return null;
  let s = String(d).trim();
  try { s = decodeURIComponent(s); } catch {}
  return s.toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '').replace(/^doi:\s*/, '').replace(/[.,;]+$/, '').trim() || null;
};
export const link = (url, kind, oa, via) => url && /^https?:\/\//i.test(url) ? { url, kind, oa, via } : null;
// only tag-shaped text (<i>, </sub>, <jats:p ...>) is removed, so "p < 0.05 and q > 1" survives
export const stripTags = s => s ? s.replace(/<\/?(i|b|em|strong|sub|sup|scp|u|span)\b[^<>]*>/gi, '').replace(/<\/?[a-z][\w:-]*[^<>]*>/gi, ' ').replace(/\s+/g, ' ').trim() : '';
export const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&#(x?)([\da-f]+);/gi, (m, x, n) => { const c = parseInt(n, x ? 16 : 10); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m; }).replace(/&amp(?:;|(?![a-z#;]))/gi, '&'); // OpenAlex sends "Politics &amp Policy" (no semicolon)
// titles/abstracts arrive with HTML entities and inline markup (e.g. "&lt;i&gt;Homo sapiens&lt;/i&gt;")
export const clean = s => stripTags(decode(s || ''));

export const OA_SELECT = 'id,doi,title,publication_year,publication_date,authorships,primary_location,best_oa_location,locations,open_access,type,cited_by_count,referenced_works,related_works,abstract_inverted_index,is_retracted,primary_topic,keywords,ids,indexed_in';

function invertAbstract(inv) {
  if (!inv) return '';
  const words = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos) words[p] = w;
  return words.join(' ');
}

const shortId = id => id?.replace('https://openalex.org/', '');

export function fromOpenAlex(w) {
  const loc = w.primary_location || {};
  const best = w.best_oa_location || {};
  // every open copy OpenAlex knows (publisher, PMC, institutional repositories) is a download fallback
  const pmc = (w.locations || []).map(l => l.landing_page_url?.match(/pmc\/articles\/(?:PMC)?(\d+)/i)?.[1]).find(Boolean);
  const via = l => `OpenAlex (${l.source?.display_name || 'location'})`;
  const links = (w.locations || []).flatMap(l => [link(l.pdf_url, 'pdf', !!l.is_oa, via(l)), link(l.landing_page_url, l.is_oa ? 'html' : 'landing', !!l.is_oa, via(l))]);
  if (pmc) links.push(link(`https://europepmc.org/articles/PMC${pmc}?pdf=render`, 'pdf', true, 'OpenAlex (PubMed Central copy)'));
  const type = w.type === 'preprint' || loc.version === 'submittedVersion' ? 'preprint' : w.type;
  return {
    title: clean(w.title), abstract: clean(invertAbstract(w.abstract_inverted_index)), doi: cleanDoi(w.doi),
    year: w.publication_year, date: w.publication_date,
    authors: (w.authorships || []).map(a => a.author?.display_name).filter(Boolean),
    countries: [...new Set((w.authorships || []).flatMap(a => [...(a.countries || []), ...(a.institutions || []).map(i => i.country_code)]).filter(Boolean))],
    venue: clean(loc.source?.display_name), publisher: clean(loc.source?.host_organization_name), type, citedBy: w.cited_by_count ?? 0,
    journal: loc.source ? { openalexId: shortId(loc.source.id), issns: loc.source.issn || [], kind: loc.source.type || null } : null,
    indexedIn: w.indexed_in || [], oaRetracted: !!w.is_retracted,
    refs: (w.referenced_works || []).map(shortId), related: (w.related_works || []).map(shortId),
    links: links.filter(Boolean), oaStatus: w.open_access?.oa_status || null, oaUrl: best.landing_page_url || w.open_access?.oa_url || null,
    isOA: !!w.open_access?.is_oa,
    ids: { openalex: shortId(w.id), pmid: w.ids?.pmid?.split('/').pop(), pmcid: w.ids?.pmcid?.split('/').pop() },
    topics: (w.keywords || []).map(k => k.display_name),
    field: w.primary_topic?.field?.display_name || '', domain: w.primary_topic?.domain?.display_name || '',
    source: 'openalex',
  };
}

// ---------- dedupe/merge with provenance ----------
function mergeInto(a, b) {
  for (const k of ['title', 'abstract', 'doi', 'year', 'date', 'venue', 'publisher', 'oaUrl', 'oaStatus', 'field', 'domain'])
    if (!a[k] || (k === 'abstract' && (b[k]?.length || 0) > a[k].length)) a[k] = b[k] || a[k];
  if (!a.authors?.length) a.authors = b.authors;
  if (!a.countries?.length && b.countries?.length) a.countries = b.countries;
  if (b.type && (!a.type || a.type === 'article') && b.type !== 'article') a.type = b.type;
  if ((b.refs?.length || 0) > (a.refs?.length || 0)) a.refs = b.refs;
  if (b.related?.length) a.related = b.related;
  a.citedBy = Math.max(a.citedBy || 0, b.citedBy || 0);
  a.oaRetracted ||= b.oaRetracted;
  a.indexedIn = [...new Set([...(a.indexedIn || []), ...(b.indexedIn || [])])];
  a.pubTypes = [...new Set([...(a.pubTypes || []), ...(b.pubTypes || [])])];
  if (b.journal) a.journal = { ...b.journal, ...a.journal, issns: [...new Set([...(a.journal?.issns || []), ...(b.journal.issns || [])])] };
  a.ericPeerReviewed ??= b.ericPeerReviewed;
  a.publishedDoi ||= b.publishedDoi;
  a.isOA ||= b.isOA;
  a.ids = { ...b.ids, ...Object.fromEntries(Object.entries(a.ids || {}).filter(([, v]) => v)) };
  a.topics = [...new Set([...(a.topics || []), ...(b.topics || [])])].slice(0, 12);
  a.links = [...new Map([...(a.links || []), ...(b.links || [])].map(l => [l.url, l])).values()];
  a.retrieved = { ...b.retrieved, ...a.retrieved };
  if (b.phraseHits) a.phraseHits = [...(a.phraseHits || []), ...b.phraseHits];
  a.provenance = [...new Set([...a.provenance, ...b.provenance])];
  a.sourceRanks = { ...b.sourceRanks, ...a.sourceRanks };
  return a;
}

const firstAuthor = r => (r.authors?.[0] || '').split(/\s+/).pop()?.toLowerCase();
const versionKey = r => normTitle(r.title).length > 15 ? `${normTitle(r.title)}|${firstAuthor(r)}` : null;

// Show each work once: keep the best-ranked record of a version group; the rest stay reachable via r.versions.
export function collapseVersions(ranked) {
  const seen = new Set();
  return ranked.filter(r => { const k = versionKey(r); if (!k) return true; if (seen.has(k)) return false; seen.add(k); return true; });
}

export function dedupe(records) {
  const byDoi = new Map(), byOa = new Map(), byTitle = new Map(), out = [];
  for (const r of records) {
    const title = normTitle(r.title), sameTitle = byTitle.get(title) || [];
    const hit = (r.doi && byDoi.get(r.doi)) || (r.ids?.openalex && byOa.get(r.ids.openalex)) ||
      // no-DOI record: same normalised title, year within 1, same first author when both known
      (title.length > 15 && sameTitle.find(o => (!o.doi || !r.doi) &&
        (!o.year || !r.year || Math.abs(o.year - r.year) <= 1) && (!firstAuthor(o) || !firstAuthor(r) || firstAuthor(o) === firstAuthor(r))));
    if (hit) mergeInto(hit, r);
    else { out.push(r); byTitle.set(title, [...sameTitle, r]); }
    const t = hit || r;
    if (t.doi) byDoi.set(t.doi, t);
    if (t.ids?.openalex) byOa.set(t.ids.openalex, t);
  }
  // Same title + first author but different DOIs: preprint vs journal version or a re-deposit. Link, never merge.
  const groups = new Map();
  for (const r of out) { const k = versionKey(r); if (k) groups.set(k, [...(groups.get(k) || []), r]); }
  for (const g of groups.values()) if (g.length > 1) for (const r of g) r.versions = g.filter(x => x !== r).map(x => ({ doi: x.doi, type: x.type, venue: x.venue, year: x.year }));
  return out;
}

// Provenance: which provider returned the record, its rank there, and when it was retrieved.
export const prep = (list, source) => list.filter(r => r?.title).map((r, i) => ({
  ...r, links: r.links || [], provenance: [source], sourceRanks: { [source]: i + 1 }, retrieved: { [source]: new Date().toISOString() },
}));
