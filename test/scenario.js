// The final test scenario: uses every control of the graph page as a person would and checks what is on the screen.
// It needs only the page's document, so the same steps run in a browser and inside a real Zotero tab. How to run it: test/scenario-server.js.
// Returns [{ step, ok, seen }].
async function scenario(doc) {
  const win = doc.defaultView, steps = [];
  const $ = s => doc.querySelector(s), all = (s, at = doc) => [...at.querySelectorAll(s)];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (test, ms = 45000) => { for (let t = 0; t < ms; t += 200) { if (test()) return true; await wait(200); } return false; };
  const check = (step, ok, seen = '') => steps.push({ step, ok: !!ok, seen: String(seen).slice(0, 220) });
  const fire = (el, type) => el.dispatchEvent(new win.Event(type, { bubbles: true }));
  const set = (s, value, type = 'change') => { $(s).value = value; fire($(s), type); };
  const total = () => $('#total').textContent, shown = () => all('#list .name').length;
  const drawn = () => all('.node:not(.seed)').length;
  const rows = () => all('#list li').filter(li => li.querySelector('.name')).map(li => {
    const [facts, places] = all('.sub', li).map(e => e.textContent), name = li.querySelector('.name').textContent;
    return { rank: +name.split('.')[0], title: name.replace(/^\d+\. /, ''), facts, places: places || '', year: +(facts.match(/ · (\d{4})(?: · |$)/)?.[1] || 0), cited: +(facts.match(/([\d,]+) citations?(?: · |$)/)?.[1] || '0').replace(/,/g, ''),
      review: / · review(?: · |$)/.test(facts), free: all('a', li).some(a => a.textContent === 'Free PDF'), links: all('a', li) };
  });
  const option = (id, text) => all(`#${id} .options label`).find(l => l.querySelector('span').textContent === text);
  const tick = (id, text) => option(id, text).querySelector('input').click();
  const settled = async () => { await wait(100); await until(() => !$('#searching').classList.contains('busy')); await wait(700); };
  const summary = id => $(`#${id} summary`).textContent;
  const reset = () => $('#reset').click();
  const ordered = (list, by) => list.every((x, i) => !i || by(list[i - 1], x) <= 0);

  // 1. the graph
  await until(() => drawn() || $('#message button'));
  await wait(300);
  const start = total(), startRows = rows();
  check('graph: 10 papers, one line each, only from the main paper', drawn() === 10 && all('.edge').length === 10 && all('.seed').length === 1, `${drawn()} papers, ${all('.edge').length} lines`);
  check('list: every paper, ranked 1, 2, 3…', startRows.length > 10 && startRows.every((r, i) => r.rank === i + 1), start);
  check('databases searched are reported', /\d+ databases searched/.test(summary('sources')) && all('#sources li').length >= 13, summary('sources'));

  // 2. relation buttons
  for (let i = 0; i < 3; i++) {
    const n = +all('.chip')[i].textContent.match(/\((\d+)\)/)[1], label = all('.chip')[i].textContent;
    all('.chip')[i].click(); const off = shown(); all('.chip')[i].click();
    check(`button "${label}" hides and shows its papers`, off === startRows.length - n && shown() === startRows.length, `${startRows.length} -> ${off} -> ${shown()}`);
  }

  // 3. years and words
  set('#from', '2015'); set('#to', '2020');
  check('years 2015 to 2020', shown() > 0 && rows().every(r => r.year >= 2015 && r.year <= 2020), total());
  reset();
  set('#text', 'nicotine', 'input'); await wait(400);
  check('word filter', shown() > 0 && shown() < startRows.length, total());
  reset();
  check('Reset brings everything back', total() === start && !$('#from').value && !$('#text').value, total());

  // 4. sort: every option
  const now = new win.Date().getFullYear(), perYear = r => r.cited / Math.max(1, now - r.year + 1), reviewFirst = (a, b) => b.review - a.review;
  const journalKey = r => (r.facts.split(' · ')[2] || '').toLowerCase();
  const expected = {
    'Most relevant (all databases)': (a, b) => a.rank - b.rank, 'Most cited': (a, b) => b.cited - a.cited, 'Most cited per year': (a, b) => perYear(b) - perYear(a), 'Newest first': (a, b) => b.year - a.year,
    'Oldest first': (a, b) => (a.year || 9999) - (b.year || 9999), 'Reviews and meta-analyses first': reviewFirst, 'Journal (A–Z)': null, 'Free PDF only (OpenAlex)': (a, b) => a.rank - b.rank,
  };
  const names = all('#sort label').map(l => l.textContent);
  check('sort list opens and has at least 5 options', ($('#sort summary').click(), $('#sort').open && $('#sort .panel').offsetHeight > 100 && names.length >= 5), names.join(', '));
  $('#sort').open = false;
  for (const name of names) {
    all('#sort label').find(l => l.textContent === name).querySelector('input').click();
    await wait(50);
    const list = rows(), by = expected[name];
    const right = name === 'Journal (A–Z)' ? list[0] && new Set(list.slice(0, 6).map(r => journalKey(r)[0])).size <= 3 && list.map(r => r.rank).join() !== startRows.map(r => r.rank).join() : by && ordered(list, by);
    const complete = /Free PDF/.test(name) ? list.length > 0 && list.length < startRows.length && list.every(r => r.free) : list.length === startRows.length;
    check(`sort: ${name}`, right && complete && summary('sort') === `Sort: ${name}`, list.slice(0, 3).map(r => `${r.year}/${r.cited}${r.review ? '/review' : ''} ${r.title.slice(0, 28)}`).join(' | '));
  }
  reset();
  check('Reset returns to "Most relevant"', summary('sort') === 'Sort: Most relevant (all databases)');

  // 5. countries: all of them, found by name, searched live, and really about the country
  check('country list holds every country', all('#countries .options label').length >= 245, all('#countries .options label').length);
  set('#countries input[type=search]', 'british', 'input');
  check('a country is found by another name ("british")', !option('countries', 'United Kingdom').hidden && option('countries', 'Romania').hidden);
  set('#countries input[type=search]', '', 'input');
  for (const country of ['Romania', 'United Kingdom', 'Iran']) {
    const before = +option('countries', country).lastChild.textContent;
    tick('countries', country); await settled();
    const list = rows();
    check(`country ${country}: live search finds more, all about it`, list.length > before && list.every(r => /About /.test(r.places) && (r.places.includes(country) || / and more/.test(r.places))), `${before} on the page -> ${list.length}; ${list[0]?.title}`);
    tick('countries', country); await settled();
  }
  check('unticking brings back the first papers', total() === start, total());

  // 6. journals and sites
  $('#journals summary').click(); await wait(200);
  const width = $('#journals .panel').getBoundingClientRect();
  check('journal list opens inside the window', $('#journals').open && width.left >= 0 && width.right <= win.innerWidth + 1, `${Math.round(width.left)}..${Math.round(width.right)} of ${win.innerWidth}`);
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check('Escape closes the list', !$('#journals').open);
  for (const site of ['Frontiers', 'ScienceDirect', 'PLOS ONE', 'CORE', 'EconBiz', 'Wikipedia']) {
    tick('journals', site); await settled();
    check(`site ${site}: live search shows its papers`, shown() > 0 && !/No answer/.test($('#searching').textContent) && summary('journals') === `Journal: ${site}`, `${total()}; ${rows()[0]?.title} ${$('#searching').hidden ? '' : $('#searching').textContent}`);
    const one = shown();
    if (site === 'PLOS ONE') { check('site PLOS ONE: only that journal', rows().every(r => /plos one/i.test(r.facts)), rows()[0]?.facts); tick('journals', 'MDPI'); await settled(); check('two sites together show more than one', shown() > one, `${one} -> ${shown()}`); tick('journals', 'MDPI'); await settled(); }
    tick('journals', site); await settled();
  }
  const own = all('#journals .options label').find(l => !l.querySelector('input').value.startsWith('site:'));
  own.querySelector('input').click(); await wait(100);
  check('a journal of the papers on the page', shown() === +own.lastChild.textContent, `${own.textContent} -> ${shown()}`);
  reset();
  tick('journals', 'ScienceDirect'); tick('countries', 'China'); await settled();
  check('site and country together', shown() > 0 && rows().every(r => /China| and more/.test(r.places)), `${total()}; ${rows()[0]?.title}`);
  reset(); await wait(100);
  check('Reset clears sites and countries', total() === start && summary('journals') === 'Journal: any' && summary('countries') === 'Country: any', total());
  const web = all('#journals .options a');
  check('sites without automatic search open in the browser with this title', web.length >= 20 && web.every(a => /^https:\/\//.test(a.href)) && web.filter(a => a.href.includes(encodeURIComponent($('#title').textContent).slice(0, 20))).length >= web.length - 1, `${web.length} links`);

  // 7. databases
  check('all databases are ticked at the start', summary('databases') === 'Databases: all' && all('#databases .options input').every(b => b.checked));
  const [tickAll, untickAll] = all('#databases .quick button');
  untickAll.click(); const none = shown(); tickAll.click();
  check('Untick all and Tick all', none === 0 && total() === start, `${none} -> ${total()}`);
  untickAll.click(); tick('databases', 'PubMed');
  check('only PubMed', shown() > 0 && rows().every(r => /PubMed/.test(r.places)), total());
  reset();

  // 8. one paper
  all('#list .name')[1].click();
  check('clicking a row shows the abstract and marks the graph', all('#list .abstract').length === 1 && all('.node.sel').length === 1 && all('.edge.sel').length === 1);
  fire(all('.node:not(.seed)')[4], 'click');
  check('clicking a circle selects its row', $('#list .sel .name')?.textContent.startsWith('5.'), $('#list .sel .name')?.textContent);
  check('every row has working web links', rows().every(r => r.links.some(a => a.textContent === 'Google Scholar') && r.links.every(a => /^https?:\/\//.test(a.href))));

  // 9. another centre and back
  const title = $('#title').textContent, next = rows().find(r => r.links.some(a => a.textContent === 'OpenAlex'));
  all('.links button', all('#list li')[next.rank - 1]).pop().click();
  await until(() => $('#title').textContent !== title || $('#message button'));
  check('Centre the graph here', $('#title').textContent === next.title && drawn() === 10, $('#title').textContent);
  $('#back').click(); await wait(500);
  check('Back', $('#title').textContent === title && total() === start, total());
  return steps;
}
globalThis.scenario = scenario;
