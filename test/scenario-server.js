// Serves the built plugin page for test/scenario.js, with a made-up OpenAlex (its free daily limit is too small for repeated tests).
// Every other database is the real one. Run: python zotero/build.py && node test/scenario-server.js, then open the address it prints;
// the page runs the scenario and shows the result in window.result. In a real Zotero: see "Final test scenario" in the README.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const PORT = +process.env.PORT || 5199, ROOT = path.resolve(import.meta.dirname, '../zotero/dist/plugin/content');
const API = `http://127.0.0.1:${PORT}/works`;
const JOURNALS = ['Tobacco Control', 'PLoS ONE', 'Addiction', 'The Lancet', 'BMJ Open', 'Nicotine & Tobacco Research'];
const PLACES = ['in Romania', 'in the UK', 'among Iranian adults', 'in China', 'in schools', 'in the United States', 'and nicotine', 'and flavours'];
const inverted = s => Object.fromEntries([...new Set(s.split(' '))].map(w => [w, s.split(' ').flatMap((x, i) => (x === w ? [i] : []))]));
const id = n => `https://openalex.org/W${n}`;
const work = n => {
  const review = n % 7 === 0, open = n % 3 === 0, name = JOURNALS[n % JOURNALS.length];
  const location = { is_oa: open, pdf_url: open ? `https://example.org/${n}.pdf` : null, landing_page_url: `https://example.org/${n}`, source: { id: `https://openalex.org/S${n % 6}`, display_name: name, issn: [`0000-000${n % 6}`], type: 'journal', host_organization_name: 'Example Press' } };
  return { id: id(n), doi: n === 1 ? 'https://doi.org/10.3389/fpubh.2013.00056' : `https://doi.org/10.5555/made.up.${n}`, title: n === 1 ? 'Electronic Cigarettes and Vaping: A New Challenge in Clinical Medicine and Public Health. A Literature Review' : `Electronic cigarettes and vaping ${PLACES[n % PLACES.length]}: ${review ? 'a systematic review' : `study ${n}`}`,
    publication_year: 2005 + (n * 5) % 21, cited_by_count: (n * 37) % 400, type: review ? 'review' : 'article', authorships: [{ author: { display_name: `Ann Author${n}` }, countries: ['GB'], institutions: [] }],
    primary_location: location, locations: [location], open_access: { is_oa: open }, abstract_inverted_index: inverted(`Vaping and electronic cigarettes ${PLACES[n % PLACES.length]} were studied for smoking cessation and public health, group ${n}`),
    referenced_works: Array.from({ length: 6 }, (_, i) => id(n === 1 ? i + 2 : (n + i * 3) % 60 + 1)), related_works: [], keywords: [{ display_name: 'Electronic cigarette' }], ids: n === 1 ? { pmid: 'https://pubmed.ncbi.nlm.nih.gov/24350225' } : {}, primary_topic: { domain: { display_name: 'Health Sciences' } }, indexed_in: ['crossref'] };
};
const many = (from, n) => Array.from({ length: n }, (_, i) => work(from + i));

function openalex(url) {
  const one = decodeURIComponent(url.pathname).match(/^\/works\/(?:W(\d+)|doi:)/);
  if (one) return work(+one[1] || 1);
  const filter = url.searchParams.get('filter') || '';
  if (filter.startsWith('openalex_id:')) return { results: filter.slice(12).split('|').map(w => work(+w.slice(1))) };
  if (filter.startsWith('cites:')) return { meta: { count: 25 }, results: many(20, 25) };
  if (filter.startsWith('doi:')) return { results: [] };
  if (url.searchParams.has('search.semantic')) return { results: many(45, 15) };
  const place = PLACES.findIndex(p => p.split(' ').some(w => /^[A-Z]/.test(w) && filter.includes(`"${w}"`)));
  if (filter.includes('title_and_abstract.search') && place >= 0) return { results: Array.from({ length: 20 }, (_, i) => work(100 * 8 + i * 8 + place)) };
  return { results: many(70, 20) };
}

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, API);
  if (url.pathname.startsWith('/works')) { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify(openalex(url))); }
  try {
    const file = path.join(url.pathname === '/scenario.js' ? import.meta.dirname : ROOT, path.normalize(url.pathname));
    if (!file.startsWith(ROOT) && url.pathname !== '/scenario.js') throw new Error('outside');
    let text = await readFile(file, 'utf8');
    text = text.replaceAll('https://api.openalex.org/works', API).replaceAll("const OA = 'https://api.openalex.org'", `const OA = 'http://127.0.0.1:${PORT}'`).replace('connect-src ', `connect-src http://127.0.0.1:${PORT} `);
    // a browser has no Zotero to read CORE and EconBiz for the page, so this server does
    if (file.endsWith('atlas.html')) text = text.replace('</head>', '<script src="/scenario.js"></script><script src="/start.js"></script></head>');
    res.writeHead(200, { 'content-type': `${TYPES[path.extname(file)] || 'text/plain'}; charset=utf-8` }); res.end(text);
  } catch {
    if (url.pathname === '/start.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end("window.atlasFetch = u => fetch('/read?u=' + encodeURIComponent(u)).then(r => r.text()); addEventListener('load', () => scenario(document).then(r => { window.result = r; }, e => { window.result = String(e.stack || e); }));"); }
    const target = url.pathname === '/read' && new URL(url.searchParams.get('u'));
    if (target && ['api.core.ac.uk', 'api.econbiz.de'].includes(target.hostname)) { try { const r = await fetch(target); res.writeHead(r.status); return res.end(await r.text()); } catch { /* 404 below */ } }
    res.writeHead(404); res.end();
  }
}).listen(PORT, '127.0.0.1', () => {
  const item = { doi: '10.3389/fpubh.2013.00056', title: 'Electronic Cigarettes and Vaping' };
  console.log(`http://127.0.0.1:${PORT}/atlas.html#${encodeURIComponent(JSON.stringify(item))}`);
});
