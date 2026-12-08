#!/usr/bin/env bash
# Prune local Claude Code trace sinks on largo, keeping the adagio mirror whole.
#
# largo is permanently disk-constrained; the two sinks (~/traces and
# ~/.claude-traces) grow without bound and are already mirrored to adagio by
# trace-sync-adagio.sh, which never deletes on either side. Once a session is
# confirmed present on adagio, the local copy is pure duplication.
#
# Safety gates, all of which must pass before a directory is removed:
#   1. The session directory's newest mtime is older than --days.
#   2. A directory of the same name exists in the corresponding remote sink.
#   3. --apply was passed. The default is a dry run.
#
# The remote is never modified. TraceDeck reads the adagio copies, so pruning
# here does not remove anything from the dashboard.

set -uo pipefail

# macOS still ships bash 3.2 (GPLv3), which has no associative arrays: the ARG
# and remote_has tables below parse as indexed arrays and die on the first
# subscript with "days: unbound variable". /usr/bin/env picks that 3.2 up on
# largo, so re-exec under a modern bash before touching them.
if [[ -z "${BASH_VERSINFO[0]:-}" || "${BASH_VERSINFO[0]}" -lt 4 ]]; then
    for _newer in /opt/homebrew/bin/bash /usr/local/bin/bash; do
        [[ -x "$_newer" ]] || continue
        exec "$_newer" "$0" "$@"
    done
    echo "trace-prune-local.sh: needs bash >= 4; found ${BASH_VERSION:-unknown}" >&2
    exit 2
fi

export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"

CONTEXT_DEFAULT="adagio-ssh"
DAYS_DEFAULT=30

declare -A ARG=(
    [days]="$DAYS_DEFAULT"
    [context]="$CONTEXT_DEFAULT"
    [apply]=0
    [quiet]=0
)

# plane|local sink|container path of the same sink as TraceDeck mounts it
PLANES=(
    "tracecap|$HOME/traces|/traces/current"
    "legacy|$HOME/.claude-traces|/traces/legacy"
)

Usage() {
    cat <<'USAGE'
Usage: trace-prune-local.sh [options]

Removes local trace session directories that are older than a cutoff AND
already present in the adagio mirror. Dry run unless --apply is given.

Options:
  -d, --days <n>        Keep sessions touched within the last n days (default: 30)
  -c, --context <name>  Docker context for the remote check (default: adagio-ssh)
  -a, --apply           Actually delete. Without this, only report.
  -q, --quiet           Summary only, no per-session lines
  -h, --help            Show this help

Exit codes:
  0  completed (dry run or apply)
  2  bad usage, or the remote mirror could not be listed (nothing deleted)
USAGE
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        -d|--days)    ARG[days]="${2:-}"; shift 2 ;;
        -c|--context) ARG[context]="${2:-}"; shift 2 ;;
        -a|--apply)   ARG[apply]=1; shift ;;
        -q|--quiet)   ARG[quiet]=1; shift ;;
        -h|--help)    Usage; exit 0 ;;
        *) echo "Unknown argument: $1" >&2; Usage; exit 2 ;;
    esac
done

if ! [[ "${ARG[days]}" =~ ^[0-9]+$ ]]; then
    echo "--days must be a non-negative integer, got: ${ARG[days]}" >&2
    exit 2
fi

log() { [[ "${ARG[quiet]}" -eq 1 ]] || echo "$@"; }

total_candidates=0
total_removed=0
total_bytes=0

for plane in "${PLANES[@]}"; do
    IFS='|' read -r name src remote_path <<<"$plane"

    [[ -d "$src" ]] || { log "[$name] local sink missing, skipped: $src"; continue; }

    # Gate 2 data: the remote sink's session list, read through TraceDeck's own
    # mount so the comparison is against what the dashboard actually serves.
    remote_list=$(timeout 90 docker --context "${ARG[context]}" exec tracedeck-app \
        sh -c "ls -1 $remote_path 2>/dev/null" 2>/dev/null)
    if [[ -z "$remote_list" ]]; then
        echo "[$name] could not list remote sink $remote_path — refusing to prune" >&2
        exit 2
    fi
    declare -A remote_has=()
    while IFS= read -r line; do
        [[ -n "$line" ]] && remote_has["$line"]=1
    done <<<"$remote_list"
    log "[$name] remote holds ${#remote_has[@]} sessions"

    while IFS= read -r dir; do
        [[ -n "$dir" ]] || continue
        id=$(basename "$dir")
        total_candidates=$((total_candidates + 1))
        if [[ -z "${remote_has[$id]:-}" ]]; then
            log "[$name] SKIP (not on remote) $id"
            continue
        fi
        bytes=$(du -sk "$dir" 2>/dev/null | awk '{print $1}')
        bytes=$(( ${bytes:-0} * 1024 ))
        if [[ "${ARG[apply]}" -eq 1 ]]; then
            if rm -rf "$dir"; then
                total_removed=$((total_removed + 1))
                total_bytes=$((total_bytes + bytes))
                log "[$name] removed $id"
            else
                echo "[$name] FAILED to remove $id" >&2
            fi
        else
            total_removed=$((total_removed + 1))
            total_bytes=$((total_bytes + bytes))
            log "[$name] would remove $id"
        fi
    # -mtime +N on the directory alone misses a stale dir holding fresh files,
    # so the newest file inside decides: a session with ANY file newer than the
    # cutoff is kept whole.
    done < <(find "$src" -mindepth 1 -maxdepth 1 -type d -print | while IFS= read -r d; do
        newest=$(find "$d" -type f -newermt "-${ARG[days]} days" -print -quit 2>/dev/null)
        [[ -z "$newest" ]] && echo "$d"
    done)
    unset remote_has
done

verb="would free"
[[ "${ARG[apply]}" -eq 1 ]] && verb="freed"
printf '%s: %d/%d session dirs older than %s days and mirrored; %s %s\n' \
    "$([[ "${ARG[apply]}" -eq 1 ]] && echo apply || echo "dry run")" \
    "$total_removed" "$total_candidates" "${ARG[days]}" \
    "$verb" "$(awk -v b="$total_bytes" 'BEGIN{printf "%.1f GiB", b/1073741824}')"
