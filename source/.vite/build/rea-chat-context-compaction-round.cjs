"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { createInputCounter, configurationIdentity, publicWitness } = require("./rea-chat-input-count.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const error = (code, message) => Object.assign(Error(message), { code });
const prefixMatches = (input, prefix) => Array.isArray(input) && input.length >= prefix.length && hash(input.slice(0, prefix.length)) === hash(prefix);
const { keepRecentTurns, selectOlderCompletePrefix, validateWireCut } = require("./rea-chat-context-keep-recent.cjs");

// This gate handles only the current owned Chat sampling request. Saved
// background HTTP continuations and children retain their existing contracts.
function createCurrentInputCompaction({ store, running, resolveModel, buildRequest, fetchImpl, announce,
  responsesContext, applyWindow, saveResponsesWindow, validResponsesOutput, anthropicLifecycle }) {
  function forReply({ threadId, requestId, assistantId, sender, settings, key, signal, canonicalHooks = null }) {
    const task = running.get(threadId), initial = store.read(threadId), branchRevision = initial.replyVariants?.revision ?? 0;
    const keptTurns = keepRecentTurns(initial);
    const fingerprint = configurationIdentity(settings, key), selectedModel = hash(initial.messages.find(message => message.id === assistantId)?.modelSelection ?? initial.modelSelection ?? null);
    const counter = createInputCounter({ fetchImpl, maxCounts: 24 });
    const limit = settings.autoCompactTokenLimit, contextWindow = settings.contextWindow;
    const enabled = ["responses", "anthropic-messages"].includes(settings.wireApi) && Number.isSafeInteger(limit) && limit >= 1024
      && Number.isSafeInteger(contextWindow) && limit < contextWindow;
    function assertCurrent() {
      if (signal.aborted) throw signal.reason ?? error("INPUT_COUNT_STOPPED", "当前回复已停止");
      const current = store.read(threadId), reply = current.messages.find(message => message.id === assistantId && message.requestId === requestId);
      if (running.get(threadId) !== task || task?.requestId !== requestId || task?.sender !== sender || task?.controller?.signal !== signal
          || sender.isDestroyed?.() || current.archived || current.subAgent || reply?.role !== "assistant" || reply.status !== "streaming"
          || (current.replyVariants?.revision ?? 0) !== branchRevision
          || keepRecentTurns(current) !== keptTurns
          || hash(reply.modelSelection ?? current.modelSelection ?? null) !== selectedModel)
        throw error("INPUT_COUNT_OWNER_CHANGED", "当前输入计数的回复或分支归属已变化");
      const resolved = resolveModel({ ...current, modelSelection: reply.modelSelection ?? current.modelSelection });
      // The catalog returns enabled effort choices; the running reply stores
      // the exact chosen effort. Match runReply's normalization before comparing
      // the connection, rather than treating the catalog default as this turn.
      const currentSettings = require("./rea-model-reasoning.cjs").reasoningForModel(resolved.settings, reply.reasoningEffort ?? null);
      if (configurationIdentity(currentSettings, resolved.key) !== fingerprint)
        throw error("INPUT_COUNT_MODEL_CHANGED", "当前输入计数的模型连接或配置已变化");
      return current;
    }
    function saveWitness(witness) {
      assertCurrent();
      // A small public receipt is distinct from provider usage and contains no
      // body, key, beta payload, thinking or compaction signature.
      store.updateMetadata(threadId, thread => {
        const reply = thread.messages.find(message => message.id === assistantId && message.requestId === requestId);
        if (reply?.status !== "streaming" || signal.aborted) throw error("INPUT_COUNT_OWNER_CHANGED", "原输入计数回合已结束");
        reply.currentInputCountWitness = publicWitness(witness);
      });
    }
    function candidate(body) {
      const thread = assertCurrent(), assistantIndex = thread.messages.findIndex(message => message.id === assistantId && message.requestId === requestId);
      let index = -1;
      for (let i = 0; i < assistantIndex; i++) if (thread.messages[i].role === "assistant" && thread.messages[i].status === "complete") index = i;
      const kept = keptTurns ? selectOlderCompletePrefix(thread, { keep: keptTurns, currentAssistantId: assistantId }) : null;
      if (keptTurns && !kept) return null;
      if (kept) index = kept.index;
      if (index < 1) return null;
      const prefixThread = kept?.prefixThread ?? { ...thread, messages: thread.messages.slice(0, index + 1) }, throughMessageId = thread.messages[index].id;
      const request = buildRequest(prefixThread, settings);
      if (settings.wireApi === "responses") {
        const sourceInput = request.body.input;
        if (!Array.isArray(sourceInput) || sourceInput.length < 1) return null;
        const appliedPrefix = applyWindow(sourceInput, responsesContext(thread, settings, key));
        if (!prefixMatches(body.input, appliedPrefix)) return null;
        if (kept) try { validateWireCut(body, appliedPrefix, "responses"); } catch { return null; }
        return { protocol: "responses", prefixThread, throughMessageId, sourceHash: hash(sourceInput), sourceItemsCount: sourceInput.length,
          prefix: appliedPrefix, inputHash: hash(body.input), bodyHash: hash(body), sourceInput, ...(kept ? { tailPolicy: kept.tailPolicy } : {}) };
      }
      if (!anthropicLifecycle || typeof canonicalHooks?.rebaseCompaction !== "function") return null;
      let witness, original;
      try {
        witness = anthropicLifecycle.latestWitness(prefixThread, settings, key);
        if (!witness || witness.throughMessageId !== throughMessageId) return null;
        original = anthropicLifecycle.canonicalStore.readForCompaction({ witness, threadId, settings, key, assertCurrent });
      } catch { return null; }
      if (!prefixMatches(body.messages, original.canonicalMessages) || hash(body.tools ?? []) !== hash(original.tools ?? [])
          || hash(body.system ?? null) !== hash(original.system)) return null;
      if (kept) try { validateWireCut(body, original.canonicalMessages, "anthropic-messages"); } catch { return null; }
      return { protocol: "anthropic-messages", prefixThread, throughMessageId, sourceHash: original.sourceHash,
        sourceItemsCount: original.sourceItemsCount, prefix: original.canonicalMessages, witness, original,
        inputHash: hash(body.messages), bodyHash: hash(body), ...(kept ? { tailPolicy: kept.tailPolicy } : {}) };
    }
    function assertCandidate(source, body) {
      const next = candidate(body);
      if (!next || next.protocol !== source.protocol || next.throughMessageId !== source.throughMessageId
          || next.sourceHash !== source.sourceHash || next.sourceItemsCount !== source.sourceItemsCount
          || next.bodyHash !== source.bodyHash || next.inputHash !== source.inputHash
          || hash(next.prefix) !== hash(source.prefix) || next.witness?.id !== source.witness?.id)
        throw error("INPUT_COMPACTION_CHANGED", "压缩期间当前输入或完整历史前缀已变化，结果未采用");
    }
    async function compact(source, body, counted, roundIndex) {
      const thread = assertCurrent();
      const oldFingerprint = settings.wireApi === "anthropic-messages"
        ? anthropicLifecycle.configurationIdentity(settings, key)
        : hash({ baseUrl: settings.baseUrl, model: settings.model, wireApi: settings.wireApi, key: createHash("sha256").update(key ?? "").digest("hex") });
      if ((thread.contextCompactions ?? []).some(row => row.source === "automatic" && row.sourceHash === source.sourceHash && row.configIdentity === oldFingerprint))
        return { body, attempted: false, reason: "already-attempted-prefix" };
      if (source.protocol === "anthropic-messages") {
        try { anthropicLifecycle.capability(source.prefixThread); } catch { return { body, attempted: false, reason: "signed-capability-unavailable" }; }
      }
      const id = randomUUID(), operationId = randomUUID(), compactionRequestId = randomUUID(), startedAt = Date.now();
      const record = { version: 1, id, operationId, requestId: compactionRequestId, parentRequestId: requestId, parentMessageId: assistantId,
        status: "in_progress", source: "automatic", protocol: source.protocol, createdAt: startedAt,
        throughMessageId: source.throughMessageId, sourceItemsCount: source.sourceItemsCount, sourceHash: source.sourceHash,
        model: settings.model, configIdentity: oldFingerprint, ...(source.tailPolicy ? { tailPolicy: source.tailPolicy } : {}),
        trigger: { kind: "current-request-input-count", countWitnessId: counted.id, bodyHash: counted.bodyHash, payloadHash: counted.payloadHash,
          inputTokens: counted.inputTokens, tokenLimit: limit, roundIndex, keptTailItems: (source.protocol === "responses" ? body.input.length : body.messages.length) - source.prefix.length } };
      const controller = new AbortController(); let canonicalRebased = false;
      let saved = store.update(threadId, thread => { thread.contextCompactions = [...(thread.contextCompactions ?? []), record].slice(-32); thread.contextRevision = (thread.contextRevision ?? 0) + 1; });
      announce(sender, saved, operationId);
      const owns = () => running.get(threadId) === task && store.read(threadId).contextCompactions?.some(row => row.id === id && row.parentRequestId === requestId);
      const abort = () => {
        controller.abort(signal.reason ?? error("INPUT_COMPACTION_STOPPED", "自动压缩已停止"));
        if (owns()) try { saved = store.update(threadId, thread => { const row = thread.contextCompactions.find(row => row.id === id); if (row?.status === "in_progress") { row.status = "stopping"; row.cancellationRequestedAt = Date.now(); thread.contextRevision = (thread.contextRevision ?? 0) + 1; } }); announce(sender, saved, operationId); } catch {}
      };
      signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
      const timer = setTimeout(() => controller.abort(error("INPUT_COMPACTION_TIMEOUT", "当前输入自动压缩结果未确认，原上下文保留")), 180000); timer.unref?.();
      const check = () => { if (controller.signal.aborted) throw controller.signal.reason; assertCandidate(source, body); };
      try {
        check(); let result, replacement, outputHash, extra = {};
        if (source.protocol === "responses") {
          const response = await fetchImpl(settings.baseUrl.replace(/\/+$/, "") + "/responses/compact", {
            method: "POST", redirect: "error", signal: controller.signal,
            headers: { "content-type": "application/json", accept: "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
            body: JSON.stringify({ model: settings.model, input: clone(source.prefix), ...(body.instructions !== undefined ? { instructions: body.instructions } : {}) }),
          });
          if (!response.ok) throw error("INPUT_COMPACTION_HTTP", await require("./rea-chat-model-errors.cjs").readModelError(response, { key, baseUrl: settings.baseUrl }));
          if (!response.headers.get("content-type")?.includes("json")) throw error("INPUT_COMPACTION_RESPONSE", "模型服务没有返回完整压缩JSON");
          result = JSON.parse(await require("./rea-chat-tools.cjs").responseText(response, 16 * 1024 * 1024));
          if (!validResponsesOutput(result.output)) throw error("INPUT_COMPACTION_RESPONSE", "模型服务没有确认完整压缩上下文");
          check(); outputHash = hash(result.output);
          saveResponsesWindow({ version: 1, id, threadId, configIdentity: oldFingerprint, sourceHash: source.sourceHash,
            sourceItemsCount: source.sourceItemsCount, outputHash, output: result.output, createdAt: Date.now() });
          replacement = { ...clone(body), input: [...clone(result.output), ...clone(body.input.slice(source.prefix.length))] };
          if (result.usage) extra.usage = require("./rea-chat-stream.cjs").usageSnapshot(result.usage);
        } else {
          result = await anthropicLifecycle.compact({ thread: source.prefixThread, witness: source.witness,
            owner: { threadId, requestId: compactionRequestId, messageId: assistantId, branchRevision }, settings, key,
            signal: controller.signal, assertCurrent: check });
          check();
          const rebased = canonicalHooks.rebaseCompaction({ body, roundIndex, originalWitness: source.witness,
            compactionWitness: result.descriptor, ownerCompactionRequestId: compactionRequestId });
          canonicalRebased = true;
          replacement = rebased.body; outputHash = result.descriptor.canonicalHash;
          extra.anthropicDescriptor = result.descriptor; if (result.usage) extra.usage = result.usage;
        }
        check();
        const field = source.protocol === "responses" ? "input" : "messages";
        const tailSize = body[field].length - source.prefix.length;
        if (hash(replacement[field].slice(replacement[field].length - tailSize)) !== hash(body[field].slice(source.prefix.length)))
          throw error("INPUT_COMPACTION_TAIL", "自动压缩没有保持当前输入尾部，结果未采用");
        saved = store.update(threadId, thread => {
          const row = thread.contextCompactions.find(row => row.id === id && row.parentRequestId === requestId);
          if (row?.status !== "in_progress" || signal.aborted) throw error("INPUT_COMPACTION_STOPPED", "原自动压缩操作已结束");
          Object.assign(row, { status: "complete", completedAt: Date.now(), outputHash, ...extra });
          thread.activeCompactionId = id; thread.contextRevision = (thread.contextRevision ?? 0) + 1;
        });
        return { body: replacement, attempted: true, status: "complete", compactionId: id,
          ...(source.protocol === "anthropic-messages" ? { requiredBeta: result.descriptor.requiredBeta } : {}) };
      } catch (failure) {
        if (owns()) saved = store.update(threadId, thread => {
          const row = thread.contextCompactions.find(row => row.id === id && row.parentRequestId === requestId);
          if (!["in_progress", "stopping"].includes(row?.status)) return;
          Object.assign(row, { status: signal.aborted || controller.signal.aborted ? "interrupted" : "error", completedAt: Date.now(),
            error: require("./rea-chat-model-errors.cjs").modelErrorMessage({ message: signal.reason?.code === "USER_STOP" ? "自动压缩已停止" : failure.message ?? "当前输入自动压缩失败，原上下文保留" }, { key, baseUrl: settings.baseUrl }) });
          thread.contextRevision = (thread.contextRevision ?? 0) + 1;
        });
        if (signal.aborted) throw signal.reason ?? failure;
        if (canonicalRebased) throw error("INPUT_COMPACTION_REBASE_UNCOMMITTED", "新签名上下文采用结果未确认，已停止发送并保留原历史");
        assertCurrent(); return { body, attempted: true, status: "error", compactionId: id };
      } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); if (owns()) announce(sender, store.read(threadId), operationId); }
    }
    async function beforeRound({ body, roundIndex, requiredBeta = null }) {
      if (!enabled) return { body, requiredBeta, counted: false, reason: "not-enabled" };
      assertCurrent();
      const owner = { threadId, requestId, assistantId, branchRevision, roundIndex };
      const counted = await counter.count({ body, settings, key, owner, requiredBeta, assertCurrent, signal });
      saveWitness(counted);
      if (counted.status !== "complete") return { body, requiredBeta, counted: false, reason: counted.errorCode, countWitness: publicWitness(counted) };
      let next = { body, requiredBeta, counted: true, countWitness: publicWitness(counted) };
      if (counted.inputTokens >= limit) {
        const source = candidate(body);
        if (source) {
          const compacted = await compact(source, body, counted, roundIndex);
          next = { ...next, ...compacted, requiredBeta: compacted.requiredBeta ?? requiredBeta };
          if (compacted.status === "complete") {
            const final = await counter.count({ body: next.body, settings, key, owner, requiredBeta: next.requiredBeta, assertCurrent, signal });
            saveWitness(final); next.countWitness = publicWitness(final); next.counted = final.status === "complete";
          }
        } else next.reason = "no-closed-complete-prefix";
      }
      if (next.countWitness.status === "complete" && next.countWitness.inputTokens >= contextWindow)
        throw error("CURRENT_INPUT_CONTEXT_LIMIT", "当前输入仍超过已配置的模型窗口，已保留本回合内容和工具结果，请明确缩短输入后继续");
      return next;
    }
    return Object.freeze({ beforeRound, observation: counter.observation });
  }
  return Object.freeze({ forReply });
}

module.exports = { createCurrentInputCompaction };
