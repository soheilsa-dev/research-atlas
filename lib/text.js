// Small text utilities: tokenising, keyphrases, title similarity, BM25, input-type detection.
const STOP = new Set(`a about above after again against all also am an and any are as at be because been before being below between both but by can could
did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just let me more most
my no nor not of off on once only or other our ours out over own same she should so some such than that the their theirs them then there these they this those
through to too under until up very was we were what when where which while who whom why will with would you your yours study studies paper research results
result show shows shown showed using use used based new among within whether however may might many much one two three via et al also therefore thus here
we our find found finding findings evidence suggest suggests suggested effect effects associated association role impact approach method methods analysis
data significant significantly increase increases increased decrease decreases decreased reduce reduces reduced higher lower compared versus vs`.split(/\s+/));

export const tokens = s => (s || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
export const content = s => tokens(s).filter(w => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
export const normTitle = s => tokens(s).join(' ');

// Keyphrases = maximal runs of non-stopwords, scored by frequency and length.
export function keyphrases(text, n = 8) {
  const words = tokens(text);
  const score = new Map();
  let run = [];
  const flush = () => {
    for (let len = Math.min(3, run.length); len >= 1; len--)
      for (let i = 0; i + len <= run.length; i++) {
        const p = run.slice(i, i + len).join(' ');
        score.set(p, (score.get(p) || 0) + len);
      }
    run = [];
  };
  for (const w of words) (w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)) ? run.push(w) : flush();
  flush();
  const ranked = [...score].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  const out = [];
  for (const p of ranked) {
    if (out.some(o => o.includes(p))) continue; // drop sub-phrases of chosen ones
    out.push(p);
    if (out.length >= n) break;
  }
  return out;
}

// Dice coefficient over character bigrams of normalised titles (0..1).
export function titleSim(a, b) {
  const bg = s => { const t = normTitle(s).replace(/ /g, ''); const m = new Map(); for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const A = bg(a), B = bg(b);
  let inter = 0, total = 0;
  for (const [g, c] of A) { inter += Math.min(c, B.get(g) || 0); total += c; }
  for (const c of B.values()) total += c;
  return total ? 2 * inter / total : 0;
}

// Okapi BM25 over the candidate set (the set is the corpus; fine for ranking within it).
export function bm25(docs, queryTerms, k1 = 1.2, b = 0.75) {
  const toks = docs.map(content);
  const avg = toks.reduce((s, t) => s + t.length, 0) / (toks.length || 1);
  const df = new Map();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) || 0) + 1);
  const q = [...new Set(queryTerms.flatMap(content))];
  return toks.map(t => {
    const tf = new Map();
    for (const w of t) tf.set(w, (tf.get(w) || 0) + 1);
    let s = 0;
    for (const w of q) {
      const f = tf.get(w); if (!f) continue;
      const idf = Math.log(1 + (docs.length - df.get(w) + 0.5) / (df.get(w) + 0.5));
      s += idf * f * (k1 + 1) / (f + k1 * (1 - b + b * t.length / avg));
    }
    return s;
  });
}

// Cosine similarity of each document to one text, on TF-IDF word weights (the set plus the text is the corpus). 0..1.
export function cosineTo(text, docs) {
  const counts = [text, ...docs].map(d => { const m = new Map(); for (const w of content(d)) m.set(w, (m.get(w) || 0) + 1); return m; });
  const df = new Map();
  for (const m of counts) for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
  const vectors = counts.map(m => new Map([...m].map(([w, c]) => [w, (1 + Math.log(c)) * Math.log(1 + counts.length / df.get(w))])));
  const norm = v => Math.hypot(...v.values()) || 1;
  const [base, ...rest] = vectors, size = norm(base);
  return rest.map(v => { let dot = 0; for (const [w, x] of v) dot += x * (base.get(w) || 0); return dot / (size * norm(v)); });
}

export const sentences = s => (s || '').split(/(?<=[.!?])\s+(?=[A-Z(])/).map(x => x.trim()).filter(x => x.length > 30);

export const DOI_RE = /\b(10\.\d{4,9}\/[^\s"<>]+[^\s"<>.,;)\]])/i;
const ARXIV_RE = /\b(?:arxiv:\s*)?(\d{4}\.\d{4,5})(v\d+)?\b/i;
const PMID_RE = /\bpmid:?\s*(\d{5,9})\b/i;
const CLAIM_VERBS = /\b(increase[sd]?|decrease[sd]?|reduce[sd]?|cause[sd]?|lead[s]? to|improve[sd]?|associated with|correlat\w+|predict[s]?|prevent[s]?|inhibit[s]?|promote[s]?|outperform[s]?|is linked|are linked|affect[s]?|enhance[sd]?|impair[s]?|depend[s]? on|results? in)\b/i;

// Classify what the pasted text most likely is. Returns the detected kind plus the reasons, so the UI can show them.
export function interpret(raw) {
  const text = (raw || '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  const doi = text.match(DOI_RE)?.[1]?.toLowerCase();
  const arxiv = !doi && text.match(ARXIV_RE)?.[1];
  const pmid = text.match(PMID_RE)?.[1];
  const sentCount = sentences(text).length || (text ? 1 : 0);
  let kind, why;
  if (doi && words.length <= 3) [kind, why] = ['doi', 'Input is a DOI'];
  else if (arxiv && words.length <= 3) [kind, why] = ['arxiv', 'Input is an arXiv identifier'];
  else if (pmid && words.length <= 3) [kind, why] = ['pmid', 'Input is a PubMed ID'];
  else if (words.length > 45 || sentCount >= 3) [kind, why] = ['abstract', `Long passage (${words.length} words, ${sentCount} sentences)`];
  else if (/\?\s*$/.test(text) || /^(how|what|why|does|do|is|are|can|which|when|whether|to what extent)\b/i.test(text)) [kind, why] = ['question', 'Phrased as a question'];
  else if (CLAIM_VERBS.test(text) && words.length >= 5) [kind, why] = ['claim', `Contains a relational/causal verb ("${text.match(CLAIM_VERBS)[0]}")`];
  else if (words.length >= 4 && words.length <= 30 && !/[.;]\s+\S/.test(text) && /^[A-Z0-9"']/.test(text)) [kind, why] = ['title', 'Short single phrase, title-like'];
  else [kind, why] = ['keywords', 'Short list of terms'];
  const mixedIds = kind !== 'doi' && doi ? { doi } : {};
  return { kind, why, text, doi: kind === 'doi' ? doi : null, arxiv: kind === 'arxiv' ? arxiv : null, pmid: kind === 'pmid' ? pmid : null,
    embeddedDoi: mixedIds.doi || null, keyphrases: ['doi', 'arxiv', 'pmid'].includes(kind) ? [] : keyphrases(text.replace(DOI_RE, ''), 8) };
}
