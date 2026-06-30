#!/usr/bin/env bash
# Run the tracecap verification suite (stdlib-only, no deps).
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec python3 "$DIR/test_tracecap.py"
