#!/usr/bin/env bash
set -euo pipefail

# Records a custom CI step result into STANDARDS_REPORT_DIR via `standards report record`.
# Usage:
#   record-gate.sh <gate> <pass-summary> -- <command...>
#   record-gate.sh --record <gate> <exit-code> <start-ms> <pass-summary> [log-file]

now_ms() {
  local ts
  ts=$(date +%s%3N 2>/dev/null || true)
  if [[ "$ts" =~ ^[0-9]+$ ]]; then
    printf '%s\n' "$ts"
  else
    printf '%s000\n' "$(date +%s)"
  fi
}

emit_record() {
  local gate=$1 status=$2 duration_ms=$3 pass_summary=$4 log_file=${5:-}
  local standards_bin="node_modules/.bin/standards"
  if [ -z "${STANDARDS_REPORT_DIR:-}" ] || [ ! -x "$standards_bin" ]; then
    return 0
  fi
  if [ "$duration_ms" -lt 0 ]; then
    duration_ms=0
  fi
  if [ "$status" -eq 0 ]; then
    "$standards_bin" report record \
      --gate "$gate" \
      --status pass \
      --summary "$pass_summary" \
      --duration-ms "$duration_ms" \
      --exit-code 0 || echo "::warning::standards report record failed for $gate"
    return 0
  fi
  local args=(
    report record
    --gate "$gate"
    --status failed
    --summary "failed (exit $status)"
    --duration-ms "$duration_ms"
    --exit-code "$status"
  )
  local excerpt_file=""
  if [ -n "$log_file" ] && [ -s "$log_file" ]; then
    excerpt_file="${log_file}.excerpt"
    tail -n 30 "$log_file" > "$excerpt_file"
    if [ -s "$excerpt_file" ]; then
      args+=(--excerpt-file "$excerpt_file")
    fi
  fi
  "$standards_bin" "${args[@]}" || echo "::warning::standards report record failed for $gate"
  if [ -n "$excerpt_file" ]; then
    rm -f -- "$excerpt_file"
  fi
}

if [ "${1:-}" = "--record" ]; then
  if [ "$#" -lt 5 ] || [ "$#" -gt 6 ]; then
    echo "usage: $0 --record <gate> <exit-code> <start-ms> <pass-summary> [log-file]" >&2
    exit 2
  fi
  gate=$2
  status=$3
  start_ms=$4
  pass_summary=$5
  log_file=${6:-}
  end_ms=$(now_ms)
  emit_record "$gate" "$status" "$((end_ms - start_ms))" "$pass_summary" "$log_file"
  exit "$status"
fi

if [ "$#" -lt 4 ] || [ "$3" != "--" ]; then
  echo "usage: $0 <gate> <pass-summary> -- <command...>" >&2
  exit 2
fi

gate=$1
pass_summary=$2
shift 3

if [ -z "${STANDARDS_REPORT_DIR:-}" ]; then
  exec "$@"
fi

safe_gate=${gate//[^a-zA-Z0-9._-]/_}
tmp_log=$(mktemp "${RUNNER_TEMP:-/tmp}/standards-gate-${safe_gate}.XXXXXX.log")
trap 'rm -f -- "$tmp_log"' EXIT

start_ms=$(now_ms)
set +e
"$@" 2>&1 | tee "$tmp_log"
status=${PIPESTATUS[0]}
set -e
end_ms=$(now_ms)

emit_record "$gate" "$status" "$((end_ms - start_ms))" "$pass_summary" "$tmp_log"
exit "$status"
