#!/usr/bin/env bash
# Debian disposable only. Canonical fixture doubles remain in place EXCEPT
# flock: the native kernel lock and concurrent real update.sh processes run.
# Separate systemd units hold/fail/release that SAME lock, not a fake systemctl.
set -Eeuo pipefail
ROOT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
[[ -f /etc/algocredito-disposable-ops ]] || exit 77
source /etc/os-release
[[ "$ID" == debian && $EUID -ne 0 ]] || exit 77
[[ "$(readlink -f "$(command -v flock)")" == /usr/bin/flock ]] || exit 69
HARNESS_ROOT="$(mktemp -d /tmp/ac-native-updater.XXXXXX)"
cleanup_parent() { rm -f "${FIXTURE:-$HARNESS_ROOT/no-fixture}"; rm -rf "$HARNESS_ROOT"; }
trap cleanup_parent EXIT
# Reuse, without changing it, the canonical package/layout/command fixture.
# Placing the temporary file next to tests preserves its canonical root lookup.
FIXTURE="$ROOT/deployment/tests/.native-fixture-$$.sh"
awk '/^# --- 1\. Integridad del paquete/{exit} {print}' "$ROOT/deployment/tests/update-rollback.test.sh" > "$FIXTURE"
cat >> "$FIXTURE" <<'NATIVE'
rm "$BIN/flock"
[[ "$(PATH="$BIN:$PATH" command -v flock)" == /usr/bin/flock ]] || fail 'flock is not native'
REAL_SYSTEMCTL=/usr/bin/systemctl
UNIT="ac-native-lock-$$"
cleanup_native() {
 sudo "$REAL_SYSTEMCTL" stop "$UNIT.service" >/dev/null 2>&1 || true
 sudo "$REAL_SYSTEMCTL" reset-failed "$UNIT.service" >/dev/null 2>&1 || true
 rm -rf "$WORK"
}
trap cleanup_native EXIT
native_run() {
 local label="$1" package="$2"
 env PATH="$BIN:$PATH" APP_DEPLOY_SELFTEST=1 APP_SLUG=algocredito APP_ROOT_PREFIX="$PREFIX" \
  APP_INSTANCE_ANCHOR="$WORK/no-anchor" UPDATE_LOCK="$WORK/lock/update.lock" \
  APP_API_HEALTH_TIMEOUT_SECONDS=4 APP_API_HEALTH_INTERVAL_SECONDS=1 SHELL=/bin/bash \
  bash "$SCRIPTS/update.sh" "$package" > "$WORK/$label.log" 2>&1
}
# Pause at preflight: real update.sh has already taken its native flock, but
# has not copied, migrated or activated a release. The package is sealed AFTER
# creating this explicit fixture barrier.
cat > "$SCRIPTS/preflight.sh" <<'PAUSE'
#!/usr/bin/env bash
if [[ "${NATIVE_PAUSE:-0}" == 1 ]]; then
 touch "$NATIVE_READY"
 for ((i=0;i<300;i++)); do [[ ! -f "$NATIVE_RELEASE" ]] || break; sleep .1; done
 [[ -f "$NATIVE_RELEASE" ]] || exit 90
fi
[[ "${NATIVE_INJECT_FAIL:-0}" != 1 ]] || exit 91
exit 0
PAUSE
chmod +x "$SCRIPTS/preflight.sh"
P_OLD="$(make_package 0.0.1 137 native-old)"
P_NEW="$(make_package 0.0.2 137 native-new)"
installation
component_layout legacy137
native_run prime "$P_OLD" || { cat "$WORK/prime.log"; fail 'prime update failed'; }
OLD_ID="$(current)"; NEW_ID="$(app_package_field "$P_NEW" releaseId)"
export NATIVE_READY="$WORK/ready" NATIVE_RELEASE="$WORK/release"
NATIVE_PAUSE=1 native_run first "$P_NEW" & FIRST=$!
for ((i=0;i<100;i++)); do [[ ! -f "$NATIVE_READY" ]] || break; kill -0 "$FIRST"; sleep .1; done
[[ -f "$NATIVE_READY" ]] || fail 'first updater never reached held-lock barrier'
[[ "$(current)" == "$OLD_ID" ]] || fail 'activated before barrier'
if native_run second "$P_NEW"; then fail 'concurrent updater acquired lock'; fi
grep -q 'Ya hay otra actualización o rollback en curso' "$WORK/second.log" || { cat "$WORK/second.log"; fail 'second failed for another reason'; }
[[ "$(current)" == "$OLD_ID" ]] || fail 'second updater activated while lock held'
touch "$NATIVE_RELEASE"; wait "$FIRST" || { cat "$WORK/first.log"; fail 'first updater failed'; }
[[ "$(current)" == "$NEW_ID" ]] || fail 'first updater did not activate expected release'
python3 - "$PREFIX/var/log/algocredito/updates.jsonl" "$NEW_ID" <<'PY'
import json,sys
rows=[json.loads(l) for l in open(sys.argv[1])]
assert len([x for x in rows if x['release']==sys.argv[2] and x['result']=='SUCCESS'])==1
assert any(x['release']==sys.argv[2] and x['failedStage']=='bloqueo' for x in rows)
PY
echo 'PASS NATIVE: two real update.sh processes, second rejected at lock, exactly one activation'
# Failed update releases the lock; subsequent no-change update completes.
if NATIVE_INJECT_FAIL=1 native_run failure "$P_OLD"; then fail 'injected preflight failure ignored'; fi
native_run after-failure "$P_NEW" || { cat "$WORK/after-failure.log"; fail 'lock leaked after failure'; }
echo 'PASS NATIVE: updater failure releases lock; next update completes'
# A REAL systemd service holds the same file lock. Native update must reject it.
sudo /usr/bin/systemd-run --quiet --unit="$UNIT" --uid="$(id -un)" \
 /usr/bin/flock -n "$WORK/lock/update.lock" /bin/sleep 60
for ((i=0;i<50;i++)); do /usr/bin/flock -n "$WORK/lock/update.lock" true || break; sleep .1; done
sudo "$REAL_SYSTEMCTL" is-active --quiet "$UNIT.service" || fail 'real systemd holder not active'
if native_run systemd-held "$P_NEW"; then fail 'updater ignored systemd-held lock'; fi
grep -q 'Ya hay otra actualización o rollback en curso' "$WORK/systemd-held.log" || fail 'unexpected systemd-held failure'
sudo "$REAL_SYSTEMCTL" stop "$UNIT.service"
native_run after-stop "$P_NEW" || fail 'lock leaked after real systemd stop'
echo 'PASS NATIVE: real systemd start/stop, updater excludes active lockholder, lock released on stop'
# Real service failure also releases the lock, including its child processes.
sudo /usr/bin/systemd-run --quiet --unit="$UNIT" --uid="$(id -un)" \
 /usr/bin/flock -n "$WORK/lock/update.lock" /bin/sh -c 'exit 23'
for ((i=0;i<50;i++)); do state="$(sudo "$REAL_SYSTEMCTL" show --property=ActiveState --value "$UNIT.service")"; [[ "$state" != failed ]] || break; sleep .1; done
[[ "$state" == failed ]] || fail 'real systemd failed unit not observed'
[[ "$(sudo "$REAL_SYSTEMCTL" show --property=ExecMainStatus --value "$UNIT.service")" == 23 ]] || fail 'failure status lost'
native_run after-systemd-failure "$P_NEW" || fail 'lock leaked after systemd failure'
sudo "$REAL_SYSTEMCTL" reset-failed "$UNIT.service"
echo 'PASS NATIVE: real systemd failure23 preserves status and releases lock; next updater succeeds'
echo 'LIMIT: canonical DB/API/Nginx doubles retained; real migration integrity is a separate PostgreSQL harness; no product candidate installed'
NATIVE
bash "$FIXTURE"; result=$?
rm -f "$FIXTURE"
exit "$result"
