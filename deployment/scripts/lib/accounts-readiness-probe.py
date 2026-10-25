#!/usr/bin/env python3
"""Independent read-only probe. Run outside API; exit status feeds an OS alert."""
import argparse
import json
import sys
import time
import os
import stat
from datetime import datetime, timezone
from pathlib import Path
import urllib.request
import urllib.parse


def probe(url, expected_schema, timeout=5):
    parsed = urllib.parse.urlsplit(url)
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        return {"status": "DOWN", "reason": "INVALID_TARGET"}
    if parsed.scheme != 'https' and not (parsed.scheme == 'http' and parsed.hostname in ('localhost', '127.0.0.1', '::1')):
        return {"status": "DOWN", "reason": "INVALID_TARGET"}
    start = time.monotonic()
    try:
        # Do not follow redirects to another host or authentication page.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs):
                return None
        with urllib.request.build_opener(NoRedirect()).open(url, timeout=timeout) as response:
            data = json.loads(response.read(65537))
            ok = response.status == 200 and data.get('status') == 'ready' and data.get('schemaVersion') == expected_schema and data.get('expectedSchemaVersion') == expected_schema
        return {"status": "UP" if ok else "DOWN", "reason": "READY" if ok else "SCHEMA_OR_READINESS", "latencyMs": round((time.monotonic()-start)*1000)}
    except Exception:
        return {"status": "DOWN", "reason": "UNREACHABLE_OR_INVALID_RESPONSE"}


def read_private_json(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o027 or info.st_size > 65536:
            raise ValueError('INVALID_SIGNAL')
        with os.fdopen(fd, 'r', closefd=False) as stream:
            content = stream.read(65537)
            if len(content) > 65536:
                raise ValueError('SIGNAL_TOO_LARGE')
            return json.loads(content)
    finally:
        os.close(fd)


def age_seconds(value, now):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('MISSING_TIMEZONE')
    age = (now - parsed).total_seconds()
    if age < -30:
        raise ValueError('FUTURE_SIGNAL')
    return max(0, age)


def supervise(signal, expected_schema, previous=None, now=None):
    """Return allowlisted codes only; never copy a worker message or business value."""
    now = now or datetime.now(timezone.utc)
    previous = previous or {}
    codes = []
    state = {'saturationSamples': 0, 'issueSamples': 0}
    try:
        if signal.get('format') != 1 or signal.get('expectedSchema') != expected_schema:
            raise ValueError('FORMAT_OR_SCHEMA')
        if age_seconds(signal['capturedAt'], now) > 180:
            return ['SIGNAL_STALE'], state
        fresh = signal['capturedAt'] != previous.get('lastCapturedAt')
        state['lastCapturedAt'] = signal['capturedAt']
        workers = {w['name']: w for w in signal['workers']}
        periods = {'account-operations-expiry': 60, 'account-autodebit': 300,
                   'account-interest': 1800, 'alert-monitor': 60}
        issues = 0
        for name, interval in periods.items():
            worker = workers.get(name)
            if not worker:
                codes.append('WORKER_MISSING')
                continue
            if not worker.get('lastSuccessfulRunAt') or age_seconds(worker['lastSuccessfulRunAt'], now) > interval * 3 + 120:
                codes.append('WORKER_LATE')
            if worker.get('consecutiveFailures', 0) >= 3:
                codes.append('WORKER_REPEATED_ERRORS')
            issues += int(worker.get('issues', 0))
        state['lastIssueCount'] = issues
        state['issueSamples'] = (previous.get('issueSamples', 0) + 1 if issues > previous.get('lastIssueCount', issues) else 0) if fresh else previous.get('issueSamples', 0)
        if state['issueSamples'] >= 3:
            codes.append('WORKER_REPEATED_ERRORS')
        pool = signal['pool']
        if pool['waiting'] > 0 or pool['admissionQueued'] > 0:
            state['saturationSamples'] = previous.get('saturationSamples', 0) + (1 if fresh else 0)
        if state['saturationSamples'] >= 3:
            codes.append('POOL_SUSTAINED_SATURATION')
        business = signal['business']
        if business['collectionError'] or business['checkedTenants'] != business['totalTenants']:
            codes.append('BUSINESS_COVERAGE_INCOMPLETE')
        elif business['totalTenants'] and age_seconds(business['oldestCheckAt'], now) > max(900, ((business['totalTenants'] + 19) // 20) * 60 + 180):
            codes.append('BUSINESS_SIGNAL_STALE')
        if business['pendingDebits'] > 0:
            codes.append('BUSINESS_AUTODEBITS_DELAYED')
        if business['interestBacklog'] > 0:
            codes.append('BUSINESS_INTEREST_BACKLOG')
        if business['technicalAlerts'] > 0:
            codes.append('BUSINESS_TECHNICAL_ALERTS')
        if business['reconciliationFailures'] > 0:
            codes.append('BUSINESS_RECONCILIATION_FAILED')
        return sorted(set(codes)), state
    except Exception:
        return ['SIGNAL_INVALID'], state


def monitor(url, expected_schema, signal_path, state_path):
    api = probe(url, expected_schema)
    try:
        previous = read_private_json(state_path) if Path(state_path).exists() else {}
        codes, state = supervise(read_private_json(signal_path), expected_schema, previous)
    except Exception:
        codes, state = ['SIGNAL_UNAVAILABLE'], {}
    if api['status'] != 'UP':
        codes.append('API_SCHEMA_OR_READINESS' if api.get('reason') == 'SCHEMA_OR_READINESS' else 'API_UNAVAILABLE')
    try:
        target = Path(state_path)
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        temporary = str(target) + '.' + str(os.getpid()) + '.tmp'
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'w') as stream:
            json.dump(state, stream)
        os.replace(temporary, target)
    except Exception:
        codes.append('MONITOR_STATE_UNWRITABLE')
    return {'status': 'UP' if not codes else 'DOWN', 'codes': sorted(set(codes)),
            'observedAt': datetime.now(timezone.utc).isoformat()}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', default='http://127.0.0.1:3000/api/health/readiness')
    parser.add_argument('--expected-schema', type=int, required=True)
    parser.add_argument('--signal')
    parser.add_argument('--state')
    args = parser.parse_args()
    if bool(args.signal) != bool(args.state):
        parser.error('--signal and --state must be used together')
    result = monitor(args.url, args.expected_schema, args.signal, args.state) if args.signal else probe(args.url, args.expected_schema)
    print(json.dumps(result))
    sys.exit(0 if result['status'] == 'UP' else 2)
