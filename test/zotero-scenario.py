"""Run test/scenario.js inside a real Zotero, in a throwaway profile; your own Zotero and library are not touched.
First: python zotero/build.py, and leave `node test/scenario-server.js` running (it plays OpenAlex). Then: python test/zotero-scenario.py"""
import json
import pathlib
import socket
import subprocess
import sys
import tempfile
import time
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
ZOTERO = r"C:\Program Files\Zotero\zotero.exe"
PORT, OPENALEX, LIMIT_S = 2899, "http://127.0.0.1:5199", 160
PREFS = {"devtools.debugger.remote-enabled": True, "devtools.chrome.enabled": True, "devtools.debugger.prompt-connection": False, "xpinstall.signatures.required": False,
         "extensions.zotero.firstRun2": False, "extensions.zotero.firstRunGuidance": False, "app.update.enabled": False, "extensions.zoteroWinWordIntegration.skipInstallation": True, "extensions.zoteroOpenOfficeIntegration.skipInstallation": True, "extensions.zotero.httpServer.enabled": False}

STEPS = r"""
(async () => {
  const OUT = %(out)s, save = v => IOUtils.writeUTF8(OUT, JSON.stringify(v));
  try {
    const { Zotero } = ChromeUtils.importESModule('chrome://zotero/content/zotero.mjs');
    const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const until = async f => { for (let i = 0; i < 150; i++) { try { const v = f(); if (v) return v; } catch (e) {} await wait(200); } throw new Error('waited in vain: ' + f); };
    await Zotero.uiReadyPromise;
    const win = Zotero.getMainWindow(), doc = win.document, steps = [];
    const check = (step, ok, seen = '') => steps.push({ step, ok: !!ok, seen: String(seen) });
    await until(() => win.ZoteroPane.itemsView);
    const install = await AddonManager.getInstallForFile(await IOUtils.getFile(%(xpi)s));
    await install.install();
    const item = new Zotero.Item('journalArticle');
    item.setField('title', 'Electronic Cigarettes and Vaping'); item.setField('DOI', '10.3389/fpubh.2013.00056'); await item.saveTx();
    await win.ZoteroPane.selectItem(item.id); await wait(800);
    const icon = await until(() => [...doc.querySelectorAll('item-pane-sidenav .btn[data-pane]')].find(b => /atlas/.test(b.dataset.pane)));
    icon.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
    const frame = await until(() => doc.querySelector('tab-content iframe[src^="resource://research-atlas"]'));
    check('Zotero: the side icon opens the graph in its own tab', win.Zotero_Tabs.selectedType === 'researchatlas', win.Zotero_Tabs.selectedType);
    const page = await until(() => frame.contentDocument.querySelector('#title') && frame.contentDocument);
    %(scenario)s
    steps.push(...await scenario(page));
    // real mouse presses, as from a person
    const press = el => { const r = el.getBoundingClientRect(); for (const t of ['mousedown', 'mouseup']) frame.contentWindow.synthesizeMouseEvent(t, r.x + r.width / 2, r.y + r.height / 2, { button: 0, clickCount: 1 }); };
    const sort = page.querySelector('#sort');
    press(sort.querySelector('summary')); await wait(300);
    const opened = sort.open;
    press([...sort.querySelectorAll('label')].find(l => /Newest/.test(l.textContent))); await wait(500);
    check('Zotero: the sort list opens and chooses with the mouse', opened && /Newest/.test(sort.querySelector('summary').textContent) && !sort.open, `${sort.querySelector('summary').textContent}, opened ${opened}, open now ${sort.open}`);
    const launched = [], real = Zotero.launchURL;
    Zotero.launchURL = u => launched.push(u);
    page.querySelector('#journals .options a').click(); page.querySelector('#list a').click();
    Zotero.launchURL = real;
    check('Zotero: links open in the web browser, the page stays', launched.length === 2 && launched.every(u => /^https?:/.test(u)) && page.location.href.startsWith('resource:'), launched.join(' '));
    const refused = await frame.contentWindow.wrappedJSObject.atlasFetch('https://example.org/').then(() => false, e => String(e));
    check('Zotero: the page cannot read other addresses through Zotero', refused === 'address not allowed', refused);
    const native = page.createElement('select'); native.append(new frame.contentWindow.Option('a'), new frame.contentWindow.Option('b')); page.querySelector('header').append(native);
    press(native); await wait(600);
    const nativeOpens = [...doc.querySelectorAll('menupopup')].some(p => p.state === 'open' && /ContentSelect/.test(p.id + p.parentNode.id));
    native.remove();
    const errors = Zotero.getErrors(true).filter(e => /research-atlas/i.test(e));
    check('Zotero: no errors from the plugin', !errors.length, errors.slice(0, 3).join(' | '));
    await save({ steps, nativeOpens, version: (await AddonManager.getAddonByID('research-atlas@local')).version });
  } catch (e) { await save({ crash: `${e}\n${e.stack}` }); }
})()"""


def test_copy(target):
    """The built plugin with only OpenAlex's address changed."""
    with zipfile.ZipFile(ROOT / "zotero/dist/research-atlas.xpi") as built, zipfile.ZipFile(target, "w") as copy:
        for name in built.namelist():
            data = built.read(name)
            if name.endswith((".js", ".html")) and name.startswith("content/"):
                data = data.decode("utf8").replace("https://api.openalex.org", OPENALEX).encode("utf8")
            copy.writestr(name, data)


def receive(sock):
    size = b""
    while (c := sock.recv(1)) != b":":
        if not c:
            raise EOFError
        size += c
    data = b""
    while len(data) < int(size):
        data += sock.recv(int(size) - len(data))
    return json.loads(data)


def ask(sock, message, want):
    raw = json.dumps(message).encode()
    sock.sendall(str(len(raw)).encode() + b":" + raw)
    while True:
        answer = receive(sock)
        if "error" in answer:
            raise RuntimeError(answer)
        if answer.get("from") == message["to"] and want in answer:
            return answer


def main():
    sys.stdout.reconfigure(encoding="utf8")
    home = pathlib.Path(tempfile.mkdtemp(prefix="atlas-scenario-"))
    for name in ("profile", "data"):
        (home / name).mkdir()
    (home / "profile/user.js").write_text("".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in PREFS.items()))
    test_copy(home / "test.xpi")
    with socket.socket() as probe:  # another Zotero on this port would be tested instead of the new one
        assert probe.connect_ex(("127.0.0.1", PORT)), f"port {PORT} is in use; close the other test Zotero first"
    subprocess.Popen([ZOTERO, "-no-remote", "-profile", str(home / "profile"), "-datadir", str(home / "data"), "-start-debugger-server", str(PORT)])
    try:
        for _ in range(60):
            try:
                sock = socket.create_connection(("127.0.0.1", PORT), timeout=15)
                break
            except OSError:
                time.sleep(0.5)
        receive(sock)
        target = ask(sock, {"to": "root", "type": "getProcess", "id": 0}, "processDescriptor")["processDescriptor"]["actor"]
        console = ask(sock, {"to": target, "type": "getTarget"}, "process")["process"]["consoleActor"]
        scenario = (ROOT / "test/scenario.js").read_text(encoding="utf8").replace("globalThis.scenario = scenario;", "")
        script = STEPS % {"out": json.dumps(str(home / "result.json")), "xpi": json.dumps(str(home / "test.xpi")), "scenario": scenario}
        ask(sock, {"to": console, "type": "evaluateJSAsync", "text": script}, "resultID")
        for _ in range(LIMIT_S):
            if (home / "result.json").exists():
                break
            time.sleep(1)
        time.sleep(0.3)
        result = json.loads((home / "result.json").read_text(encoding="utf8"))
    finally:
        # zotero.exe starts itself again under a new process id, so it is found by its throwaway profile
        stop = f"Get-CimInstance Win32_Process -Filter \"name='zotero.exe'\" | ? {{ $_.CommandLine -like '*{home.name}*' }} | % {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"
        subprocess.run(["powershell", "-NoProfile", "-Command", stop], capture_output=True)
    if "crash" in result:
        sys.exit(result["crash"])
    for s in result["steps"]:
        print("ok  " if s["ok"] else "FAIL", s["step"], "::", s["seen"][:170])
    good = sum(s["ok"] for s in result["steps"])
    print(f"{good} of {len(result['steps'])} steps passed in Zotero, plugin {result['version']}; a native <select> opens here: {result['nativeOpens']}")
    sys.exit(good != len(result["steps"]))


main()
