"""Drives .zap/module-hooks.py like zap-baseline.py does, with a stub ZAP client (tests/test-modules.test.cjs).

    python3 -I -B tests/support/zap-module-hooks-driver.py <hooks file> <modules file> <target> <zap urls JSON> <alerts JSON>

ZAP_MODULE comes from the environment. Prints one JSON object: the calls the hooks made, the hooked arguments, the
alerts left after zap_get_alerts_wrap and the exit code of pre_exit. Standard library only, no docker.
"""
import json
import os
import sys
from importlib.machinery import SourceFileLoader
from types import ModuleType


class Recorder:
    def __init__(self, calls, prefix, answers=None):
        self._calls, self._prefix, self._answers = calls, prefix, answers or {}

    def __getattr__(self, name):
        def call(*args, **kwargs):
            self._calls.append([self._prefix + "." + name, list(args), kwargs])
            return self._answers.get(name)
        return call


class StubZap:
    def __init__(self, calls, urls):
        self.spider = Recorder(calls, "spider")
        self.core = Recorder(calls, "core", {"urls": urls})


def main(hooks_file, modules_file, target, urls, alerts):
    os.environ["TEST_MODULES_FILE"] = modules_file
    # Loaded like zap_common.load_custom_hooks does: a bare module, no __file__.
    loader = SourceFileLoader("zap_hooks", hooks_file)
    hooks = ModuleType(loader.name)
    loader.exec_module(hooks)

    calls = []
    zap = StubZap(calls, json.loads(urls))
    result = {"calls": calls}
    hooks.zap_started(zap, target)
    result["access_target"] = hooks.zap_access_target(zap, target)
    result["spider"] = hooks.zap_spider(zap, target)
    result["ajax_spider"] = hooks.zap_ajax_spider(zap, target, 3)
    for key in ("access_target", "spider", "ajax_spider"):
        if result[key] is not None:
            result[key] = [arg for arg in result[key] if arg is not zap]
    alert_dict = json.loads(alerts)
    hooks.zap_get_alerts_wrap(alert_dict)
    result["alerts"] = alert_dict
    hooks.zap_pre_shutdown(zap)
    try:
        hooks.pre_exit(0, 0, 0)
        result["pre_exit"] = 0
    except SystemExit as error:
        result["pre_exit"] = error.code
    print(json.dumps(result))


if __name__ == "__main__":
    main(*sys.argv[1:6])
