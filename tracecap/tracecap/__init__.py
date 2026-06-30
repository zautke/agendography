"""tracecap — full verbatim trace capture for Claude Code.

A hook-driven, never-blocking observer that streams a verbatim record of a
Claude Code session (main transcript + sub-agent sidechains + the surrounding
persisted artifacts) to an append-only JSONL sink outside the repo.

The package is intentionally stdlib-only so it runs in any ephemeral container
without an install step. See docs/trace-capture.md for the design.
"""

__all__ = ["config", "schema", "writer", "discover", "tailer", "poacher"]
__version__ = "1"
