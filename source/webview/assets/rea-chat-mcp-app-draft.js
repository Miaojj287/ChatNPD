// Draft insertion waits for the current composer save and uses the verified
// backend widget session; it never submits a model request.
export function assertMcpDraftVisible(content) {
  if (content?.some(item => item.annotations?.audience != null && (!Array.isArray(item.annotations.audience) || item.annotations.audience.some(role => !["user", "assistant"].includes(role))))) {
    throw Error("插件草稿的可见对象设置无效。");
  }
  if (content?.some(item => item.annotations?.audience?.includes("assistant") && !item.annotations.audience.includes("user"))) {
    throw Error("只追加草稿的内容必须对用户可见。");
  }
}

export async function appendMcpAppDraft({ api, request, media, text, readDraft, assertActive, applyDraft }) {
  const check = () => {
    request.signal?.throwIfAborted();
    assertActive();
  };
  check();
  const draft = readDraft();
  const sameDraft = () => {
    check();
    const current = readDraft();
    if (current.id !== draft.id || current.text !== draft.text || current.images !== draft.images || current.files !== draft.files) {
      throw Error("输入内容已变化，插件内容未追加，请确认当前草稿后重试。");
    }
  };
  if (typeof api?.appendMcpAppDraft !== "function") throw Error("插件草稿入口尚未加载，请更新应用后重试。");
  await api.draft({ id: draft.id, text: draft.text, images: draft.images, files: draft.files });
  sameDraft();
  const saved = await api.appendMcpAppDraft({ sessionId: request.sessionId,
    expected: { text: draft.text, imageIds: draft.images.map(image => image.id), fileIds: draft.files.map(file => file.id) },
    text, images: media.images, files: media.files });
  try { sameDraft(); }
  catch { throw Error("插件内容已保存到原聊天草稿；当前输入已变化，请返回原聊天查看，不要重复追加。"); }
  if (saved?.id !== draft.id) throw Error("插件草稿目标已变化，请返回原聊天查看。");
  applyDraft(saved);
  return {};
}
