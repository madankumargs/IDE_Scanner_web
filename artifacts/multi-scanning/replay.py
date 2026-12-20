"""Re-run independent static scans on the four Open VSX files from the evidence manifest."""
import hashlib
import json
import os
from pathlib import Path
import selectors
import sys
import time
from types import SimpleNamespace

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent / 'IDE_Scanner' / 'src'))
from ide_scanner import scan_targets
from ide_scanner.providers import runtime

if os.name == 'nt':
    import _winapi
    import msvcrt
    import tempfile
    from functools import partial
    from ide_scanner import scanner

    # Let the child reopen the inventory list. The context manager still deletes it on exit.
    scanner.tempfile = SimpleNamespace(
        **{**vars(tempfile), 'NamedTemporaryFile': partial(tempfile.NamedTemporaryFile, delete_on_close=False)}
    )

    class PipeSelector(selectors.SelectSelector):
        """Win32 select() only accepts sockets. Poll the scanner worker pipes for data or EOF."""
        def select(self, timeout=None):
            deadline = time.monotonic() + timeout if timeout is not None else None
            while True:
                ready = []
                for key in self.get_map().values():
                    try:
                        available = _winapi.PeekNamedPipe(msvcrt.get_osfhandle(key.fd), 0)[0]
                    except BrokenPipeError:
                        available = True
                    if available:
                        ready.append((key, selectors.EVENT_READ))
                if ready or (deadline is not None and time.monotonic() >= deadline):
                    return ready
                time.sleep(0.005)

    runtime.selectors = SimpleNamespace(DefaultSelector=PipeSelector, EVENT_READ=selectors.EVENT_READ)

packages = sorted(here.glob('*.vsix'))
assert len(packages) == 4
expected = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in packages}
for p in packages:
    assert expected[p.name] == p.with_suffix('.sha256').read_text().strip()
report = scan_targets(paths=packages, online=False, dynamic_runtime=False,
                      include_posture=False, jobs=1, path_artifact_origin='archive_artifact')
(here/'windows-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
for entry in report['extensions']:
    print(entry['extension_id'], entry['version'], entry['analysis_status'], entry['decision'],
          entry['scanned_files'], len(entry['findings']), entry['analysis_coverage']['limitations'][:2])
assert len(report['extensions']) == len(packages)
assert {e['artifact_hash'] for e in report['extensions']} == set(expected.values())
assert all(e['scanned_files'] > 0 for e in report['extensions'])
