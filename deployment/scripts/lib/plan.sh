# shellcheck shell=bash
# `deploy.sh --plan`: qué se desplegaría, sin cambiar nada.
#
# Solo lee: el layout (por componente o el anterior, sin adoptarlo), los
# manifests de los releases activos, el árbol de fuentes o el artifact indicado
# (su SHA-256 y su manifest), la versión de esquema en schema_migrations y la
# huella de plataforma que registró install.sh. No toma el cerrojo, no compila,
# no escribe archivos, no migra, no reinicia ni recarga nada.
#
# Se carga desde deploy.sh, que ya trae identity, release, artifact, layout,
# compatibility, platform/* y components/*.

plan_active_release() {
  local component="$1"
  case "$(app_layout_state)" in
    component)
      if [[ "$component" == database ]]; then
        readlink -f "$(app_layout_database_applied)" 2>/dev/null || true
      else
        app_layout_current "$component"
      fi ;;
    legacy) app_layout_legacy_release ;;
  esac
}

# Huella de código del componente activo, o `-`.
plan_recorded_source_hash() {
  local component="$1" active metadata field
  active="$(plan_active_release "$component")"
  [[ -n "$active" ]] || { printf -- '-'; return 0; }
  if [[ "$(app_layout_state)" == legacy ]]; then
    metadata="$active/.release.json"
    field="${component}SourceHash"
  elif [[ "$component" == database ]]; then
    [[ -f "$active.source-hash" ]] && cat "$active.source-hash" || printf -- '-'
    return 0
  else
    metadata="$(app_layout_metadata_path "$component" "$active")"
    field="sourceHash"
  fi
  python3 -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get(sys.argv[2]) or "-")
except Exception: print("-")' "$metadata" "$field"
}

plan_row() {
  printf '  %-11s %-11s %s\n' "$1:" "$2" "$3"
}

app_deploy_plan() {
  local state applied planned_schema component decision reason
  local -a actions=()
  local any_change=false

  state="$(app_layout_state)"
  [[ "$state" != empty ]] || fail "No existe instalación estable. Usa install.sh primero."
  if [[ -r "$APP_ENV" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$APP_ENV"
    set +a
  fi
  applied="$(platform_postgresql_schema_version 2>/dev/null || true)"
  [[ "$applied" =~ ^[0-9]+$ ]] || applied=""
  planned_schema="$applied"

  echo "Plan de despliegue: $TARGET${ARTIFACT:+ con ${ARTIFACT##*/}}"
  echo "  (solo lectura: no se compila, no se migra, no se reinicia nada)"
  [[ "$state" == legacy ]] \
    && echo "  Layout anterior: el primer deploy o rollback lo adoptará (copia, sin modificarlo)."
  echo "  PostgreSQL aplicado: esquema ${applied:-desconocido}"
  echo

  # --- Database (va primero: el backend se evalúa contra el esquema final) ---
  local db_latest="" db_decision="NO" db_reason="no solicitado"
  if deploys database; then
    if [[ -n "$ARTIFACT" ]]; then
      local db_fields
      db_fields="$(app_artifact_verify "$ARTIFACT" database)" || fail "El artifact ${ARTIFACT##*/} no es válido."
      IFS='|' read -r _ _ _ _ _ _ db_latest _ <<< "$db_fields"
    else
      db_latest="$(app_release_schema_version "$PROJECT_ROOT/database" 2>/dev/null || true)"
    fi
    if [[ -z "$db_latest" || -z "$applied" ]]; then
      db_decision="DESCONOCIDO"; db_reason="no se pudo comparar (código ${db_latest:-?}, base ${applied:-?})"
    elif ((applied < db_latest)); then
      db_decision="YES"; db_reason="migraciones pendientes: $applied → $db_latest (con respaldo previo)"
      planned_schema="$db_latest"
      actions+=("respaldar PostgreSQL y /etc/$APP_SLUG" "migrar $applied → $db_latest" "verify database")
    elif ((applied > db_latest)); then
      db_decision="NO"; db_reason="ADVERTENCIA: la base ($applied) está por delante del código ($db_latest)"
    else
      db_decision="NO"; db_reason="esquema al día ($applied)"
    fi
  fi
  [[ "$db_decision" == YES ]] && any_change=true

  # --- Frontend y backend ---------------------------------------------------
  local fe_decision="NO" fe_reason="no solicitado" be_decision="NO" be_reason="no solicitado"
  for component in frontend backend; do
    deploys "$component" || continue
    local active_id changed=false new_id="" minimum="" maximum=""
    active_id="$(basename "$(plan_active_release "$component")")"
    if [[ -n "$ARTIFACT" ]]; then
      local fields
      fields="$(app_artifact_verify "$ARTIFACT" "$component")" || fail "El artifact ${ARTIFACT##*/} no es válido."
      IFS='|' read -r _ new_id _ _ minimum maximum _ _ <<< "$fields"
      [[ "$(app_layout_state)" == component && "$new_id" == "$active_id" ]] || changed=true
    else
      if [[ "$("${component}_source_hash")" != "$(plan_recorded_source_hash "$component")" ]]; then
        changed=true
      fi
      if [[ "$component" == backend ]]; then
        minimum="$(app_release_schema_version "$PROJECT_ROOT/database" 2>/dev/null || true)"
        maximum="$minimum"
      fi
    fi
    if [[ "$changed" == true ]]; then
      decision="YES"
      reason="activo ${active_id:-ninguno}${new_id:+ → $new_id}"
      [[ -n "$new_id" ]] || reason="$reason; el código cambió"
      if [[ "$component" == backend ]]; then
        local verdict
        verdict="$(app_schema_verdict "$minimum" "$maximum" "$planned_schema")"
        if [[ "$verdict" != COMPATIBLE ]]; then
          decision="BLOQUEADO"
          reason="$(app_schema_explain "$verdict" "$minimum" "$maximum" "$planned_schema")"
          [[ "$verdict" == NEEDS_DATABASE ]] \
            && reason="$reason; antes: deploy.sh database (o deploy.sh all)"
        else
          reason="$reason; esquema $(app_schema_explain "$verdict" "$minimum" "$maximum" "$planned_schema")"
        fi
      fi
      if [[ "$decision" == YES ]]; then
        any_change=true
        [[ -n "$ARTIFACT" ]] || actions+=("build $component (build-artifact.sh como $BUILD_USER)")
        actions+=("deploy $component" "verify $component")
      fi
    else
      decision="NO"; reason="sin cambios respecto al activo (${active_id:-?})"
      if [[ "$component" == backend && "$planned_schema" != "$applied" ]]; then
        local current_min current_max current_verdict
        IFS='|' read -r current_min current_max <<< "$(app_schema_range_of "$(app_layout_active_backend_metadata)")"
        current_verdict="$(app_schema_verdict "$current_min" "$current_max" "$planned_schema")"
        [[ "$current_verdict" == COMPATIBLE ]] \
          || reason="ADVERTENCIA: tras migrar, el backend activo quedaría incompatible ($(app_schema_explain "$current_verdict" "$current_min" "$current_max" "$planned_schema"))"
      fi
    fi
    if [[ "$component" == frontend ]]; then fe_decision="$decision"; fe_reason="$reason"; fi
    if [[ "$component" == backend ]]; then be_decision="$decision"; be_reason="$reason"; fi
  done

  # all respalda y reconcilia privilegios siempre que despliega algo.
  if [[ "$TARGET" == all && "$db_decision" != YES && "$any_change" == true ]]; then
    actions=("respaldar PostgreSQL y reconciliar privilegios (all)" "${actions[@]}")
  fi

  # --- Deployment -------------------------------------------------------------
  local dep_decision="NO" dep_reason="no solicitado"
  if deploys deployment; then
    local dep_id active_dep
    local dep_fields
    dep_fields="$(app_artifact_verify "$ARTIFACT" deployment)" || fail "El artifact ${ARTIFACT##*/} no es válido."
    IFS='|' read -r _ dep_id _ _ _ _ _ _ <<< "$dep_fields"
    active_dep="$(basename "$(app_layout_current deployment 2>/dev/null)")"
    if [[ "$dep_id" == "$active_dep" ]]; then
      dep_reason="sin cambios ($dep_id)"
    else
      dep_decision="YES"; dep_reason="activo ${active_dep:-ninguno} → $dep_id"
      actions+=("activar deployment $dep_id" "actualizar scripts en $APP_LIB_DIR")
      any_change=true
    fi
  fi

  # --- Plataforma: nunca la aplica deploy.sh ------------------------------------
  local platform_decision platform_reason recorded
  recorded="$(python3 -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get("platformHash") or "")
except Exception: print("")' "$APP_LAYOUT_ROOT/shared/platform.json")"
  if [[ -z "$recorded" ]]; then
    platform_decision="DESCONOCIDO"
    platform_reason="install.sh aún no registró su huella; compara con install.sh --dry-run"
  elif [[ "$recorded" == "$(app_platform_hash "$DEPLOYMENT_ROOT")" ]]; then
    platform_decision="NO"; platform_reason="Ansible y plantillas iguales a los aplicados"
  else
    platform_decision="YES"
    platform_reason="Ansible o plantillas cambiaron desde el último install.sh"
    actions+=("plataforma (fuera de deploy.sh): sudo ./deployment/scripts/install.sh --answers $APP_ETC_DIR/install.answers")
  fi

  plan_row Frontend "$fe_decision" "$fe_reason"
  plan_row Backend "$be_decision" "$be_reason"
  plan_row Database "$db_decision" "$db_reason"
  deploys deployment && plan_row Deployment "$dep_decision" "$dep_reason"
  plan_row Platform "$platform_decision" "$platform_reason"
  echo
  if ((${#actions[@]} == 0)); then
    echo "Acciones: ninguna."
  else
    echo "Acciones:"
    printf '  - %s\n' "${actions[@]}"
  fi
  echo
  echo "No se ha modificado nada."
}
