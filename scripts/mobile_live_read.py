#!/usr/bin/env python3
"""Read one already loaded trial desktop thread through its verified IPC owner.

The report contains only protocol state and counts. This script never starts a
desktop process, opens a deep link, or sends a turn or approval decision.
"""
import argparse
import json
import runpy
import stat
import sys
import threading
import uuid
from pathlib import Path


def probe_thread(ipc, thread_id, timeout=7):
    """Broadcast-follow like Bridge desktop sessions; return the first snapshot."""
    from bridge.clients.codex.ipc import IPCError
    from bridge.features.sessions.model import ordered_turns, pending_requests
    observed = {}
    ready = threading.Event()

    def on_event(message):
        if ready.is_set():
            return
        if (message.get('type') != 'broadcast' or
                message.get('method') != 'thread-stream-state-changed' or
                message.get('version') != 11):
            return
        params = message.get('params') or {}
        change = params.get('change') or {}
        state = change.get('conversationState')
        if (params.get('hostId') != 'local' or
                params.get('conversationId') != thread_id or
                change.get('type') != 'snapshot' or
                not isinstance(state, dict) or state.get('id') != thread_id):
            return
        source = message.get('sourceClientId')
        if not isinstance(source, str) or not source:
            return
        runtime = state.get('threadRuntimeStatus') or {}
        if not isinstance(runtime, dict):
            return
        try:
            turns = ordered_turns(state)
            requests = pending_requests(state)
        except (ValueError, KeyError, TypeError, AttributeError):
            return
        observed['revision'] = change.get('revision')
        observed['owner'] = source
        observed['runtime'] = runtime.get('type')
        observed['turns'] = len(turns)
        observed['pendingRequests'] = len(requests)
        ready.set()

    ipc.on_event = on_event
    ipc.connect()
    try:
        # Desktop-origin chats may answer a follow even when owner discovery is
        # unavailable. The bundled Bridge uses this route in _attach().
        ipc.follow(thread_id, None, enabled=True)
        try:
            if not ready.wait(timeout):
                return None
            if type(observed.get('revision')) is not int or observed['revision'] < 0:
                raise ValueError('Desktop snapshot revision is invalid')
            return {key: observed[key] for key in
                    ('revision', 'runtime', 'turns', 'pendingRequests')}
        finally:
            try:
                ipc.follow(thread_id, None, enabled=False)
            except IPCError:
                pass
    finally:
        ipc.close()


def recent_desktop_threads(home, limit=5):
    """Select saved desktop IDs only; no title or message text leaves the process."""
    from count_saved_desktop_candidates import read_recent_desktop_ids
    # install_adapter has already inserted the verified bundled Bridge root.
    from bridge.features.sessions import store as session_store
    source = Path(session_store.__file__).resolve().parents[3]
    status, candidates = read_recent_desktop_ids(source, home, limit=limit)
    return candidates if status == 'ready' else []


def first_live_thread(socket_path, candidates, timeout=2):
    from bridge.clients.codex.ipc import DesktopIPC
    for candidate in candidates:
        snapshot = probe_thread(DesktopIPC(socket_path), candidate, timeout=timeout)
        if snapshot is not None:
            return candidate, snapshot
    return None, None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True)
    parser.add_argument('--profile', choices=('user', 'test'), required=True)
    selected = parser.add_mutually_exclusive_group(required=True)
    selected.add_argument('--thread')
    selected.add_argument('--recent', action='store_true')
    args = parser.parse_args()
    thread_id = str(uuid.UUID(args.thread)) if args.thread else None
    adapter_path = args.app / 'Contents/Resources/rea-mobile-remote/bridge_v18_compat.py'
    adapter = runpy.run_path(str(adapter_path))
    target = adapter['identity'](args.app)
    home = adapter['profile_home'](args.profile)
    socket_path = adapter['install_adapter'](target, home)
    before = adapter['status'](target, home, socket_path)
    if not before['readyForSameSession']:
        print(json.dumps({'status': 'owner-unavailable', 'snapshotReceived': False,
                          'ipcConnected': False, 'guiLaunched': False}))
        return

    socket_before = socket_path.lstat()
    if not stat.S_ISSOCK(socket_before.st_mode):
        raise RuntimeError('Desktop IPC path changed before the probe')
    owners_before = adapter['socket_owner_pids'](socket_path)
    if not owners_before & set(before['appkitVerifiedPids']):
        raise RuntimeError('Desktop IPC socket owner changed before the probe')

    candidates = (recent_desktop_threads(home) if args.recent
                  else [thread_id])
    if not candidates:
        print(json.dumps({'status': 'saved-thread-unavailable',
                          'snapshotReceived': False, 'ipcConnected': False,
                          'guiOwnerVerified': True, 'guiLaunched': False}))
        return

    selected_id, snapshot = first_live_thread(
        socket_path, candidates, timeout=2 if args.recent else 7)
    after = adapter['status'](target, home, socket_path)
    socket_after = socket_path.lstat()
    owners_after = adapter['socket_owner_pids'](socket_path)
    if (not after['readyForSameSession'] or
            (socket_before.st_dev, socket_before.st_ino) !=
                (socket_after.st_dev, socket_after.st_ino) or
            not owners_before & owners_after &
                set(before['appkitVerifiedPids']) & set(after['appkitVerifiedPids'])):
        raise RuntimeError('Desktop GUI socket owner changed during the probe')
    if snapshot is None:
        print(json.dumps({'status': 'snapshot-unavailable',
                          'snapshotReceived': False, 'ipcConnected': True,
                          'guiOwnerVerified': True, 'guiLaunched': False,
                          'candidatesChecked': len(candidates)}))
        return
    print(json.dumps({'status': 'live-thread-snapshot',
                      'snapshotReceived': True, 'ipcConnected': True,
                      'guiOwnerVerified': True, 'guiLaunched': False,
                      'threadId': selected_id,
                      **snapshot}))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, TimeoutError, RuntimeError) as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(2) from None
