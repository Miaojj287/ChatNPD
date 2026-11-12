import { a as saveOriginalDraft, i as originalDraftAtom, n as originalDraftKey, r as initializeOriginalDraft, t as clearOriginalDraft } from "./request-input-draft-state-7d6f726a4421.js";
import { gRt as originalAutoResolutionAtom, hRt as initializeOriginalAutoResolution } from "./app-initial-feb30b196d11.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METHOD = "item/tool/requestUserInput", LEASE_MS = 5 * 60 * 1000, MAX_ALIASES = 512;
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const identifier = value => typeof value === "string" && value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
const rawIdentifier = value => typeof value === "string" && value.length > 0 && value.length <= 200 && !value.includes("\0") || Number.isSafeInteger(value);
const activeTurn = turn => ["inProgress", "in_progress", "running"].includes(turn?.status);
const fail = (message, code = "channel_user_input_unavailable") => Object.assign(Error(message), { code, status: 409 });
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const desktopOnly = message => fail(message, "channel_user_input_desktop_only");
const DESKTOP_ONLY_NOTICE = "这份工作提问请在桌面完成。频道会继续等待同一任务的最终结果。";
const defaults = {
  initialize: initializeOriginalDraft,
  key: originalDraftKey,
  atom: () => originalDraftAtom,
  save: saveOriginalDraft,
  clear: clearOriginalDraft,
  readDeadline(scope, sessionId, rawId) {
    initializeOriginalAutoResolution();
    const value = scope.get(originalAutoResolutionAtom, { hostId: "local", conversationId: sessionId });
    const deadline = value?.requestId === rawId && value.resolutionState?.status === "scheduled" ? value.resolutionState.deadlineMs : null;
    return Number.isSafeInteger(deadline) && deadline > 0 ? deadline : null;
  },
};

function questionSet(raw) {
  if (!Array.isArray(raw) || raw.length < 1) throw fail("原工作问题格式无效，请在桌面查看。");
  if (raw.length > 16) throw desktopOnly("这份工作提问需在桌面处理；频道最多接收16题完整表单。");
  if (raw.some(question => question?.isSecret === true)) throw desktopOnly("这份提问包含秘密信息，请在原桌面表单回答。");
  const ids = new Set();
  const questions = raw.map(question => {
    if (!object(question) || typeof question.id !== "string" || !question.id || question.id.includes("\0") || ids.has(question.id)
        || typeof question.question !== "string" || !question.question.trim() || question.question.includes("\0")
        || question.header != null && (typeof question.header !== "string" || question.header.includes("\0"))
        || question.isSecret != null && typeof question.isSecret !== "boolean" || question.isOther != null && typeof question.isOther !== "boolean"
        || question.isMultiSelect === true) throw fail("原工作问题格式不能在频道完整显示，请在桌面回答。");
    if (question.id.length > 100 || question.question.length > 2000 || question.header != null && question.header.length > 80)
      throw desktopOnly("完整工作问题超过频道显示范围，请在桌面回答。");
    ids.add(question.id);
    const options = question.options ?? [], labels = new Set();
    if (!Array.isArray(options)) throw fail("原问题选项格式无效，请在桌面查看。");
    if (options.length > 8) throw desktopOnly("这份提问的选项需在桌面处理；频道不会截断原选项。");
    const checked = options.map(option => {
      if (!object(option) || typeof option.label !== "string" || !option.label.trim() || option.label.includes("\0") || labels.has(option.label)
          || typeof option.description !== "string" || option.description.includes("\0")) throw fail("原问题选项不完整，请在桌面回答。");
      if (option.label.length > 500 || option.description.length > 2000) throw desktopOnly("完整工作选项超过频道显示范围，请在桌面回答。");
      labels.add(option.label); return { label: option.label, description: option.description };
    });
    return { id: question.id, ...(question.header != null ? { header: question.header } : {}), question: question.question,
      options: checked, isOther: !checked.length || question.isOther === true, isMultiSelect: false };
  });
  if (new TextEncoder().encode(JSON.stringify(questions)).byteLength > 64 * 1024) throw desktopOnly("完整问题超过频道显示范围，请在桌面回答。");
  return questions;
}
function originalQuestions(questions) {
  if (!Array.isArray(questions) || questions.some(question => !object(question) || !Array.isArray(question.options ?? [])
      || (question.options ?? []).some(option => !object(option)))) throw fail("原工作问题来源不完整，请在桌面查看。");
  return questions.map(question => ({ id: question.id, ...(question.header !== undefined ? { header: question.header } : {}),
    options: (question.options ?? []).map(option => ({ label: option.label, description: option.description })), question: question.question }));
}
function checkedDraft(questions, value) {
  if (!object(value) || Object.keys(value).some(key => !["questionIndex", "answers"].includes(key)) || !Number.isInteger(value.questionIndex)
      || value.questionIndex < 0 || value.questionIndex >= questions.length || !Array.isArray(value.answers) || value.answers.length !== questions.length)
    throw fail("工作提问草稿无效，请重新读取原表单。");
  return { questionIndex: value.questionIndex, answers: value.answers.map((answer, index) => {
    const question = questions[index];
    if (!object(answer) || Object.keys(answer).some(key => !["selectedOptionId", "freeformText"].includes(key))) throw fail("工作提问只支持单选或其他文字答案。");
    const selectedOptionId = answer.selectedOptionId ?? null, freeformText = answer.freeformText ?? null;
    if (selectedOptionId !== null && !question.options.some(option => option.label === selectedOptionId)
        || freeformText !== null && (typeof freeformText !== "string" || freeformText.length > 4000 || freeformText.includes("\0") || !question.isOther))
      throw fail("回答不属于原工作问题。");
    if (question.options.length && selectedOptionId !== null && freeformText?.trim()) throw fail("工作问题只能选一个选项或填写其他答案，不能同时提交两份内容。");
    return { selectedOptionId, freeformText };
  }) };
}
function responseOf(questions, draft) {
  const entries = questions.map((question, index) => {
    const answer = draft.answers[index], selected = answer.selectedOptionId;
    const text = question.options.length && selected !== null ? question.options.find(option => option.label === selected)?.label.trim() : answer.freeformText?.trim();
    if (!text) throw fail("请先明确回答全部工作问题，再提交表单。");
    return [question.id, { answers: [text] }];
  });
  return { answers: Object.fromEntries(entries) };
}

// Injection is only for a caller-owned core fixture; the default instance uses
// the original atom/helpers and the same manager as the original Work form.
export function createWorkChannelInputAdapter({ draftApi = defaults } = {}) {
  const aliases = new Map(), byRequest = new Map();
  function reference(request) {
    if (!object(request) || !identifier(request.sessionId) || request.sessionId.startsWith("chat:") || !identifier(request.turnId) || !identifier(request.clientMessageId))
      throw fail("原工作提问缺少频道会话或回合标识。");
  }
  function reads() {
    const values = [];
    return { async hold(promise) { const value = await promise; if (typeof value?.[Symbol.dispose] === "function") values.push(value); return value; },
      close() { for (const value of values.reverse()) try { value[Symbol.dispose](); } catch {} } };
  }
  async function context({ scope, manager, request, current }, resource) {
    reference(request); current();
    if (!scope || typeof scope.get !== "function" || typeof scope.set !== "function" || typeof manager?.getConversation !== "function" || typeof manager?.getTurnById !== "function")
      throw fail("原工作提问上下文尚未就绪。");
    const state = await resource.hold(manager.getConversation(request.sessionId)); current();
    const turn = await resource.hold(manager.getTurnById(request.sessionId, request.turnId)); current();
    if (state?.id !== request.sessionId || state.archived === true || state.isArchived === true || !Array.isArray(state.requests)
        || !turn || turn.turnId !== request.turnId || turn.params?.threadId !== request.sessionId || turn.params.clientUserMessageId !== request.clientMessageId || !Array.isArray(turn.items)
        || turn.itemsPagination?.hasLoadedOldest === false) throw fail("提问与原工作回合或频道消息不一致，请在桌面查看。");
    if (turn.items.some(item => item?.type === "steeringUserMessage" && item.status !== "pending"
        && (item.serverClientUserMessageId ?? item.clientUserMessageId ?? item.restoreMessage?.id) !== request.clientMessageId))
      throw fail("原工作回合收到其它追加消息，请在桌面处理提问。");
    return { state, turn };
  }
  function pendingRows(snapshot, request, { allowDesktopOnly = false } = {}) {
    if (!activeTurn(snapshot.turn)) return allowDesktopOnly ? { rows: [], blockedCount: 0 } : [];
    const rows = snapshot.state.requests.filter(row => row?.method === METHOD && rawIdentifier(row.id) && row.completed !== true
      && row.params?.threadId === request.sessionId && row.params.turnId === request.turnId);
    if (rows.length > 16) {
      if (allowDesktopOnly) return { rows: [], blockedCount: 1 };
      throw desktopOnly("原工作待答请求过多，请在桌面选择准确表单。");
    }
    const checked = []; let blockedCount = snapshot.state.requests.some(row => row?.method === "item/tool/call" && row.completed !== true
      && row.params?.threadId === request.sessionId && row.params.turnId === request.turnId
      && ["request_onboarding_input", "request_environment_input"].includes(row.params.tool)) ? 1 : 0;
    for (const raw of rows) {
      const matches = snapshot.turn.items.filter(item => item?.type === "userInputResponse" && item.requestId === raw.id && item.turnId === request.turnId);
      if (matches.length !== 1 || matches[0].completed === true || !equal(originalQuestions(matches[0].questions), originalQuestions(raw.params.questions)))
        throw fail("原工作提问尚未完整返回或已经回答，请在桌面查看。");
      try {
        if (raw.params.tool === "request_onboarding_input" || raw.params.tool === "request_environment_input" || raw.params.isOnboardingDynamicInput === true || raw.params.environmentInput != null)
          throw desktopOnly("设置或环境提问只能在原桌面处理。");
        const questions = questionSet(raw.params.questions);
        checked.push({ raw, questions, fingerprint: JSON.stringify(raw.params) });
      } catch (error) {
        if (!allowDesktopOnly || error?.code !== "channel_user_input_desktop_only") throw error;
        blockedCount += 1;
      }
    }
    if (!allowDesktopOnly && blockedCount) throw desktopOnly("设置或环境提问只能在原桌面处理。");
    return allowDesktopOnly ? { rows: checked, blockedCount } : checked;
  }
  function requestKey(request, rawId) { return JSON.stringify([request.sessionId, request.turnId, request.clientMessageId, typeof rawId, rawId]); }
  function remember(scope, request, row, current) {
    const key = requestKey(request, row.raw.id), old = byRequest.get(key); current();
    const deadline = draftApi.readDeadline?.(scope, request.sessionId, row.raw.id) ?? null; current();
    if (deadline != null && (!Number.isSafeInteger(deadline) || deadline <= 0)) throw fail("原提问期限尚未确认。");
    if (old) {
      if (old.scope !== scope || old.fingerprint !== row.fingerprint) throw fail("原工作提问或所属窗口已变化，请在桌面处理。");
      if (deadline != null && deadline <= old.expiresAt) { old.expiresAt = deadline; old.expirySource = "request-deadline"; }
      return old;
    }
    if (aliases.size >= MAX_ALIASES) throw fail("频道提问记录已达上限，请在桌面处理当前表单。");
    const entry = { inputId: crypto.randomUUID(), key, scope, sessionId: request.sessionId, turnId: request.turnId, clientMessageId: request.clientMessageId,
      rawId: row.raw.id, fingerprint: row.fingerprint, expiresAt: deadline ?? Date.now() + LEASE_MS,
      expirySource: deadline == null ? "channel-lease" : "request-deadline", saving: false, submitted: false };
    aliases.set(entry.inputId, entry); byRequest.set(key, entry); return entry;
  }
  function forgetAbsent(scope, request, rows) {
    const keys = new Set(rows.map(row => requestKey(request, row.raw.id)));
    for (const entry of aliases.values()) if (entry.scope === scope && entry.sessionId === request.sessionId && entry.turnId === request.turnId
      && entry.clientMessageId === request.clientMessageId && !entry.saving && !keys.has(entry.key)) { aliases.delete(entry.inputId); byRequest.delete(entry.key); }
  }
  async function forgetFinishedPriorTurns(args, resource) {
    const candidates = [...aliases.values()].filter(entry => entry.scope === args.scope && entry.sessionId === args.request.sessionId
      && entry.turnId !== args.request.turnId && !entry.saving);
    const turns = new Map();
    for (const entry of candidates) {
      if (!turns.has(entry.turnId)) {
        let turn;
        try { turn = await resource.hold(args.manager.getTurnById(entry.sessionId, entry.turnId)); }
        catch { args.current(); continue; }
        args.current(); turns.set(entry.turnId, turn);
      }
      const turn = turns.get(entry.turnId);
      if (turn?.turnId !== entry.turnId || turn.params?.threadId !== entry.sessionId || turn.params.clientUserMessageId !== entry.clientMessageId
          || !["completed", "failed", "interrupted", "canceled"].includes(turn.status)) continue;
      args.current();
      if (aliases.get(entry.inputId) === entry && !entry.saving) { aliases.delete(entry.inputId); byRequest.delete(entry.key); }
    }
  }
  function originalDraft(scope, request, row, current) {
    current(); draftApi.initialize(); current();
    const key = draftApi.key("local", request.sessionId, row.raw.id), map = scope.get(draftApi.atom());
    if (!map || typeof map.get !== "function") throw fail("原工作回答草稿尚未就绪。");
    const value = map.get(key);
    if (value != null && (!object(value) || value.requestId !== row.raw.id || value.conversationId !== request.sessionId || !object(value.draft))) throw fail("原工作草稿归属已变化。");
    const draft = value == null ? { questionIndex: 0, answers: row.questions.map(() => ({ selectedOptionId: null, freeformText: null })) } : checkedDraft(row.questions, value.draft);
    return { key, draft, savedState: JSON.stringify(value ?? null) };
  }
  async function token(entry, saved, current) {
    const bytes = new TextEncoder().encode(JSON.stringify([entry.inputId, typeof entry.rawId, entry.rawId, entry.fingerprint, saved.savedState]));
    const hash = await crypto.subtle.digest("SHA-256", bytes); current();
    return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
  }
  function live(entry, scope, request, row, current) {
    current();
    if (entry.scope !== scope || entry.sessionId !== request.sessionId || entry.turnId !== request.turnId || entry.clientMessageId !== request.clientMessageId
        || entry.rawId !== row.raw.id || entry.fingerprint !== row.fingerprint || entry.expiresAt <= Date.now() || entry.submitted) throw fail("这份频道提问已结束、变化或已经提交，请在桌面查看。");
  }
  function writeEntry(scope, request) {
    if (typeof request.inputId !== "string" || !UUID.test(request.inputId) || typeof request.expectedDraftToken !== "string" || !/^[a-f0-9]{64}$/.test(request.expectedDraftToken))
      throw fail("频道工作提问草稿标识无效。");
    const entry = aliases.get(request.inputId);
    if (!entry || entry.scope !== scope || entry.saving || entry.submitted) throw fail("原工作回答正在提交或尚未就绪，未重复保存。");
    return entry;
  }
  async function checkedWrite(args, resource, entry) {
    const first = await context(args, resource), row = pendingRows(first, args.request).find(row => row.raw.id === entry.rawId);
    if (!row) throw fail("原工作提问已经结束或不属于当前回合。");
    if (remember(args.scope, args.request, row, args.current) !== entry) throw fail("原频道提问标识已变化。");
    live(entry, args.scope, args.request, row, args.current);
    const saved = originalDraft(args.scope, args.request, row, args.current), hash = await token(entry, saved, args.current);
    if (hash !== args.request.expectedDraftToken) throw fail("桌面回答草稿已变化，请重新读取当前问题后再回答。");
    const latest = await context(args, resource), fresh = pendingRows(latest, args.request).find(row => row.raw.id === entry.rawId);
    if (!fresh) throw fail("原工作提问已经结束，回答未提交。");
    if (remember(args.scope, args.request, fresh, args.current) !== entry) throw fail("原频道提问标识已变化。");
    live(entry, args.scope, args.request, fresh, args.current);
    const actual = originalDraft(args.scope, args.request, fresh, args.current);
    if (actual.savedState !== saved.savedState) throw fail("桌面回答草稿已变化，请重新读取当前问题后再回答。");
    return { row: fresh, saved: actual };
  }
  async function workChannelInputs(args) {
    const resource = reads();
    try {
      const snapshot = await context(args, resource), { rows, blockedCount } = pendingRows(snapshot, args.request, { allowDesktopOnly: true });
      if (blockedCount) return { status: "ready", sessionId: args.request.sessionId, turnId: args.request.turnId, inputs: [], desktopOnlyNotice: DESKTOP_ONLY_NOTICE };
      forgetAbsent(args.scope, args.request, rows);
      if (activeTurn(snapshot.turn)) await forgetFinishedPriorTurns(args, resource);
      const inputs = [];
      for (const row of rows) {
        const entry = remember(args.scope, args.request, row, args.current);
        if (entry.submitted || entry.expiresAt <= Date.now()) continue;
        const saved = originalDraft(args.scope, args.request, row, args.current), draftToken = await token(entry, saved, args.current);
        if (originalDraft(args.scope, args.request, row, args.current).savedState !== saved.savedState) throw fail("桌面草稿正在变化，请重新读取当前问题。");
        inputs.push({ inputId: entry.inputId, turnId: entry.turnId, questions: row.questions, expiresAt: entry.expiresAt, expirySource: entry.expirySource,
          draft: saved.draft, draftToken, answerMode: "single-or-other" });
      }
      return { status: "ready", sessionId: args.request.sessionId, turnId: args.request.turnId, inputs };
    } finally { resource.close(); }
  }
  async function saveWorkChannelInputDraft(args) {
    reference(args.request); const entry = writeEntry(args.scope, args.request), resource = reads(); entry.saving = true;
    try {
      const { row, saved } = await checkedWrite(args, resource, entry), draft = checkedDraft(row.questions, args.request.draft);
      args.current(); draftApi.save(args.scope, saved.key, { conversationId: entry.sessionId, draft, requestId: entry.rawId }); args.current();
      const actual = originalDraft(args.scope, args.request, row, args.current);
      if (!equal(actual.draft, draft)) throw fail("原回答草稿保存结果未确认，请在桌面查看。");
      const draftToken = await token(entry, actual, args.current);
      if (originalDraft(args.scope, args.request, row, args.current).savedState !== actual.savedState) throw fail("桌面草稿已再次变化，请重新读取当前问题。");
      return { handled: true, sessionId: entry.sessionId, turnId: entry.turnId, inputId: entry.inputId, draft: actual.draft, draftToken };
    } finally { entry.saving = false; resource.close(); }
  }
  async function answerWorkChannelInput(args) {
    reference(args.request); const entry = writeEntry(args.scope, args.request), resource = reads(); entry.saving = true;
    try {
      const { row, saved } = await checkedWrite(args, resource, entry), draft = checkedDraft(row.questions, args.request.draft), response = responseOf(row.questions, draft);
      if (!equal(draft, saved.draft)) throw fail("请先保存当前工作表单的全部答案，再提交。");
      if (typeof args.manager.replyWithUserInputResponse !== "function") throw fail("原工作回答入口尚未就绪。");
      args.current(); draftApi.clear(args.scope, saved.key, entry.rawId); args.current(); entry.submitted = true;
      try { await args.manager.replyWithUserInputResponse(entry.sessionId, entry.rawId, response); args.current(); }
      catch { throw fail("工作回答已提交或结果未确认，请在桌面检查；频道不会自动重发。", "channel_user_input_unconfirmed"); }
      const expected = Object.fromEntries(Object.entries(response.answers).map(([key, value]) => [key, value.answers])), end = Date.now() + 4000;
      while (Date.now() < end) {
        const snapshot = await context(args, resource);
        const pending = snapshot.state.requests.some(row => row?.method === METHOD && row.id === entry.rawId);
        const items = snapshot.turn.items.filter(item => item?.type === "userInputResponse" && item.requestId === entry.rawId && item.turnId === entry.turnId);
        if (!pending && items.length === 1 && items[0].completed === true && equal(items[0].answers, expected)) {
          if (aliases.get(entry.inputId) === entry) { aliases.delete(entry.inputId); byRequest.delete(entry.key); }
          return { handled: true, sessionId: entry.sessionId, turnId: entry.turnId, inputId: entry.inputId };
        }
        await new Promise(resolve => setTimeout(resolve, 100)); args.current();
      }
      throw fail("原工作回答结果尚未确认，请在桌面查看；频道不会自动重发。", "channel_user_input_unconfirmed");
    } finally { entry.saving = false; resource.close(); }
  }
  return { workChannelInputs, saveWorkChannelInputDraft, answerWorkChannelInput };
}
const adapter = createWorkChannelInputAdapter();
export const workChannelInputs = args => adapter.workChannelInputs(args);
export const saveWorkChannelInputDraft = args => adapter.saveWorkChannelInputDraft(args);
export const answerWorkChannelInput = args => adapter.answerWorkChannelInput(args);
