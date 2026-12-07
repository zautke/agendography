#!/usr/bin/env bash
# Run the tracecap verification suite (stdlib-only, no deps).
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
python3 "$DIR/test_tracecap.py"
exec python3 "$DIR/test_hook_protocol.py"
