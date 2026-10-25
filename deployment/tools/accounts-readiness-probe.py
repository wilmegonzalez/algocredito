#!/usr/bin/env python3
"""Source-tree entry point; deployed implementation has one owner in scripts/lib."""
from pathlib import Path
import runpy

implementation = Path(__file__).resolve().parents[1] / 'scripts/lib/accounts-readiness-probe.py'
if __name__ == '__main__':
    runpy.run_path(str(implementation), run_name='__main__')
else:
    api = runpy.run_path(str(implementation))
    probe = api['probe']
    supervise = api['supervise']
    monitor = api['monitor']
    read_private_json = api['read_private_json']
