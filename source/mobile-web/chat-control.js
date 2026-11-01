// Retain the existing phone controls, but bind ordinary Chat Stop to the
// response identity rendered on the phone. Work keeps its original handler.
document.addEventListener("click", event => {
  if (!event.target.closest?.("#stop") || typeof state === "undefined" || state?.chatnpdMode !== "chat") return;
  event.preventDefault(); event.stopImmediatePropagation();
  const id = currentId, host = currentHost, expectedTurnId = state.activeTurnId;
  if (!expectedTurnId || !currentAccess().canInterrupt) return;
  const button = document.getElementById("stop"); button.disabled = true;
  void api(sessionUrl(id, "stop", host), { expectedTurnId }).then(result => {
    if (currentId === id && currentHost === host) toast(result.ok ? "已请求停止" : "该回复已结束，请查看聊天状态");
  }).catch(error => { if (currentId === id && currentHost === host) toast(error.message); })
    .finally(() => { if (button.isConnected) button.disabled = false; });
}, true);
