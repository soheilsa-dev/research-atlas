# Test report, version 1.4.1

27 December 2026, Windows 11, Zotero 11.0. Back to the [README](../README.md).

| Test | Result |
|---|---|
| `test/zotero.js`: offline tests of matching, merging, ranking, countries and requests | 20 of 20 |
| `test/zotero-scenario.py`: every button, list, filter and sort order, inside a real Zotero with a throwaway profile | 52 of 52 |
| `test/sites.js`: a live search of all 59 sites, and searches for papers about five countries (run on 1.4.0, whose searches are the same) | 77 of 77 found papers on the topic |

## What this does not show

- In the scenario OpenAlex is played by a local stand-in with made-up papers, because its free daily limit is too small for repeated runs. The other databases are the real ones. The live site test used the real OpenAlex.
- "On the topic" means that found papers share words with the title searched for. It is not a judgement of quality.
- Databases sometimes answer slowly or not at all. The plugin tries once more, then names the one that did not answer.
- The screenshots show real papers. Their citation links were loaded from Crossref and Europe PMC, because the day's OpenAlex limit was used up, so counts differ from what you will see.
- Not tested on macOS, Linux or other Zotero versions.

## Run it yourself

```sh
python zotero/build.py
node test/scenario-server.js      # leave running
python test/zotero-scenario.py    # in a second terminal
```
