#!/usr/bin/env python3
"""PMS Global Search, PC version.

Serves the same page as https://florijan12.github.io/pms-global-search/ on your own computer
and adds what a public website can't do: live EUDAMED device and BfArM field safety notice
searches, relayed through this program (EUDAMED blocks calls from other websites, and BfArM
refuses cloud servers).

Run:  python local/pms_local.py      (or double-click run_pms_local.bat on Windows)
Then: your browser opens http://127.0.0.1:8765

On start it refreshes the Health Canada and MHRA data copies in data/ if they are more than
a day old. Python 3.8+ standard library only. Set PMS_PORT to change the port and
PMS_NO_BROWSER=1 to stop it opening the browser.
"""
import functools
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
PORT = int(os.environ.get("PMS_PORT", "8765"))
UA = "PMS-Global-Search-PC/2.0 (+github.com/florijan12/pms-global-search)"
EUDAMED = "https://ec.europa.eu/tools/eudamed/api/devices/udiDiData"
MAX_AGE_S = 24 * 3600


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("  %s\n" % (fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/api/ping":
            return self.send_json({"local": True})
        if u.path == "/api/eudamed":
            return self.eudamed(urllib.parse.parse_qs(u.query))
        if u.path == "/api/bfarm":
            return self.bfarm(urllib.parse.parse_qs(u.query))
        return super().do_GET()

    def eudamed(self, qs):
        name = (qs.get("tradeName") or [""])[0].strip()[:200]
        if not name:
            return self.send_json({"error": "Missing trade name"}, 400)
        try:
            page = max(0, min(200, int((qs.get("page") or ["0"])[0])))
            size = max(1, min(100, int((qs.get("pageSize") or ["100"])[0])))
        except ValueError:
            page, size = 0, 100
        params = urllib.parse.urlencode({"page": page, "pageSize": size, "tradeName": name,
                                         "iso2Code": "en", "languageIso2Code": "en"})
        try:
            req = urllib.request.Request(EUDAMED + "?" + params, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=90) as r:
                data = json.loads(r.read().decode("utf-8"))
            return self.send_json({"totalElements": data.get("totalElements", 0), "content": data.get("content") or []})
        except urllib.error.HTTPError as e:
            return self.send_json({"error": "EUDAMED answered HTTP %s" % e.code}, 502)
        except Exception as e:
            return self.send_json({"error": "Could not reach EUDAMED (%s)" % type(e).__name__}, 502)


    def bfarm(self, qs):
        q = (qs.get("q") or [""])[0].strip()[:200]
        if not q:
            return self.send_json({"error": "Missing search terms"}, 400)
        try:
            page = max(0, min(200, int((qs.get("page") or ["0"])[0])))
        except ValueError:
            page = 0
        try:
            import update_eu
            return self.send_json(update_eu.bfarm_search(q, page))
        except urllib.error.HTTPError as e:
            return self.send_json({"error": "BfArM answered HTTP %s; use the BfArM link instead" % e.code}, 502)
        except Exception as e:
            return self.send_json({"error": "Could not reach BfArM (%s)" % type(e).__name__}, 502)


def refresh_data():
    """Bring the daily data copies up to date when they are older than a day."""
    jobs = [("health_canada", "canada_devices.json", "update_canada"),
            ("MHRA FSN notices", "mhra_fsn.json", "update_mhra_fsn")]
    for label, fname, module in jobs:
        path = os.path.join(ROOT, "data", fname)
        if os.path.exists(path) and time.time() - os.path.getmtime(path) < MAX_AGE_S:
            continue
        try:
            mod = __import__(module)
            print("Refreshing %s data..." % label)
            mod.main()
            if os.path.exists(path):
                os.utime(path, None)
        except SystemExit as e:
            print("  %s not refreshed: %s" % (label, e))
        except Exception as e:
            print("  %s not refreshed (%s); using the copy in data/." % (label, type(e).__name__))


def main():
    handler = functools.partial(Handler, directory=ROOT)
    srv = None
    for p in range(PORT, PORT + 10):
        try:
            srv = ThreadingHTTPServer(("127.0.0.1", p), handler)
            break
        except OSError:
            continue
    if srv is None:
        sys.exit("No free port between %d and %d." % (PORT, PORT + 9))
    url = "http://127.0.0.1:%d/" % srv.server_address[1]
    print("PMS Global Search (PC version) running at %s" % url)
    print("Keep this window open while you search. Press Ctrl+C to stop.")
    threading.Thread(target=refresh_data, daemon=True).start()
    if os.environ.get("PMS_NO_BROWSER") != "1":
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
