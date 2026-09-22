#!/usr/bin/env bash
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() { echo "FALLO state machine: $*" >&2; exit 1; }
mode_of() {
  stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"
}

export APP_ROOT_PREFIX="$WORK/root"
export APP_SLUG=algocredito
export APP_DISPLAY_NAME=AlgoCredito
export APP_INSTANCE_ANCHOR="$APP_ROOT_PREFIX/etc/app-instance.conf"
export INSTALL_STATE_SELFTEST=1
# shellcheck source=../scripts/lib/identity.sh
source "$ROOT/deployment/scripts/lib/identity.sh"
# shellcheck source=../scripts/lib/install-state.sh
source "$ROOT/deployment/scripts/lib/install-state.sh"

INSTALL_STATE_RELEASE_INTENT=1.2.3-prueba
INSTALL_STATE_OPERATION=INSTALL
INSTALL_STATE_LAST_COMPLETED=""
INSTALL_STATE_LAST_FAILED=""
INSTALL_STATE_SCHEMA_BEFORE=""
INSTALL_STATE_SCHEMA_AFTER=""
INSTALL_STATE_STARTED_AT=""
INSTALL_STATE_ATTEMPT_STARTED_AT="$(install_state_now)"
INSTALL_STATE_VALUE=""

install_state_write NEW
[[ "$(mode_of "$APP_INSTALL_STATE_FILE")" == 600 ]] || fail "state file no es 0600"
grep -q '"state": "NEW"' "$APP_INSTALL_STATE_FILE" || fail "NEW no persistió"

install_state_write BOOTSTRAPPING
INSTALL_STATE_LAST_COMPLETED=bootstrap_complete
install_state_write BOOTSTRAPPING
install_state_write INSTALLING
INSTALL_STATE_LAST_FAILED=ansible_provisioning
install_state_write FAILED_PARTIAL
grep -q '"lastFailedStage": "ansible_provisioning"' "$APP_INSTALL_STATE_FILE" \
  || fail "etapa fallida no persistió"

# Rerun seguro: carga estado, conserva fecha inicial y vuelve al camino válido.
started_before="$INSTALL_STATE_STARTED_AT"
unset INSTALL_STATE_VALUE
install_state_load
[[ "$INSTALL_STATE_VALUE" == FAILED_PARTIAL ]] || fail "no cargó FAILED_PARTIAL"
[[ "$INSTALL_STATE_STARTED_AT" == "$started_before" ]] || fail "resume cambió fecha inicial"
install_state_write BOOTSTRAPPING
install_state_write INSTALLING
INSTALL_STATE_SCHEMA_AFTER=91
INSTALL_STATE_LAST_COMPLETED=schema_validated
INSTALL_STATE_LAST_FAILED=""
install_state_write INSTALLED
grep -q '"schemaVersionAfter": 91' "$APP_INSTALL_STATE_FILE" || fail "esquema final ausente"

# Transición ilegal nunca reescribe state file.
checksum_before="$(sha256sum "$APP_INSTALL_STATE_FILE")"
if install_state_write INSTALLING 2>/dev/null; then
  fail "permitió INSTALLED -> INSTALLING"
fi
[[ "$(sha256sum "$APP_INSTALL_STATE_FILE")" == "$checksum_before" ]] \
  || fail "transición ilegal modificó estado"

# Secretos creados una vez sobreviven resume y no se regeneran.
install_state_secret_save JWT_SECRET secreto-original
install_state_secret_save JWT_SECRET secreto-distinto
[[ "$(install_state_secret_load JWT_SECRET)" == secreto-original ]] \
  || fail "resume sobrescribió secreto existente"
[[ "$(mode_of "$APP_INSTALL_SECRET_DIR/JWT_SECRET")" == 600 ]] \
  || fail "secreto de resume no es 0600"

# Cleanup elimina solo nombres administrados y conserva artefacto desconocido.
printf 'no tocar' >"$APP_INSTALL_SECRET_DIR/artefacto-desconocido"
install_state_secret_cleanup JWT_SECRET
[[ -f "$APP_INSTALL_SECRET_DIR/artefacto-desconocido" ]] \
  || fail "cleanup borró artefacto de origen desconocido"
[[ -f "$APP_INSTALL_SECRET_DIR/.managed-by-installer" ]] \
  || fail "cleanup abandonó directorio desconocido sin marca"

# Gancho solo funciona en raíz de prueba y cada etapa devuelve interrupción 99.
export APP_INSTALL_TEST_HOOKS=1
for stage in secrets_persisted identity_anchor_written bootstrap_complete \
  ansible_variables_ready ansible_collections_ready provisioning_complete \
  answers_processed final_verification_complete; do
  APP_INSTALL_INTERRUPT_AFTER="$stage"
  set +e
  install_state_test_interrupt "$stage" >/dev/null 2>&1
  status=$?
  set -e
  [[ "$status" == 99 ]] || fail "gancho $stage devolvió $status"
done

INSTALL="$ROOT/deployment/scripts/install.sh"
STATUS="$ROOT/deployment/scripts/status.sh"
for required in NEW BOOTSTRAPPING INSTALLING INSTALLED FAILED_PARTIAL UPGRADING; do
  grep -q "$required" "$ROOT/deployment/scripts/lib/install-state.sh" \
    || fail "estado $required ausente"
done
for stage in secrets_persisted identity_anchor_written bootstrap_complete \
  ansible_variables_ready ansible_collections_ready provisioning_complete \
  answers_processed final_verification_complete schema_validated; do
  grep -q "$stage" "$INSTALL" || fail "install.sh no registra $stage"
done
grep -q 'Instalación parcial' "$STATUS" || fail "status.sh no muestra parcial"
grep -q 'install_state_secret_cleanup' "$INSTALL" || fail "secretos temporales no se limpian"
grep -q 'install_current_schema_version' "$INSTALL" || fail "esquema no se registra"
grep -q 'flock -n 8' "$INSTALL" || fail "install.sh no serializa contra deploy/rollback"

echo "OK: estados, transiciones, resume, secretos, interrupciones y artefactos desconocidos."
