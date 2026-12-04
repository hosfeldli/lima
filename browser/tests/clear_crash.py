#!/usr/bin/env python3
"""Clear All recovery after Lima is killed (as in a crash) right after
clearing: the cleared batch still comes back in its group, order and
containers. Uses clear_restart.py's steps with SIGKILL in place of Quit.

  python3 browser/tests/clear_crash.py build/Lima.app
"""
import json
from pathlib import Path
import signal
import sys
import tempfile

from lima_fixture import Lima
from clear_restart import CLEAR, RESTORE


def main(app):
    with tempfile.TemporaryDirectory(prefix="lima-clear-crash-", dir="/tmp") as directory:
        root = Path(directory)
        lima = Lima(app, root)
        try:
            lima.start()
            cleared = lima.run(CLEAR)
            if not cleared.get("batch"):
                raise RuntimeError(f"Clear All failed: {cleared}")
            # No quit, no flush: the browser dies at once. The runtime it
            # started goes with it (a new one starts with the next launch).
            lima.process.send_signal(signal.SIGKILL)
            lima.process.wait(timeout=30)
            lima.connection.close()
            lima.start()
            restored = lima.run(RESTORE)
            if (restored.get("batch") != cleared["batch"] or restored.get("restored", 0) < 2
                    or restored.get("members") != [["first", 1], ["second", 2]] or restored.get("color") != "blue"):
                raise RuntimeError(f"Clear All crash recovery failed: {restored}")
            print(json.dumps({"cleared": cleared, "restored": restored}, indent=2))
        except Exception:
            if (root / "browser.log").exists():
                sys.stderr.write((root / "browser.log").read_text(errors="replace")[-6000:])
            raise
        finally:
            if getattr(lima, "process", None) is not None:
                lima.shut_down()


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
