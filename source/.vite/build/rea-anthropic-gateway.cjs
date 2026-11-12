"use strict";

const { randomUUID } = require("node:crypto");
const { toChatRequest, readSse, writeEvent } = require("./rea-chat-gateway.cjs");
const { providerStreamError } = require("./rea-gateway-errors.cjs");

function imageBlock(url) {
  const base64 = url.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!base64) throw Error("Anthropic Messages requires a supported embedded image");
  return { type: "image", source: { type: "base64",
    media_type: base64[1], data: base64[2] } };
}

function contentBlocks(content) {
  if (content == null) return [];
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) throw Error("Unsupported Chat Completions content");
  return content.map((part) => {
    if (part.type === "text" && typeof part.text === "string") return part;
    if (part.type === "image_url" && typeof part.image_url?.url === "string") {
      return imageBlock(part.image_url.url);
    }
    throw Error(`Unsupported Anthropic message part: ${part.type}`);
  });
}

function toAnthropicRequest(request, definitions) {
  // Internal conversion mode retains native tool_result image blocks instead
  // of Chat Completions' model-request-only user image carrier.
  const chat = toChatRequest(request, definitions, { toolOutputProtocol: "anthropic-messages" });
  const system = [];
  const messages = [];
  const append = (role, content) => {
    if (content.length === 0) return;
    const previous = messages.at(-1);
    if (previous?.role === role) previous.content.push(...content);
    else messages.push({ role, content: [...content] });
  };
  for (const message of chat.messages) {
    if (message.role === "system") {
      system.push(message.content);
    } else if (message.role === "user" || message.role === "assistant") {
      const blocks = contentBlocks(message.content);
      for (const call of message.tool_calls ?? []) {
        if (call.type !== "function") throw Error("Unsupported prior tool call");
        const parsed = JSON.parse(call.function.arguments);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw Error("Anthropic tool input must be a JSON object");
        }
        blocks.push({ type: "tool_use", id: call.id,
          name: call.function.name, input: parsed });
      }
      append(message.role, blocks);
    } else if (message.role === "tool") {
      append("user", [{ type: "tool_result",
        tool_use_id: message.tool_call_id, content: message.content }]);
    } else throw Error("Unsupported Chat Completions role");
  }
  if (messages.length === 0) throw Error("Anthropic Messages request has no conversation input");
  const output = { model: chat.model,
    max_tokens: chat.max_completion_tokens ?? 4096,
    messages, stream: true };
  if (system.length) output.system = system.join("\n\n");
  if (chat.temperature != null) output.temperature = chat.temperature;
  if (chat.response_format?.type === "json_schema") {
    output.output_config = { format: { type: "json_schema",
      schema: chat.response_format.json_schema.schema } };
  } else if (chat.response_format != null) {
    throw Error("Anthropic Messages cannot preserve this output format");
  }
  if (chat.reasoning_effort != null) {
    if (!["low", "medium", "high", "xhigh", "max"].includes(chat.reasoning_effort)) {
      throw Error("Anthropic Messages does not support this reasoning effort");
    }
    output.output_config = { ...output.output_config,
      effort: chat.reasoning_effort };
  }
  if (chat.tools?.length) {
    output.tools = chat.tools.map((entry) => ({
      name: entry.function.name,
      description: entry.function.description,
      input_schema: entry.function.parameters,
    }));
  }
  if (chat.tool_choice === "none") {
    delete output.tools;
  } else if (chat.tool_choice || chat.parallel_tool_calls === false) {
    output.tool_choice = { type: chat.tool_choice === "required" ? "any" : "auto",
      ...(chat.parallel_tool_calls === false
        ? { disable_parallel_tool_use: true } : {}) };
  }
  return output;
}

// Public thinking (Work compatible route only): a thinking block becomes a
// Responses reasoning item with summary text. Signatures and redacted blocks
// stay private. The first HEAD characters stream live, the last TAIL follow.
const THINKING_HEAD = 10000, THINKING_TAIL = 10000;

async function relayAnthropic(response, upstream, model, definitions, { publicThinking = false } = {}) {
  const id = `resp_rea_${randomUUID()}`;
  const created = { id, object: "response",
    created_at: Math.floor(Date.now() / 1000), model,
    status: "in_progress", output: [] };
  response.writeHead(200, { "content-type": "text/event-stream",
    "cache-control": "no-cache" });
  writeEvent(response, "response.created", { response: created });
  const output = [];
  const blocks = new Map();
  const deferred = new Set();
  let started = false;
  let stopped = false;
  let seenTool = false;
  let stopReason = null;
  let usage = { input_tokens: 0, output_tokens: 0 };
  function thinkingText(block, delta) {
    if (!delta) return;
    if (!block.item) {
      // Blocks are sequential, so this slot stays output.length until stop.
      block.item = { id: `rs_${randomUUID()}`, type: "reasoning", summary: [] };
      block.outputIndex = output.length;
      if (!block.defer) {
        writeEvent(response, "response.output_item.added", { response_id: id, output_index: block.outputIndex, item: { ...block.item, status: "in_progress" } });
        writeEvent(response, "response.reasoning_summary_part.added", { response_id: id, item_id: block.item.id,
          output_index: block.outputIndex, summary_index: 0, part: { type: "summary_text", text: "" } });
      }
    }
    const chars = Array.from(delta), room = block.tail || block.omitted ? 0 : Math.max(0, THINKING_HEAD - block.text.length);
    const live = chars.slice(0, room).join("");
    if (live) {
      block.text += live;
      if (!block.defer) writeEvent(response, "response.reasoning_summary_text.delta", { response_id: id, item_id: block.item.id,
        output_index: block.outputIndex, summary_index: 0, delta: live });
    }
    if (chars.length > room) {
      const tail = Array.from(block.tail + chars.slice(room).join(""));
      if (tail.length > THINKING_TAIL) { block.omitted += tail.length - THINKING_TAIL; block.tail = tail.slice(-THINKING_TAIL).join(""); }
      else block.tail = tail.join("");
    }
  }
  for await (const frame of readSse(upstream)) {
    const event = JSON.parse(frame.data);
    const type = frame.event ?? event.type;
    if (frame.event && event.type && frame.event !== event.type) {
      throw Error("Anthropic event name does not match its payload");
    }
    if (type === "ping") continue;
    if (type === "error") throw providerStreamError(event.error ?? event);
    if (type === "message_start") {
      if (started) throw Error("Anthropic Messages started twice");
      started = true;
      usage = { input_tokens: event.message?.usage?.input_tokens ?? 0,
        output_tokens: event.message?.usage?.output_tokens ?? 0 };
    } else if (type === "content_block_start") {
      if (!started || blocks.has(event.index)) throw Error("Invalid Anthropic content block start");
      const block = event.content_block;
      if (block?.type === "text") {
        const item = { id: `msg_${randomUUID()}`, type: "message",
          role: "assistant", status: "in_progress", content: [] };
        const outputIndex = output.length;
        blocks.set(event.index, { kind: "text", item, outputIndex,
          text: "", defer: seenTool });
        if (!seenTool) {
          writeEvent(response, "response.output_item.added", {
            response_id: id, output_index: outputIndex, item });
          writeEvent(response, "response.content_part.added", {
            response_id: id, output_index: outputIndex, content_index: 0,
            part: { type: "output_text", text: "", annotations: [] } });
        }
        if (block.text) {
          blocks.get(event.index).text += block.text;
          if (!seenTool) writeEvent(response, "response.output_text.delta", {
            response_id: id, output_index: outputIndex, content_index: 0,
            delta: block.text });
        }
      } else if (block?.type === "tool_use") {
        seenTool = true;
        blocks.set(event.index, { kind: "tool", callId: block.id,
          alias: block.name, input: block.input,
          partialJson: "" });
      } else if (["thinking", "redacted_thinking"].includes(block?.type)) {
        const entry = { kind: "thinking", public: publicThinking && block.type === "thinking",
          item: null, outputIndex: null, text: "", tail: "", omitted: 0, defer: seenTool };
        blocks.set(event.index, entry);
        if (entry.public && typeof block.thinking === "string") thinkingText(entry, block.thinking);
      } else throw Error(`Unsupported Anthropic content block: ${block?.type}`);
    } else if (type === "content_block_delta") {
      const block = blocks.get(event.index);
      if (!block) throw Error("Anthropic content delta lacks a block");
      if (block.kind === "text" && event.delta?.type === "text_delta") {
        if (typeof event.delta.text !== "string") {
          throw Error("Anthropic text delta is invalid");
        }
        block.text += event.delta.text;
        if (!block.defer) writeEvent(response, "response.output_text.delta", {
          response_id: id, output_index: block.outputIndex,
          content_index: 0, delta: event.delta.text });
      } else if (block.kind === "tool" && event.delta?.type === "input_json_delta") {
        if (typeof event.delta.partial_json !== "string") {
          throw Error("Anthropic tool delta is invalid");
        }
        block.partialJson += event.delta.partial_json;
      } else if (block.kind === "thinking" &&
        ["thinking_delta", "signature_delta"].includes(event.delta?.type)) {
        if (block.public && event.delta.type === "thinking_delta") {
          if (typeof event.delta.thinking !== "string") throw Error("Anthropic thinking delta is invalid");
          thinkingText(block, event.delta.thinking);
        }
        continue;
      } else throw Error("Anthropic content delta does not match its block");
    } else if (type === "content_block_stop") {
      const block = blocks.get(event.index);
      if (!block) throw Error("Anthropic content stop lacks a block");
      blocks.delete(event.index);
      if (block.kind === "thinking") {
        if (!block.item) continue;
        const rest = block.omitted ? `\n\n…（模型思考过长，已省略中间 ${block.omitted} 字）…\n\n${block.tail}` : block.tail;
        block.text += rest;
        const part = { type: "summary_text", text: block.text };
        const item = { ...block.item, summary: [part] };
        if (block.defer) deferred.add(block.outputIndex);
        else {
          const ids = { response_id: id, item_id: item.id, output_index: block.outputIndex, summary_index: 0 };
          if (rest) writeEvent(response, "response.reasoning_summary_text.delta", { ...ids, delta: rest });
          writeEvent(response, "response.reasoning_summary_text.done", { ...ids, text: block.text });
          writeEvent(response, "response.reasoning_summary_part.done", { ...ids, part });
          writeEvent(response, "response.output_item.done", { response_id: id, output_index: block.outputIndex, item });
        }
        output.push(item);
      } else if (block.kind === "text") {
        const part = { type: "output_text", text: block.text,
          annotations: [] };
        const item = { ...block.item, status: "completed", content: [part] };
        if (block.defer) deferred.add(block.outputIndex);
        else {
          writeEvent(response, "response.output_text.done", {
            response_id: id, output_index: block.outputIndex,
            content_index: 0, text: block.text });
          writeEvent(response, "response.content_part.done", {
            response_id: id, output_index: block.outputIndex,
            content_index: 0, part });
          writeEvent(response, "response.output_item.done", {
            response_id: id, output_index: block.outputIndex, item });
        }
        output.push(item);
      } else if (block.kind === "tool") {
        // An undeclared name is relayed as a plain function_call under the
        // model's own name and call id; the original Codex executor answers
        // it with a same-ID "unsupported call" result so the model continues
        // (as the OpenAI-compatible path does) instead of failing the reply.
        const original = definitions.byAlias.get(block.alias)
          ?? (typeof block.alias === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(block.alias) ? { name: block.alias, namespace: null, custom: false, undeclared: true } : null);
        if (!original || typeof block.callId !== "string") {
          throw Error("Anthropic returned an unknown tool call");
        }
        if (block.partialJson && Object.keys(block.input ?? {}).length > 0) {
          throw Error("Anthropic provided conflicting tool inputs");
        }
        const input = block.partialJson ? JSON.parse(block.partialJson) : block.input;
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          throw Error("Anthropic tool input must be an object");
        }
        const outputIndex = output.length;
        let item;
        if (original.custom) {
          if (typeof input.input !== "string") throw Error("Custom tool input must be text");
          item = { id: `ctc_${randomUUID()}`, type: "custom_tool_call",
            name: original.name, call_id: block.callId,
            input: input.input, status: "completed" };
        } else {
          item = { id: `fc_${randomUUID()}`, type: "function_call",
            name: original.name,
            ...(original.namespace ? { namespace: original.namespace } : {}),
            call_id: block.callId, arguments: JSON.stringify(input),
            status: "completed" };
        }
        deferred.add(outputIndex);
        output.push(item);
      }
    } else if (type === "message_delta") {
      stopReason = event.delta?.stop_reason ?? stopReason;
      usage.output_tokens = event.usage?.output_tokens ?? usage.output_tokens;
    } else if (type === "message_stop") {
      stopped = true;
      // This is the provider's final message event. Do not wait for EOF
      // after an already complete message; the guards below still reject
      // missing start, open blocks and unsupported stop reasons.
      break;
    } else throw Error(`Unsupported Anthropic stream event: ${type}`);
  }
  if (!started || !stopped || blocks.size ||
      !["end_turn", "tool_use", "max_tokens", "stop_sequence"].includes(stopReason)) {
    throw Error("Anthropic Messages stream did not finish in a supported state");
  }
  if (stopReason === "tool_use" && !output.some((item) =>
    item.type === "function_call" || item.type === "custom_tool_call")) {
    throw Error("Anthropic signaled tool use without a tool call");
  }
  if (["end_turn", "stop_sequence"].includes(stopReason) && output.some((item) =>
    item.type === "function_call" || item.type === "custom_tool_call")) {
    throw Error("Anthropic returned a tool call without a tool-use stop reason");
  }
  const tokens = { ...usage,
    total_tokens: usage.input_tokens + usage.output_tokens };
  const visible = stopReason === "max_tokens"
    ? output.filter((item) => item.type === "message" || item.type === "reasoning") : output;
  for (const [outputIndex, item] of visible.entries()) {
    if (stopReason !== "max_tokens" && !deferred.has(outputIndex)) continue;
    if (stopReason === "max_tokens" && !deferred.has(output.indexOf(item))) continue;
    if (item.type === "reasoning") {
      const part = item.summary[0];
      const ids = { response_id: id, item_id: item.id, output_index: outputIndex, summary_index: 0 };
      writeEvent(response, "response.output_item.added", {
        response_id: id, output_index: outputIndex,
        item: { ...item, summary: [], status: "in_progress" } });
      writeEvent(response, "response.reasoning_summary_part.added", { ...ids, part: { type: "summary_text", text: "" } });
      writeEvent(response, "response.reasoning_summary_text.delta", { ...ids, delta: part.text });
      writeEvent(response, "response.reasoning_summary_text.done", { ...ids, text: part.text });
      writeEvent(response, "response.reasoning_summary_part.done", { ...ids, part });
    } else if (item.type === "message") {
      const part = item.content[0];
      writeEvent(response, "response.output_item.added", {
        response_id: id, output_index: outputIndex,
        item: { ...item, status: "in_progress", content: [] } });
      writeEvent(response, "response.content_part.added", {
        response_id: id, output_index: outputIndex, content_index: 0,
        part: { type: "output_text", text: "", annotations: [] } });
      writeEvent(response, "response.output_text.delta", {
        response_id: id, output_index: outputIndex, content_index: 0,
        delta: part.text });
      writeEvent(response, "response.output_text.done", {
        response_id: id, output_index: outputIndex, content_index: 0,
        text: part.text });
      writeEvent(response, "response.content_part.done", {
        response_id: id, output_index: outputIndex,
        content_index: 0, part });
    } else if (item.type === "custom_tool_call") {
      writeEvent(response, "response.output_item.added", {
        response_id: id, output_index: outputIndex,
        item: { ...item, input: "", status: "in_progress" } });
      writeEvent(response, "response.custom_tool_call_input.delta", {
        response_id: id, output_index: outputIndex,
        item_id: item.id, delta: item.input });
      writeEvent(response, "response.custom_tool_call_input.done", {
        response_id: id, output_index: outputIndex,
        item_id: item.id, input: item.input });
    } else {
      writeEvent(response, "response.output_item.added", {
        response_id: id, output_index: outputIndex,
        item: { ...item, arguments: "", status: "in_progress" } });
      writeEvent(response, "response.function_call_arguments.delta", {
        response_id: id, output_index: outputIndex,
        delta: item.arguments });
      writeEvent(response, "response.function_call_arguments.done", {
        response_id: id, output_index: outputIndex,
        arguments: item.arguments });
    }
    writeEvent(response, "response.output_item.done", {
      response_id: id, output_index: outputIndex, item });
  }
  if (stopReason === "max_tokens") {
    writeEvent(response, "response.incomplete", { response: { ...created,
      status: "incomplete", output: visible,
      usage: tokens, incomplete_details: { reason: "max_output_tokens" } } });
  } else {
    if (!output.some((item) => item.type !== "reasoning")) throw Error("Anthropic Messages returned no visible content");
    writeEvent(response, "response.completed", { response: { ...created,
      status: "completed", output, usage: tokens } });
  }
  response.end("data: [DONE]\n\n");
}

const adapter = {
  suffix: "messages",
  request: toAnthropicRequest,
  headers: (key) => ({ "anthropic-version": "2023-06-01",
    ...(key ? { "x-api-key": key } : {}) }),
  relay: relayAnthropic,
  name: "Anthropic Messages",
};

module.exports = { toAnthropicRequest, relayAnthropic, adapter };
