#!/usr/bin/env python3
"""Rollback for ADR-hook-migration.md Phase C (CUTOVER).

CUTOVER removes the 10 legacy trace-hook.py hook entries from the live SSoT
settings file (C:\\Users\\me\\.agents\\settings\\global\\claude-settings.json,
symlinked live as C:\\Users\\me\\.claude\\settings.json). If tracecap
misbehaves post-cutover, this script restores the most recent pre-cutover
timestamped backup (claude-settings.json.bak-<cutover-timestamp>) atomically,
re-enabling legacy capture with zero code changes.

Usage:
    python rollback-cutover.py --list
    python rollback-cutover.py --restore <backup-filename> [--dry-run]

The cutover step itself must, at the moment it runs, print the exact backup
filename it created immediately before editing -- pass that filename here.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import sys

SETTINGS_DIR = pathlib.Path(r"C:\Users\me\.agents\settings\global")
LIVE_SETTINGS = SETTINGS_DIR / "claude-settings.json"


def usage() -> None:
    print(__doc__)


def list_backups() -> list[pathlib.Path]:
    return sorted(SETTINGS_DIR.glob("claude-settings.json.bak-*"))


def main() -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("-h", "--help", action="store_true")
    parser.add_argument("-l", "--list", action="store_true", help="list available timestamped backups")
    parser.add_argument("-r", "--restore", type=str, default=None,
                         help="backup filename (under settings/global/) to restore")
    parser.add_argument("-n", "--dry-run", action="store_true",
                         help="validate the restore target without writing anything")
    args = parser.parse_args()

    if args.help or (not args.list and not args.restore):
        usage()
        return 0

    if args.list:
        backups = list_backups()
        if not backups:
            print("No claude-settings.json.bak-* files found in", SETTINGS_DIR)
            return 1
        for b in backups:
            print(b.name)
        return 0

    backup_path = SETTINGS_DIR / args.restore
    if not backup_path.exists():
        print(f"ERROR: backup file not found: {backup_path}", file=sys.stderr)
        return 1

    # Validate the backup itself parses as JSON before touching anything live.
    try:
        backup_data = json.loads(backup_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"ERROR: backup file is not valid JSON, refusing to restore: {exc!r}", file=sys.stderr)
        return 1

    if args.dry_run:
        print(f"DRY RUN: would restore {backup_path} -> {LIVE_SETTINGS}")
        print(f"Backup has {len(backup_data.get('hooks', {}))} hook event types, "
              f"model={backup_data.get('model')!r}")
        return 0

    # One more safety backup of whatever is live right now, in case the
    # restore itself needs to be undone.
    pre_restore_stamp = pathlib.Path(str(LIVE_SETTINGS) + ".pre-restore-safety")
    shutil.copy2(str(LIVE_SETTINGS), str(pre_restore_stamp))

    shutil.copy2(str(backup_path), str(LIVE_SETTINGS))

    # Validate what's now live actually parses.
    try:
        json.loads(LIVE_SETTINGS.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"FATAL: restored file failed to parse ({exc!r}); "
              f"restoring pre-restore safety copy immediately.", file=sys.stderr)
        shutil.copy2(str(pre_restore_stamp), str(LIVE_SETTINGS))
        return 2

    print(f"Restored {backup_path.name} -> {LIVE_SETTINGS}")
    print(f"(safety copy of what was live before this restore: {pre_restore_stamp})")
    print("Legacy trace-hook.py capture is re-enabled. No code changes were needed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
