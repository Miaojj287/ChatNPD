// 26.1103 composer "/delete" (永久删除聊天) for local Work threads. 26.1021
// only offers permanent delete from the sidebar row menu; this registers the
// same action as a slash command and opens the original DeleteThreadDialog,
// for threads on the local host.
import { qm as registerSlashCommand, qvn as openModal, NYn as isRemoteHost } from "./app-initial-feb30b196d11.js";
import { _V as Trash16, vV as Trash20, dkt as useIntl, rCt as useScope, Bst as appScope } from "./app-shared-2cae01273bae.js";

let Dialog = null;
const loadDialog = async () => (Dialog ??= (await import("./delete-thread-dialog-7a9e7f1312fd.js")).DeleteThreadDialog);
export function useWorkDeleteSlashCommand({ conversationId, hostId }) {
  const intl = useIntl(), scope = useScope(appScope);
  let remote = true; try { remote = isRemoteHost(hostId); } catch { remote = true; }
  // ChatNPD's merged Chat/Work layout reports the "work" app mode, which the
  // original uses to hide permanent delete; local threads support thread/delete.
  const enabled = Boolean(conversationId && hostId && !remote);
  registerSlashCommand({ id: "delete", title: intl.formatMessage({ id: "composer.deleteSlashCommand.title", defaultMessage: "Permanently delete chat" }),
    description: intl.formatMessage({ id: "composer.deleteSlashCommand.description", defaultMessage: "Confirm deletion of this chat and its associated chats" }),
    requiresEmptyComposer: true, Icon: { 16: Trash16, 20: Trash20 }, enabled, dependencies: [conversationId, hostId, enabled],
    onSelect: async () => { if (!enabled) return; const Component = await loadDialog();
      openModal(scope, Component, { conversationId, hostId, returnFocusTo: document.activeElement }); } });
}
