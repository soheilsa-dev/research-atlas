// Live check that every site in the plugin's Journal list, and the country search, really finds papers. Needs the network.
// It runs the built plugin, so first: python zotero/build.py
// Run: node test/sites.js            (uses about 150 of the 1000 daily OpenAlex credits)
//      node test/sites.js Wiley CORE (only these)
import { SITES, EVERYWHERE } from '../zotero/dist/plugin/content/sites.js';
import { searchSite, extend } from '../zotero/dist/plugin/content/graph.js';
import { COUNTRIES } from '../zotero/dist/plugin/content/countries.js';
import { content } from '../lib/text.js';

const paper = (title, abstract) => ({ seed: { title, abstract, ids: { openalex: 'test' }, refs: [], related: [], links: [], authors: [], topics: [], citedBy: 0 }, basis: { papers: [], orders: [[]], citing: [] } });
const HEALTH = paper('Electronic cigarettes and vaping: a new challenge in clinical medicine and public health', 'Electronic cigarettes deliver nicotine by vaping. We review electronic cigarettes, vaping, smoking cessation and public health.');
const COMPUTING = paper('Neural machine translation with attention', 'Neural machine translation with recurrent neural networks and attention. Machine translation quality improves with attention.');
const ECONOMICS = paper('Tobacco taxation and cigarette prices', 'Tobacco taxation raises cigarette prices. We estimate the price elasticity of cigarette demand and tax revenue.');
const GENETICS = paper('BRCA1 variants in breast cancer', 'Breast cancer risk rises with BRCA1 variants. We classify BRCA1 variants in breast cancer families.');
const CHEMISTRY = paper('Perovskite solar cells with high stability', 'Perovskite solar cells degrade in moisture. We improve perovskite solar cells by surface passivation.');
const BACTERIA = paper('Antibiotic resistance in Escherichia coli', 'Antibiotic resistance genes spread in Escherichia coli. We sequence resistant Escherichia coli isolates.');
const CLIMATE = paper('Climate change and heat waves', 'Climate change makes heat waves more frequent. Heat waves raise mortality as climate change continues.');
const WATER = paper('Drinking water quality and sanitation', 'Drinking water quality depends on sanitation. We measure drinking water contamination in households.');
const FINANCE = paper('Stock returns and corporate governance', 'Corporate governance affects stock returns. Stock returns are higher for firms with strong corporate governance.');
const TOPIC = { IEEE: COMPUTING, arXiv: COMPUTING, 'MS Research (its authors)': COMPUTING, 'MIT (its authors)': COMPUTING, JSTOR: ECONOMICS, EconBiz: ECONOMICS, RePEc: ECONOMICS, AEA: ECONOMICS, 'AFA (Journal of Finance)': FINANCE,
  ClinVar: GENETICS, MedGen: GENETICS, UniProt: GENETICS, 'Protein Atlas': GENETICS, 'PLOS Genetics': GENETICS, 'PLOS Biology': GENETICS, bioRxiv: GENETICS, ChemRxiv: CHEMISTRY, RSC: CHEMISTRY, ACS: CHEMISTRY, ASM: BACTERIA, 'AGRICOLA (agriculture)': BACTERIA,
  'PLOS Climate': CLIMATE, 'PLOS Water': WATER };
const country = code => COUNTRIES.find(c => c.code === code);

const only = process.argv.slice(2), wanted = s => !only.length || only.includes(s.label);
const jobs = [...SITES.filter(s => s.find && wanted(s)).map(site => ({ name: site.label, site, start: TOPIC[site.label] || HEALTH })),
  ...['GB', 'RO', 'IR', 'KE'].flatMap(c => EVERYWHERE.filter(wanted).map(site => ({ name: `${site.label}, about ${country(c).name}`, site, start: HEALTH, about: c }))),
  ...['ScienceDirect', 'MDPI'].flatMap(l => SITES.filter(s => s.label === l && wanted(s)).map(site => ({ name: `${l}, about China`, site, start: HEALTH, about: 'CN' })))];

async function check({ name, site, start, about }) {
  try {
    const found = await searchSite(start, site, about && country(about));
    const shown = extend(start, found).papers.filter(p => (site.id.startsWith('site:') ? p.sites.includes(site.id) : true) && (!about || p.about.includes(about)));
    const topic = new Set(content(start.seed.title)), related = shown.filter(p => content(`${p.title} ${p.abstract}`).some(w => topic.has(w)));
    const foreign = site.holds && about === undefined ? found.filter(p => !site.holds(p)).length : 0; // the site's own mark (publisher, DOI, ISSN) is missing
    return { ok: related.length > 0, name, line: `${String(found.length).padStart(3)} found ${String(shown.length).padStart(3)} shown ${String(related.length).padStart(3)} on topic${foreign ? ` (${foreign} without its mark)` : ''} | ${(related[0]?.title || '-').slice(0, 90)}` };
  } catch (e) { return { ok: false, name, line: `ERROR ${e.message}` }; }
}
// a few at a time, as in the page
const results = [];
const queue = [...jobs.entries()];
await Promise.all(Array.from({ length: 6 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await check(next[1]); }));
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name.padEnd(34)} ${r.line}`);
const bad = results.filter(r => !r.ok);
console.log(`${results.length - bad.length} of ${results.length} searches found papers on the topic; ${SITES.filter(s => s.web).length} other sites open in the browser`);
process.exitCode = bad.length ? 1 : 0;
