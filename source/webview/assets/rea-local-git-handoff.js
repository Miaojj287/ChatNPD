function localPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') || value.split('/').includes('..')) return null;
  return value.length > 1 ? value.replace(/\/+$/, '') : value;
}

// The existing Git action scope already owns this ComposerScope. A menu from
// another chat, cloud surface, host, or checkout cannot borrow its draft.
export function localGitHandoffState({ context, composerValue, executionTarget, projectKind, branch }) {
  if (projectKind !== 'project' || context?.isReadOnly === true || composerValue?.isReadOnly === true) return null;
  if (typeof context?.conversationId !== 'string' || !context.conversationId || composerValue?.kind !== 'local'
    || composerValue.conversationId !== context.conversationId || composerValue.cloudThreadPrototype === true) return null;
  if (context.hostId !== 'local' || context.hostConfig?.id !== 'local' || context.hostConfig.kind !== 'local'
    || executionTarget?.hostId !== 'local' || executionTarget.hostConfig?.id !== 'local' || executionTarget.hostConfig.kind !== 'local') return null;
  const cwd = localPath(context.cwd), root = localPath(context.root), targetCwd = localPath(executionTarget.cwd);
  if (cwd == null || root == null || cwd !== targetCwd || !(cwd === root || cwd.startsWith(root + '/')) || typeof context.codexWorktree !== 'boolean') return null;
  if (context.codexWorktree) return 'to-local';
  return typeof branch === 'string' && branch.trim() ? 'to-worktree' : null;
}

export function localGitHandoffLabel(direction, locale) {
  const traditional = /(?:^|-)(?:Hant|HK|TW|MO)(?:-|$)/i.test(typeof locale === 'string' ? locale.replaceAll('_', '-') : '');
  const chinese = typeof locale === 'string' && /^zh(?:-|$)/i.test(locale.replaceAll('_', '-'));
  if (direction === 'to-local') return chinese ? traditional ? '帶回本機工作區' : '带回本地工作区' : 'Bring changes back to local checkout';
  return chinese ? traditional ? '移交至工作樹' : '移交至工作树' : 'Hand off chat to worktree';
}

export function openLocalGitHandoff({ context, composerScope, executionTarget, projectKind, branch, blockedReason,
  openModal, modal, viewStateAtom, rootsAtom, titleAtom }) {
  if (blockedReason != null || typeof composerScope?.get !== 'function' || typeof openModal !== 'function' || typeof modal !== 'function') return false;
  const direction = localGitHandoffState({ context, composerValue: composerScope.value, executionTarget, projectKind, branch });
  if (direction == null) return false;
  const title = composerScope.get(titleAtom, context.conversationId);
  openModal(composerScope, modal, {
    conversationId: context.conversationId,
    composerViewState: composerScope.get(viewStateAtom),
    executionTarget,
    getActiveWorkspaceRoots: () => composerScope.get(rootsAtom),
    gitRoot: context.root,
    threadHandoff: { conversationTitle: typeof title === 'string' ? title : '', cwd: context.cwd, isWorktreeConversation: context.codexWorktree },
    isLocalModeRemote: false,
    showCrossHostHandoff: false,
  });
  return true;
}
