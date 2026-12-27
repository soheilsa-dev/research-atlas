"""Stage the plugin (its files plus the shared lib/ modules) and zip it. Run: python zotero/build.py"""
import pathlib
import shutil
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
STAGE = HERE / "dist" / "plugin"
XPI = HERE / "dist" / "research-atlas.xpi"

shutil.rmtree(STAGE, ignore_errors=True)
STAGE.mkdir(parents=True)
for name in ("manifest.json", "bootstrap.js", "icon.svg"):
    shutil.copy(HERE / name, STAGE)
for name in ("locale", "content"):
    shutil.copytree(HERE / name, STAGE / name)
(STAGE / "content" / "lib").mkdir()
for name in ("record.js", "text.js", "sources.js"):
    shutil.copy(HERE.parent / "lib" / name, STAGE / "content" / "lib")

# lib/get.js uses Node; the plugin has its own version with the same interface
(STAGE / "content" / "get.js").rename(STAGE / "content" / "lib" / "get.js")

# the shared modules sit two folders up in the repository, next to the page in the plugin
for name, imports in (("graph.js", 2), ("databases.js", 1), ("sites.js", 1)):
    file = STAGE / "content" / name
    source = file.read_text(encoding="utf-8")
    assert source.count("'../../lib/") == imports, f"{name} imports changed; update build.py"
    file.write_text(source.replace("'../../lib/", "'./lib/"), encoding="utf-8")
for file in (STAGE / "content").rglob("*.js"):
    text = file.read_text(encoding="utf-8")
    assert "node:" not in text and "process.env" not in text, f"{file.name} needs Node and cannot run in Zotero"

with zipfile.ZipFile(XPI, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(STAGE.rglob("*")):
        if f.is_file():
            # a fixed date, so the same source always gives the same file and checksum
            z.writestr(zipfile.ZipInfo(f.relative_to(STAGE).as_posix(), (1980, 1, 1, 0, 0, 0)), f.read_bytes(), zipfile.ZIP_DEFLATED)
print(f"{XPI} ({XPI.stat().st_size // 1024} KB)")
