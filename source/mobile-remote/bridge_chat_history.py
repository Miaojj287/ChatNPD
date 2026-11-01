"""Ordinary Chat display adapter for the existing authenticated phone gateway.

Only the pinned running ChatNPD process provides this projection. Desktop
credentials, raw tool records and private file locations never enter it.
"""
import copy
import base64
import contextvars
import hashlib
import json
import re
import socket
import stat
import struct
import threading
import time
import uuid
import unicodedata
from pathlib import Path

PROTOCOL = 'chatnpd.phone.history.v1'
MAX_REPLY = 16 * 1024 * 1024


class ChatHistoryUnavailable(ValueError):
    pass


class DesktopChatHistory:
    def __init__(self, path, verify_owner):
        self.path = Path(path)
        self.verify_owner = verify_owner
        self.lock = threading.RLock()
        self.stream = None
        self.owner_pids = set()
        self.known = set()

    def close(self):
        with self.lock:
            if self.stream is not None:
                self.stream.close()
            self.stream = None
            self.owner_pids.clear()

    @staticmethod
    def exact(stream, length):
        chunks = bytearray()
        while len(chunks) < length:
            data = stream.recv(min(length - len(chunks), 1024 * 1024))
            if not data:
                raise OSError('Desktop history disconnected')
            chunks.extend(data)
        return chunks

    def request(self, method, identifier=None, *, retry_read=True, fields=None):
        request_id = str(uuid.uuid4())
        value = {'protocol': PROTOCOL, 'requestId': request_id, 'method': method}
        if identifier is not None:
            if str(uuid.UUID(identifier)) != identifier:
                raise ChatHistoryUnavailable('聊天标识无效')
            value['id'] = identifier
        if fields:
            value.update(fields)
        encoded = json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()
        if len(encoded) > 96 * 1024:
            raise ChatHistoryUnavailable('手机请求超过大小限制，请缩小附件传输批次')
        with self.lock:
            try:
                if self.stream is None:
                    before = self.verify_owner(self.path)
                    stream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    stream.settimeout(6)
                    try:
                        stream.connect(str(self.path))
                        after = self.verify_owner(self.path)
                        self.owner_pids = set(before) & set(after)
                        if not self.owner_pids:
                            raise OSError('Desktop owner changed')
                    except Exception:
                        stream.close()
                        raise
                    self.stream = stream
                self.stream.sendall(struct.pack('<I', len(encoded)) + encoded)
                length = struct.unpack('<I', self.exact(self.stream, 4))[0]
                if not 0 < length <= MAX_REPLY:
                    raise OSError('Desktop history reply too large')
                response = json.loads(self.exact(self.stream, length))
                if (not isinstance(response, dict) or response.get('protocol') != PROTOCOL
                        or response.get('requestId') != request_id
                        or type(response.get('ownerPid')) is not int
                        or response['ownerPid'] not in self.owner_pids):
                    raise ChatHistoryUnavailable('普通聊天接口响应身份无效，请重新连接桌面')
                if response.get('ok') is not True:
                    raise ChatHistoryUnavailable(response.get('error') or '普通聊天读取失败')
                return response
            except (OSError, ValueError, KeyError) as exc:
                self.close()
                if isinstance(exc, OSError) and method in ('list', 'read') and retry_read:
                    # This interface has no writes. An idle socket can close
                    # between two reads; reconnect once with a fresh owner check.
                    return self.request(method, identifier, retry_read=False, fields=fields)
                if isinstance(exc, ChatHistoryUnavailable):
                    raise
                raise ChatHistoryUnavailable('普通聊天操作响应未确认，请查看桌面原聊天后再决定是否重发' if method in ('send', 'stop', 'approve', 'settings', 'create', 'rename', 'archive')
                                             else '普通聊天的桌面连接已离线，请在Mac打开ChatNPD后重新连接') from None

    def list(self):
        rows = self.request('list').get('threads')
        if not isinstance(rows, list):
            raise ChatHistoryUnavailable('普通聊天清单格式无效')
        for row in rows:
            if not isinstance(row, dict) or str(uuid.UUID(row.get('id', ''))) != row['id']:
                raise ChatHistoryUnavailable('普通聊天清单标识无效')
        self.known.update(row['id'] for row in rows)
        return rows

    def read(self, identifier):
        thread = self.request('read', identifier).get('thread')
        if thread is not None:
            if not isinstance(thread, dict) or thread.get('id') != identifier or not isinstance(thread.get('messages'), list):
                raise ChatHistoryUnavailable('普通聊天正文格式无效')
            self.known.add(identifier)
        return thread

    def upload(self, identifier, attachment_id, name, data):
        digest = hashlib.sha256(data).hexdigest()
        started = self.request('upload-begin', identifier, fields={'attachmentId': attachment_id, 'name': name,
                               'bytes': len(data), 'sha256': digest})
        if started.get('attachmentId') != attachment_id or type(started.get('offset')) is not int:
            raise ChatHistoryUnavailable('手机附件传输结果未确认，请重新添加')
        offset = started['offset']
        if not 0 <= offset <= len(data):
            raise ChatHistoryUnavailable('手机附件传输位置无效')
        while offset < len(data):
            block = data[offset:offset + 48 * 1024]
            result = self.request('upload-chunk', identifier, fields={'attachmentId': attachment_id, 'offset': offset,
                                  'data': base64.b64encode(block).decode('ascii')})
            if result.get('attachmentId') != attachment_id or result.get('offset') != offset + len(block):
                raise ChatHistoryUnavailable('手机附件传输未确认，请重新添加')
            offset += len(block)
        result = self.request('upload-finish', identifier, fields={'attachmentId': attachment_id})
        if result.get('ready') is not True or result.get('attachmentId') != attachment_id or result.get('sha256') != digest:
            raise ChatHistoryUnavailable('手机附件原件校验未确认')
        return result

    def contains(self, identifier):
        if identifier in self.known:
            return True
        try:
            return self.read(identifier) is not None
        except ChatHistoryUnavailable:
            return False


def metadata(row):
    return {'id': row['id'], 'title': row.get('title') or '未命名聊天', 'cwd': None,
            'origin': 'chatnpd-chat', 'source': 'chatnpd-chat', 'archived': row.get('archived', False),
            'updated_at_ms': row.get('updatedAt', 0), 'created_at_ms': row.get('createdAt', 0),
            'recency': row.get('updatedAt', 0), 'chatnpdMode': 'chat'}


def snapshot(thread):
    turns = []
    latest = None
    for message in thread['messages']:
        if message['role'] == 'user':
            turn = {'turnId': message['id'], 'status': 'completed', 'turnStartedAtMs': message.get('createdAt'),
                    'items': [{'id': message['id'], 'type': 'userMessage', 'content': [{'type': 'input_text', 'text': message['text']}],
                               '_chatnpdAttachments': message.get('attachments', [])}]}
            turns.append(turn)
        elif message['role'] == 'assistant':
            latest = message
            if not turns:
                turns.append({'turnId': message['id'], 'status': 'completed', 'items': []})
            turn = turns[-1]
            turn.update(turnId=message.get('requestId') or message['id'], model=message.get('model'),
                        reasoningEffort=message.get('reasoningEffort'),
                        status='inProgress' if message.get('status') == 'streaming' else
                        'interrupted' if message.get('status') in ('stopped', 'interrupted') else
                        'failed' if message.get('status') == 'error' else 'completed')
            turn['items'].append({'id': message['id'], 'type': 'agentMessage', 'text': message['text'], 'phase': 'final_answer'})
        else:
            raise ChatHistoryUnavailable('普通聊天角色无效')
    return {'id': thread['id'], 'title': thread['title'], 'cwd': None,
            'latestModel': (latest or {}).get('model'), 'latestReasoningEffort': (latest or {}).get('reasoningEffort'),
            'threadRuntimeStatus': {'type': 'active' if thread.get('activeRequestId') else 'idle'},
            'turns': turns, 'turnsPagination': {'hasLoadedOldest': True}, 'pendingRequests': [],
            'requests': [{'id': row['approvalId'], 'method': 'chatnpd/tool/requestApproval',
                          'params': {'turnId': row['turnId'], 'serverName': row['serverName'], 'toolName': row['toolName'],
                                     'arguments': row['arguments'], 'expiresAt': row['expiresAt']}}
                         for row in thread.get('approvals', []) if row.get('turnId') == thread.get('activeRequestId')],
            'chatnpdMode': 'chat', 'archived': thread.get('archived', False),
            'hasUnsentDraft': thread.get('hasUnsentDraft', False), 'activeRequestId': thread.get('activeRequestId'),
            'modelSettings': thread.get('modelSettings'), 'historyActions': thread.get('historyActions'), 'stateToken': thread.get('stateToken')}


def install_chat_history(*, target, codex_home, verify_owner):
    from bridge.app import service
    client = DesktopChatHistory(codex_home / 'ipc/chatnpd-chat-history.sock', verify_owner)
    native_store = service.SessionStore

    class ChatSessionStore(native_store):
        def is_chat_store(self):
            return self.home == codex_home.resolve() and self.source != 'cli'

        def list(self, query='', limit=100, offset=0, archived=False, source='all'):
            if not self.is_chat_store() or source not in ('all', 'desktop'):
                return super().list(query=query, limit=limit, offset=offset, archived=archived, source=source)
            native = super().list(query=query, limit=limit + offset, offset=0, archived=archived, source=source)
            rows = [metadata(row) for row in client.list() if row.get('archived', False) == archived
                    and query.casefold() in (row.get('title') or '').casefold()]
            native_ids = {row['id'] for row in native}
            if native_ids & {row['id'] for row in rows}:
                raise ChatHistoryUnavailable('聊天标识与工作记录冲突，请在桌面检查')
            rows = native + rows
            rows.sort(key=lambda row: row.get('updated_at_ms', row.get('updated_at', 0) * 1000), reverse=True)
            return rows[offset:offset + limit]

        def get(self, identifier):
            if self.is_chat_store():
                row = client.read(identifier)
                if row is not None:
                    return metadata(row)
            return super().get(identifier)

        def history(self, identifier, turn_limit=None, item_limit=None):
            if self.is_chat_store():
                row = client.read(identifier)
                if row is not None:
                    return snapshot(row)
            return super().history(identifier, turn_limit=turn_limit, item_limit=item_limit)

        def recencies(self, identifiers):
            if not self.is_chat_store():
                return super().recencies(identifiers)
            rows = client.list()
            selected = {row['id']: row.get('updatedAt', 0) for row in rows if row['id'] in identifiers}
            native_ids = [identifier for identifier in identifiers if identifier not in selected]
            return {**super().recencies(native_ids), **selected}

    service.SessionStore = ChatSessionStore
    original_decorate = service.AppHosts.decorate
    def decorate(hosts, rows, host, label):
        plain = [row for row in rows if row.get('chatnpdMode') == 'chat']
        native = [row for row in rows if row.get('chatnpdMode') != 'chat']
        decorated = original_decorate(hosts, native, host, label)
        for row in plain:
            row.update(host=host, hostLabel=label, cwd=None, projectKey=host + '|chatnpd-unassigned',
                       projectName='无工作区聊天', recency=row.get('updated_at_ms', 0))
        return decorated + plain
    service.AppHosts.decorate = decorate
    cls = service.Bridge
    old_init, old_session, old_view, old_timeline, old_attach = cls.__init__, cls.session, cls.view, cls.timeline_read, cls._attach
    old_access, old_target, old_close = cls._access, cls._target, cls.close
    old_send, old_interrupt = cls.send, cls.interrupt
    old_respond = cls.respond
    old_catalog, old_settings = cls.catalog, cls.settings
    old_create = cls.create_chat
    old_rename, old_manage = cls.rename, cls.manage_messages
    stop_expectation = contextvars.ContextVar('chatnpd_phone_stop_expectation', default=None)
    settings_expectation = contextvars.ContextVar('chatnpd_phone_settings_expectation', default=None)
    rename_expectation = contextvars.ContextVar('chatnpd_phone_rename_expectation', default=None)

    def is_chat(bridge, identifier):
        return bridge.host == 'local' and isinstance(bridge.store, ChatSessionStore) and bridge.store.is_chat_store() and client.contains(identifier)

    def refresh(bridge, session):
        try:
            row = client.read(session.id)
            if row is None:
                raise ChatHistoryUnavailable('这个普通聊天已不可用')
            state = snapshot(row)
            signature = hashlib.sha256(json.dumps(state, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
            with session.condition:
                changed = getattr(session, '_chatnpd_signature', None) != signature or not session.connected
                session.state = state; session.connected = True; session.connecting = False; session.error = None
                session.runtime = 'chatnpd-chat'; session.origin = 'chatnpd-chat'; session.origin_verified = True
                session.owner = None; session.activity_only = False
                session.access = access(bridge, 'chatnpd-chat', session)
                session._chatnpd_signature = signature
                if changed:
                    session.changed()
            return session
        except ChatHistoryUnavailable as exc:
            with session.condition:
                session.connected = False; session.error = str(exc); session.access = access(bridge, 'chatnpd-chat', session); session.changed()
            raise

    def initialize(bridge, *args, **kwargs):
        old_init(bridge, *args, **kwargs)
        if bridge.host != 'local' or not isinstance(bridge.store, ChatSessionStore):
            return
        def watch():
            while not bridge.closed.wait(1):
                with bridge.lock:
                    sessions = [s for s in bridge.live.values() if s.runtime == 'chatnpd-chat'
                                and (s.viewers > 0 or s.watched)]
                for session in sessions:
                    try:
                        refresh(bridge, session)
                    except (ChatHistoryUnavailable, OSError, ValueError):
                        pass
        threading.Thread(target=watch, daemon=True).start()

    def session(bridge, identifier, attach=True, background=False, force=False):
        if not is_chat(bridge, identifier):
            return old_session(bridge, identifier, attach=attach, background=background, force=force)
        with bridge.lock:
            current = bridge.live.setdefault(identifier, service.LiveSession(identifier))
        current.touched = time.monotonic()
        return refresh(bridge, current)

    def access(bridge, origin, current=None):
        if origin != 'chatnpd-chat' and (current is None or current.runtime != 'chatnpd-chat'):
            return old_access(bridge, origin, current)
        state = (current.state or {}) if current else {}
        connected = bool(current and current.connected)
        writable = connected and not state.get('archived', False)
        active = (state.get('threadRuntimeStatus') or {}).get('type') == 'active'
        has_draft = state.get('hasUnsentDraft', False)
        return {'source': 'chatnpd-chat', 'runtime': 'chatnpd-chat', 'readOnly': not writable,
                'canSend': writable and not active and not has_draft, 'canInterrupt': writable and active,
                'canApprove': writable and active and bool(state.get('requests')), 'canConfigure': False, 'canSelectSkills': False, 'canUseModes': False,
                'canUseGoal': False, 'canUseSideChat': False, 'canEditMessages': False,
                'canReconnect': True, 'canChangePermissions': False,
                'canRename': writable and bool((state.get('historyActions') or {}).get('canRename')),
                'canArchive': connected and bool((state.get('historyActions') or {}).get('canArchive')),
                'canChangeModel': writable and not active and bool((state.get('modelSettings') or {}).get('canChangeModel')), 'canGoal': False,
                'reason': '归档聊天可查看或恢复，恢复后可继续原草稿' if state.get('archived') else '桌面聊天有未发送草稿，请先处理' if has_draft
                    else '普通聊天支持发送、准确停止、单次工具审批与已配置模型选择，其它设置请在桌面处理'}

    def view(bridge, identifier, attach=True, background=False, force=False):
        if not is_chat(bridge, identifier):
            return old_view(bridge, identifier, attach=attach, background=background, force=force)
        current = session(bridge, identifier, attach=attach, background=background, force=force)
        value = current.view()
        value.update(host='local', hostLabel='此电脑', chatnpdMode='chat', files=[], goalRuntimeAvailable=False,
                     goalActivationIds=[], goalTransport=None, submissions=[], forkedFrom=None, draftAccountIdentity=None,
                     activeTurnId=current.state.get('activeRequestId'))
        # Header describes the next reply. Historical turns keep their recorded
        # model/effort labels from snapshot rather than inheriting this choice.
        value.update(current.state.get('modelSettings') or {})
        value['stateToken'] = current.state.get('stateToken')
        value['archived'] = current.state.get('archived', False)
        return value

    def rename(bridge, identifier, title):
        if not is_chat(bridge, identifier):
            return old_rename(bridge, identifier, title)
        expected = rename_expectation.get()
        if (not isinstance(expected, dict) or expected.get('id') != identifier or not isinstance(title, str)
                or not title.strip() or len(title) > 120
                or any(unicodedata.category(c) in ('Cc', 'Zl', 'Zp') for c in title)):
            raise service.SubmissionRejected('请重新打开重命名弹窗，填写有效名称')
        current = session(bridge, identifier)
        with current.action_lock:
            if not access(bridge, 'chatnpd-chat', current)['canRename']:
                raise service.SubmissionRejected('请等待当前操作结束或恢复归档后再重命名')
            result = client.request('rename', identifier, fields={'title': title.strip(), 'stateToken': expected['stateToken']})
            if result.get('applied') is not True or result.get('id') != identifier or result.get('title') != title.strip():
                raise ChatHistoryUnavailable('重命名结果未确认，请查看桌面原记录')
            refresh(bridge, current)
            return {'id': identifier, 'host': 'local', 'title': result['title'], 'stateToken': result['stateToken']}

    def manage_messages(bridge, identifier, body):
        if not is_chat(bridge, identifier):
            return old_manage(bridge, identifier, body)
        if (not isinstance(body, dict) or set(body) != {'action', 'archived', 'stateToken'}
                or body.get('action') != 'archive' or type(body.get('archived')) is not bool
                or not re.fullmatch(r'[a-f0-9]{64}', str(body.get('stateToken', '')))):
            raise service.SubmissionRejected('普通聊天仅支持此处的归档或恢复操作')
        current = session(bridge, identifier)
        with current.action_lock:
            if not access(bridge, 'chatnpd-chat', current)['canArchive']:
                raise service.SubmissionRejected('请等待当前回复或插件操作结束再归档或恢复')
            result = client.request('archive', identifier, fields={'archived': body['archived'], 'stateToken': body['stateToken']})
            if result.get('applied') is not True or result.get('id') != identifier or result.get('archived') != body['archived']:
                raise ChatHistoryUnavailable('归档结果未确认，请查看桌面原记录')
            refresh(bridge, current)
            return {**result, 'state': view(bridge, identifier, attach=False, background=True)}

    cls.rename = rename; cls.manage_messages = manage_messages

    def catalog(bridge, identifier, refresh=False, kind=None, query='', offset=0, limit=200, ids=None):
        if not is_chat(bridge, identifier):
            return old_catalog(bridge, identifier, refresh=refresh, kind=kind, query=query, offset=offset, limit=limit, ids=ids)
        if kind != 'models':
            raise service.SubmissionRejected('普通聊天手机端暂不支持此目录，请在桌面处理')
        value = client.request('catalog', identifier).get('catalog')
        if not isinstance(value, dict) or value.get('threadId') != identifier or not isinstance(value.get('models'), list):
            raise ChatHistoryUnavailable('桌面模型目录未确认')
        return value

    def settings(bridge, identifier, model, effort, *, fast_mode=None):
        if not is_chat(bridge, identifier):
            return old_settings(bridge, identifier, model, effort, fast_mode=fast_mode)
        expected = settings_expectation.get()
        if (not isinstance(expected, dict) or expected.get('id') != identifier or fast_mode is not None
                or not isinstance(model, str) or effort is not None and not isinstance(effort, str)):
            raise service.SubmissionRejected('请重新打开模型设置，选择已配置模型和档位')
        current = session(bridge, identifier)
        with current.action_lock:
            if not access(bridge, 'chatnpd-chat', current)['canChangeModel']:
                raise service.SubmissionRejected('这个聊天暂不能修改模型，请等待回复结束或恢复归档')
            result = client.request('settings', identifier, fields={'model': model, 'effort': effort,
                                    'catalogIdentity': expected['catalogIdentity'], 'stateToken': expected['stateToken']})
            if (result.get('applied') is not True or result.get('confirmed') is not True
                    or result.get('model') != model or result.get('effort') != effort):
                raise ChatHistoryUnavailable('模型设置结果未确认，请查看桌面原聊天后重新打开设置')
            refresh(bridge, current)
            return {key: result[key] for key in ('applied', 'confirmed', 'model', 'modelName', 'effort')}

    cls.catalog = catalog; cls.settings = settings

    def create_chat(bridge, project_key, title, request_id, kind='desktop'):
        if kind != 'chatnpd-chat':
            return old_create(bridge, project_key, title, request_id, kind=kind)
        if (bridge.host != 'local' or not isinstance(bridge.store, ChatSessionStore) or not bridge.store.is_chat_store()
                or project_key != 'local|chatnpd-unassigned' or not isinstance(title, str) or not title.strip()
                or len(title) > 120 or re.search(r'[\x00-\x1f\x7f]', title)
                or not isinstance(request_id, str) or str(uuid.UUID(request_id)) != request_id):
            raise service.SubmissionRejected('请为此电脑的普通聊天填写有效名称')
        title = title.strip()
        with bridge.create_lock:
            entry = bridge.creations.get(request_id)
            if entry and (entry.get('kind') != kind or entry.get('project') != project_key or entry.get('title') != title):
                raise service.SubmissionRejected('同一创建请求不能用于不同聊天')
            if entry and entry.get('id'):
                identifier = entry['id']
                if client.read(identifier) is None:
                    raise ChatHistoryUnavailable('原创建聊天尚未确认，请在桌面检查')
                return {'id': identifier, 'host': 'local', 'chatnpdMode': 'chat', 'created': True,
                        'message': '已找到此前创建的普通聊天', 'opened': entry.get('opened', False)}
            if entry is None:
                entry = {'kind': kind, 'project': project_key, 'title': title, 'host': 'local', 'cwd': None,
                         'at': time.time(), 'phase': 'creating-chat'}
                bridge.creations[request_id] = entry
                bridge._save_creations()
            try:
                result = client.request('create', fields={'operationId': request_id, 'title': title})
                identifier = result.get('id')
                if result.get('created') is not True or result.get('mode') != 'chat' or str(uuid.UUID(identifier)) != identifier:
                    raise ChatHistoryUnavailable('桌面普通聊天创建结果未确认')
            except (OSError, ValueError):
                entry['phase'] = 'unconfirmed'
                bridge._save_creations()
                raise
            entry.update(id=identifier, phase='created', opened=result.get('opened') is True)
            bridge._save_creations()
            client.known.add(identifier)
            return {'id': identifier, 'host': 'local', 'chatnpdMode': 'chat', 'created': True, 'opened': entry['opened'],
                    'message': '普通聊天已创建并在桌面打开' if entry['opened'] else '普通聊天已创建，请在桌面查看新记录'}

    cls.create_chat = create_chat

    def timeline(bridge, identifier, mode='page', **options):
        if not is_chat(bridge, identifier):
            return old_timeline(bridge, identifier, mode, **options)
        current = session(bridge, identifier)
        with current.condition:
            current.timeline_limit = max(current.timeline_limit, len(current.state.get('turns', [])) * 2)
            current.timeline.update(current.timeline_view(), limit=current.timeline_limit)
            # The original Timeline strips uploadId before its display rows.
            # Reattach only the exact saved user attachment for this turn.
            turns = {turn['id']: turn for turn in current.timeline_view()['turns']}
            for row in current.timeline.rows:
                if row.get('role') != 'user' or not row.get('attachments'):
                    continue
                messages = turns.get(row['turnId'], {}).get('messages', [])
                source = next((m.get('attachments', []) for m in messages if m.get('role') == 'user'), [])
                for index, attachment in enumerate(row['attachments']):
                    if index < len(source) and attachment.get('name') == source[index].get('name') and attachment.get('type') == 'image':
                        attachment['uploadId'] = source[index]['id']
            current.timeline.meta.update(access=dict(current.access), host='local', hostLabel='此电脑',
                                         chatnpdMode='chat', goalRuntimeAvailable=False, activeTurnId=current.state.get('activeRequestId'))
            current.timeline.meta.update(current.state.get('modelSettings') or {})
            current.timeline.meta['stateToken'] = current.state.get('stateToken')
            current.timeline.meta['archived'] = current.state.get('archived', False)
            result = current.timeline.detail(**options) if mode == 'detail' else current.timeline.changes(**options) if mode == 'changes' else current.timeline.page(**options)
            result['files'] = []
            return result

    def attach(bridge, current, *args, **kwargs):
        if is_chat(bridge, current.id):
            return refresh(bridge, current)
        return old_attach(bridge, current, *args, **kwargs)

    def target_session(bridge, identifier):
        if is_chat(bridge, identifier):
            raise service.SubmissionRejected('普通聊天手机端目前仅可读取，操作请回桌面完成')
        return old_target(bridge, identifier)

    def send(bridge, identifier, text, submission_id, mode='send', skills=None, *, work_mode=None,
             plan_response=None, attachments=None, ui_locale=None, activation=None):
        if not is_chat(bridge, identifier):
            return old_send(bridge, identifier, text, submission_id, mode, skills, work_mode=work_mode,
                            plan_response=plan_response, attachments=attachments, ui_locale=ui_locale, activation=activation)
        attachment_ids = attachments or []
        if (str(uuid.UUID(submission_id)) != submission_id or not isinstance(text, str)
                or not text.strip() and not attachment_ids or len(text) > 24000 or '\0' in text or mode != 'send'
                or work_mode not in (None, 'default') or skills or plan_response or activation):
            raise service.SubmissionRejected('普通聊天手机发送只支持普通模式的文字和附件，排队及其它模式尚未接通')
        attached = bridge.uploads.resolve(identifier, attachment_ids)
        if len(attached) > 8 or sum(row['size'] for row in attached) > 30 * 1024 * 1024:
            raise service.SubmissionRejected('手机附件超过Chat的数量或大小上限')
        current = session(bridge, identifier)
        key = identifier + ':' + submission_id
        with current.action_lock:
            with bridge.submit_lock:
                prior = bridge.submissions.get(key)
                if prior:
                    if prior.get('text') != text.strip() or prior.get('mode') != 'send' or prior.get('attachments', []) != attachment_ids:
                        raise service.SubmissionRejected('同一手机消息标识不能用于不同内容')
                    return {'status': prior['status'], 'duplicate': True, 'id': submission_id, 'result': prior.get('result')}
            row = client.read(identifier)
            if row is None or row.get('archived') or row.get('activeRequestId') or row.get('hasUnsentDraft'):
                raise service.SubmissionRejected('请先处理桌面聊天的归档、回复或未发送草稿，再从手机发送')
            with bridge.submit_lock:
                bridge.submissions[key] = {'text': text.strip(), 'mode': 'send', 'attachments': attachment_ids, 'status': 'unknown', 'at': time.time(), 'phoneChat': True}
                bridge._save_ledger()
            result = client.request('send', identifier, fields={'text': text.strip(), 'submissionId': submission_id, 'stateToken': row['stateToken'], 'attachmentIds': attachment_ids})
            response = {'status': result.get('status', 'unknown'), 'id': submission_id,
                        'duplicate': result.get('duplicate', False), 'result': {'turnId': result.get('turnId'), 'assistantId': result.get('assistantId')}}
            with bridge.submit_lock:
                bridge.submissions[key].update(status=response['status'], result=response['result'])
                bridge._save_ledger()
            refresh(bridge, current)
            return response

    def interrupt(bridge, identifier, expected_turn_id=None):
        if not is_chat(bridge, identifier):
            return old_interrupt(bridge, identifier)
        expected = expected_turn_id or stop_expectation.get()
        if not expected or str(uuid.UUID(expected)) != expected:
            raise service.SubmissionRejected('请刷新手机聊天，确认准确回复后再停止')
        current = session(bridge, identifier)
        with current.action_lock:
            row = client.read(identifier)
            turn_id = (row or {}).get('activeRequestId')
            if not turn_id:
                raise service.SubmissionRejected('当前普通聊天没有可停止的回复')
            if turn_id != expected:
                raise service.SubmissionRejected('手机显示的回复已结束或改变，本次没有停止其它回合')
            result = client.request('stop', identifier, fields={'turnId': turn_id})
            refresh(bridge, current)
            return {'ok': result.get('status') == 'stop-requested', 'interruptedTurnId': result.get('interruptedTurnId')}

    def respond(bridge, identifier, approval_id, response):
        if not is_chat(bridge, identifier):
            return old_respond(bridge, identifier, approval_id, response)
        if (not isinstance(response, dict) or set(response) != {'decision'} or response['decision'] not in ('accept', 'decline')
                or str(uuid.UUID(approval_id)) != approval_id):
            raise service.SubmissionRejected('普通聊天工具审批只支持本次允许或拒绝')
        current = session(bridge, identifier)
        with current.action_lock:
            row = client.read(identifier)
            pending = next((entry for entry in (row or {}).get('approvals', []) if entry['approvalId'] == approval_id
                            and entry['turnId'] == row.get('activeRequestId')), None)
            if row is None or row.get('archived') or pending is None:
                raise service.SubmissionRejected('这条审批已结束或不属于当前回复，请刷新聊天')
            path = bridge.data_dir / 'phone-tool-approvals.json'
            decisions = json.loads(path.read_text()) if path.exists() else {}
            expected = {'threadId': identifier, 'turnId': pending['turnId'], 'decision': response['decision']}
            prior = decisions.get(approval_id)
            if prior:
                if any(prior.get(k) != v for k, v in expected.items()):
                    raise service.SubmissionRejected('这条审批已用于其它决定，请检查原操作')
                return {'status': prior['status'], 'duplicate': True, 'result': prior.get('result')}
            def save():
                temporary = path.with_suffix('.tmp')
                temporary.write_text(json.dumps(decisions, ensure_ascii=False))
                temporary.chmod(0o600); temporary.replace(path)
            decisions[approval_id] = {**expected, 'status': 'unknown', 'at': time.time()}
            save()
            result = client.request('approve', identifier, fields={'turnId': pending['turnId'], 'approvalId': approval_id,
                                    'approved': response['decision'] == 'accept'})
            if (result.get('handled') is not True or result.get('turnId') != pending['turnId'] or result.get('approvalId') != approval_id
                    or result.get('approved') is not (response['decision'] == 'accept')):
                raise ChatHistoryUnavailable('审批响应未确认，请查看桌面；不会自动再提交')
            decisions[approval_id].update(status='accepted', result={'approved': result['approved'], 'turnId': result['turnId']})
            save(); refresh(bridge, current)
            return {'status': 'accepted', 'duplicate': result.get('duplicate', False), 'result': decisions[approval_id]['result']}

    def close(bridge):
        try:
            return old_close(bridge)
        finally:
            if bridge.host == 'local':
                client.close()

    cls.__init__ = initialize; cls.session = session; cls.view = view; cls.timeline_read = timeline
    cls._attach = attach; cls._access = access; cls._target = target_session; cls.close = close
    original_upload = cls.upload
    original_upload_preview = cls.upload_preview
    def upload_preview(bridge, identifier, attachment_id, variant='thumb'):
        if not is_chat(bridge, identifier):
            return original_upload_preview(bridge, identifier, attachment_id, variant)
        try:
            return bridge.uploads.preview(identifier, attachment_id, variant)
        except (KeyError, ValueError, OSError):
            thread = client.read(identifier)
            source = next((m for m in thread['messages'] if m['role'] == 'user' and any(a['id'] == attachment_id and a['type'] == 'image'
                              for a in m.get('attachments', []))), None)
            if source is None:
                raise KeyError('这个图片不属于指定聊天')
            result = client.request('attachment-read', identifier, fields={'messageId': source['id'], 'attachmentId': attachment_id}).get('attachment')
            if not result or result.get('id') != attachment_id:
                raise ChatHistoryUnavailable('桌面图片原件未确认')
            data = base64.b64decode(result['data'], validate=True)
            if len(data) != result['bytes'] or hashlib.sha256(data).hexdigest() != result['sha256']:
                raise ChatHistoryUnavailable('桌面图片原件校验失败')
            bridge.uploads.put(identifier, attachment_id, result['name'], data)
            return bridge.uploads.preview(identifier, attachment_id, variant)
    def upload(bridge, identifier, attachment_id, name, data):
        if not is_chat(bridge, identifier):
            return original_upload(bridge, identifier, attachment_id, name, data)
        row = client.read(identifier)
        if row is None or row.get('archived') or not isinstance(data, bytes) or not 0 < len(data) <= 10 * 1024 * 1024:
            raise service.SubmissionRejected('请向可用普通聊天添加不超过10 MiB的文件')
        from bridge.features.workspace.uploads import image_type
        image = image_type(data)
        if image and len(data) > 5 * 1024 * 1024:
            raise service.SubmissionRejected('单张手机图片不能超过5 MiB')
        client.upload(identifier, attachment_id, name, data)
        return bridge.uploads.put(identifier, attachment_id, name, data)
    cls.send = send; cls.interrupt = interrupt; cls.respond = respond; cls.upload = upload; cls.upload_preview = upload_preview
    # Read-only presentation never enables a hidden backend mutation route.
    for name in ('permissions', 'side_chat',
                 'side_attachment', 'message_action',
                 'cancel_goal', 'edit_goal', 'set_goal_status', 'create_goal', 'fork'):
        original = getattr(cls, name, None)
        if original is None:
            continue
        def guarded(bridge, identifier, *args, _original=original, **kwargs):
            if is_chat(bridge, identifier):
                raise service.SubmissionRejected('普通聊天手机端目前仅可读取，操作请回桌面完成')
            return _original(bridge, identifier, *args, **kwargs)
        setattr(cls, name, guarded)
    original_follow = service.DesktopIPC.follow
    def follow(ipc, identifier, owner, enabled=True, host='local'):
        if host == 'local' and identifier in client.known:
            return
        return original_follow(ipc, identifier, owner, enabled, host=host)
    service.DesktopIPC.follow = follow
    from bridge.features.sessions import model
    original_normalize_request = model.normalize_request
    original_normalize_item = model.normalize_item
    def normalize_item(item, *, image_cache=None):
        result = original_normalize_item(item, image_cache=image_cache)
        if item.get('type') == 'userMessage' and isinstance(item.get('_chatnpdAttachments'), list):
            result['attachments'] = [{'id': row['id'], 'name': row['name'], 'type': row['type'], 'size': row.get('bytes'),
                                      **({'uploadId': row['id']} if row.get('type') == 'image' else {})}
                                     for row in item['_chatnpdAttachments']]
        return result
    model.normalize_item = normalize_item
    def normalize_request(request):
        if request.get('method') != 'chatnpd/tool/requestApproval':
            return original_normalize_request(request)
        params = request.get('params') or {}
        return {'id': request['id'], 'method': request['method'], 'supported': True,
                'params': {'reason': '此工具可能读取私有数据或修改外部服务，仅本次操作可获得许可。\n'
                                    + str(params.get('serverName', '')) + ' / ' + str(params.get('toolName', '')),
                           'command': params.get('arguments', {}), 'availableDecisions': ['accept', 'decline']}}
    model.normalize_request = normalize_request
    from bridge.api import httpd
    from bridge.api import assets
    original_asset_bytes = assets.served_asset_bytes
    def asset_bytes(web_dir, public_path, seen=frozenset()):
        data = original_asset_bytes(web_dir, public_path, seen)
        if public_path == '/app.js':
            replacements = [
                (b"$('rename-chat').disabled=limited&&!access.canConfigure;",
                 "$('rename-chat').disabled=limited&&!(access.canRename??access.canConfigure);const archive=$('chatnpd-archive-chat');if(archive){archive.hidden=view.chatnpdMode!=='chat';archive.textContent=t(view.archived?'恢复聊天':'归档聊天');archive.disabled=chatnpdArchiveBusy||!access.canArchive;}".encode('utf-8')),
                (b"if(!currentId||renameBusy||!currentAccess().canConfigure)return;",
                 b"if(!currentId||renameBusy||!(currentAccess().canRename??currentAccess().canConfigure))return;"),
                (b"event.preventDefault();if(renameBusy||!renameTarget||!currentAccess().canConfigure)return;",
                 b"event.preventDefault();if(renameBusy||!renameTarget||!(currentAccess().canRename??currentAccess().canConfigure))return;"),
                (b"renameTarget={id:currentId,host:currentHost};",
                 b"renameTarget={id:currentId,host:currentHost,...(state?.chatnpdMode==='chat'?{stateToken:state.stateToken}:{})};"),
                (b"const result=await api(sessionUrl(target.id,'rename',target.host),{title});",
                 b"const result=await api(sessionUrl(target.id,'rename',target.host),{title,...(target.stateToken?{stateToken:target.stateToken}:{})});"),
                (b"if(state)state.title=result.title;",
                 b"if(state){state.title=result.title;if(state.chatnpdMode==='chat')state.stateToken=result.stateToken;}"),
                (b"const generation=++newChatRequest,kind=$('new-chat-type').value,wsl=kind==='wsl';",
                 "const generation=++newChatRequest,kind=$('new-chat-type').value,wsl=kind==='wsl';$('new-chat-form').querySelector('.project-picker-workspace').hidden=kind==='chatnpd-chat';if(kind==='chatnpd-chat'){newChatEntry='chatnpd-chat';newChatProjects=[];newChatEnvironments=[{key:'chatnpd-chat|local',host:'local',name:t('此电脑')}];newChatCanBrowse=false;$('new-chat-entry').replaceChildren(new Option(t('此电脑'),'chatnpd-chat|local'));$('new-chat-entry-label').hidden=true;$('new-chat-project').replaceChildren(new Option(t('无工作区聊天'),'local|chatnpd-unassigned'));$('new-chat-description').textContent='ChatNPD';$('new-chat-help').hidden=false;$('new-chat-help').textContent=t('创建普通聊天，不选择项目。电脑会打开同一条聊天，原草稿保留。');$('new-chat-error').textContent='';$('new-chat-submit').textContent=t('创建并打开');$('new-chat-submit').disabled=false;return;}$('new-chat-help').hidden=true;".encode('utf-8')),
                (b"for(const option of type.options)option.disabled=option.value==='wsl'?!entries.length:native?.enabled===false;",
                 b"for(const option of type.options)option.disabled=option.value==='chatnpd-chat'?native?.enabled===false:option.value==='wsl'?!entries.length:native?.enabled===false;"),
                (b"type.value=native?.enabled===false&&entries.length?'wsl':",
                 b"type.value=state?.chatnpdMode==='chat'&&native?.enabled!==false?'chatnpd-chat':native?.enabled===false&&entries.length?'wsl':"),
                (b"resetSkillCatalog();loadSkills().catch(()=>{});",
                 b"resetSkillCatalog();if(currentAccess().canSelectSkills)loadSkills().catch(()=>{});"),
                (b"$('effort-select').replaceChildren(...options.map(value=>new Option(value,value)));",
                 "$('effort-select').replaceChildren(...options.map(value=>new Option(value,value)),...(catalogResults.models?.modelSource==='chatnpd-settings'&&model&&!options.length?[new Option('供应商默认','')]:[]));".encode('utf-8')),
                (b"t(names[option.value]||option.value)", b"t(names[option.value]||option.textContent||option.value)"),
                (b"if(!options.length&&!$('model-error').textContent)$('model-error').textContent=effortError;",
                 b"if(!options.length&&catalogResults.models?.modelSource!=='chatnpd-settings'&&!$('model-error').textContent)$('model-error').textContent=effortError;"),
                (b"$('model-save').disabled=!state?.connected||!id||!options.length;",
                 b"$('model-save').disabled=!state?.connected||!currentAccess().canChangeModel||!id||(!options.length&&!(catalogResults.models?.modelSource==='chatnpd-settings'&&model));"),
                ("new Option(t('自定义模型…'),'__custom__'));".encode('utf-8'),
                 "...(catalog.modelSource==='chatnpd-settings'?[]:[new Option(t('自定义模型…'),'__custom__')]));".encode('utf-8')),
                (b"const current=state?.model||catalog.currentModel,",
                 b"const current=catalog.modelSource==='chatnpd-settings'?state?.modelSelectionId||catalog.currentModel:state?.model||catalog.currentModel,"),
                (b"$('model-select').value=known?current:catalog.modelSource==='api'&&models.length?'':'__custom__';",
                 b"$('model-select').value=known?current:catalog.modelSource==='chatnpd-settings'||catalog.modelSource==='api'&&models.length?'':'__custom__';"),
                (b"const body={model,effort:$('effort-select').value,...fastModeControl.payload()};",
                 b"const ordinary=catalogResults.models?.modelSource==='chatnpd-settings';const body={model,effort:ordinary?$('effort-select').value||null:$('effort-select').value,...(ordinary?{catalogIdentity:catalogResults.models.identity,stateToken:catalogResults.models.stateToken}:fastModeControl.payload())};"),
                (b"$('send-mode').disabled=limited&&!access.canSend;",
                 b"$('send-mode').disabled=limited&&!access.canSend;for(const option of $('send-mode').options){if(option.value!=='send'){option.disabled=view.chatnpdMode==='chat'||option.value==='steer'&&(view.status!=='active'||!access.canSend);}}"),
            ]
            for old, new in replacements:
                if data.count(old) != 1:
                    raise ChatHistoryUnavailable('手机输入区接口已变化，请更新应用后重试')
                data = data.replace(old, new, 1)
            data += """
let chatnpdArchiveBusy=false;
$('chatnpd-archive-chat').onclick=async()=>{
  if(chatnpdArchiveBusy||!currentId||state?.chatnpdMode!=='chat'||!currentAccess().canArchive)return;
  const target={id:currentId,host:currentHost,archived:!state.archived,stateToken:state.stateToken};
  chatnpdArchiveBusy=true;$('chatnpd-archive-chat').disabled=true;
  try{
    const result=await api(sessionUrl(target.id,'message-management',target.host),{action:'archive',archived:target.archived,stateToken:target.stateToken});
    if(currentId===target.id&&currentHost===target.host){$('chat-details-dialog').close();if(result.state)renderState(result.state);}
    toast(t(target.archived?'聊天已归档，消息和草稿保留':'聊天已恢复'));await loadList(true);
  }catch(error){toast(t(error.message));}
  finally{chatnpdArchiveBusy=false;if(state?.chatnpdMode==='chat')$('chatnpd-archive-chat').disabled=!currentAccess().canArchive;}
};
""".encode('utf-8')
        if public_path == '/':
            old = b'<select id="new-chat-type">'
            if data.count(old) != 1:
                raise ChatHistoryUnavailable('手机新建聊天入口已变化，请更新后重试')
            data = data.replace(old, old + '<option value="chatnpd-chat" data-i18n="普通聊天">普通聊天</option>'.encode('utf-8'), 1)
            old = b'<p id="chat-meta" class="muted">'
            if data.count(old) != 1:
                raise ChatHistoryUnavailable('手机聊天详情入口已变化，请更新后重试')
            data = data.replace(old, '<button id="chatnpd-archive-chat" class="plain" type="button" hidden>归档聊天</button>'.encode('utf-8') + old, 1)
        if public_path == '/attachments.js':
            replacements = [
                (b'if(this.rows.length+files.length>10)', b"if(this.rows.length+files.length>(typeof state!=='undefined'&&state?.chatnpdMode==='chat'?8:10))"),
                ("this.error='每条消息最多添加 10 个不同附件'".encode('utf-8'), "this.error=typeof state!=='undefined'&&state?.chatnpdMode==='chat'?'普通聊天最多4张图片和4个文件':'每条消息最多添加 10 个不同附件'".encode('utf-8')),
                (b'if(files.some(f=>!f.size||f.size>20*1024*1024))', b"if(files.some(f=>!f.size||f.size>(typeof state!=='undefined'&&state?.chatnpdMode==='chat'?(f.type.startsWith('image/')?5:10):20)*1024*1024))"),
                ("this.error='每个附件需为 1 字节至 20 MB'".encode('utf-8'), "this.error=typeof state!=='undefined'&&state?.chatnpdMode==='chat'?'普通聊天图片单张5 MiB，文件单个10 MiB':'每个附件需为 1 字节至 20 MB'".encode('utf-8')),
                (b'if([...this.rows,...files].reduce((n,f)=>n+f.size,0)>100*1024*1024)', b"if([...this.rows,...files].reduce((n,f)=>n+f.size,0)>(typeof state!=='undefined'&&state?.chatnpdMode==='chat'?30:100)*1024*1024)"),
                ("this.error='每条消息的附件总计不能超过 100 MB'".encode('utf-8'), "this.error=typeof state!=='undefined'&&state?.chatnpdMode==='chat'?'普通聊天图片总计10 MiB，文件总计20 MiB':'每条消息的附件总计不能超过 100 MB'".encode('utf-8')),
            ]
            for old, new in replacements:
                if data.count(old) != 1:
                    raise ChatHistoryUnavailable('手机附件控件接口已变化，请更新应用后重试')
                data = data.replace(old, new, 1)
        return data
    assets.served_asset_bytes = asset_bytes; httpd.served_asset_bytes = asset_bytes
    original_read_json, original_handle = httpd.Handler.read_json, httpd.Handler.handle_method
    def read_json(handler):
        value = original_read_json(handler)
        if handler.path.split('?', 1)[0] == '/api/sessions' and isinstance(value, dict) and value.get('kind') == 'chatnpd-chat':
            if set(value) != {'id', 'project', 'title', 'kind'}:
                raise service.SubmissionRejected('普通聊天创建参数无效，请重新打开新建弹窗')
        match = re.fullmatch(r'/api/sessions/([0-9a-f-]{36})/stop', handler.path.split('?', 1)[0])
        if match and match[1] in client.known:
            if not isinstance(value, dict) or set(value) != {'expectedTurnId'}:
                raise service.SubmissionRejected('手机停止需要准确的回复回合，请刷新后重试')
            stop_expectation.set(value['expectedTurnId'])
        match = re.fullmatch(r'/api/sessions/([0-9a-f-]{36})/settings', handler.path.split('?', 1)[0])
        if match and match[1] in client.known:
            if (not isinstance(value, dict) or set(value) != {'model', 'effort', 'catalogIdentity', 'stateToken'}
                    or not re.fullmatch(r'[a-f0-9]{64}', str(value.get('catalogIdentity', '')))
                    or not re.fullmatch(r'[a-f0-9]{64}', str(value.get('stateToken', '')))):
                raise service.SubmissionRejected('模型设置状态无效，请重新打开设置后选择')
            settings_expectation.set({'id': match[1], 'catalogIdentity': value['catalogIdentity'], 'stateToken': value['stateToken']})
        match = re.fullmatch(r'/api/sessions/([0-9a-f-]{36})/rename', handler.path.split('?', 1)[0])
        if match and match[1] in client.known:
            if (not isinstance(value, dict) or set(value) != {'title', 'stateToken'}
                    or not re.fullmatch(r'[a-f0-9]{64}', str(value.get('stateToken', '')))):
                raise service.SubmissionRejected('重命名状态无效，请重新打开弹窗')
            rename_expectation.set({'id': match[1], 'stateToken': value['stateToken']})
        return value
    def handle(handler, *args, **kwargs):
        token = stop_expectation.set(None)
        settings_token = settings_expectation.set(None)
        rename_token = rename_expectation.set(None)
        try:
            return original_handle(handler, *args, **kwargs)
        finally:
            stop_expectation.reset(token)
            settings_expectation.reset(settings_token)
            rename_expectation.reset(rename_token)
    httpd.Handler.read_json = read_json; httpd.Handler.handle_method = handle
    return client
