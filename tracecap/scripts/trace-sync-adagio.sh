#!/usr/bin/env bash
# Ship largo's Claude Code trace sinks to the adagio TraceDeck host.
#
# largo captures verbatim traces to local JSONL sinks. TraceDeck (the dashboard)
# runs in a container on adagio and reads its sinks through *bind mounts of
# adagio's own filesystem* — bind mounts resolve on the daemon host, so largo's
# files are invisible to it until they are physically copied across.
#
# Two capture planes, two sinks, mapped to TraceDeck's two mounts:
#   legacy   ~/.claude-traces  -> C:/Users/me/.legacy-traces  (/traces/legacy)
#   tracecap ~/traces          -> C:/Users/me/.claude-traces  (/traces/current)
# The plane must match the destination: TraceDeck picks its parser from which
# mount a session came from, so crossing them yields sessions with null cwd.
#
# Transport: tar over SSH into native Windows tar, then remote Docker chmod of
# the shipped files only. Native extraction avoids slow container writes through
# Windows bind mounts. Never `chmod -R` the whole sink: a recursive chmod over
# the bind mount every minute stalled adagio's Docker engine past its watchdog
# timeout and set off Docker + WSL restarts (INC-2026-10-005, 2026-10-24).
#
# Incremental: a per-plane marker file records the last successful sync; only
# files newer than the marker are shipped. First run (no marker) ships the last
# 3 days — the dashboard already holds everything older from prior syncs.
#
# Never deletes on the remote: tar -x only adds/overwrites, and adagio has its
# own sessions in the same sink dirs.

set -euo pipefail

# LaunchAgent PATH omits docker's install dir
export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"

HOST_DEFAULT="adagio"
CONTEXT_DEFAULT=""
STATE_DIR="$HOME/.agents/local/state"

# plane|local source|remote destination (Windows path as the daemon sees it)
PLANES_DEFAULT=(
    "legacy|$HOME/.claude-traces/|C:/Users/me/.legacy-traces"
    "tracecap|$HOME/traces/|C:/Users/me/.claude-traces"
)

Usage() {
    cat <<'EOF'
Usage: trace-sync-adagio.sh [options]

Sync largo's Claude Code trace sinks to the adagio TraceDeck host via the
SSH channel (native Windows tar, then remote container permission repair).

By default both capture planes are synced:
  legacy    ~/.claude-traces -> C:/Users/me/.legacy-traces
  tracecap  ~/traces         -> C:/Users/me/.claude-traces

Options:
  -s, --source PATH     Sync only this local sink (requires --dest)
  -d, --dest PATH       Remote sink path (Windows form, e.g. C:/Users/me/x)
  -H, --host NAME       SSH host (default: adagio)
  -c, --context NAME    Use Docker transport with this context instead
  -f, --full            Ignore markers, ship everything
  -n, --dry-run         List what would transfer, change nothing
  -q, --quiet           Suppress per-run stats
  -h, --help            Show this help

Exit codes: 0 all planes synced, non-zero = last failed transfer.
EOF
}

declare -A ARG=(
    [source]=""
    [dest]=""
    [context]="$CONTEXT_DEFAULT"
    [host]="$HOST_DEFAULT"
    [full]=0
    [dry_run]=0
    [quiet]=0
)

while [[ $# -gt 0 ]]; do
    case "$1" in
        -s|--source)  ARG[source]="$2";  shift 2 ;;
        -d|--dest)    ARG[dest]="$2";    shift 2 ;;
        -c|--context) ARG[context]="$2"; shift 2 ;;
        -H|--host)    ARG[host]="$2";    shift 2 ;;
        -f|--full)    ARG[full]=1;       shift ;;
        -n|--dry-run) ARG[dry_run]=1;    shift ;;
        -q|--quiet)   ARG[quiet]=1;      shift ;;
        -h|--help)    Usage; exit 0 ;;
        *) echo "Unknown argument: $1" >&2; Usage >&2; exit 2 ;;
    esac
done

planes=("${PLANES_DEFAULT[@]}")
if [[ -n "${ARG[source]}" || -n "${ARG[dest]}" ]]; then
    [[ -n "${ARG[source]}" && -n "${ARG[dest]}" ]] || {
        echo "--source and --dest must be given together" >&2; exit 2; }
    planes=("custom|${ARG[source]}|${ARG[dest]}")
fi

mkdir -p "$STATE_DIR"

# Single-runner lock: the LaunchAgent fires every 60s and a full first sync can
# outlive the interval; overlapping runs corrupt each other's marker files.
# A run killed mid-flight (reboot, SIGKILL) leaves the dir behind and every
# later run exits "another sync is running" forever -- so the holder's pid is
# recorded and a lock whose holder is gone is reaped once. (2026-09-18: a
# 2026-08-16 crash wedged the sync for a month exactly this way.)
LOCK="$STATE_DIR/trace-sync.lock"
acquire_lock() {
    mkdir "$LOCK" 2>/dev/null && { echo $$ >"$LOCK/pid"; return 0; }
    local holder
    holder=$(cat "$LOCK/pid" 2>/dev/null || true)
    if [[ -z "$holder" ]] || ! kill -0 "$holder" 2>/dev/null; then
        echo "$(date -u +%FT%TZ) reaping stale lock (holder=${holder:-none})" >&2
        rm -rf "$LOCK"
        mkdir "$LOCK" 2>/dev/null && { echo $$ >"$LOCK/pid"; return 0; }
    fi
    return 1
}
if ! acquire_lock; then
    echo "$(date -u +%FT%TZ) another sync is running, exiting" >&2
    exit 0
fi
trap 'rm -rf "$LOCK"' EXIT

overall=0
for plane in "${planes[@]}"; do
    IFS='|' read -r name src dest <<<"$plane"

    if [[ ! -d "$src" ]]; then
        echo "$(date -u +%FT%TZ) [$name] source sink missing, skipped: $src" >&2
        continue
    fi

    marker="$STATE_DIR/trace-sync-$name.marker"
    # Stamp the window start BEFORE scanning so files written mid-run are
    # picked up next time rather than skipped.
    stamp="$marker.next"
    touch "$stamp"

    if [[ "${ARG[full]}" -eq 1 ]]; then
        find_pred=()
    elif [[ -f "$marker" ]]; then
        find_pred=(-newer "$marker")
    else
        find_pred=(-mtime -3)
    fi

    files="$(cd "$src" && find . -type f "${find_pred[@]}")"
    count="$(printf '%s' "$files" | grep -c . || true)"

    if [[ "$count" -eq 0 ]]; then
        [[ "${ARG[quiet]}" -eq 1 ]] || echo "$(date -u +%FT%TZ) [$name] up to date"
        mv "$stamp" "$marker"
        continue
    fi

    if [[ "${ARG[dry_run]}" -eq 1 ]]; then
        echo "$(date -u +%FT%TZ) [$name] would ship $count file(s):"
        printf '%s\n' "$files"
        rm -f "$stamp"
        continue
    fi

    if [[ -n "${ARG[context]}" ]]; then
        transport=(docker --context "${ARG[context]}" run --rm -i
            -v "$dest:/dst" alpine sh -c
            'cd /dst && tar -xzvf - >/tmp/x; rc=$?; xargs -r chmod a+rX </tmp/x; exit $rc')
    else
        # Encode the literal destination; never interpolate a path as shell code.
        remote_command=$(python3 - "$dest" <<'PY'
import base64, sys
dest = sys.argv[1].replace("'", "''")
command = "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; "
command += f"$p='{dest}'; New-Item -ItemType Directory -Force -Path $p | Out-Null; "
command += "& tar.exe -xzf - -C $p; exit $LASTEXITCODE"
print(base64.b64encode(command.encode('utf-16le')).decode())
PY
        )
        # Second call: stdin is the shipped paths (files + their dirs), NUL-split in the container.
        chmod_command=$(python3 - "$dest" <<'PY'
import base64, sys
dest = sys.argv[1].replace("'", "''")
command = "$ProgressPreference='SilentlyContinue'; "
command += f"& docker run --rm -i -v '{dest}:/dst' alpine sh -c 'cd /dst && tr ''\\n'' ''\\000'' | xargs -0 -r chmod a+rX'; exit $LASTEXITCODE"
print(base64.b64encode(command.encode('utf-16le')).decode())
PY
        )
        transport=(ssh -o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=15
            -o ServerAliveCountMax=3 "${ARG[host]}"
            "powershell -NoProfile -EncodedCommand $remote_command")
    fi

    # adagio.local occasionally fails to resolve mid-transfer; retryable.
    attempts=3
    rc=0
    for i in $(seq "$attempts"); do
        # Active sessions delete files between find and tar; bsdtar reports
        # them ("Cannot stat") but still emits a valid archive. The remote
        # extraction's exit code is the real verdict — take it from PIPESTATUS.
        set +e +o pipefail
        printf '%s\n' "$files" \
            | tar -czf - -C "$src" -T - \
            | "${transport[@]}"
        rc="${PIPESTATUS[2]}"
        if [[ "$rc" -eq 0 && -z "${ARG[context]}" ]]; then
            { printf '%s\n' "$files"; printf '%s\n' "$files" | sed 's|/[^/]*$||' | sort -u; } \
                | ssh -o BatchMode=yes -o ConnectTimeout=8 "${ARG[host]}" \
                    "powershell -NoProfile -EncodedCommand $chmod_command"
            rc=$?
        fi
        set -e -o pipefail
        [[ "$rc" -eq 0 ]] && break
        echo "$(date -u +%FT%TZ) [$name] transfer attempt $i/$attempts failed (rc=$rc)" >&2
        [[ "$i" -lt "$attempts" ]] && sleep 10
    done

    if [[ "$rc" -eq 0 ]]; then
        mv "$stamp" "$marker"
        [[ "${ARG[quiet]}" -eq 1 ]] || echo "$(date -u +%FT%TZ) [$name] shipped $count file(s)"
    else
        rm -f "$stamp"
        overall="$rc"
    fi
done

exit "$overall"
