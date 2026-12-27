# Research Atlas for Zotero

A Zotero 11 plugin that shows the papers most related to the one you select. One click opens a tab with your paper in the middle and its **10 most related papers** around it: the nearer, the more related. A list beside the graph holds every related paper found, with links.

[Download v1.4.1](https://github.com/soheilsa-dev/research-atlas/releases/latest) · [Privacy & security](docs/PRIVACY.md) · [Test report](docs/TEST-REPORT.md) · [Changelog](CHANGELOG.md) · [Website](https://soheilsa-dev.github.io/research-atlas/)

![A review of e-cigarettes in the middle of its 10 most related papers, with the full list on the right](docs/images/graph.png)

The screenshots show a test library and public papers. They contain no personal data.

## Features

- **A graph anyone can read.** Only the 10 most related papers, one line to each. Blue: in your paper's reference list. Orange: cites your paper. Green: similar topic.
- **Many databases at once.** OpenAlex, Crossref, PubMed, Europe PMC, PubMed Central, DOAJ, OpenAIRE, HAL, Zenodo, ERIC, bioRxiv, medRxiv, and SSRN, PsyArXiv and SocArXiv. No account or key.
- **Ranked by citations and content together.** Direct citations, shared references and being cited together count, and so do the words of title, abstract and topics. A similar title alone does not rank high.
- **Search a publisher or site.** The Journal list has 59 publishers, journals and sites, such as ScienceDirect, Springer, Wiley, IEEE, JSTOR, Cochrane, PLOS, arXiv, Harvard and MIT. Tick one and it is searched at once for papers like yours. Another 24 (Google Scholar, ProQuest, BASE and others) allow no automatic search, so they open in your browser.
- **Papers about a country.** Tick Romania and you get papers that study Romania, not papers printed there. Every country is in the list, and it can be combined with a publisher.
- **Eight ways to sort.** Most relevant, most cited, most cited per year, newest, oldest, reviews first, journal, free PDF only.
- **Keep exploring.** Put any paper in the centre, and go back.

## Screenshots

**Tick a publisher to search it now.**

![The Journal list with publishers such as Frontiers, MDPI and ScienceDirect](docs/images/sites.png)

**Papers about the United Kingdom.**

![The graph and list narrowed to papers about the United Kingdom](docs/images/country.png)

## Install

1. Download `research-atlas-1.4.1.xpi` from [Releases](https://github.com/soheilsa-dev/research-atlas/releases/latest). In Firefox, right-click it and choose *Save Link As…*
2. In Zotero, open **Tools → Plugins → gear menu → Install Plugin From File…** and choose the file.
3. Select a paper and click the Research Atlas icon on the right, or **Open Atlas**.

Zotero updates the plugin by itself after that.

**Supported:** Zotero 11. **Tested:** Zotero 11.0 on Windows 11. Not yet run on macOS or Linux.

## Good to know

- **Daily limit.** OpenAlex gives each network a free daily budget, enough for about 50 graphs. When it is used up, the page says when to try again.
- The 100 most cited citing papers are loaded, not all of them.
- A paper counts as about a country when its title, abstract or keywords name it. A paper that never names the country is missed, and *Georgia* can also be the US state.
- For universities, "its authors" means papers by people who work there.
- "Free PDF" is what OpenAlex reports; the plugin does not open the file to check.
- Items without a DOI are matched by title, and the page says so. Webpages and other items OpenAlex does not know get papers with similar text only.
- The plugin only reads your item. It adds and changes nothing in your library.

## Privacy

The plugin has no server, account or tracking. To find related papers it sends the selected item's title, abstract and DOI to OpenAlex, and its title, key phrases or PubMed number to the other databases. Nothing is sent until you open the atlas for an item. An unpublished draft is sent like any other item, so don't open the atlas for one that must stay private. Details: [Privacy and security](docs/PRIVACY.md).

## Development

No dependencies. Python 3 builds it, Node 20+ runs the tests.

```sh
python zotero/build.py     # zotero/dist/research-atlas.xpi (the same source gives the same file)
node test/zotero.js        # offline tests
node test/sites.js         # searches every site for real
```

`test/zotero-scenario.py` uses every control inside a real Zotero with a throwaway profile; see the [test report](docs/TEST-REPORT.md).

Independent community plugin; not an official Zotero product, and not connected with the publishers and sites it searches. [MIT License](LICENSE).
