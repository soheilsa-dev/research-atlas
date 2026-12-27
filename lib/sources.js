// Adapters for scholarly APIs. Each returns normalised records:
// { title, abstract, doi, year, authors[], venue, publisher, type, citedBy, refs[], retracted,
//   ids:{openalex,pmid,pmcid,arxiv,s2,core}, topics[], field, source,
//   links: [{ url, kind: 'pdf'|'html'|'landing', oa: true|false|null, via }]  <- where full text may be
//   oaStatus }                                                              <- OpenAlex/Unpaywall verdict
// `links` are claims made by the provider. lib/access.js checks them before anything is called downloadable.
import { get, SourceError, env, CONTACT } from './get.js';
import { cleanDoi, clean, decode, stripTags, link, fromOpenAlex, OA_SELECT } from './record.js';

export { get, SourceError, cleanDoi, clean, fromOpenAlex };

// ---------- OpenAlex ----------
const OA = 'https://api.openalex.org';
const oaUrl = (path, params = {}) => {
  const q = new URLSearchParams({ ...params, ...(env.OPENALEX_API_KEY ? { api_key: env.OPENALEX_API_KEY } : {}), ...(CONTACT ? { mailto: CONTACT } : {}) });
  return `${OA}${path}?${q}`;
};

async function oaList(params) {
  const r = await get(oaUrl('/works', { select: OA_SELECT, ...params }));
  return r.results.map(fromOpenAlex);
}

export const openalex = {
  // OpenAlex rejects searches over 1500 characters with HTTP 400 ("Search query too long"), observed 20 Oct 2026
  semantic: (q, n = 50) => oaList({ 'search.semantic': q.slice(0, 1500), per_page: Math.min(n, 50) }),
  keyword: (q, n = 50) => oaList({ filter: `title_and_abstract.search:${q.replace(/[,:|]/g, ' ')}`, per_page: n }),
  title: (q, n = 10) => oaList({ filter: `title.search:${q.replace(/[,:|]/g, ' ')}`, per_page: n }),
  // words may hold AND, OR, brackets and quotes; filter is any OpenAlex filter
  within: (filter, words, n = 25) => oaList({ filter: `${filter ? `${filter},` : ''}title_and_abstract.search:${words.replace(/[,|]/g, ' ')}`, per_page: n }),
  // n-gram full-text index; coverage is partial, so a miss proves nothing
  fulltext: (phrase, n = 10) => oaList({ filter: `fulltext.search:"${phrase.replace(/[",:|]/g, ' ')}"`, per_page: n }),
  byDoi: async doi => fromOpenAlex(await get(oaUrl(`/works/doi:${encodeURIComponent(doi)}`, { select: OA_SELECT }))),
  byId: async id => fromOpenAlex(await get(oaUrl(`/works/${id}`, { select: OA_SELECT }))),
  // one filter call per 50 ids (1 credit each)
  byIds: async ids => (await Promise.all(chunk(ids, 50).map(c => oaList({ filter: `openalex_id:${c.join('|')}`, per_page: 50 })))).flat(),
  byDois: async dois => (await Promise.all(chunk(dois, 50).map(c => oaList({ filter: `doi:${c.join('|')}`, per_page: 50 })))).flat(),
  citing: (id, n = 50) => oaList({ filter: `cites:${id}`, sort: 'cited_by_count:desc', per_page: n }),
};

const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// ---------- Crossref ----------
export const crossref = {
  async search(q, n = 20, filter = '') {
    const p = new URLSearchParams({ 'query.bibliographic': q.slice(0, 500), rows: n, ...(filter && { filter }), select: 'DOI,title,author,issued,container-title,type,abstract,is-referenced-by-count,update-to,publisher,ISSN,link' });
    if (CONTACT) p.set('mailto', CONTACT);
    const r = await get(`https://api.crossref.org/works?${p}`);
    return r.message.items.map(fromCrossref);
  },
  async byDoi(doi) {
    const r = await get(`https://api.crossref.org/works/${encodeURIComponent(doi)}${CONTACT ? `?mailto=${CONTACT}` : ''}`);
    return fromCrossref(r.message);
  },
};
function fromCrossref(it) {
  return {
    title: clean(it.title?.[0]), abstract: clean(it.abstract?.replace(/<jats:title>.*?<\/jats:title>/g, '')), doi: cleanDoi(it.DOI),
    year: it.issued?.['date-parts']?.[0]?.[0], authors: (it.author || []).map(a => [a.given, a.family].filter(Boolean).join(' ')),
    venue: clean(it['container-title']?.[0]), publisher: clean(it.publisher), type: it.type === 'posted-content' ? 'preprint' : it.type,
    citedBy: it['is-referenced-by-count'] ?? 0, refs: [], ids: {}, topics: [], source: 'crossref',
    links: [link(it.DOI && `https://doi.org/${it.DOI}`, 'landing', null, 'Crossref (DOI)'),
      // the publisher's own PDF address (e.g. onlinelibrary.wiley.com/doi/pdf/...). It opens only for readers whose
      // subscription or login allows it, so it is never probed or called free; text-mining API links are skipped.
      ...(it.link || []).filter(l => l['intended-application'] !== 'text-mining' && (/pdf/i.test(l['content-type']) || /\/pdf\//i.test(l.URL)))
        .slice(0, 1).map(l => link(l.URL, 'publisher-pdf', false, 'Crossref (publisher PDF link)'))].filter(Boolean),
    journal: it.ISSN?.length ? { issns: it.ISSN } : null,
  };
}

// Full Crossref record for integrity checks: `updated-by` lists corrections, retractions and expressions of concern
// (source "retraction-watch" or "publisher"); `update-to` marks a record that IS such a notice; `relation` links preprints.
export async function crossrefIntegrity(doi) {
  const r = await get(`https://api.crossref.org/works/${encodeURIComponent(doi)}${CONTACT ? `?mailto=${CONTACT}` : ''}`);
  const m = r.message;
  return { updatedBy: m['updated-by'] || [], updateTo: m['update-to'] || [], relation: m.relation || {}, type: m.type, subtype: m.subtype || null };
}

// ---------- Preprint servers without a search API, searched through Crossref by their DOI prefix ----------
// SSRN registers DOIs under 10.2139, PsyArXiv under 10.31234, SocArXiv under 10.31235 (checked 20 Oct 2026).
const crossrefPrefix = servers => ({
  async search(q, n = 15) {
    const p = new URLSearchParams({ 'query.bibliographic': q.slice(0, 300), rows: n, filter: servers.map(s => `prefix:${s.prefix}`).join(','), select: 'DOI,title,author,issued,container-title,type,abstract,is-referenced-by-count,publisher' });
    if (CONTACT) p.set('mailto', CONTACT);
    const r = await get(`https://api.crossref.org/works?${p}`);
    return r.message.items.map(it => {
      const { venue, source } = servers.find(s => it.DOI.startsWith(`${s.prefix}/`)) || servers[0];
      return { ...fromCrossref(it), type: 'preprint', venue, source, links: [link(`https://doi.org/${it.DOI}`, 'landing', null, `${venue} (via Crossref DOI)`)].filter(Boolean) };
    });
  },
});
const SERVERS = [{ prefix: '10.2139', venue: 'SSRN', source: 'ssrn' }, { prefix: '10.31234', venue: 'PsyArXiv', source: 'psyarxiv' }, { prefix: '10.31235', venue: 'SocArXiv', source: 'socarxiv' }];
export const [ssrn, psyarxiv, socarxiv] = SERVERS.map(s => crossrefPrefix([s]));
export const socialPreprints = crossrefPrefix(SERVERS); // all three in one request (Crossref joins equal filters with OR)

// ---------- Semantic Scholar ----------
export const semanticScholar = {
  async search(q, n = 30) {
    const p = new URLSearchParams({ query: q.slice(0, 300), limit: n, fields: 'title,abstract,year,externalIds,citationCount,openAccessPdf,publicationTypes,authors,venue' });
    const r = await get(`https://api.semanticscholar.org/graph/v1/paper/search?${p}`, { headers: env.S2_API_KEY ? { 'x-api-key': env.S2_API_KEY } : {} });
    return (r.data || []).map(p => ({
      title: clean(p.title), abstract: clean(p.abstract), doi: cleanDoi(p.externalIds?.DOI), year: p.year,
      authors: (p.authors || []).map(a => a.name), venue: p.venue || '',
      type: p.publicationTypes?.includes('Review') ? 'review' : 'article', citedBy: p.citationCount ?? 0, refs: [],
      links: [link(p.openAccessPdf?.url, 'pdf', true, 'Semantic Scholar')].filter(Boolean), ids: { s2: p.paperId, arxiv: p.externalIds?.ArXiv, pmid: p.externalIds?.PubMed }, topics: [], source: 'semanticscholar',
    }));
  },
};

// ---------- Europe PMC ----------
export const europePmc = {
  async search(q, n = 25) {
    const p = new URLSearchParams({ query: q.slice(0, 500), format: 'json', pageSize: n, resultType: 'core' });
    const r = await get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?${p}`);
    return r.resultList.result.map(x => {
      // availabilityCode: OA = open access, F = free to read, S = subscription required (Europe PMC's own labels)
      const links = (x.fullTextUrlList?.fullTextUrl || []).map(u => link(u.url, u.documentStyle === 'pdf' ? 'pdf' : u.documentStyle === 'html' ? 'html' : 'landing',
        u.availabilityCode === 'OA' || u.availabilityCode === 'F' ? true : u.availabilityCode === 'S' ? false : null, `Europe PMC (${u.site}: ${u.availability})`));
      if (x.pmcid && x.inEPMC === 'Y') links.push(link(`https://europepmc.org/articles/${x.pmcid}`, 'html', true, 'Europe PMC (full text in Europe PMC)'));
      const types = x.pubTypeList?.pubType || [];
      return {
        title: stripTags(x.title).replace(/\.$/, ''), abstract: stripTags(x.abstractText), doi: cleanDoi(x.doi), year: +x.pubYear || null,
        authors: (x.authorList?.author || []).map(a => a.fullName), venue: x.journalInfo?.journal?.title || x.bookOrReportDetails?.publisher || '',
        type: x.source === 'PPR' ? 'preprint' : types.some(t => /review|meta-analysis/i.test(t)) ? 'review' : 'article',
        publisher: x.source === 'PPR' ? (x.bookOrReportDetails?.publisher || '') : '',
        citedBy: x.citedByCount ?? 0, refs: [], links: links.filter(Boolean),
        isOA: x.isOpenAccess === 'Y',
        ids: { pmid: x.pmid, pmcid: x.pmcid }, topics: x.keywordList?.keyword || [], source: 'europepmc', pubTypes: types,
        journal: x.journalInfo?.journal ? { issns: [x.journalInfo.journal.issn, x.journalInfo.journal.essn].filter(Boolean) } : null,
      };
    });
  },
};

// ---------- PubMed (E-utilities) ----------
const EU = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const ncbiKey = env.NCBI_API_KEY ? `&api_key=${env.NCBI_API_KEY}` : '';
export const pubmed = {
  async search(q, n = 20) {
    const s = await get(`${EU}/esearch.fcgi?db=pubmed&retmode=json&retmax=${n}&sort=relevance&term=${encodeURIComponent(q.slice(0, 500))}${ncbiKey}`);
    return pubmed.byIds(s.esearchresult?.idlist || []);
  },
  // PubMed's "similar articles": compared on the words of title, abstract and MeSH terms, best first
  async related(pmid, n = 40) {
    const r = await get(`${EU}/elink.fcgi?dbfrom=pubmed&db=pubmed&linkname=pubmed_pubmed&cmd=neighbor_score&retmode=json&id=${encodeURIComponent(pmid)}${ncbiKey}`);
    const links = r.linksets?.[0]?.linksetdbs?.find(l => l.linkname === 'pubmed_pubmed')?.links || [];
    return pubmed.byIds(links.map(l => String(l.id ?? l)).filter(id => id !== String(pmid)).slice(0, n));
  },
  async byIds(ids) {
    if (!ids.length) return [];
    const xml = await get(`${EU}/efetch.fcgi?db=pubmed&retmode=xml&id=${ids.join(',')}${ncbiKey}`, { type: 'text' });
    return xml.split('<PubmedArticle>').slice(1).map(a => {
      const tag = t => decode(stripTags(a.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1] || ''));
      const all = t => [...a.matchAll(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'g'))].map(m => decode(stripTags(m[1])));
      const types = all('PublicationType');
      return {
        title: tag('ArticleTitle').replace(/\.$/, ''), abstract: all('AbstractText').join(' '),
        doi: cleanDoi(a.match(/<ArticleId IdType="doi">([^<]+)</)?.[1]), year: +(a.match(/<PubDate>[\s\S]*?<Year>(\d{4})/)?.[1]) || null,
        authors: [...a.matchAll(/<LastName>([^<]+)<\/LastName>\s*<ForeName>([^<]+)</g)].map(m => `${m[2]} ${m[1]}`),
        venue: tag('Title'), type: types.some(t => /Retraction of|Retracted/i.test(t)) ? 'retraction' : types.some(t => /Review|Meta-Analysis/.test(t)) ? 'review' : 'article',
        pubTypes: types, citedBy: 0, refs: [], journal: { issns: [...a.matchAll(/<ISSN[^>]*>([^<]+)</g)].map(m => m[1]) },
        ids: { pmid: tag('PMID'), pmcid: a.match(/<ArticleId IdType="pmc">([^<]+)</)?.[1] }, topics: all('DescriptorName'), source: 'pubmed',
      };
    });
  },
};

// ---------- arXiv ----------
export const arxiv = {
  async search(q, n = 20) {
    const terms = q.replace(/[^\w\s-]/g, ' ').split(/\s+/).filter(w => w.length > 2).slice(0, 12);
    if (!terms.length) return [];
    const sq = terms.map(t => `all:${t}`).join('+AND+');
    let xml = await get(`https://export.arxiv.org/api/query?search_query=${sq}&max_results=${n}&sortBy=relevance`, { type: 'text' });
    // fall back to OR if the AND query is too strict
    if (!xml.includes('<entry>') && terms.length > 2) xml = await get(`https://export.arxiv.org/api/query?search_query=${terms.slice(0, 6).map(t => `all:${t}`).join('+OR+')}&max_results=${n}&sortBy=relevance`, { type: 'text' });
    return xml.split('<entry>').slice(1).map(e => {
      const tag = t => decode((e.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1] || '').replace(/\s+/g, ' ').trim());
      const id = tag('id').replace(/^https?:\/\/arxiv\.org\/abs\//, '').replace(/v\d+$/, '');
      return {
        title: tag('title'), abstract: tag('summary'), doi: cleanDoi(e.match(/<arxiv:doi[^>]*>([^<]+)</)?.[1]) || `10.48550/arxiv.${id.toLowerCase()}`,
        year: +tag('published').slice(0, 4) || null, authors: [...e.matchAll(/<name>([^<]+)<\/name>/g)].map(m => m[1]),
        venue: 'arXiv', type: 'preprint', citedBy: 0, refs: [], isOA: true,
        links: [link(`https://arxiv.org/pdf/${id}`, 'pdf', true, 'arXiv'), link(`https://arxiv.org/abs/${id}`, 'html', true, 'arXiv')], ids: { arxiv: id }, topics: [], source: 'arxiv',
      };
    });
  },
};

// ---------- bioRxiv / medRxiv ----------
// Their own API (api.biorxiv.org) has no keyword search, only DOI and date-range lookups, so keyword search uses
// Europe PMC's preprint index filtered by publisher, and DOI lookups use the bioRxiv API directly.
export const preprintServer = server => ({
  search: (q, n = 15) => europePmc.search(`(${q.slice(0, 400)}) AND SRC:PPR AND PUBLISHER:"${server}"`, n).then(rs => rs.map(r => ({ ...r, venue: server, source: server.toLowerCase() }))),
  async getByDOI(doi) {
    const r = await get(`https://api.biorxiv.org/details/${server.toLowerCase()}/${doi}`);
    const v = r.collection?.at(-1); // latest version
    if (!v) return null;
    return { title: clean(v.title), abstract: clean(v.abstract), doi: cleanDoi(v.doi), year: +v.date?.slice(0, 4) || null, authors: (v.authors || '').split(/;\s*/).filter(Boolean),
      venue: server, publisher: 'Cold Spring Harbor Laboratory', type: 'preprint', citedBy: 0, refs: [], ids: {}, topics: [], source: server.toLowerCase(),
      publishedDoi: v.published && v.published !== 'NA' ? cleanDoi(v.published) : null,
      links: [link(`https://www.${server.toLowerCase()}.org/content/${v.doi}v${v.version}.full.pdf`, 'pdf', true, server), link(`https://www.${server.toLowerCase()}.org/content/${v.doi}v${v.version}`, 'html', true, server)].filter(Boolean) };
  },
});
export const biorxiv = preprintServer('bioRxiv');
export const medrxiv = preprintServer('medRxiv');

// ---------- HAL (French national open archive; Solr API, keyless) ----------
export const hal = {
  async search(q, n = 15) {
    const p = new URLSearchParams({ q: q.slice(0, 300), wt: 'json', rows: n, fl: 'halId_s,title_s,abstract_s,doiId_s,producedDateY_i,authFullName_s,journalTitle_s,journalPublisher_s,journalIssn_s,journalEissn_s,docType_s,fileMain_s,uri_s,openAccess_bool' });
    const r = await get(`https://api.archives-ouvertes.fr/search/?${p}`);
    const TYPE = { ART: 'article', COMM: 'conference-paper', THESE: 'thesis', OUV: 'book', COUV: 'book-chapter', UNDEFINED: 'preprint', REPORT: 'report' };
    return r.response.docs.map(d => ({
      title: clean(d.title_s?.[0]), abstract: clean(d.abstract_s?.[0]), doi: cleanDoi(d.doiId_s), year: d.producedDateY_i || null,
      authors: d.authFullName_s || [], venue: d.journalTitle_s || 'HAL', publisher: d.journalPublisher_s || '', type: TYPE[d.docType_s] || 'other',
      citedBy: 0, refs: [], ids: { hal: d.halId_s }, topics: [], source: 'hal',
      journal: d.journalIssn_s || d.journalEissn_s ? { issns: [d.journalIssn_s, d.journalEissn_s].filter(Boolean) } : null,
      links: [link(d.fileMain_s, 'pdf', true, 'HAL (deposited file)'), link(d.uri_s, d.fileMain_s ? 'html' : 'landing', d.fileMain_s ? true : null, 'HAL')].filter(Boolean),
    }));
  },
};

// ---------- Zenodo (CERN repository; keyless REST, publications only) ----------
export const zenodo = {
  async search(q, n = 15) {
    const r = await get(`https://zenodo.org/api/records?${new URLSearchParams({ q: q.slice(0, 300), size: n, type: 'publication' })}`);
    return r.hits.hits.map(h => {
      const m = h.metadata || {}, open = m.access_right === 'open';
      const pdf = (h.files || []).find(f => /\.pdf$/i.test(f.key));
      return {
        title: clean(m.title), abstract: clean(m.description), doi: cleanDoi(m.doi || h.doi), year: +m.publication_date?.slice(0, 4) || null,
        authors: (m.creators || []).map(c => c.name), venue: m.journal?.title || 'Zenodo', publisher: 'Zenodo (repository)',
        type: m.resource_type?.subtype === 'preprint' ? 'preprint' : m.resource_type?.subtype === 'article' ? 'article' : (m.resource_type?.subtype || 'other'),
        citedBy: 0, refs: [], ids: { zenodo: h.id }, topics: m.keywords || [], source: 'zenodo',
        links: [link(pdf?.links?.self, 'pdf', open, `Zenodo (access: ${m.access_right || 'unknown'})`), link(h.links?.self_html || `https://zenodo.org/records/${h.id}`, open ? 'html' : 'landing', open ? true : null, 'Zenodo')].filter(Boolean),
      };
    });
  },
};

// ---------- ERIC (US education research, IES API; keyless). Records carry ERIC's own peer-reviewed flag. ----------
export const eric = {
  async search(q, n = 15) {
    const p = new URLSearchParams({ search: q.slice(0, 300), rows: n, format: 'json', fields: 'id,title,author,description,publicationdateyear,url,peerreviewed,publicationtype,e_fulltextauth,source,issn' });
    const r = await get(`https://api.ies.ed.gov/eric/?${p}`);
    return r.response.docs.map(d => {
      const types = d.publicationtype || [];
      return {
        title: clean(d.title), abstract: clean(d.description), doi: null, year: d.publicationdateyear || null, authors: d.author || [],
        venue: d.source || 'ERIC', type: types.some(t => /Journal Articles/i.test(t)) ? 'article' : types.some(t => /Dissertation/i.test(t)) ? 'thesis' : types.some(t => /Report/i.test(t)) ? 'report' : 'other',
        pubTypes: types, ericPeerReviewed: d.peerreviewed === 'T' ? true : d.peerreviewed === 'F' ? false : null,
        citedBy: 0, refs: [], ids: { eric: d.id }, topics: [], source: 'eric', journal: d.issn?.length ? { issns: d.issn.map(i => i.replace(/^ISSN-/, '')) } : null,
        links: [d.e_fulltextauth === 1 ? link(`https://files.eric.ed.gov/fulltext/${d.id}.pdf`, 'pdf', true, 'ERIC (full text in ERIC)') : null,
          link(`https://eric.ed.gov/?id=${d.id}`, 'landing', null, 'ERIC record'), link(d.url, 'landing', null, 'ERIC (publisher link)')].filter(Boolean),
      };
    });
  },
};

// ---------- PubMed Central (NCBI E-utilities, db=pmc). Every PMC record is free full text by definition. ----------
export const pmc = {
  async search(q, n = 15) {
    const s = await get(`${EU}/esearch.fcgi?db=pmc&retmode=json&retmax=${n}&sort=relevance&term=${encodeURIComponent(q.slice(0, 500))}${ncbiKey}`);
    const ids = s.esearchresult?.idlist || [];
    if (!ids.length) return [];
    const r = await get(`${EU}/esummary.fcgi?db=pmc&retmode=json&id=${ids.join(',')}${ncbiKey}`);
    return ids.map(id => r.result[id]).filter(Boolean).map(x => {
      const aid = t => x.articleids?.find(a => a.idtype === t)?.value;
      const pmcid = aid('pmcid');
      return {
        title: clean(x.title), abstract: '', doi: cleanDoi(aid('doi')), year: +x.pubdate?.slice(0, 4) || null, authors: (x.authors || []).map(a => a.name),
        venue: x.fulljournalname || x.source || '', type: 'article', citedBy: 0, refs: [], ids: { pmid: aid('pmid'), pmcid }, topics: [], source: 'pmc',
        links: [link(pmcid && `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`, 'html', true, 'PubMed Central')].filter(Boolean),
      };
    });
  },
};

// ---------- Unpaywall (only when the operator configures an email; Unpaywall requires one) ----------
export const unpaywall = {
  enabled: !!env.UNPAYWALL_EMAIL,
  async lookup(doi) {
    const r = await get(`https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(env.UNPAYWALL_EMAIL)}`);
    const via = l => `Unpaywall (${l.host_type || 'host'}${l.license ? `, ${l.license}` : ''})`;
    return { oaStatus: r.oa_status || null, links: (r.oa_locations || []).flatMap(l => [link(l.url_for_pdf, 'pdf', true, via(l)), link(l.url_for_landing_page, 'html', true, via(l))]).filter(Boolean) };
  },
};

// ---------- DOAJ (articles in open-access journals; keyless) ----------
// The query is an Elasticsearch query string, so syntax characters are stripped.
export const doaj = {
  async search(q, n = 20) {
    const qs = q.replace(/[\\/:"(){}[\]^~*?!+&|<>=-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!qs) return [];
    const r = await get(`https://doaj.org/api/search/articles/${encodeURIComponent(qs)}?pageSize=${n}`);
    return r.results.map(({ bibjson: b }) => ({
      title: clean(b.title), abstract: clean(b.abstract), doi: cleanDoi(b.identifier?.find(i => /doi/i.test(i.type))?.id),
      year: +b.year || null, authors: (b.author || []).map(a => a.name), venue: b.journal?.title || '', publisher: b.journal?.publisher || '',
      type: 'article', citedBy: 0, refs: [], ids: {}, topics: b.keywords || [], source: 'doaj',
      links: (b.link || []).filter(l => l.type === 'fulltext').map(l => link(l.url, /pdf/i.test(l.content_type) ? 'pdf' : 'html', true, 'DOAJ (open-access journal)')).filter(Boolean),
    }));
  },
};

// ---------- OpenAIRE Graph (European repositories and aggregators; keyless) ----------
// Its access right is per record, not per URL, so its links stay unverified claims (oa: null).
export const openaire = {
  async search(q, n = 20) {
    const p = new URLSearchParams({ search: q.slice(0, 300), type: 'publication', pageSize: n });
    const r = await get(`https://api.openaire.eu/graph/v2/researchProducts?${p}`);
    return r.results.map(x => ({
      title: clean(x.mainTitle), abstract: clean(x.descriptions?.[0]), doi: cleanDoi(x.pids?.find(i => i.scheme === 'doi')?.value),
      year: +x.publicationDate?.slice(0, 4) || null, authors: (x.authors || []).map(a => a.fullName).filter(Boolean),
      venue: x.container?.name || '', publisher: x.publisher || '', type: 'article', citedBy: 0, refs: [],
      ids: { pmid: x.pids?.find(i => i.scheme === 'pmid')?.value, pmcid: x.pids?.find(i => i.scheme === 'pmc')?.value }, topics: [], source: 'openaire',
      links: [...new Set((x.instances || []).flatMap(i => i.urls || []))].slice(0, 4).map(u => link(u, 'landing', null, `OpenAIRE (record access: ${x.bestAccessRight?.label || 'unknown'})`)).filter(Boolean),
    }));
  },
};

// ---------- CORE (repository full texts; needs a free API key: CORE_API_KEY) ----------
export const core = {
  enabled: !!env.CORE_API_KEY,
  async search(q, n = 20) {
    const r = await get(`https://api.core.ac.uk/v3/search/works/?${new URLSearchParams({ q: q.slice(0, 500), limit: n })}`, env.CORE_API_KEY ? { headers: { Authorization: `Bearer ${env.CORE_API_KEY}` } } : {});
    return r.results.map(x => ({
      title: clean(x.title), abstract: clean(x.abstract), doi: cleanDoi(x.doi), year: x.yearPublished || null,
      authors: (x.authors || []).map(a => a.name), venue: x.journals?.[0]?.title || '', publisher: x.publisher || '',
      type: 'article', citedBy: x.citationCount || 0, refs: [], ids: { core: x.id }, topics: [], source: 'core',
      links: [link(x.downloadUrl, 'pdf', true, 'CORE (repository copy)')].filter(Boolean),
    }));
  },
};

// ---------- NCBI Bookshelf (books and reports; searched through PubMed, which indexes them) ----------
export const ncbiBooks = {
  async search(q, n = 15) {
    const s = await get(`${EU}/esearch.fcgi?db=pubmed&retmode=json&retmax=${n}&sort=relevance&term=${encodeURIComponent(`(${q.slice(0, 500)}) AND booksdocs[Filter]`)}${ncbiKey}`);
    const ids = s.esearchresult?.idlist || [];
    if (!ids.length) return [];
    const r = await get(`${EU}/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(',')}${ncbiKey}`);
    return ids.map(id => r.result[id]).filter(Boolean).map(x => {
      const aid = t => x.articleids?.find(a => a.idtype === t)?.value;
      return { title: clean(x.title).replace(/\.$/, ''), abstract: '', doi: cleanDoi(aid('doi')), year: +x.pubdate?.slice(0, 4) || null, authors: (x.authors || []).map(a => a.name),
        venue: clean(x.booktitle) || 'NCBI Bookshelf', type: 'book', citedBy: 0, refs: [], ids: { pmid: x.uid }, topics: [], source: 'ncbibooks',
        links: [link(aid('bookaccession') && `https://www.ncbi.nlm.nih.gov/books/${aid('bookaccession')}/`, 'html', true, 'NCBI Bookshelf')].filter(Boolean) };
    });
  },
};

// ---------- EconBiz (economics literature, ZBW Leibniz; keyless, no CORS header) ----------
export const econbiz = {
  async search(q, n = 20) {
    const r = await get(`https://api.econbiz.de/v1/search?${new URLSearchParams({ q: q.slice(0, 500), size: n })}`);
    return r.hits.hits.map(h => h._source || h).map(d => ({
      title: clean(d.title).replace(/ : /g, ': '), abstract: clean([d.abstract].flat().filter(Boolean).join(' ')), doi: cleanDoi((d.identifier_doi || [])[0]),
      year: +(String(d.date).match(/(?:19|20)\d\d/)?.[0]) || null, authors: (d.person || d.creator || []).map(a => a.split(', ').reverse().join(' ')),
      venue: clean((d.isPartOf || d.series || [])[0]).split(' ; ')[0], type: 'article', citedBy: 0, refs: [], ids: { econbiz: d.id }, topics: (d.subject || []).slice(0, 12), source: 'econbiz',
      links: [link(`https://www.econbiz.de/Record/${d.id}`, 'landing', null, 'EconBiz'), link((d.identifier_url || [])[0], 'landing', null, 'EconBiz (link)')].filter(Boolean),
    }));
  },
};

// ---------- Wikipedia (articles, not papers) ----------
export const wikipedia = {
  async search(q, n = 10) {
    const p = new URLSearchParams({ action: 'query', generator: 'search', gsrsearch: q.slice(0, 280), gsrlimit: n, prop: 'extracts|info', exintro: 1, explaintext: 1, exlimit: n, inprop: 'url', format: 'json', origin: '*' });
    const r = await get(`https://en.wikipedia.org/w/api.php?${p}`);
    return Object.values(r.query?.pages || {}).sort((a, b) => a.index - b.index).map(x => ({
      title: x.title, abstract: x.extract || '', doi: null, year: null, authors: [], venue: 'Wikipedia', type: 'other', citedBy: 0, refs: [], ids: { wikipedia: x.pageid }, topics: [], source: 'wikipedia',
      links: [link(x.fullurl, 'html', true, 'Wikipedia')].filter(Boolean),
    }));
  },
};
