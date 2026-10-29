/** Local author identity and acknowledged handoff for the native artifact comments. */
export function artifactCommentAuthor({ available, featureEnabled, account, profile, localProviderAvailable, language = "en" }) {
  if (!available) return undefined;
  if (featureEnabled && account?.userId != null) {
    return { displayName: profile?.name?.trim() || account.email || account.userId,
      userId: account.userId, providerId: "openai", email: account.email };
  }
  if (account?.accountId == null && account?.userId == null && localProviderAvailable) {
    return { displayName: language.toLowerCase().startsWith("zh") ? "本机用户" : "Local user",
      userId: "rea-local-user", providerId: "rea-local-bridge", initials: "CN" };
  }
  return undefined;
}

export function artifactCommentFailureMessage(language = "en") {
  return language.toLowerCase().startsWith("zh")
    ? "未能发送评论。请求已保留在聊天输入框，可重试。"
    : "Could not send comment. Your request is saved in the composer.";
}

let lastHandoffStatus;

/** Read-only diagnostic metadata; comment text and artifact identifiers are omitted. */
export function artifactCommentHandoffStatus() {
  return lastHandoffStatus == null ? undefined : { ...lastHandoffStatus };
}

function handoffStatus(diagnostics, outcome) {
  lastHandoffStatus = { outcome, stage: diagnostics.stage,
    refusalReason: diagnostics.refusalReason ?? null, destination: diagnostics.destination,
    composer: diagnostics.composer, annotationCount: diagnostics.annotationCount,
    accepted: diagnostics.accepted === true };
  return artifactCommentHandoffStatus();
}

/**
 * Flush the native artifact edits before this handoff. Keep the comment's
 * exact metadata in the existing chat composer if a turn cannot accept it.
 */
export async function submitArtifactComment({ signal, isCurrent, flushEdits, createComment, getDestination, retainComment, onFailure, body, turnTrigger }) {
  const current = () => !signal?.aborted && isCurrent();
  if (!current()) return { accepted: false, cancelled: true };
  let comment, accepted = false, destination, diagnostics;
  try {
    comment = createComment();
    // Same metadata shape as artifact-comment-progress.De -> app-initial.unt.
    diagnostics = { submissionSource: comment?.localArtifactCommentContext == null ? "annotation" : "comment",
      annotationCount: 1,
      pageId: comment?.localArtifactAnnotationContext?.pageId ?? comment?.localArtifactCommentContext?.pageId,
      stage: "source_validation", destination: "unknown", composer: "unknown",
      accepted: false, failureLogged: false };
    if (turnTrigger === "artifact_creation") diagnostics.submissionSource = "creation";
    handoffStatus(diagnostics, "pending");
    if (await flushEdits() === false) throw Error("Artifact edits were not saved");
    if (!current()) return { accepted: false, cancelled: true, diagnostics: handoffStatus(diagnostics, "cancelled") };
    diagnostics.stage = "destination_resolution";
    destination = await getDestination();
    diagnostics.threadId = destination?.threadId;
    diagnostics.stage = "destination_validation";
    const own = () => current() && destination?.isCurrent?.() === true;
    if (!own() || typeof destination.submit !== "function") throw Error("Artifact composer is unavailable");
    diagnostics.stage = "chat_handoff";
    await destination.submit({ type: "artifact-annotation-direct-submit", body, comment, comments: [comment],
      turnTrigger, diagnostics,
      isCurrent: own,
      onSubmitError: reason => { diagnostics.refusalReason ??= reason; },
      onAccepted: threadId => { accepted = true; diagnostics.accepted = true;
        diagnostics.threadId = threadId ?? diagnostics.threadId; } });
    if (!accepted) {
      if (diagnostics.refusalReason == null) diagnostics.stage = "acceptance";
      const error = Error("Artifact comment was not accepted");
      error.artifactChatSubmitDiagnostics = diagnostics;
      throw error;
    }
    return { accepted: true, cancelled: false, diagnostics: handoffStatus(diagnostics, "accepted") };
  } catch (error) {
    if (accepted) return { accepted: true, cancelled: false, diagnostics: handoffStatus(diagnostics, "accepted") };
    if (!current()) return { accepted: false, cancelled: true,
      diagnostics: diagnostics == null ? undefined : handoffStatus(diagnostics, "cancelled") };
    const status = diagnostics == null ? undefined : handoffStatus(diagnostics, "retained");
    if (comment != null) retainComment(comment);
    onFailure(error);
    return { accepted: false, retained: comment != null, cancelled: false, diagnostics: status };
  }
}
