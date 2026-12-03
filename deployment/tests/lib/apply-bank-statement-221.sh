#!/usr/bin/env bash
# Sourced only by disposable PostgreSQL test runners after restoring 219.
apply_bank_statement_221() {
  local url="$1" root="$2" phase cycle
  local collection_dir="${BANK_STATEMENT_220_DIR:-$root/database/staged/r24c-220}"
  for phase in preflight upgrade verify; do
    psql "$url" -Xq -v ON_ERROR_STOP=1 -f "$collection_dir/algocredito_${phase}_220_collection_methodology.sql" || return
  done
  for cycle in 1 2; do
    for phase in preflight upgrade verify; do
      psql "$url" -Xq -v ON_ERROR_STOP=1 -f "$root/database/staged/r24d-221/algocredito_${phase}_221_integral_bank_statements.sql" || return
    done
  done
}

apply_report_obligation_222() {
  local url="$1" root="$2" phase
  apply_bank_statement_221 "$url" "$root" || return
  for phase in preflight upgrade verify; do
    psql "$url" -Xq -v ON_ERROR_STOP=1 -f "$root/database/staged/r24c-222/algocredito_${phase}_222_obligation_evidence.sql" || return
  done
}
