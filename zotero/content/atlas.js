// The graph page inside the Zotero tab. The paper arrives as JSON in the URL hash. API text only ever goes into textContent.
import { collect, extend, searchSite, placeAround, freePdf, isReview, citationsPerYear, surnameOf } from './graph.js';
import { SITES, EVERYWHERE } from './sites.js';
import { COUNTRIES, countryName } from './countries.js';

const $ = id => document.getElementById(id);
const RELATIONS = { cited: 'in its reference list', citing: 'cites this paper', similar: 'similar topic' };
const SVG = 'http://www.w3.org/2000/svg';
const DRAWN = 10;           // the graph stays readable at a glance; the list holds every paper
const DOT = 17, CENTRE = 34, LINE_CHARS = 26, TITLE_LINES = 2, LINE_HEIGHT = 15;
const ROOM_FOR_TITLES = { width: 780, height: 540 };
const SORT = {
  rank: { name: 'Most relevant (all databases)', by: () => 0 },
  cited: { name: 'Most cited', by: (a, b) => b.citedBy - a.citedBy },
  yearly: { name: 'Most cited per year', by: (a, b) => citationsPerYear(b) - citationsPerYear(a) },
  new: { name: 'Newest first', by: (a, b) => (b.year || 0) - (a.year || 0) },
  old: { name: 'Oldest first', by: (a, b) => (a.year || 9999) - (b.year || 9999) },
  review: { name: 'Reviews and meta-analyses first', by: (a, b) => isReview(b) - isReview(a) },
  journal: { name: 'Journal (A–Z)', by: (a, b) => !a.journalKey - !b.journalKey || a.journalKey.localeCompare(b.journalKey) }, // without a journal: last
  free: { name: 'Free PDF only (OpenAlex)', by: () => 0 }, // matching() keeps only the free ones
};
const sorted = papers => [...papers].sort((a, b) => SORT[sortBy].by(a, b) || a.rank - b.rank); // equal ones: the most relevant first

const cache = new Map(), trail = [];
let sortBy = 'rank';
let base = null;            // the papers found when the page opened; data adds what the ticked sites and countries found
let searches = new Map();   // site and country -> the promise of its papers, for the paper in the centre
let data = null, selected = null, hidden = new Set(), current = null, loading = 0;

// a paper OpenAlex does not hold is opened like a Zotero item
const asItem = p => (p.ids.openalex ? { id: p.ids.openalex } : { doi: p.doi, title: p.title, abstract: p.abstract, authors: p.authors, year: p.year });
const surname = p => surnameOf(p.authors?.[0]) || 'Unknown';
const shortName = p => `${surname(p)}, ${p.year || 'n.d.'}`;
const plural = (n, word) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter(c => c != null));
  return e;
};

// ---------- loading ----------
async function load(item, { remember = true } = {}) {
  const run = ++loading, key = item.id || JSON.stringify(item);
  say(cache.has(key) ? '' : 'Searching all databases for related papers. This can take about 15 seconds…');
  try {
    const result = cache.get(key) || await collect(item);
    if (run !== loading) return; // a newer request took over
    cache.set(key, result);
    if (remember && current) trail.push(current);
    current = item;
    show(result);
  } catch (e) {
    if (run !== loading) return;
    if (!remember) trail.push(item); // a failed "Back" can be tried again
    const retry = el('button', { type: 'button', textContent: 'Try again', onclick: () => load(item) });
    const cancel = data && el('button', { type: 'button', textContent: 'Cancel', onclick: () => say('') });
    say(`Could not build the graph: ${e.message}.`, retry, cancel);
  }
}

function say(text, ...buttons) {
  $('message').replaceChildren(...(text ? [el('div', { textContent: text }), ...buttons.filter(Boolean)] : []));
}

function show(result) {
  base = data = result;
  searches = new Map();
  selected = null;
  const { seed, papers, warnings, citingTotal } = data;
  const partial = citingTotal > papers.filter(p => p.relation === 'citing').length;
  $('title').textContent = seed.title;
  $('meta').textContent = [seed.authors.slice(0, 3).join(', ') + (seed.authors.length > 3 ? ' et al.' : ''), seed.year, seed.venue,
    citingTotal != null && `cited by ${plural(citingTotal, 'paper')}${partial ? ', the most cited of them are loaded' : ''}`].filter(Boolean).join(' · ');
  $('warnings').replaceChildren(...warnings.map(w => el('p', { textContent: w })));
  drawSources();
  $('back').hidden = !trail.length;
  $('controls').hidden = $('legend').hidden = false;
  resetFilters();
  say(papers.length ? '' : 'No related papers were found.');
  refresh();
  $('list').scrollTop = 0;
}

function drawSources() {
  const answered = data.sources.filter(s => !s.error), failed = data.sources.length - answered.length;
  $('sources').hidden = false;
  $('sources').querySelector('summary').textContent = `${answered.length} databases searched${failed ? `, ${failed} did not answer` : ''}`;
  $('sources').querySelector('ul').replaceChildren(...data.sources.map(s => el('li', { textContent: `${s.label}: ${s.error || plural(s.found, 'paper')}` })),
    el('li', { textContent: 'Google Scholar: allows no automatic search; use the link under each paper' }));
}

// ---------- lists to choose from: countries, journals, databases ----------
// Nothing ticked means "any" for countries and journals; the databases start with all of them ticked.
const PICKERS = {
  countries: { name: 'Country', note: 'Papers about a country: its name is in the title, abstract or keywords. Ticking one also searches for more papers about it.', of: p => p.about },
  journals: { name: 'Journal', note: 'Tick a site to search it now for papers like this one. Those marked ↗ allow no automatic search and open in your browser.', of: p => [...p.sites, ...(p.journalKey ? [p.journalKey] : [])] },
  databases: { name: 'Databases', note: 'Shows papers held by at least one ticked database. The numbers count the papers on this page.', of: p => p.databases, allTicked: true },
};
let picked = {}, known = {}, unanswered = new Set();
let looking = 0, lastPlan = '';
const REDRAW_MS = 500;

const tally = values => { const m = new Map(); for (const v of values) m.set(v, (m.get(v) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };

function optionsOf(id) {
  const counts = new Map(tally(data.papers.flatMap(PICKERS[id].of)));
  const byCount = (a, b) => b.count - a.count || a.text.localeCompare(b.text);
  const plain = value => ({ value, text: value, count: counts.get(value) || 0 });
  if (id === 'countries') return COUNTRIES.map(c => ({ ...plain(c.code), text: c.name, words: c.words.join(' ') })).sort(byCount);
  if (id === 'databases') return [...new Set([...data.sources.map(x => x.label), ...counts.keys()])].map(plain).sort(byCount);
  const sites = SITES.map(site => ({ ...plain(site.id), text: site.label, group: site.group, href: site.web?.(data.seed.title) }));
  // a journal is shown under its most common spelling
  const journals = [...counts.keys()].filter(k => !k.startsWith('site:'))
    .map(k => ({ ...plain(k), text: tally(data.papers.filter(p => p.journalKey === k).map(p => p.venue))[0][0], group: 'Journals of the papers on this page' }));
  return [...sites, ...journals.sort(byCount)];
}

function rowOf(id, o, silent) {
  const name = el('span', { textContent: o.text, dir: 'auto' });
  if (o.href) return { o, row: el('a', { href: o.href, target: '_blank', rel: 'noopener', title: 'Opens in your browser' }, name, el('span', { textContent: '↗' })) };
  const box = el('input', { type: 'checkbox', value: o.value, checked: picked[id].has(o.value) });
  return { o, box, row: el('label', {}, box, name, el('span', { textContent: silent.has(o.value) ? 'no answer' : o.count || !o.value.startsWith('site:') || picked[id].has(o.value) ? o.count : '' })) };
}

// keep: the papers changed but not the paper in the centre, so the ticks, the search word, the scroll place and the focus stay
function buildPicker(id, keep = false) {
  const { name, note, allTicked } = PICKERS[id], options = optionsOf(id), panel = $(id).querySelector('.panel');
  const silent = new Set([...data.sources.filter(x => x.error && !options.find(o => o.value === x.label)?.count).map(x => x.label), ...(id === 'journals' ? unanswered : [])]);
  const before = keep && { known: known[id], word: panel.querySelector('[type=search]')?.value || '', top: panel.querySelector('.options').scrollTop, focus: panel.contains(document.activeElement) && document.activeElement.value };
  const ticked = o => (before && before.known.has(o.value) ? picked[id].has(o.value) : !!allTicked);
  picked = { ...picked, [id]: new Set(options.filter(ticked).map(o => o.value)) };
  known = { ...known, [id]: new Set(options.map(o => o.value)) };
  const rows = options.map(o => rowOf(id, o, silent));
  const choose = values => {
    picked = { ...picked, [id]: new Set(values) };
    for (const { o, box } of rows) if (box) box.checked = picked[id].has(o.value);
    showChoice(id, options);
    refresh();
    if (id !== 'databases') searchPicked();
  };
  for (const { o, box } of rows) if (box) box.onchange = () => choose(box.checked ? [...picked[id], o.value] : [...picked[id]].filter(v => v !== o.value));
  const groups = [...new Set(rows.map(r => r.o.group))].map(group => ({ head: group && el('h2', { textContent: group }), rows: rows.filter(r => r.o.group === group) }));
  const search = options.length > 15 ? el('input', { type: 'search', placeholder: 'Find in this list', value: before?.word || '' }) : null;
  const narrow = () => {
    const q = (search?.value || '').trim().toLowerCase();
    for (const g of groups) {
      for (const { o, row } of g.rows) row.hidden = !`${o.text} ${o.words || ''}`.toLowerCase().includes(q);
      if (g.head) g.head.hidden = g.rows.every(r => r.row.hidden);
    }
  };
  if (search) { search.setAttribute('aria-label', `Find in: ${name}`); search.oninput = narrow; }
  const quick = (text, values) => el('button', { type: 'button', textContent: text, onclick: () => choose(values) });
  const list = el('div', { className: 'options' }, ...groups.flatMap(g => [...(g.head ? [g.head] : []), ...g.rows.map(r => r.row)]));
  panel.replaceChildren(el('p', { textContent: note }), ...(search ? [search] : []),
    el('div', { className: 'quick' }, ...(allTicked ? [quick('Tick all', options.map(o => o.value)), quick('Untick all', [])] : [quick('Clear', [])])), list);
  narrow();
  if (before) { list.scrollTop = before.top; if (before.focus) rows.find(r => r.box?.value === before.focus)?.box.focus({ preventScroll: true }); } else $(id).open = false;
  showChoice(id, options);
}

function showChoice(id, options) {
  const { name, allTicked } = PICKERS[id], chosen = options.filter(o => picked[id].has(o.value));
  const whole = allTicked ? chosen.length === options.length : !chosen.length;
  const state = whole ? (allTicked ? 'all' : 'any') : chosen.length === 1 ? chosen[0].text : `${chosen.length}${allTicked ? ` of ${options.length}` : ' chosen'}`;
  $(id).querySelector('summary').textContent = `${name}: ${state}`;
  $(id).classList.toggle('on', !whole);
}

// ---------- live search of the ticked sites and countries ----------
const plan = () => {
  const sites = SITES.filter(x => picked.journals.has(x.id)), countries = COUNTRIES.filter(c => picked.countries.has(c.code));
  return (countries.length ? countries : [null]).flatMap(country => (sites.length ? sites : country ? EVERYWHERE : []).map(site => ({ site, country, key: `${site.id}|${country?.code || ''}` })));
};

async function searchPicked() {
  const jobs = plan(), planned = jobs.map(j => j.key).join();
  if (planned === lastPlan) return;
  lastPlan = planned;
  const run = ++looking, mine = searches, centre = base, found = [], failed = [];
  const label = j => (j.country ? `${j.site.label} on ${j.country.name}` : j.site.label);
  let done = 0, waiting = null;
  const redraw = () => {
    clearTimeout(waiting); waiting = null;
    if (run !== looking) return;
    unanswered = new Set(failed.map(j => j.site.id));
    data = found.length ? extend(centre, found) : centre;
    for (const id of Object.keys(PICKERS)) buildPicker(id, true);
    refresh();
  };
  const report = () => {
    const busy = done < jobs.length;
    $('searching').hidden = !jobs.length || (!busy && !failed.length);
    $('searching').classList.toggle('busy', busy);
    $('searching').textContent = busy ? `Searching ${jobs.length === 1 ? label(jobs[0]) : `${jobs.length} places, ${done} done`}…` : !failed.length ? '' : `No answer from: ${failed.map(j => `${label(j)} (${j.error})`).join(', ')}. Untick and tick again to retry.`;
  };
  report();
  await Promise.all(jobs.map(async job => {
    if (!mine.has(job.key)) mine.set(job.key, searchSite(centre, job.site, job.country));
    try { found.push(...await mine.get(job.key)); }
    catch (e) { mine.delete(job.key); failed.push({ ...job, error: e.message }); }
    if (run !== looking) return;
    done++;
    report();
    waiting ??= setTimeout(redraw, REDRAW_MS); // show what has arrived, without redrawing for each of many sites
  }));
  redraw();
}

const passes = (id, p) => {
  const { of, allTicked } = PICKERS[id];
  return (!allTicked && !picked[id].size) || of(p).some(v => picked[id].has(v));
};

for (const id of [...Object.keys(PICKERS), 'sort']) {
  $(id).ontoggle = () => { // keep the panel inside the window
    const panel = $(id).querySelector('.panel');
    if ($(id).open) panel.style.left = `${Math.min(0, innerWidth - 8 - panel.offsetWidth - $(id).getBoundingClientRect().left)}px`;
  };
}
const openPicker = () => document.querySelector('.pick[open]');
document.addEventListener('pointerdown', ev => { const p = openPicker(); if (p && !p.contains(ev.target)) p.open = false; });
document.addEventListener('keydown', ev => { const p = openPicker(); if (ev.key === 'Escape' && p) { p.open = false; p.querySelector('summary').focus(); } });

// ---------- filters ----------
function resetFilters() {
  hidden = new Set();
  data = base;
  looking++; // results still on their way belong to choices that are gone
  lastPlan = '';
  unanswered = new Set();
  $('searching').hidden = true;
  for (const id of ['from', 'to', 'text']) $(id).value = '';
  const years = data.papers.map(p => p.year).filter(Boolean).sort((a, b) => a - b);
  $('from').placeholder = years[0] ?? '';
  $('to').placeholder = years.at(-1) ?? '';
  for (const id of Object.keys(PICKERS)) buildPicker(id);
}

function matching() {
  const from = +$('from').value || -Infinity, to = +$('to').value || Infinity;
  const limited = from > -Infinity || to < Infinity;
  const freeOnly = sortBy === 'free';
  const words = $('text').value.toLowerCase().split(/\s+/).filter(Boolean);
  return data.papers.filter(p => {
    if (freeOnly && !freePdf(p)) return false;
    if (!Object.keys(PICKERS).every(id => passes(id, p))) return false;
    if (hidden.has(p.relation) || (limited && !(p.year >= from && p.year <= to))) return false;
    const text = `${p.title} ${p.authors.join(' ')} ${p.venue} ${p.topics.join(' ')}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
}

function refresh() {
  if (!data) return;
  const found = matching();
  if (!found.includes(selected)) selected = null;
  $('legend').textContent = `The ${sortBy === 'free' ? '10 most related papers with a free PDF' : '10 most related papers, by citations and content'}. The nearer to the centre, the more related. Click one to read about it.`;
  drawChips();
  drawList(found);
  drawGraph(found.slice(0, DRAWN));
}

function drawChips() {
  const focused = document.activeElement?.dataset?.relation;
  $('relations').replaceChildren(...Object.entries(RELATIONS).map(([key, label]) => {
    const toggle = () => { hidden = hidden.has(key) ? new Set([...hidden].filter(k => k !== key)) : new Set([...hidden, key]); refresh(); };
    const chip = el('button', { type: 'button', className: 'chip', onclick: toggle },
      el('span', { className: `dot ${key}` }), `${label} (${data.papers.filter(p => p.relation === key).length})`);
    chip.dataset.relation = key;
    chip.setAttribute('aria-pressed', !hidden.has(key));
    return chip;
  }));
  if (focused) document.querySelector(`[data-relation="${focused}"]`)?.focus();
}

// ---------- list ----------
function linksOf(p) {
  const pdf = freePdf(p) || p.links.find(l => l.kind === 'pdf' && l.oa)?.url;
  const out = [
    p.doi && ['DOI', `https://doi.org/${encodeURI(p.doi)}`],
    pdf && ['Free PDF', pdf],
    !p.doi && !pdf && p.links[0] && ['Page', p.links[0].url],
    p.ids.openalex && ['OpenAlex', `https://openalex.org/${p.ids.openalex}`],
    ['Google Scholar', `https://scholar.google.com/scholar?q=${encodeURIComponent(p.title)}`],
  ];
  return out.filter(l => l && /^https?:\/\//i.test(l[1])).map(([textContent, href]) => el('a', { textContent, href, target: '_blank', rel: 'noopener' }));
}

function drawList(papers) {
  const all = plural(data.papers.length, 'related paper');
  $('total').textContent = papers.length === data.papers.length ? all : `${papers.length} of ${all}`;
  $('list').replaceChildren(...sorted(papers).map(listRow));
  if (!papers.length && data.papers.length) $('list').append(el('li', { textContent: 'No paper matches these choices. Tick more, or press Reset.' }));
}

function listRow(p) {
  const on = p === selected;
  const name = el('button', { type: 'button', className: 'name', title: `${RELATIONS[p.relation]}. Show in the graph`, onclick: () => select(on ? null : p) },
    el('span', { className: `dot ${p.relation}` }), el('span', { textContent: `${p.rank}. ${p.title}` }));
  name.setAttribute('aria-expanded', on);
  const facts = [p.authors.length > 1 ? `${surname(p)} et al.` : surname(p), p.year, p.venue, plural(p.citedBy, 'citation'), isReview(p) && 'review',
    p.shared && plural(p.shared, 'shared reference'), p.coCited && `cited together ${plural(p.coCited, 'time')}`].filter(Boolean).join(' · ');
  return el('li', { className: on ? 'sel' : '' }, name,
    el('div', { className: 'sub', textContent: facts }),
    el('div', { className: 'sub', textContent: [p.about.length && `About ${p.about.slice(0, 4).map(countryName).join(', ')}${p.about.length > 4 ? ' and more' : ''}`, p.countries?.length && `Authors in ${p.countries.slice(0, 4).map(countryName).join(', ')}${p.countries.length > 4 ? ' and more' : ''}`, `In ${p.databases.join(', ')}`].filter(Boolean).join(' · ') }),
    p.oaRetracted ? el('div', { className: 'sub bad', textContent: 'Flagged as retracted in OpenAlex' }) : null,
    el('div', { className: 'links' }, ...linksOf(p), el('button', { type: 'button', textContent: 'Centre the graph here', onclick: () => load(asItem(p)) })),
    on ? el('p', { className: 'abstract', textContent: p.abstract || 'No abstract in these databases.', dir: 'auto' }) : null);
}

function select(p) {
  selected = p;
  refresh();
  $('list').querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}

// ---------- graph: this paper in the middle, one line to each of the most related papers ----------
const draw = (tag, attrs = {}, ...children) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
};

function drawGraph(papers) {
  const svg = $('svg'), W = svg.clientWidth || 800, H = svg.clientHeight || 600;
  const titles = W >= ROOM_FOR_TITLES.width && H >= ROOM_FOR_TITLES.height;
  // one true circle, so distance means the same in every direction; leave room for the text outside it
  const reach = Math.max(CENTRE * 2, Math.min(H / 2 - (titles ? 76 : 44), W / 2 - (titles ? 190 : 125)));
  const nodes = placeAround(papers.length).map((s, i) => ({ p: papers[i], x: W / 2 + s.x * reach, y: H / 2 + s.y * reach, dx: s.x, dy: s.y }));
  const on = p => (p === selected ? ' sel' : '');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  $('tip').hidden = true;
  svg.replaceChildren(
    ...nodes.map(n => draw('line', { class: `edge${on(n.p)}`, x1: W / 2, y1: H / 2, x2: n.x, y2: n.y })),
    centreAt(W / 2, H / 2),
    ...nodes.map(n => nodeAt(n, n.p.relation + on(n.p), titles)));
}

function centreAt(x, y) {
  const g = draw('g', { class: 'node seed', transform: `translate(${x},${y})` }, draw('circle', { class: 'mark', r: CENTRE }),
    draw('text', { class: 'number', y: -3 }, 'This'), draw('text', { class: 'number', y: 14 }, 'paper'));
  return withTip(g, data.seed);
}

// The text goes on the outer side of the circle, where no line passes: beside it, or above/below when nearly vertical.
function nodeAt({ p, x, y, dx, dy }, kind, titles) {
  const beside = Math.abs(dx) > 0.25, gap = DOT + 8;
  const lines = titles ? [shortName(p), ...shortTitle(p.title)] : beside ? [shortName(p)] : [surname(p), String(p.year || 'n.d.')]; // small window: keep it narrow
  const height = (lines.length - 1) * LINE_HEIGHT;
  const at = beside ? { x: Math.sign(dx) * gap, y: 4 - height / 2, 'text-anchor': dx > 0 ? 'start' : 'end' }
    : { x: 0, y: dy > 0 ? gap + 10 : -gap - height, 'text-anchor': 'middle' };
  const g = draw('g', { class: `node ${kind}`, transform: `translate(${x},${y})` }, draw('circle', { class: 'mark', r: DOT }),
    draw('text', { class: 'number', y: 5 }, String(p.rank)),
    draw('text', { class: 'label', 'text-anchor': at['text-anchor'] }, ...lines.map((line, i) => draw('tspan', { x: at.x, y: at.y + i * LINE_HEIGHT, class: i ? 'part' : 'who' }, line))));
  g.onclick = () => select(p === selected ? null : p);
  return withTip(g, p);
}

function withTip(g, p) {
  g.onmousemove = ev => showTip(ev, { p, seed: p === data.seed });
  g.onmouseleave = () => { $('tip').hidden = true; };
  return g;
}

function shortTitle(title) {
  const lines = [''];
  for (const word of title.split(/\s+/)) {
    const joined = `${lines.at(-1)} ${word}`.trim();
    if (joined.length <= LINE_CHARS || !lines.at(-1)) lines[lines.length - 1] = joined;
    else if (lines.length < TITLE_LINES) lines.push(word);
    else { lines[lines.length - 1] += '…'; break; }
  }
  return lines.map(l => (l.length > LINE_CHARS + 2 ? `${l.slice(0, LINE_CHARS)}…` : l));
}

function showTip(ev, { p, seed }) {
  const box = $('stage').getBoundingClientRect(), t = $('tip');
  t.replaceChildren(el('strong', { textContent: p.title }), el('span', { textContent: `${shortName(p)} · ${plural(p.citedBy, 'citation')}` }),
    el('span', { textContent: seed ? 'the paper you opened' : RELATIONS[p.relation] }));
  t.hidden = false;
  t.style.left = `${Math.max(4, Math.min(ev.clientX - box.left + 14, box.width - t.offsetWidth - 6))}px`;
  t.style.top = `${Math.max(4, Math.min(ev.clientY - box.top + 14, box.height - t.offsetHeight - 6))}px`;
}

// ---------- wiring ----------
$('controls').onsubmit = ev => ev.preventDefault();
for (const id of ['from', 'to']) $(id).onchange = refresh;
// our own list instead of <select>: the drop-down of a <select> does not open in a Zotero tab
function setSort(key) {
  sortBy = key;
  $('sort').querySelector('summary').textContent = `Sort: ${SORT[key].name}`;
  $('sort').querySelector(`[value=${key}]`).checked = true;
  refresh();
}
$('sort').querySelector('.panel').replaceChildren(...Object.entries(SORT).map(([value, { name }]) => {
  const choice = el('input', { type: 'radio', name: 'sort', value, onchange: () => { setSort(value); $('list').scrollTop = 0; } });
  return el('label', { onpointerup: () => setTimeout(() => { $('sort').open = false; }, 150) }, choice, el('span', { textContent: name })); // a mouse choice closes the list, arrow keys do not
}));
setSort('rank');
let typing, resizing;
$('text').oninput = () => { clearTimeout(typing); typing = setTimeout(refresh, 250); };
$('reset').onclick = () => { selected = null; resetFilters(); setSort('rank'); };
$('back').onclick = () => { const item = trail.pop(); if (item) load(item, { remember: false }); };
new ResizeObserver(() => { clearTimeout(resizing); resizing = setTimeout(refresh, 150); }).observe($('stage'));

let item = null;
try { item = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch { /* handled on the next line */ }
if (item) load(item); else say('No paper was passed to this page. Open it from an item in Zotero.');
