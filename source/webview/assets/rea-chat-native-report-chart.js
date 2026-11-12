import { NATIVE_REPORT_ACCEPTED_SHA256, NATIVE_REPORT_RENDER_CODE } from "./rea-chat-native-report-code.js";

const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  byte => byte.toString(16).padStart(2, "0")).join("");

/** Grant the current fixed report template only to a fixed report published by the
 * completed report tool in this exact parent reply. Model-authored DIL keeps
 * its existing primitive catalog and permissions. */
export async function checkedNativeReportChartProgram({ reference, message, threadId }) {
  const program = reference?.program, report = program?.constants?.nativeReport, owner = report?.owner;
  if (reference?.kind !== "model_dil_v2" || reference.availability !== "ready" || report?.version !== 1
    || reference.sourceMessageId !== message?.id || owner?.threadId !== threadId || owner.messageId !== message.id
    || owner.requestId !== message.requestId || typeof owner.sourceCallId !== "string"
    || Object.keys(owner).some(key => !["threadId", "messageId", "requestId", "sourceCallId"].includes(key))
    || !message.activity?.tools?.some(tool => tool.name === "native_report_view" && tool.id === owner.sourceCallId && tool.status === "complete")
    || typeof program.code !== "string" || program.requiredComponents?.length !== 0
    || Object.keys(program.appData ?? {}).length || Object.keys(program.clientDefinedWidgets ?? {}).length
    || !Array.isArray(report.sections) || report.sections.length < 1 || report.sections.length > 7) return false;
  return NATIVE_REPORT_ACCEPTED_SHA256.includes(await hash(program.code));
}

/** Called only after the above grant. Adapt a reviewed old fixed template to
 * the current local renderer without editing its stored source or constants. */
export function currentNativeReportReference(reference) {
  return { ...reference, program: { ...reference.program, code: NATIVE_REPORT_RENDER_CODE } };
}
