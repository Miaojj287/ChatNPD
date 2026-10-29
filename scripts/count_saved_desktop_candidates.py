#!/usr/bin/env python3
"""Count recent desktop chat IDs in the selected independent client profile."""
import json
import shutil
from pathlib import Path
import sys
import tempfile
import uuid


def read_recent_desktop_ids(source, home, limit=5):
    """Read IDs from a stable private copy; leave source SQLite sidecars untouched."""
    source, home = Path(source).resolve(), Path(home).resolve()
    if not source.is_dir():
        raise OSError('Bundled Bridge source is missing')
    databases = sorted(home.glob('state_*.sqlite'),
                       key=lambda path: path.stat().st_mtime_ns, reverse=True)
    if not databases:
        return 'no-database', []
    if str(source) not in sys.path:
        sys.path.insert(0, str(source))
    from bridge.features.sessions.store import SessionStore, StoreUnavailable
    try:
        database = databases[0]
        siblings = [database, Path(str(database) + '-wal'),
                    Path(str(database) + '-shm')]
        def fingerprint():
            result = []
            for item in siblings:
                try:
                    info = item.lstat()
                except FileNotFoundError:
                    result.append(None)
                    continue
                if not item.is_file() or item.is_symlink():
                    raise OSError('Session database contains an unexpected path')
                result.append((info.st_dev, info.st_ino, info.st_size,
                               info.st_mtime_ns, info.st_ctime_ns))
            return result
        before = fingerprint()
        with tempfile.TemporaryDirectory(prefix='rea-desktop-candidates-') as temporary:
            copied_home = Path(temporary)
            # SQLite may update a WAL database's shared-memory sidecar even
            # with mode=ro. Query only a private copy, then recheck the source.
            shutil.copyfile(database, copied_home / database.name)
            (copied_home / database.name).chmod(0o600)
            if before[1] is not None:
                wal = copied_home / (database.name + '-wal')
                shutil.copyfile(siblings[1], wal)
                wal.chmod(0o600)
            if fingerprint() != before:
                raise OSError('Session database changed during snapshot')
            rows = SessionStore(copied_home, source='desktop').list(
                limit=limit, source='desktop')
            if fingerprint() != before:
                raise OSError('Session database changed during query')
    except (OSError, StoreUnavailable):
        return 'database-unavailable', []
    candidates = []
    for row in rows:
        try:
            identifier = str(uuid.UUID(row['id']))
        except (KeyError, TypeError, ValueError):
            continue
        if identifier not in candidates:
            candidates.append(identifier)
    return 'ready', candidates


def main():
    if len(sys.argv) != 3:
        raise SystemExit('Expected bundled Bridge source path and profile home')
    status, candidates = read_recent_desktop_ids(sys.argv[1], sys.argv[2])
    count = len(candidates) if status == 'ready' else (
        0 if status == 'no-database' else None)
    print(json.dumps({'status': status, 'recentDesktopCandidates': count}))


if __name__ == '__main__':
    main()
