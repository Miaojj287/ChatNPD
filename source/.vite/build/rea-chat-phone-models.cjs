"use strict";
const { createHash } = require("node:crypto");
const { reasoningForModel } = require("./rea-model-reasoning.cjs");
const { stateToken } = require("./rea-chat-phone-control.cjs");

function createPhoneModels({ store, running, providerCatalog, hasPendingToolCall, trusted, emit }) {
  // Catalogue projection uses public configuration only. Never resolve keys or
  // service addresses to display or change the next reply's selection.
  function catalog(thread) {
    if (!providerCatalog) throw Error("聊天模型目录尚未就绪");
    const snapshot = providerCatalog.publicSnapshot();
    const identity = createHash("sha256").update(JSON.stringify({ threadId: thread.id, snapshot })).digest("hex");
    const rows = snapshot.enabledModels;
    const counts = new Map();
    for (const row of rows) counts.set(row.model, (counts.get(row.model) ?? 0) + 1);
    let selection = thread.modelSelection ?? snapshot.defaultSelection;
    if (selection?.providerId === "default" && selection.modelId === "default") selection = snapshot.selectionAliases["default/default"] ?? selection;
    const current = rows.find(row => row.providerId === selection?.providerId && row.id === selection?.modelId);
    const saved = thread.reasoningSelection;
    const matches = saved?.modelSelection?.providerId === current?.providerId && saved?.modelSelection?.modelId === current?.id;
    const currentEffort = current?.reasoningEfforts?.length
      ? matches && current.reasoningEfforts.includes(saved.effort) ? saved.effort : current.defaultReasoningEffort : null;
    return { threadId: thread.id, identity, stateToken: stateToken(thread),
      models: rows.map(row => ({ id: row.workModelId, name: counts.get(row.model) > 1 ? `${row.model} · ${row.providerName}` : row.model,
        efforts: row.reasoningEfforts, defaultEffort: row.defaultReasoningEffort })),
      currentModel: current?.workModelId ?? null, currentModelName: current?.model ?? null, currentEffort,
      modelSource: "chatnpd-settings", modelError: current ? null : rows.length ? "当前模型已停用或移除，请选择可用模型" : "请先在桌面模型设置中启用连接和模型",
      cache: { identity, state: "current" }, fastMode: { allowed: false } };
  }
  function current(thread) {
    try {
      const value = catalog(thread);
      return { model: value.currentModelName, modelSelectionId: value.currentModel, effort: value.currentEffort,
        modelCatalogIdentity: value.identity, canChangeModel: value.models.length > 0 };
    } catch {
      return { model: null, modelSelectionId: null, effort: null, modelCatalogIdentity: null, canChangeModel: false };
    }
  }
  function settings(input) {
    const thread = store.read(input.id), value = catalog(thread);
    if (thread.archived || running.has(thread.id) || hasPendingToolCall(thread.id)) throw Error("请等待聊天操作结束或恢复归档后再选择模型");
    if (input.catalogIdentity !== value.identity || input.stateToken !== value.stateToken) throw Error("模型配置或聊天状态已变化，请刷新模型设置后重试");
    const snapshot = providerCatalog.publicSnapshot(), row = snapshot.enabledModels.find(row => row.workModelId === input.model);
    if (!row) throw Error("请选择设置中已启用的模型");
    const selection = providerCatalog.checkedSelection(row.selection);
    const effort = reasoningForModel({ ...row, wireApi: row.wireApi }, input.effort).reasoningEffort;
    const window = require("./rea-provider-window-owner.cjs").existingMainPrimary(), sender = window?.webContents;
    if (!sender || sender.isDestroyed()) throw Error("桌面主窗口尚未就绪");
    trusted({ sender, senderFrame: sender.mainFrame });
    const saved = store.update(thread.id, next => {
      if (stateToken(next) !== input.stateToken) throw Error("聊天状态已变化，请刷新后重试");
      next.modelSelection = selection;
      next.reasoningSelection = { modelSelection: selection, effort };
    });
    emit(sender, { type: "settings-updated", threadId: saved.id, modelSelection: saved.modelSelection,
      reasoningSelection: saved.reasoningSelection, updatedAt: saved.updatedAt });
    emit(sender, { type: "history", threadId: saved.id });
    return { applied: true, confirmed: true, model: row.workModelId, modelName: row.model, effort,
      catalogIdentity: value.identity, stateToken: stateToken(saved) };
  }
  return { catalog: id => catalog(store.read(id)), current, settings };
}
module.exports = { createPhoneModels };
