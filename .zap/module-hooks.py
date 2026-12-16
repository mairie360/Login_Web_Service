"""Module passes of the ZAP baseline scan (MAIR-1406).

ZAP scan hooks: https://www.zaproxy.org/docs/docker/scan-hooks/

`test-modules.json` (mounted next to this file) lists the modules: the regexes of the paths each one owns, the page
its spiders start from (`zap.entry`) and the URLs it seeds (`zap.seeds`, e.g. the mail-only recovery pages: no real
reset token, email delivery or password mutation is required).

`ZAP_MODULE` (set by security_test.sh, one fresh stack per module) picks one module:
- the target access, the classic and the AJAX spiders start from its entry page instead of the root;
- the URLs the other modules own are excluded from the spider and from the proxy (the AJAX spider's browser), so the
  scan stays on its group; URLs no module owns (Next.js assets, the 404 of the relay) stay in every module;
- an alert on a URL another module owns is dropped from the result (that module's pass reports it);
- the pass fails when one of its own entry / seed pages never reached ZAP: a module scanning nothing must not pass.

Without `ZAP_MODULE` (or `all`) it is the single pass of before MAIR-1406: spiders from the root, every seed,
nothing excluded. Only the Python standard library is used (stock `zaproxy/zap-stable` image).
"""
import json
import os
import re
import sys
from urllib.parse import urljoin, urlsplit

MODULES_FILE = os.environ.get("TEST_MODULES_FILE", "/zap/wrk/test-modules.json")
REGEX_SPECIAL = set("\\.^$|?*+()[]{}")

_state = {"module": None, "modules": {}, "origin": None, "missing": []}


def load_modules(path=None):
    """The modules of test-modules.json that have a ZAP pass, in file order."""
    with open(path or MODULES_FILE, encoding="utf-8") as handle:
        modules = json.load(handle)["modules"]
    return {name: spec for name, spec in modules.items() if spec.get("zap")}


def selected_module(modules, env=None):
    name = (os.environ if env is None else env).get("ZAP_MODULE", "").strip()
    if not name or name == "all":
        return None
    if name not in modules:
        raise SystemExit("ZAP_MODULE={!r} is not a ZAP module of test-modules.json ({})".format(name, ", ".join(modules)))
    return name


def origin_of(target):
    parts = urlsplit(target)
    return "{}://{}".format(parts.scheme, parts.netloc)


def path_of(url):
    parts = urlsplit(url)
    return (parts.path or "/") + ("?" + parts.query if parts.query else "")


def owner_of(url, modules):
    """Name of the module owning `url`, None when no module owns it."""
    path = path_of(url)
    for name, spec in modules.items():
        if any(re.search(pattern, path) for pattern in spec["owns"]):
            return name
    return None


def url_regex(origin, path_pattern):
    """Turns a path regex (`^/...`) into a regex on the whole URL, as ZAP's exclusions expect."""
    escaped = "".join("\\" + char if char in REGEX_SPECIAL else char for char in origin)
    return "^" + escaped + path_pattern[1:] if path_pattern.startswith("^") else "^" + escaped + path_pattern


def module_urls(name, modules, origin):
    """Entry page then seeds of a module, as absolute URLs."""
    zap = modules[name]["zap"]
    urls = [zap["entry"]] + [seed for seed in zap.get("seeds", []) if seed != zap["entry"]]
    return [urljoin(origin + "/", url) for url in urls]


def excluded_regexes(name, modules, origin):
    """URL regexes of every path the other modules own."""
    return [url_regex(origin, pattern) for other, spec in modules.items() if other != name for pattern in spec["owns"]]


def _module_entry():
    return urljoin(_state["origin"] + "/", _state["modules"][_state["module"]]["zap"]["entry"])


# ---------------------------------------------------------------------------
# Hooks called by zap-baseline.py (a hook answering a tuple replaces the arguments of the hooked call)
# ---------------------------------------------------------------------------


def zap_started(zap, target):
    modules = load_modules()
    _state.update(modules=modules, module=selected_module(modules), origin=origin_of(target), missing=[])
    name = _state["module"]
    if name is None:
        print("ZAP pass over every module: {}".format(", ".join(modules)))
        seeds = [urljoin(target, seed) for spec in modules.values() for seed in spec["zap"].get("seeds", [])]
    else:
        print("ZAP module: {} ({})".format(name, modules[name].get("description", "")))
        for regex in excluded_regexes(name, modules, _state["origin"]):
            zap.spider.exclude_from_scan(regex)
            zap.core.exclude_from_proxy(regex)
        seeds = module_urls(name, modules, _state["origin"])
    for url in seeds:
        zap.core.access_url(url, followredirects=False)


def zap_access_target(zap, target):
    return (zap, _module_entry()) if _state["module"] is not None else None


def zap_spider(zap, target):
    return (zap, _module_entry()) if _state["module"] is not None else None


def zap_ajax_spider(zap, target, max_time):
    return (zap, _module_entry(), max_time) if _state["module"] is not None else None


def zap_get_alerts_wrap(alert_dict):
    """Drops, in place, the alerts on URLs another module owns: that module's pass reports them."""
    name = _state["module"]
    if name is None:
        return
    for plugin_id in list(alert_dict):
        kept = [alert for alert in alert_dict[plugin_id] if owner_of(alert.get("url", ""), _state["modules"]) in (None, name)]
        if kept:
            alert_dict[plugin_id] = kept
        else:
            del alert_dict[plugin_id]


def zap_pre_shutdown(zap):
    """Records the entry / seed pages of the module ZAP never reached (compared without the query string)."""
    name = _state["module"]
    if name is None:
        return
    seen = {urlsplit(url).path.rstrip("/") for url in zap.core.urls()}
    _state["missing"] = [
        url for url in module_urls(name, _state["modules"], _state["origin"]) if urlsplit(url).path.rstrip("/") not in seen
    ]


def pre_exit(fail_count, warn_count, pass_count):
    if _state["missing"]:
        print("FAIL: ZAP module {} never reached its own pages: {}".format(_state["module"], ", ".join(_state["missing"])))
        sys.exit(1)
