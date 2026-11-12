function providerLabels(language) {
  const chinese = /^zh(?:-|$)/i.test(language ?? "");
  return chinese ? {
    unavailable: "模型设置入口暂不可用。", loadFailed: "无法读取模型设置，可重试。",
    changed: "设置已修改，请重新测试当前配置。", restarting: "已保存，正在重启 ChatNPD…",
    failed: "模型设置操作失败，可重试。",
  } : {
    unavailable: "Model settings are unavailable.", loadFailed: "Could not load model settings. Try again.",
    changed: "Settings changed. Test this configuration again.", restarting: "Saved. Restarting ChatNPD…",
    failed: "Model settings operation failed. Try again.",
  };
}

function normalizedProviderUrl(value) {
  try {
    if (typeof value !== "string") return null;
    const url = new URL(value.trim());
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, "");
  } catch { return null; }
}

export function createProviderPageWorkflow({ bridge, onState = () => {}, language = "" } = {}) {
  const labels = providerLabels(language);
  let active = false, generation = 0, revision = 0, busy = "", loadFailed = false, storedKey = null;
  const publish = value => { if (active) onState(value); };
  const current = token => active && generation === token;
  const errorMessage = error => typeof error?.message === "string" && error.message.length <= 1000
    ? error.message : labels.failed;
  async function load() {
    if (!active || busy === "test" || busy === "save" || busy === "restarting") return false;
    const token = ++generation, startingRevision = revision;
    busy = "loading";
    publish({ busy, loadFailed: false, message: "", success: false });
    if (typeof bridge?.get !== "function") {
      busy = ""; loadFailed = true;
      publish({ busy, loadFailed, message: labels.unavailable });
      return false;
    }
    try {
      const saved = await bridge.get();
      if (!current(token)) return false;
      const configured = Boolean(saved?.name && saved?.baseUrl);
      const url = normalizedProviderUrl(saved?.baseUrl);
      storedKey = saved?.hasApiKey === true && url != null ? { url, wireApi: saved.wireApi } : null;
      loadFailed = false;
      publish({ configured, hasApiKey: saved?.hasApiKey === true, loadFailed,
        ...(configured && revision === startingRevision ? { draft: { ...saved, apiKey: "" } } : {}) });
      return true;
    } catch {
      if (current(token)) { loadFailed = true; publish({ loadFailed, message: labels.loadFailed }); }
      return false;
    } finally {
      if (current(token)) { busy = ""; publish({ busy }); }
    }
  }
  function mount() { active = true; return load(); }
  function unmount() { active = false; generation++; busy = ""; }
  function edit() {
    if (!active || busy === "save" || busy === "restarting" || busy === "closing") return false;
    revision++;
    publish({ message: "", success: false });
    return true;
  }
  async function run(operation, draft) {
    if (!active || busy || loadFailed || !["test", "save"].includes(operation) || typeof bridge?.[operation] !== "function") return false;
    const token = ++generation, startingRevision = revision;
    busy = operation;
    publish({ busy, message: "", success: false });
    try {
      const result = await bridge[operation]({ ...draft });
      if (!current(token)) return false;
      if (operation === "test") {
        publish(revision === startingRevision
          ? { success: result?.success === true, message: typeof result?.message === "string" ? result.message : labels.failed }
          : { success: false, message: labels.changed });
      } else {
        busy = "restarting";
        publish({ busy, hasApiKey: result?.hasApiKey === true, success: true, message: labels.restarting });
      }
      return true;
    } catch (error) {
      if (current(token)) publish({ success: false, message: revision === startingRevision ? errorMessage(error) : labels.changed });
      return false;
    } finally {
      if (current(token) && busy !== "restarting") { busy = ""; publish({ busy }); }
    }
  }
  async function close() {
    if (!active || busy === "save" || busy === "restarting" || busy === "closing") return false;
    const token = ++generation, loading = busy === "loading";
    busy = "closing";
    publish({ busy });
    try {
      if (typeof bridge?.close !== "function") throw new Error(labels.unavailable);
      await bridge.close();
      // Keep this page usable until its actual React cleanup. An IPC reply
      // does not itself prove that navigation replaced the page.
      if (current(token)) {
        busy = "";
        if (loading) loadFailed = true;
        publish({ busy, loadFailed });
      }
      return true;
    } catch (error) {
      if (current(token)) {
        busy = "";
        if (loading) loadFailed = true;
        publish({ busy, loadFailed, success: false, message: errorMessage(error) });
      }
      return false;
    }
  }
  function canRetainSavedKey(draft) {
    return storedKey != null && storedKey.url === normalizedProviderUrl(draft?.baseUrl) && storedKey.wireApi === draft?.wireApi;
  }
  function snapshot() { return { active, generation, revision, busy, loadFailed, storedKeyPresent: storedKey != null }; }
  return { mount, unmount, load, edit, run, close, canRetainSavedKey, snapshot };
}

export function renderProviderSettingsPage({ React: yn, jsx: $, OnboardingShell: ht, bridge, search = "", language = "" }) {
  const [draft, setDraft] = yn.useState({
    name: "OpenAI API", baseUrl: "https://api.openai.com/v1", wireApi: "responses", model: "", apiKey: "", contextWindow: 32768, supportsImages: false, supportsImageGeneration: false, supportsBackgroundResponses: false, supportsFileEdits: false, multiAgentV2: false
  });
  const [hasApiKey, setHasApiKey] = yn.useState(false);
  const [configured, setConfigured] = yn.useState(false);
  const [busy, setBusy] = yn.useState("loading");
  const [message, setMessage] = yn.useState("");
  const [success, setSuccess] = yn.useState(false);
  const [loadFailed, setLoadFailed] = yn.useState(false);
  const workflowRef = yn.useRef(null);
  if (workflowRef.current == null) workflowRef.current = createProviderPageWorkflow({ bridge, language, onState: patch => {
    if (Object.hasOwn(patch, "draft")) setDraft(patch.draft);
    if (Object.hasOwn(patch, "hasApiKey")) setHasApiKey(patch.hasApiKey);
    if (Object.hasOwn(patch, "configured")) setConfigured(patch.configured);
    if (Object.hasOwn(patch, "busy")) setBusy(patch.busy);
    if (Object.hasOwn(patch, "message")) setMessage(patch.message);
    if (Object.hasOwn(patch, "success")) setSuccess(patch.success);
    if (Object.hasOwn(patch, "loadFailed")) setLoadFailed(patch.loadFailed);
  } });
  const workflow = workflowRef.current;
  yn.useEffect(() => { void workflow.mount(); return workflow.unmount; }, [workflow]);
  const pageSearch = new URLSearchParams(search);
  const settingsMode = pageSearch.get("reaSettings") === "1" || pageSearch.get("initialRoute")?.includes("reaSettings=1") === true;
  const locked = busy === "save" || busy === "restarting" || busy === "closing";
  const change = (key, value) => { if (workflow.edit()) setDraft(current => ({ ...current, [key]: value, ...(key === "wireApi" && value !== "responses" ? {supportsImageGeneration:false,supportsBackgroundResponses:false} : {}) })); };
  const preset = (name, baseUrl, wireApi) => {
    if (workflow.edit()) setDraft(current => ({ ...current, name, baseUrl, ...(wireApi ? { wireApi, ...(wireApi !== "responses" ? {supportsImageGeneration:false,supportsBackgroundResponses:false} : {}) } : {}) }));
  };
  const run = operation => workflow.run(operation, draft);
  const fieldStyle = {
    boxSizing: "border-box", width: "100%", height: 35, padding: "0 12px", borderRadius: 9,
    border: "1px solid var(--color-border-default, #444)", background: "var(--color-surface-secondary, #292929)",
    color: "var(--color-text-primary, #f4f4f4)", fontSize: 13, outline: "none"
  };
  const labelStyle = { display: "block", marginBottom: 4, color: "var(--color-codex-description, #aaa)", fontSize: 12 };
  const field = (label, key, placeholder, type = "text") => (0, $.jsxs)("label", {
    style: { display: "block" }, children: [
      (0, $.jsx)("span", { style: labelStyle, children: label }),
      (0, $.jsx)("input", { type, value: draft[key], placeholder, autoComplete: "off", spellCheck: false,
        style: fieldStyle, disabled: locked, onChange: (event) => change(key, event.target.value) })
    ]
  });
  const presetButton = (name, url, label, wireApi) => (0, $.jsx)("button", {
    type: "button", disabled: locked, onClick: () => preset(name, url, wireApi),
    className: "cursor-interaction rounded-full border border-default text-default hover:bg-primary-ghost-hover",
    style: { padding: "7px 13px", fontSize: 12 }, children: label
  });
  const submitButton = (label, operation, primary) => (0, $.jsx)("button", {
    type: operation === "save" ? "submit" : "button", disabled: Boolean(busy) || loadFailed || !bridge,
    onClick: operation === "test" ? () => void run("test") : undefined,
    className: primary
      ? "cursor-interaction rounded-full bg-primary text-inverse hover:bg-primary-hover disabled:opacity-50"
      : "cursor-interaction rounded-full border border-default text-default hover:bg-primary-ghost-hover disabled:opacity-50",
    style: { minWidth: 150, height: 37, padding: "0 20px", fontSize: 13, fontWeight: 500,
      ...(primary ? { background: "#e9eaec", color: "#202123" } : {}) },
    children: busy === "restarting" && operation === "save" ? "Restarting…" : busy === operation ? (operation === "test" ? "Testing…" : "Saving…") : label
  });
  return (0, $.jsx)(ht, { fullBleed: true, hideHeader: false, children: (0, $.jsx)("div", {
    className: "flex h-full w-full items-center justify-center overflow-y-auto bg-surface text-default",
    style: { padding: "40px 24px 14px" }, children: (0, $.jsxs)("form", {
      onSubmit: (event) => { event.preventDefault(); void run("save"); },
      style: { width: "min(100%, 480px)", maxHeight: "100%", overflowY: "auto", padding: "4px 4px 12px" },
      children: [
        (0, $.jsx)("div", { style: { width: 26, height: 26, margin: "0 auto 8px", background: "var(--color-text-primary, #f4f4f4)", WebkitMask: "var(--startup-logo-mask) center / contain no-repeat", mask: "var(--startup-logo-mask) center / contain no-repeat" }, "aria-hidden": true }),
        (0, $.jsx)("h1", { style: { margin: 0, textAlign: "center", fontSize: 22, fontWeight: 500, lineHeight: "29px" }, children: settingsMode || configured ? "Model connection" : "Connect your model" }),
        (0, $.jsx)("p", { style: { margin: "5px 0 15px", textAlign: "center", color: "var(--color-codex-description, #aaa)", fontSize: 12, lineHeight: "17px" }, children: draft.wireApi !== "responses"
          ? "This API uses a local bridge. Built-in web search is unavailable."
          : "Connect a Responses model to ChatNPD local agents." }),
        (0, $.jsxs)("div", { style: { display: "flex", flexWrap: "wrap", gap: 7, marginBottom: 10 }, children: [
          presetButton("OpenAI API", "https://api.openai.com/v1", "OpenAI API", "responses"),
          presetButton("Anthropic API", "https://api.anthropic.com/v1", "Anthropic API", "anthropic-messages"),
          presetButton("Ollama", "http://127.0.0.1:11434/v1", "Local Ollama", "openai-chat-completions"),
          presetButton("Custom provider", "", "Custom")
        ] }),
        (0, $.jsxs)("div", { style: { display: "grid", gap: 9 }, children: [
          field("Provider name", "name", "My provider"),
          field("Base URL", "baseUrl", "https://provider.example/v1"),
          (0, $.jsxs)("label", { style: { display: "block" }, children: [
            (0, $.jsx)("span", { style: labelStyle, children: "API format" }),
            (0, $.jsx)("select", { value: draft.wireApi, style: fieldStyle, disabled: locked,
              onChange: (event) => change("wireApi", event.target.value),
              children: [
                (0, $.jsx)("option", { value: "responses", children: "OpenAI Responses API" }),
                (0, $.jsx)("option", { value: "openai-chat-completions", children: "OpenAI Chat Completions API" }),
                (0, $.jsx)("option", { value: "anthropic-messages", children: "Anthropic Messages API" })
              ] })
          ] }),
          field("Model ID", "model", "Enter the exact model ID"),
          field("Context window (tokens)", "contextWindow", "32768", "number"),
          (0, $.jsxs)("label", { style: { display: "flex", alignItems: "center", gap: 8, color: "var(--color-codex-description, #aaa)", fontSize: 12 }, children: [
            (0, $.jsx)("input", { type: "checkbox", disabled: locked, checked: draft.supportsImages,
              style: { appearance: "auto", WebkitAppearance: "checkbox", width: 14, height: 14, margin: 0, accentColor: "#e9eaec" },
              onChange: (event) => change("supportsImages", event.target.checked) }),
            "This model accepts image input"
          ] }),
          draft.wireApi === "responses" ? (0, $.jsxs)("label", { style: { display: "flex", alignItems: "center", gap: 8, color: "var(--color-codex-description, #aaa)", fontSize: 12 }, children: [(0, $.jsx)("input", { type: "checkbox", disabled: locked, checked: draft.supportsImageGeneration === true, style: { appearance: "auto", width: 14, height: 14, margin: 0 }, onChange: event => change("supportsImageGeneration", event.target.checked) }), "图片生成（服务需支持该工具）"] }) : null,
          draft.wireApi === "responses" ? (0, $.jsxs)("label", { style: { display: "flex", alignItems: "center", gap: 8, color: "var(--color-codex-description, #aaa)", fontSize: 12 }, children: [(0, $.jsx)("input", { type: "checkbox", disabled: locked, checked: draft.supportsBackgroundResponses === true, style: { appearance: "auto", width: 14, height: 14, margin: 0 }, onChange: event => change("supportsBackgroundResponses", event.target.checked) }), "聊天后台任务（服务需支持状态读取）"] }) : null,
          (0, $.jsxs)("label", { style: { display: "flex", alignItems: "center", gap: 8, color: "var(--color-codex-description, #aaa)", fontSize: 12 }, children: [
            (0, $.jsx)("input", { type: "checkbox", disabled: locked, checked: draft.supportsFileEdits,
              style: { appearance: "auto", WebkitAppearance: "checkbox", width: 14, height: 14, margin: 0, accentColor: "#e9eaec" },
              onChange: (event) => change("supportsFileEdits", event.target.checked) }),
            "Enable file edits and approval prompts (apply_patch)"
          ] }),
          (0, $.jsxs)("label", { style: { display: "flex", alignItems: "center", gap: 8, color: "var(--color-codex-description, #aaa)", fontSize: 12 }, children: [
            (0, $.jsx)("input", { type: "checkbox", disabled: locked, checked: draft.multiAgentV2,
              style: { appearance: "auto", WebkitAppearance: "checkbox", width: 14, height: 14, margin: 0, accentColor: "#e9eaec" },
              onChange: (event) => change("multiAgentV2", event.target.checked) }),
            "Use V2 named agents (requires tool calling)"
          ] }),
          field("API key", "apiKey", workflow.canRetainSavedKey(draft) ? "Saved key · leave blank to keep it" : hasApiKey ? "New address or API format · enter a key if required" : "Optional for local providers", "password")
        ] }),
        (0, $.jsx)("p", { style: { minHeight: 17, margin: "8px 0 0", color: success ? "#83d9a5" : "#efb1a8", fontSize: 12 }, role: "status", children: message }),
        (0, $.jsxs)("div", { style: { display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap", marginTop: 5 }, children: [
          loadFailed ? (0, $.jsx)("button", { type: "button", disabled: Boolean(busy) || !bridge, onClick: () => void workflow.load(), className: "cursor-interaction rounded-full border border-default text-default", style: { height: 37, padding: "0 20px", fontSize: 13 }, children: "Reload settings" }) : null, submitButton("Test connection", "test", false), submitButton("Save and continue", "save", true)
        ] }),
        settingsMode || configured ? (0, $.jsx)("button", { type: "button", disabled: locked, onClick: () => workflow.close(), style: { display: "block", margin: "10px auto 0", background: "none", border: 0, textDecoration: "underline", color: "var(--color-codex-description, #aaa)", fontSize: 12, cursor: locked ? "default" : "pointer", opacity: locked ? 0.5 : 1 }, children: "Back to ChatNPD" }) : null
      ]
    })
  }) });
}
