// The publishers, journals and sites that can be ticked in the Journal list. Each one is searched for real, by the route given here.
// Most go through Crossref, limited to that publisher's own DOIs: it has every article, needs no key and has no daily limit.
// Crossref matches words loosely and often lacks abstracts, so it finds few papers about a country; then the same publisher is searched in OpenAlex.
// A site with `web` instead of a route allows no automatic search (no API, a login, a robot check, or terms that forbid it), so it opens in the browser.
import { crossref, openalex, pubmed, europePmc, pmc, doaj, core, ncbiBooks, econbiz, wikipedia, biorxiv, medrxiv } from '../../lib/sources.js';

const ROWS = 30;
const ARTICLES = 'type:journal-article,type:proceedings-article,type:book-chapter,type:posted-content'; // no peer-review reports, figures or covers

// The question in the two forms the services take: loose words, or a boolean expression.
const words = ({ title, phrases }) => `${title} ${phrases.slice(0, 3).join(' ')}`;
const anyOf = terms => `(${terms.map(t => `(${t})`).join(' OR ')})`;
const boolean = q => anyOf(q.phrases.slice(0, 3)) + (q.country ? ` AND (${q.country.words.slice(0, 5).map(w => `"${w}"`).join(' OR ')})` : '');

const viaCrossref = (filter, inOpenAlex, holds) => ({ via: 'Crossref', holds, find: async q => {
  if (!q.country) return crossref.search(words(q), ROWS, `${filter},${ARTICLES}`);
  return openalex.within(inOpenAlex, boolean(q), ROWS).catch(() => crossref.search(`${q.phrases.slice(0, 2).join(' ')} ${q.country.name}`, 2 * ROWS, `${filter},${ARTICLES}`));
} });
const member = (id, openalexId, publisher) => viaCrossref(`member:${id}`, `primary_location.source.publisher_lineage:${openalexId}`, p => publisher.test(p.publisher || ''));
const prefix = doi => viaCrossref(`prefix:${doi}`, `doi_starts_with:${doi}/`, p => !!p.doi?.startsWith(`${doi}/`));
const issn = (...ids) => viaCrossref(ids.map(i => `issn:${i}`).join(','), `primary_location.source.issn:${ids.join('|')}`, p => ids.some(i => p.journal?.issns?.includes(i)));
const viaOpenAlex = (filter, holds = () => false) => ({ via: 'OpenAlex', holds, find: q => openalex.within(filter, boolean(q), ROWS) });
const authorsAt = id => viaOpenAlex(`authorships.institutions.lineage:${id}`);
const viaPubmed = filter => ({ via: 'PubMed', holds: () => false, find: q => pubmed.search(`${boolean(q)} AND ${filter}`, ROWS) });
const viaEuropePmc = filter => ({ via: 'Europe PMC', holds: () => false, find: q => europePmc.search(`${boolean(q)} AND ${filter}`, ROWS) });
const database = (via, source, form = boolean) => ({ via, holds: p => p.provenance.includes(via), find: q => source.search(form(q), ROWS) });
// these need every word to match, so the first phrase that finds something is used
const firstPhrase = (via, source) => ({ via, holds: p => p.provenance.includes(via), find: async q => {
  for (const phrase of q.phrases.slice(0, 3)) {
    const found = await source.search(q.country ? `${phrase} ${q.country.name}` : phrase, ROWS);
    if (found.length) return found;
  }
  return [];
} });
const web = url => ({ web: title => url.replace('{q}', encodeURIComponent(title)) });

const GROUPS = {
  'General science publishers': {
    Frontiers: member(1965, 'P4310320527', /^frontiers/i), Science: prefix('10.1126'), ACS: member(316, 'P4310320006', /^american chemical society/i), MDPI: member(1968, 'P4310310987', /mdpi|multidisciplinary digital/i),
    ScienceDirect: member(78, 'P4310320990', /^elsevier/i), LWW: member(276, 'P4310315671', /lippincott|ovid|wolters/i), BMJ: member(239, 'P4310319945', /^bmj/i), Wiley: member(311, 'P4310320595', /wiley/i), Springer: member(297, 'P4310319965', /^springer/i),
    Taylor: member(301, 'P4310320547', /taylor|informa|routledge/i), Sage: member(179, 'P4310320017', /^sage/i), DOAJ: firstPhrase('DOAJ', doaj), CORE: database('CORE', core),
    BASE: web('https://www.base-search.net/Search/Results?lookfor={q}'),
  },
  'Medicine, biology, chemistry, agriculture': {
    PubMed: { ...viaPubmed('all[sb]'), holds: p => !!p.ids.pmid }, MedGen: viaPubmed('pubmed_medgen[Filter]'), ClinVar: viaPubmed('pubmed_clinvar[Filter]'), Cochrane: issn('1465-1858', '1469-493X'),
    bioRxiv: firstPhrase('bioRxiv', biorxiv), medRxiv: firstPhrase('medRxiv', medrxiv), ChemRxiv: prefix('10.26434'), 'NIH books': database('NCBI Bookshelf', ncbiBooks), 'PubMed Central': { ...firstPhrase('PubMed Central', pmc), holds: p => !!p.ids.pmcid },
    ASM: prefix('10.1128'), RSC: prefix('10.1039'), 'Heart (AHA)': prefix('10.1161'), 'FDA (its authors)': viaPubmed('"Food and Drug Administration"[Affiliation]'),
    'BioMed Central': prefix('10.1186'), Nature: prefix('10.1038'), 'Europe PMC': database('Europe PMC', europePmc), 'AGRICOLA (agriculture)': viaEuropePmc('SRC:AGR'),
    UniProt: viaEuropePmc('ACCESSION_TYPE:uniprot'), 'Protein Atlas': viaEuropePmc('ACCESSION_TYPE:hpa'),
    AGRIS: web('https://agris.fao.org/search/en?query={q}'), ASDL: web('https://www.google.com/search?q=site%3Aasdlib.org+{q}'), GeneCards: web('https://www.genecards.org/Search/Keyword?queryString={q}'),
  },
  'Physics, mathematics, technology, computer science': {
    arXiv: viaOpenAlex('indexed_in:arxiv', p => !!(p.indexedIn?.includes('arxiv') || p.ids.arxiv)), IEEE: member(263, 'P4310319808', /ieee|electrical and electronics/i), 'MS Research (its authors)': authorsAt('I1290206253'),
    ADS: web('https://ui.adsabs.harvard.edu/search/q={q}'), CiteSeerX: web('https://citeseerx.ist.psu.edu/search_result?query={q}'), DBLP: web('https://dblp.org/search?q={q}'),
  },
  'Social sciences': {
    JSTOR: prefix('10.2307'), 'Project MUSE': prefix('10.1353'), EconBiz: database('EconBiz', econbiz), RePEc: viaOpenAlex('locations.source.id:S4306401271'), AEA: prefix('10.1257'), 'AFA (Journal of Finance)': issn('0022-1082', '1540-6261'),
  },
  'PLOS journals': {
    'PLOS Biology': issn('1545-7885', '1544-9173'), 'PLOS Medicine': issn('1549-1676', '1549-1277'), 'PLOS ONE': issn('1932-6203'), 'PLOS Climate': issn('2767-3200'), 'PLOS Digital Health': issn('2767-3170'),
    'PLOS Water': issn('2767-3219'), 'PLOS Genetics': issn('1553-7404', '1553-7390'),
  },
  'University papers and journals': {
    'Harvard (its authors)': authorsAt('I136199984'), 'MIT (its authors)': authorsAt('I63966007'), 'Stanford (its authors)': authorsAt('I97018004'), 'Yale (its authors)': authorsAt('I32971472'),
    'California (its authors)': authorsAt('I2803209242'), NEJM: prefix('10.1056'), 'Oxford (its journals)': member(286, 'P4310311648', /^oxford university press/i), 'Cambridge (its journals)': member(56, 'P4310311721', /^cambridge university press/i), 'BYU (its authors)': authorsAt('I100005738'),
  },
  'Dissertations and theses': {
    'Theses from all universities': viaOpenAlex('type:dissertation', p => p.type === 'dissertation' || p.type === 'thesis'),
    JURN: web('https://www.jurn.link/#gsc.q={q}'), ProQuest: web('https://www.proquest.com/search?q={q}'), OATD: web('https://oatd.org/oatd/search?q={q}'), NDLTD: web('https://search.ndltd.org/search.php?q={q}'),
  },
  'Google and other searches': {
    'Google Scholar': web('https://scholar.google.com/scholar?q={q}'), 'Google Patents': web('https://patents.google.com/?q={q}'), 'Google News': web('https://news.google.com/search?q={q}'),
    'Google + research': web('https://www.google.com/search?q={q}+research'), 'Google + study': web('https://www.google.com/search?q={q}+study'), 'Google + journal': web('https://www.google.com/search?q={q}+journal'),
    'Google + clinical trials': web('https://www.google.com/search?q={q}+clinical+trials'), 'Google Trends': web('https://trends.google.com/trends/explore?q={q}'),
  },
  'Books and encyclopedia': {
    Wikipedia: { via: 'Wikipedia', holds: () => false, find: q => wikipedia.search(q.country ? `${q.phrases[0]} ${q.country.name}` : q.phrases[0]) },
    Amazon: web('https://www.amazon.com/s?i=stripbooks&k={q}'), 'Google Books': web('https://www.google.com/search?tbm=bks&q={q}'), 'Barnes & Noble': web('https://www.barnesandnoble.com/s/{q}'), Gutenberg: web('https://www.gutenberg.org/ebooks/search/?query={q}'),
    'Citation Machine': web('https://www.citationmachine.net/'),
  },
};
export const SITES = Object.entries(GROUPS).flatMap(([group, sites]) => Object.entries(sites).map(([label, site]) => ({ id: `site:${label}`, label, group, ...site })));

// Where a country is looked up when no site is ticked
export const EVERYWHERE = [
  { id: 'country:openalex', label: 'OpenAlex', ...viaOpenAlex('') }, { id: 'country:europepmc', label: 'Europe PMC', ...database('Europe PMC', europePmc) },
  { id: 'country:pubmed', label: 'PubMed', ...viaPubmed('all[sb]') }, { id: 'country:doaj', label: 'DOAJ', ...firstPhrase('DOAJ', doaj) },
];
