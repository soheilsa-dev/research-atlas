// The databases searched besides OpenAlex, all without a key, through the app's own adapters. Google Scholar is not here: it has no
// API and its terms prohibit automated queries, so each paper links to a Scholar search instead. arXiv sends no CORS header, so
// its papers arrive through OpenAlex, which indexes it. Semantic Scholar refuses most keyless searches.
import { crossref, europePmc, pubmed, pmc, doaj, openaire, hal, zenodo, eric, biorxiv, medrxiv, socialPreprints } from '../../lib/sources.js';

const ENOUGH = 3;
// Most of these need every word to match, so the query is shortened until something comes back.
const byPhrases = (source, n) => async ({ phrases }) => {
  let found = [];
  for (const q of new Set([phrases.slice(0, 2).join(' '), phrases[0]])) if (q && found.length < ENOUGH) found = await source.search(q, n);
  return found;
};
const byTitle = (source, n) => ({ title }) => source.search(title, n); // Crossref ranks by loose word match

// PubMed's similar articles are all biomedical, so for a paper from another field they would pull the ranking towards medicine.
const biomedical = ({ pmid, domain }) => !!pmid && /health|life/i.test(domain || '');

export const PREPRINTS = 'SSRN, PsyArXiv and SocArXiv';
export const DATABASES = [
  { id: 'crossref', label: 'Crossref', find: byTitle(crossref, 25) },
  { id: 'pubmed', label: 'PubMed', find: async seed => (biomedical(seed) ? pubmed.related(seed.pmid, 40) : byPhrases(pubmed, 25)(seed)), compares: biomedical },
  { id: 'europepmc', label: 'Europe PMC', find: byPhrases(europePmc, 25) },
  { id: 'pmc', label: 'PubMed Central', find: byPhrases(pmc, 15) },
  { id: 'doaj', label: 'DOAJ', find: byPhrases(doaj, 15) },
  { id: 'openaire', label: 'OpenAIRE', find: byPhrases(openaire, 15) },
  { id: 'hal', label: 'HAL', find: byPhrases(hal, 15) },
  { id: 'zenodo', label: 'Zenodo', find: byPhrases(zenodo, 10) },
  { id: 'eric', label: 'ERIC', find: byPhrases(eric, 15) },
  { id: 'biorxiv', label: 'bioRxiv', find: byPhrases(biorxiv, 10) },
  { id: 'medrxiv', label: 'medRxiv', find: byPhrases(medrxiv, 10) },
  { id: 'preprints', label: PREPRINTS, find: byTitle(socialPreprints, 20) },
];
