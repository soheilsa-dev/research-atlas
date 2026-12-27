/* Zotero side of the plugin: the item pane option, and the tab that holds the graph page.
   The page itself is unprivileged (resource:// in a content frame); it gets the paper through its URL hash. */
/* global Zotero, Services, Ci, Cu */
/* exported install, uninstall, startup, shutdown, onMainWindowLoad, onMainWindowUnload */
const HOST = 'research-atlas';
const FTL = 'research-atlas.ftl';
const TAB_TYPE = 'researchatlas'; // Zotero splits tab types on "-"
const HTML_NS = 'http://www.w3.org/1999/xhtml';
let paneID = null;
const HELPED_HOSTS = new Set(['api.core.ac.uk', 'api.econbiz.de']); // the only addresses the page may ask Zotero to read
const HELP_TIMEOUT_MS = 24000;
const clickHandlers = new Map(); // window -> its side icon listener

const resourceHandler = () => Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsISubstitutingProtocolHandler);

function describe(item) {
  const field = name => { try { return item.getField(name, false, true) || ''; } catch (e) { return ''; } }; // not every item type has every field
  return {
    doi: field('DOI'), extra: field('extra'), url: field('url'), title: field('title'), abstract: field('abstractNote').slice(0, 1500),
    year: Number(field('year')) || null, venue: field('publicationTitle'),
    authors: item.getCreators().map(c => [c.firstName, c.lastName].filter(Boolean).join(' ')),
  };
}

// CORE and EconBiz send no CORS header, so the page cannot read them. It gets this one function: GET, https, those hosts, text back.
function helpPage(page) {
  const read = url => new page.Promise((resolve, reject) => {
    let uri = null;
    try { uri = Services.io.newURI(String(url)); } catch (e) { /* refused below */ }
    if (uri?.scheme !== 'https' || !HELPED_HOSTS.has(uri.host)) { reject('address not allowed'); return; }
    Zotero.HTTP.request('GET', uri.spec, { timeout: HELP_TIMEOUT_MS, errorDelayMax: 0 })
      .then(res => resolve(res.responseText), e => reject(e.status ? `HTTP ${e.status}` : 'could not be reached'));
  });
  Cu.exportFunction(read, page, { defineAs: 'atlasFetch' });
}

function openAtlas(win, item) {
  const tabs = win.Zotero_Tabs;
  const open = tabs._tabs.find(t => t.type === TAB_TYPE && t.data.atlasItemID === item.id);
  if (open) { tabs.select(open.id); return; }
  const { container } = tabs.add({
    type: TAB_TYPE, title: `Atlas: ${item.getDisplayTitle() || 'untitled'}`, select: true,
    // not "itemID": Zotero would treat the tab as a reader of that item
    data: { atlasItemID: item.id, icon: item.getItemTypeIconName(true) },
  });
  const frame = win.document.createXULElement('iframe');
  frame.setAttribute('type', 'content');
  frame.setAttribute('flex', '1');
  frame.style.cssText = 'width:100%;height:100%;border:0';
  // links open in the user's browser; http(s) only, whatever the page contains
  const openLink = event => {
    const href = event.target.closest?.('a[href]')?.href;
    if (!href) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(href)) Zotero.launchURL(href);
  };
  frame.addEventListener('load', () => helpPage(frame.contentWindow), true);
  frame.addEventListener('click', openLink, true);
  frame.addEventListener('auxclick', event => { if (event.button === 1) openLink(event); }, true); // middle click
  container.append(frame);
  frame.setAttribute('src', `resource://${HOST}/atlas.html#${encodeURIComponent(JSON.stringify(describe(item)))}`);
}

function addToWindow(win) {
  if (!win.ZoteroPane || clickHandlers.has(win)) return;
  win.MozXULElement.insertFTLIfNeeded(FTL);
  // Zotero only scrolls to the section when its side icon is clicked; here one click opens the atlas
  const onClick = event => {
    const button = event.button === 0 && event.target.closest?.('item-pane-sidenav .btn[data-pane]');
    if (!button || button.dataset.pane !== paneID) return;
    const item = button.closest('item-pane-sidenav').container?.item;
    if (item?.isRegularItem()) openAtlas(win, item);
  };
  win.document.addEventListener('click', onClick, true);
  clickHandlers.set(win, onClick);
}

function removeFromWindow(win) {
  if (!clickHandlers.has(win)) return;
  win.document.removeEventListener('click', clickHandlers.get(win), true);
  clickHandlers.delete(win);
  win.document.querySelector(`link[href="${FTL}"]`)?.remove();
  for (const tab of win.Zotero_Tabs._tabs.filter(t => t.type === TAB_TYPE)) win.Zotero_Tabs.close(tab.id);
}

function install() {}
function uninstall() {}

function startup({ id, rootURI }) {
  const handler = resourceHandler();
  handler.setSubstitutionWithFlags(HOST, Services.io.newURI(`${rootURI}content/`), handler.ALLOW_CONTENT_ACCESS);
  const icon = `${rootURI}icon.svg`;
  paneID = Zotero.ItemPaneManager.registerSection({
    paneID: 'atlas', pluginID: id,
    header: { l10nID: 'research-atlas-header', icon },
    sidenav: { l10nID: 'research-atlas-sidenav', icon },
    onItemChange: ({ item, setEnabled }) => setEnabled(!!item?.isRegularItem()),
    onRender: ({ doc, body, item }) => {
      const button = doc.createElementNS(HTML_NS, 'button');
      button.textContent = 'Open Atlas';
      button.title = 'Open the graph of related papers in a new tab';
      button.style.cssText = 'width:100%;padding:6px 12px;font-weight:600';
      button.addEventListener('click', () => openAtlas(doc.defaultView, item));
      body.replaceChildren(button);
    },
  });
  if (!paneID) Zotero.logError(new Error('Research Atlas: the item pane section could not be registered'));
  Zotero.getMainWindows().forEach(addToWindow);
}

function onMainWindowLoad({ window }) { addToWindow(window); }
function onMainWindowUnload({ window }) { clickHandlers.delete(window); }

function shutdown(data, reason) {
  if (reason === APP_SHUTDOWN) return; // eslint-disable-line no-undef
  [...clickHandlers.keys()].forEach(removeFromWindow);
  if (paneID) Zotero.ItemPaneManager.unregisterSection(paneID);
  resourceHandler().setSubstitution(HOST, null);
}
