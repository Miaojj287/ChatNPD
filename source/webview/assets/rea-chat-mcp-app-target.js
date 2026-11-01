// The origin widget owns the creation request. The returned Chat owns its
// persisted draft and any later model run, independently of that widget.
export async function createMcpAppTarget({ api, request, text, media, send, readDraft, assertActive, openTarget }) {
  const check = () => { request.signal?.throwIfAborted(); assertActive(); };
  check();
  const origin = readDraft();
  await api.draft({ id: origin.id, text: origin.text, images: origin.images, files: origin.files });
  check();
  const current = readDraft();
  if (current.id !== origin.id || current.text !== origin.text || current.images !== origin.images || current.files !== origin.files) {
    throw Error("原聊天草稿已变化，新聊天尚未创建，请确认后重试。");
  }
  if (typeof api.createMcpAppTarget !== "function") throw Error("插件新聊天入口尚未加载，请更新应用后重试。");
  const target = await api.createMcpAppTarget({ sessionId: request.sessionId, operationId: request.requestId,
    expected: { text: origin.text, imageIds: origin.images.map(item => item.id), fileIds: origin.files.map(item => item.id) },
    text, images: media.images, files: media.files });
  if (!target?.id || target.id === origin.id) throw Error("新聊天目标未确认，请在最近聊天查看，勿重复创建。");
  // From here a failed source check must never create a second destination.
  try { check(); } catch { throw Error("新聊天已创建，原页面已变化；请在最近聊天查看，勿重复创建。"); }
  if (!send) { openTarget(target.id); return {}; }
  let unsubscribe, timer;
  const started = new Promise((resolve, reject) => {
    unsubscribe = api.onEvent(event => {
      if (event.threadId === target.id && ["start", "done"].includes(event.type)) resolve();
    });
    timer = setTimeout(() => reject(Error("新聊天已保存，首回合状态尚未确认；请打开新聊天查看，不要重复发送。")), 15000);
  });
  const pending = api.send({ id: target.id, text: target.draft, images: target.draftImages, files: target.draftFiles });
  try {
    await Promise.race([started, pending]);
    // The actual model run continues in the backend after the source page
    // leaves. Its new Chat receives the original start/done events.
    void pending.catch(() => {});
    openTarget(target.id);
    return {};
  } catch (error) {
    void pending.catch(() => {});
    openTarget(target.id);
    throw error;
  } finally { clearTimeout(timer); unsubscribe?.(); }
}
