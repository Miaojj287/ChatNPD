#!/usr/bin/env python3
"""Bind codex-mobile-bridge to one verified V18 standalone Codex bundle.

The extracted upstream tree is imported read-only. This process changes only
its own in-memory discovery and local IPC connection policy.
"""
import argparse
import hashlib
import json
import os
import re
import plistlib
import runpy
import stat
import struct
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse, parse_qsl, urlencode


HERE = Path(__file__).resolve().parent
REPO = HERE
BASE = HERE.parents[2].parent
BRIDGE_SOURCE = HERE / 'codex-mobile-bridge-extracted'
DEFAULT_APP = HERE.parents[2]
EXPECTED_BUNDLES = {
    'ChatNPD.app': {
        'asar': 'd7bf15e3973b7af9e087b5cc758f688927b3a651880fcc0bcf150caf2d26ab94',
        'electronPrefix': '4df46a335c5769a0041f673ca56412c80d776425039982efb6a00cd665a26e47',
        'cli': '3ea20787e106af94573d3d6c19480aed93a1334b0dd32b6b04e2f780ce82cf4b',
        'entry': 'ChatNPD',
        'runtime': 'ChatGPT',
        'launcher': '78b2beddbca27b6571944f905ca7b679c71e1c6e30c95d98d50a42d4cdd115f8',
    },
}
BRIDGE_SOURCE_TREE_SHA256 = 'b58106d31a787a05e0b2d81a0d760b43fc3a0789929d3620d4810110b7978482'
CHAT_HISTORY_ADAPTER_SHA256 = '051a0b3c01775b4f5411c23a8279f6929ac5b8c0359293be0904def0a227545d'


class CompatibilityError(RuntimeError):
    pass


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def digest_unsigned_executable(executable):
    result = subprocess.run(['/usr/bin/otool', '-l', str(executable)],
                            capture_output=True, text=True, timeout=10, check=True)
    matches = re.findall(r'cmd LC_CODE_SIGNATURE\s+cmdsize 16\s+dataoff (\d+)\s+datasize (\d+)',
                         result.stdout)
    if len(matches) != 1:
        raise CompatibilityError('Electron signature range is ambiguous')
    offset, size = (int(value) for value in matches[0])
    if offset + size != executable.stat().st_size:
        raise CompatibilityError('Electron signature range does not cover the file tail')
    value = hashlib.sha256()
    with executable.open('rb') as stream:
        remaining = offset
        while remaining:
            block = stream.read(min(1024 * 1024, remaining))
            if not block:
                raise CompatibilityError('Electron executable ended before signature')
            value.update(block)
            remaining -= len(block)
    return value.hexdigest()


def digest_launcher_code(executable):
    # The launcher's ad-hoc signature seals this adapter as an app resource.
    # Bind its machine code while excluding the signature to avoid a cycle.
    data = bytearray(executable.read_bytes())
    if len(data) > 1024 * 1024 or len(data) < 32 or struct.unpack_from('<I', data)[0] != 0xfeedfacf:
        raise CompatibilityError('Launcher Mach-O identity is unsupported')
    count, command_bytes = struct.unpack_from('<II', data, 16)
    offset, signature, linkedit = 32, None, None
    if count > 256 or 32 + command_bytes > len(data):
        raise CompatibilityError('Launcher load commands are invalid')
    for _ in range(count):
        command, size = struct.unpack_from('<II', data, offset)
        if size < 8 or offset + size > 32 + command_bytes:
            raise CompatibilityError('Launcher load commands are invalid')
        if command == 0x1d:
            if size != 16 or signature is not None:
                raise CompatibilityError('Launcher signature range is ambiguous')
            signature = struct.unpack_from('<II', data, offset + 8)
            data[offset + 8:offset + 16] = bytes(8)
        if command == 0x19 and data[offset + 8:offset + 24].split(bytes(1))[0] == b'__LINKEDIT':
            if size < 72 or linkedit is not None:
                raise CompatibilityError('Launcher linkedit range is invalid')
            linkedit = offset
        offset += size
    if offset != 32 + command_bytes or signature is None or signature[0] + signature[1] != len(data):
        raise CompatibilityError('Launcher signature range is invalid')
    if linkedit is None:
        raise CompatibilityError('Launcher linkedit range is missing')
    file_offset = struct.unpack_from('<Q', data, linkedit + 40)[0]
    unsigned_size = signature[0] - file_offset
    if unsigned_size < 0:
        raise CompatibilityError('Launcher signature overlaps load metadata')
    struct.pack_into('<Q', data, linkedit + 48, unsigned_size)
    struct.pack_into('<Q', data, linkedit + 32, (unsigned_size + 4095) & ~4095)
    return hashlib.sha256(data[:signature[0]]).hexdigest()


def source_tree_digest(root):
    value = hashlib.sha256()
    files = []
    for item in root.rglob('*'):
        if item.is_symlink():
            raise CompatibilityError('Bridge source contains an unexpected symlink')
        if item.is_file():
            files.append((item.relative_to(root).as_posix(), item))
    for relative, item in sorted(files):
        name = relative.encode('utf-8')
        content = item.read_bytes()
        value.update(len(name).to_bytes(4, 'big'))
        value.update(name)
        value.update(len(content).to_bytes(8, 'big'))
        value.update(content)
    return value.hexdigest()


def identity(app):
    if not app.is_absolute() or app.name not in EXPECTED_BUNDLES:
        raise CompatibilityError('Explicit absolute pinned local-model .app path required')
    selected_name = app.name
    app = app.resolve(strict=True)
    if app.name != selected_name:
        raise CompatibilityError('Selected local-model .app path resolves to another bundle')
    expected = EXPECTED_BUNDLES[selected_name]
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    if info.get('CFBundleIdentifier') != 'com.miaoyijun.chatnpd' or info.get('CFBundleExecutable') != expected['entry']:
        raise CompatibilityError('V18 bundle metadata changed')
    if expected['entry'] == 'ChatNPD':
        launcher = app / 'Contents/MacOS/ChatNPD'
        if not launcher.is_file() or digest_launcher_code(launcher) != expected['launcher']:
            raise CompatibilityError('ChatNPD launcher identity mismatch')
    elif expected['entry'] != 'Electron' or expected['launcher'] is not None:
        raise CompatibilityError('Unsupported application entry identity')
    runtime = expected['runtime']
    if runtime not in ('Electron', 'ChatGPT') or info.get('ChatNPDRuntimeExecutable', 'Electron') != runtime:
        raise CompatibilityError('ChatNPD runtime entry identity mismatch')
    if runtime == 'ChatGPT' and expected['entry'] != 'ChatNPD':
        raise CompatibilityError('Original host requires the independent ChatNPD entry')
    executable = app / 'Contents/MacOS' / runtime
    asar = app / 'Contents/Resources/app.asar'
    cli = app / 'Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
    for label, item in [('electron', executable), ('asar', asar), ('cli', cli)]:
        if not item.is_file():
            raise CompatibilityError(app.name + ' ' + label + ' is missing')
        observed = (digest_unsigned_executable(item) if label == 'electron'
                    else digest(item))
        pinned = expected['electronPrefix'] if label == 'electron' else expected[label]
        if observed != pinned:
            raise CompatibilityError(app.name + ' ' + label + ' identity mismatch')
    subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(app)],
                   capture_output=True, text=True, timeout=20, check=True)
    return {'app': app, 'executable': executable, 'asar': asar, 'cli': cli,
            'version': str(info.get('CFBundleShortVersionString', ''))}


def profile_home(profile):
    if profile == 'user':
        return Path.home() / 'Library/Application Support/Codex Local/codex-home'
    if profile == 'test':
        return Path('/tmp').resolve() / ('rea-codex-current-local-' + str(os.getuid())) / 'codex-home'
    raise CompatibilityError('Unknown local model profile')


def socket_owner_pids(socket_path):
    try:
        completed = subprocess.run(['lsof', '-nP', '-U', '-F', 'pfn', str(socket_path)],
                                   capture_output=True, text=True, timeout=4, check=False)
    except (FileNotFoundError, subprocess.TimeoutExpired) as exc:
        raise CompatibilityError('Cannot verify IPC socket owner with lsof') from exc
    if completed.returncode not in (0, 1):
        raise CompatibilityError('IPC socket owner query failed')
    current = None
    owners = set()
    for line in completed.stdout.splitlines():
        if line.startswith('p') and line[1:].isdigit():
            current = int(line[1:])
        elif line.startswith('n') and line[1:] == str(socket_path) and current is not None:
            owners.add(current)
    return owners


def permit_socket(path, expected_socket, target_pids, socket_owners):
    return (Path(path) == expected_socket and bool(target_pids) and
            bool(set(target_pids) & set(socket_owners)))


def appkit_desktop_pids(target, candidates):
    """Require macOS GUI registration in addition to executable path and socket ownership.

    ELECTRON_RUN_AS_NODE uses the same signed executable and can own a Unix
    socket, but does not register a running application with AppKit.
    """
    candidates = sorted(set(candidates))
    if not candidates:
        return []
    if len(candidates) > 16 or any(type(pid) is not int or pid <= 0 for pid in candidates):
        raise CompatibilityError('Unexpected desktop process inventory')
    script = '''function run(argv) {
  ObjC.import('AppKit');
  const rows = [];
  for (const value of argv) {
    const pid = Number(value);
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    rows.push({pid, found: !app.isNil(),
      executable: app.isNil() || app.executableURL.isNil() ? null : ObjC.unwrap(app.executableURL.path),
      bundleURL: app.isNil() || app.bundleURL.isNil() ? null : ObjC.unwrap(app.bundleURL.path),
      bundleId: app.isNil() || app.bundleIdentifier.isNil() ? null : ObjC.unwrap(app.bundleIdentifier),
      activationPolicy: app.isNil() ? null : Number(app.activationPolicy)});
  }
  return JSON.stringify(rows);
}'''
    try:
        observed = subprocess.run(['/usr/bin/osascript', '-l', 'JavaScript', '-e', script,
                                   *map(str, candidates)], capture_output=True, text=True,
                                  timeout=8, check=True)
        rows = json.loads(observed.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise CompatibilityError('Cannot verify desktop AppKit process identity') from exc
    if not isinstance(rows, list) or len(rows) != len(candidates):
        raise CompatibilityError('Desktop AppKit process inventory is incomplete')
    verified = []
    for pid, row in zip(candidates, rows):
        if not isinstance(row, dict) or row.get('pid') != pid:
            raise CompatibilityError('Desktop AppKit process inventory changed')
        if (row.get('found') is True and row.get('bundleId') == 'com.miaoyijun.chatnpd'
                and row.get('activationPolicy') in (0, 1)
                and isinstance(row.get('executable'), str)
                and isinstance(row.get('bundleURL'), str)
                and Path(row['executable']).resolve() == target['executable']
                and Path(row['bundleURL']).resolve() == target['app']):
            verified.append(pid)
    return verified


def verified_desktop_pids(target, codex_home):
    from bridge.clients.desktop_app import DesktopApp
    candidates = DesktopApp(target['executable'], codex_home).processes()
    return appkit_desktop_pids(target, candidates)


def install_adapter(target, codex_home):
    if not BRIDGE_SOURCE.is_dir():
        raise CompatibilityError('Extracted Bridge source missing')
    if source_tree_digest(BRIDGE_SOURCE) != BRIDGE_SOURCE_TREE_SHA256:
        raise CompatibilityError('Pinned Bridge source tree SHA-256 mismatch')
    sys.path.insert(0, str(BRIDGE_SOURCE))
    from bridge.platforms.macos import discovery as macos
    from bridge.clients.desktop_app import DesktopApp
    from bridge.clients.codex import transport
    from bridge.features.sessions import create as session_create

    original_bundle = macos.bundle
    original_candidates = macos.candidates
    original_connect = transport.connect_stream
    socket_path = codex_home / 'ipc/ipc.sock'

    def selected_bundle(path, identifier):
        if identifier == 'com.openai.codex' and Path(path).resolve() == target['app']:
            # Only this already hashed explicit bundle is admitted.
            return {'application': str(target['app']), 'executable': str(target['executable']),
                    'version': target['version']}
        return original_bundle(path, identifier)

    def selected_candidates(app_names, roots):
        if 'Codex' in app_names or 'ChatGPT' in app_names:
            yield target['app']
        yield from original_candidates(app_names, roots)

    def checked_connect(path, timeout=5):
        if Path(path) != socket_path:
            raise OSError('Unexpected desktop IPC path for selected V18 profile')
        identity(target['app'])
        try:
            mode = socket_path.lstat().st_mode
        except FileNotFoundError as exc:
            raise OSError('Selected V18 IPC socket is missing') from exc
        if not stat.S_ISSOCK(mode):
            raise OSError('Selected V18 IPC path is not a socket')
        pids = verified_desktop_pids(target, codex_home)
        owners = socket_owner_pids(socket_path)
        if not permit_socket(path, socket_path, pids, owners):
            raise OSError('Selected V18 desktop does not own this IPC socket')
        stream = original_connect(path, timeout)
        if not permit_socket(path, socket_path,
                             verified_desktop_pids(target, codex_home),
                             socket_owner_pids(socket_path)):
            stream.close()
            raise OSError('Selected V18 IPC owner changed during connection')
        return stream

    macos.bundle = selected_bundle
    macos.candidates = selected_candidates
    transport.connect_stream = checked_connect
    def selected_desktop_navigation(url):
        # Called only by explicit open/create/fork actions, never status/follow.
        # Select the verified bundle rather than the system's codex:// owner.
        parts = urlparse(url)
        if (parts.scheme != 'codex' or parts.netloc != 'threads' or parts.fragment
                or parts.username or parts.password):
            raise session_create.CreationError('不支持此桌面导航')
        segments = parts.path.split('/')
        if len(segments) != 2 or not segments[1]:
            raise session_create.CreationError('桌面聊天地址无效')
        query = parse_qsl(parts.query, keep_blank_values=True)
        if segments[1] == 'new':
            if len(query) != 1 or query[0][0] != 'path' or not Path(query[0][1]).is_dir():
                raise session_create.CreationError('项目目录无效')
        else:
            import uuid
            try:
                if str(uuid.UUID(segments[1])) != segments[1]:
                    raise ValueError()
            except ValueError as exc:
                raise session_create.CreationError('桌面聊天标识无效') from exc
            if len(query) > 1 or any(key != 'hostId' or not value for key, value in query):
                raise session_create.CreationError('桌面会话主机无效')
        identity(target['app'])
        verified_pids = verified_desktop_pids(target, codex_home)
        if not permit_socket(socket_path, socket_path, verified_pids,
                             socket_owner_pids(socket_path)):
            raise session_create.CreationError('ChatNPD 桌面已离线，请先在 Mac 启动应用')
        own_url = 'chatnpd://threads' + parts.path
        if query:
            own_url += '?' + urlencode(query)
        subprocess.run(['/usr/bin/open', '-g', '-a', str(target['app']), own_url],
                       capture_output=True, text=True, timeout=10, check=True)
        if not set(verified_pids) & set(verified_desktop_pids(target, codex_home)):
            raise session_create.CreationError('ChatNPD 进程已变化，请重新连接')
    session_create._open_desktop_url = selected_desktop_navigation
    # assets.json only maps existing URLs; explicitly admit these three public
    # presentation resources so the login page can load them before auth.
    from bridge.api import assets
    assets.STATIC.update({
        '/muse.css': ('muse.css', 'text/css; charset=utf-8'),
        '/muse.js': ('muse.js', 'text/javascript; charset=utf-8'),
        '/chatnpd-mark.png': ('chatnpd-mark.png', 'image/png'),
        '/chat-control.js': ('chat-control.js', 'text/javascript; charset=utf-8'),
    })
    # ipc.py imports connect_stream by value; update it if already imported.
    from bridge.clients.codex import ipc
    ipc.connect_stream = checked_connect
    return socket_path


def status(target, codex_home, socket_path):
    from bridge.clients.desktop_app import DesktopApp
    pids = DesktopApp(target['executable'], codex_home).processes()
    verified_pids = appkit_desktop_pids(target, pids)
    try:
        socket_file = socket_path.lstat()
        is_socket = stat.S_ISSOCK(socket_file.st_mode)
    except FileNotFoundError:
        is_socket = False
    owners = socket_owner_pids(socket_path) if is_socket else set()
    ready = permit_socket(socket_path, socket_path, verified_pids, owners)
    return {'application': str(target['app']), 'bundleId': 'com.miaoyijun.chatnpd',
            'executable': str(target['executable']), 'codexHome': str(codex_home),
            'codexBin': str(target['cli']), 'ipcPath': str(socket_path),
            'runningPids': list(pids), 'appkitVerifiedPids': verified_pids,
            'socketExists': is_socket,
            'socketOwnedBySelectedDesktop': ready, 'readyForSameSession': ready,
            'source': str(BRIDGE_SOURCE)}


def install_phone_chat_history(target, codex_home):
    helper = HERE / 'bridge_chat_history.py'
    if digest(helper) != CHAT_HISTORY_ADAPTER_SHA256:
        raise CompatibilityError('Phone Chat history adapter identity mismatch')
    def verify_owner(path):
        if path != codex_home / 'ipc/chatnpd-chat-history.sock':
            raise CompatibilityError('Unexpected phone Chat history socket')
        identity(target['app'])
        directory = path.parent.lstat()
        entry = path.lstat()
        if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.getuid()
                or directory.st_mode & 0o077 or not stat.S_ISSOCK(entry.st_mode)
                or entry.st_uid != os.getuid() or entry.st_mode & 0o077):
            raise CompatibilityError('Phone Chat history socket permissions changed')
        pids = set(verified_desktop_pids(target, codex_home)) & socket_owner_pids(path)
        if not pids:
            raise CompatibilityError('Selected desktop does not own the phone Chat history socket')
        return pids
    sys.path.insert(0, str(HERE))
    from bridge_chat_history import install_chat_history
    return install_chat_history(target=target, codex_home=codex_home, verify_owner=verify_owner)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True, help='Explicit absolute V18 .app path')
    parser.add_argument('--profile', choices=('user', 'test'), default='user')
    parser.add_argument('--serve', action='store_true', help='Run extracted Bridge after verified desktop preflight')
    parser.add_argument('--config', type=Path, help='Separate Bridge config path, required with --serve')
    parser.add_argument('--probe-ipc', action='store_true', help='Read-only initialize handshake on verified IPC')
    parser.add_argument('bridge_args', nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    if sys.platform != 'darwin':
        raise CompatibilityError('This V18 adapter is for macOS')
    target = identity(args.app)
    home = profile_home(args.profile)
    socket_path = install_adapter(target, home)
    report = status(target, home, socket_path)
    if args.probe_ipc:
        if not report['readyForSameSession']:
            raise CompatibilityError('V18 owner is not verified; IPC handshake skipped')
        from bridge.clients.codex.ipc import DesktopIPC
        ipc = DesktopIPC(socket_path)
        try:
            ipc.connect()
            report['ipcInitialize'] = 'success'
        finally:
            ipc.close()
    if not args.serve:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return report
    if not report['readyForSameSession']:
        raise CompatibilityError('Start the selected local-model desktop profile before serving it')
    if args.config is None or not args.config.is_absolute():
        raise CompatibilityError('An absolute separate --config path is required with --serve')
    install_phone_chat_history(target, home)
    config = args.config.resolve()
    if any(config == root or root in config.parents
           for root in (target['app'], home, BRIDGE_SOURCE)):
        raise CompatibilityError('Bridge config must be outside V18, CODEX_HOME and extracted source')
    command_args = list(args.bridge_args)
    if command_args[:1] == ['--']:
        command_args.pop(0)
    forbidden = {'--codex-home', '--codex-bin', '--ipc-path', '--config'}
    if any(argument in forbidden or any(argument.startswith(flag + '=') for flag in forbidden)
           for argument in command_args):
        raise CompatibilityError('Bridge identity arguments are managed by the adapter')
    script = BRIDGE_SOURCE / 'run.py'
    sys.argv = [str(script), '--config', str(config), '--codex-home', str(home),
                '--codex-bin', str(target['cli']), '--ipc-path', str(socket_path), *command_args]
    os.environ['CODEX_HOME'] = str(home)
    os.environ['REA_LOCAL_MODEL_PROFILE'] = args.profile
    runpy.run_path(str(script), run_name='__main__')


if __name__ == '__main__':
    try:
        main()
    except (CompatibilityError, OSError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(2) from None
