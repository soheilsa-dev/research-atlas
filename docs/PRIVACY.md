# Privacy and security

Research Atlas runs inside Zotero on your own computer. It has no server, account, analytics or telemetry. Back to the [README](../README.md).

## What is sent, and when

Nothing is sent until you open the atlas for an item. The services see your IP address, as with any web request, but the plugin sends no name, e-mail address or Zotero account.

| When | Sent to | What |
|---|---|---|
| You open the atlas, or put another paper in the centre | OpenAlex | DOI, title and abstract (together up to 1,500 characters), and the identifiers of related papers |
| At the same time | Crossref, DOAJ, OpenAIRE, HAL, Zenodo, ERIC, Europe PMC, PubMed and PubMed Central (NCBI) | The title, key phrases from title and abstract, or the PubMed number |
| You tick a site or country | The service that searches it: Crossref, OpenAlex, PubMed, Europe PMC, DOAJ, CORE, EconBiz or Wikipedia | The title or key phrases, and the country's name |
| You click a link, or a site marked ↗ | That website, in your own browser | The address you clicked; for ↗ sites it holds the paper's title |
| Zotero checks for plugin updates | GitHub | Zotero's standard update check |

**Unpublished work:** the title, abstract and key phrases of a draft are sent like those of any other item. Don't open the atlas for an item that must stay private.

Your notes, tags, collections, PDFs and annotations are never read or sent. The *Extra* field and web address are read only to find a DOI or arXiv number.

## What is stored

The plugin saves nothing. Results are kept in memory and are gone when you close the tab. It does not write to your library.

## How it is kept apart from Zotero

- The graph page is an ordinary page without Zotero's rights. A content policy lets it load only its own code and contact only the databases above.
- Text from the databases is shown as plain text, never as HTML.
- CORE and EconBiz do not let web pages read their answers, so the page can ask Zotero to read an address. Zotero accepts only https addresses on those two hosts and returns only text.
- Only http and https links can be opened, and they open in your browser.

These points were checked by the author's own tests, not by an independent audit. To report a problem privately, see [SECURITY.md](../SECURITY.md).
