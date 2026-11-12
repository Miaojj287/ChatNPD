"use strict";
const { createHash } = require("node:crypto");
const { requiredModules, requestedModuleCount, publicUrl } = require("./rea-chat-research-evidence.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const PRIVATE = new Set(["apiKey", "api_key", "token", "secret", "password", "authorization", "headers", "credentials", "baseUrl", "opGenui", "nativeComponentNames", "__nativeSequenceStatus"]);
const privateField = key => PRIVATE.has(key) || /^(?:api_?key|token|secret|password|authorization|headers|credentials|baseurl)$/i.test(key);
const cell = value => value === null || value === undefined ? "未提供" : typeof value === "boolean" ? value ? "是" : "否" : record(value) || Array.isArray(value) ? "结构化内容（原回复保留）" : String(value);
const md = value => cell(value).replace(/[<>]/g, char => char === "<" ? "&lt;" : "&gt;").replace(/\|/g, "\\|").replace(/[\[\]]/g, "\\$&").replace(/\r?\n/g, "<br>");
const normalized = value => String(value ?? "").normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
const RESEARCH_QUALITY_INSTRUCTIONS = [
  "### Complete research and readable fallback",
  "Retain every module requested by this user in the final report. Use the user's meaningful module headings consistently. A source read, a generated container, a syntax check or a finished transport does not prove every module is implemented or rendered. Distinguish verified factual data, historical/background material, assumptions/simulations and unavailable information.",
  "For several providers or modules, read relevant current sources for each requested factual subject. One unrelated or old page cannot validate the whole report. Preserve publication, modification and retrieval dates separately; a recently edited old announcement is not a new release. An undated or cached document cannot establish the latest model. Do not substitute remembered product names for missing evidence.",
  "When a report needs exact model versions, factual comparisons or data charts, record the necessary values with record_research_facts using sourceSnapshot from the actual page read and an exact quote. Let the local tool locate a unique quote; supply UTF-16 quote_start/quote_end for repeated excerpts. This verifies an excerpt link only: preserve model version, units and as-of date, show conflicting/unverified records explicitly and do not present them as definite chart values. A quotation existing on a page does not prove arbitrary interpretation or global latest status. Do not record decorative facts merely to reach a count.",
  "For long complete JSON records, use json_record with exact record/subject/value pointers. Keep the original contiguous field quote, let the client derive separate original subject/version/value spans from that same object, and preserve the record digest. Never serialize selected fields into a fake quote, join different records, treat label/name aliases as versions, or use an excerpted document as complete JSON.",
  "For each useful original chart or native component, keep a compact readable companion containing the actual underlying rows, units, assumptions and observed source/date links. Preserve complete requested sections when a component or resource fails: use readable prose/table from the same received data and clearly say which interaction, media or information is unavailable. Never fill a missing field with invented facts, a fake image or a decorative nonworking control.",
  "After a native component error, correct a concrete returned field/syntax issue only when the source contract supports it. If the component still cannot be supplied, finish with its readable data/source fallback and explicit unavailable module; do not spend the remaining response on repeated starts, lose later modules, silently replace a rich report with a generic paragraph, or claim rendering success. Keep all already successful original controls and report content.",
].join("\n\n");

// Parse data containers only. DIL/HTML scripts are never executed here.
function nativeBlocks(text) {
  const sourceText = String(text ?? ""), blocks = []; let fence = null, position = 0;
  for (const match of sourceText.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!match[0]) continue;
    const line = match[0].replace(/[\r\n]+$/, "");
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.character && close[1].length >= fence.length) {
        if (fence.native) {
          const source = sourceText.slice(fence.contentStart, position); let value = null;
          if (Buffer.byteLength(source) <= 1024 * 1024) try { const parsed = JSON.parse(source); if (record(parsed)) value = parsed; } catch {}
          blocks.push({ start: fence.start, end: position + match[0].length, value });
        }
        fence = null;
      }
    } else {
      const opening = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (opening && !(opening[2][0] === "`" && opening[3].includes("`"))) fence = { start: position, character: opening[2][0], length: opening[2].length,
        contentStart: position + match[0].length, native: opening[1] === "" && opening[3].trim() === "chatnpd-native" };
    }
    position += match[0].length;
  }
  if (fence?.native) blocks.push({ start: fence.start, end: sourceText.length, value: null });
  return blocks;
}
function nativeDocuments(text) { return nativeBlocks(text).map(block => block.value).filter(record); }
function dataSnapshots(text, metadata) {
  const snapshots = new Map(); let index = 0;
  for (const document of nativeDocuments(text)) {
    const id = typeof document.id === "string" ? document.id : `block-${index++}`;
    if (document.version === 1 || document.operation === "start") {
      const program = document.model_dil_v2;
      const data = record(document.dil?.state) ? { state: document.dil.state, appData: document.dil.appData ?? {} }
        : record(program) ? { constants: program.constants ?? {}, appData: program.appData ?? {} } : null;
      if (record(data)) snapshots.set(id, data);
    } else if (["update", "append"].includes(document.operation) && snapshots.has(id)) {
      const previous = snapshots.get(id), next = { ...previous };
      for (const field of ["constants", "appData"]) {
        if (!record(document[field])) continue;
        const before = previous[field] ?? {}, patched = { ...before };
        for (const [key, value] of Object.entries(document[field])) {
          if (document.operation === "append") { if (Array.isArray(before[key]) && Array.isArray(value)) patched[key] = [...before[key], ...value]; }
          else Object.defineProperty(patched, key, { value, enumerable: true, configurable: true, writable: true });
        }
        next[field] = patched;
      }
      snapshots.set(id, next);
    }
  }
  for (const [position, reference] of (metadata?.contentReferences ?? []).entries()) {
    const program = reference.model_dil_v2, data = record(reference.dil?.state) ? { state: reference.dil.state, appData: reference.dil.appData ?? {} }
      : record(program) ? { constants: program.constants ?? {}, appData: program.appData ?? {} } : null;
    if (record(data)) snapshots.set(`received-${position}`, data);
  }
  return [...new Map([...snapshots.values()].map(value => [JSON.stringify(value), value])).values()];
}
function receivedData(snapshots) {
  const tables = [], summaries = []; let visited = 0;
  function visit(value, path = "数据", depth = 0, declaredColumns = null) {
    if (++visited > 1024 || depth > 6) return;
    if (Array.isArray(value)) {
      if (value.length && value.every(record)) {
        const allColumns = [...new Set(value.flatMap(row => Object.keys(row)))].filter(key => !privateField(key)), columns = allColumns.slice(0, 24);
        const labels = Object.fromEntries((declaredColumns ?? []).filter(column => record(column) && typeof column.key === "string" && typeof column.label === "string").map(column => [column.key, column.label]));
        if (columns.length) tables.push({ title: path, columns, labels, rows: value.slice(0, 200), totalRows: value.length, totalColumns: allColumns.length });
      } else if (value.length && Array.isArray(declaredColumns) && declaredColumns.length && value.every(row => Array.isArray(row) && row.length === declaredColumns.length)) {
        const names = declaredColumns.map(column => typeof column === "string" ? column : record(column) ? column.key : null);
        if (names.every(name => typeof name === "string") && new Set(names).size === names.length) {
          const rows = value.map(row => Object.fromEntries(names.map((name, index) => [name, row[index]])));
          visit(rows, path, depth, declaredColumns.filter(record));
        }
      } else if (value.length && value.every(item => typeof item === "string" || typeof item === "number" || typeof item === "boolean" || item === null)) {
        tables.push({ title: path, columns: ["条目"], rows: value.slice(0, 200).map(item => ({ 条目: item })), totalRows: value.length });
      }
      return;
    }
    if (!record(value)) return;
    const title = typeof value.title === "string" ? value.title : typeof value.heading === "string" ? value.heading : path;
    for (const [key, child] of Object.entries(value)) {
      if (privateField(key)) continue;
      if (key === "columns" && Array.isArray(value.rows)) continue;
      if (typeof child === "string" && /^(?:title|heading|summary|description|caption|note|text)$/i.test(key) && child.trim()) summaries.push(child.trim().slice(0, 3000));
      else if (record(child) || Array.isArray(child)) visit(child, ["constants", "appData", "state"].includes(key) ? path : key === "rows" && title !== "数据" ? title : title === "数据" ? key : `${title} / ${key}`, depth + 1, key === "rows" ? value.columns : null);
    }
  }
  snapshots.forEach(value => visit(value));
  return { tables: tables.slice(0, 32), totalTables: tables.length, summaries: [...new Set(summaries)].slice(0, 16) };
}
function visibleContent(text, snapshots) {
  const sourceText = String(text ?? ""); let plain = "", cursor = 0;
  for (const block of nativeBlocks(sourceText)) { plain += sourceText.slice(cursor, block.start) + " "; cursor = block.end; }
  plain = (plain + sourceText.slice(cursor)).replace(/<script\b[\s\S]*?<\/script\s*>/gi, " ").replace(/<style\b[\s\S]*?<\/style\s*>/gi, " ").replace(/<[^>]+>/g, " ");
  const values = receivedData(snapshots);
  return [plain, ...values.summaries, ...values.tables.flatMap(table => table.rows.flatMap(row => Object.values(row).filter(value => typeof value === "string")))].join("\n");
}
function assessResearchReply({ prompt, text = "", dynamicContent = null, nativeState = null } = {}) {
  const modules = requiredModules(prompt), count = requestedModuleCount(prompt), snapshots = dataSnapshots(text, dynamicContent), content = visibleContent(text, snapshots);
  // A literal heading in received layout code establishes a declaration only.
  // This avoids calling an already supplied native module missing; no code runs.
  const layouts = [...nativeDocuments(text).map(document => document.model_dil_v2?.code), ...(dynamicContent?.contentReferences ?? []).map(reference => reference.model_dil_v2?.code)].filter(value => typeof value === "string");
  const layoutLabels = layouts.flatMap(code => [...code.matchAll(/(["'])([^"'\r\n]{2,160})\1/g)].map(match => match[2]));
  const moduleStatus = modules.map(label => {
    const lines = content.split(/\r?\n/).filter(line => normalized(line).includes(normalized(label)));
    const unavailable = lines.some(line => /未实现|未提供|不可用|未能|未核实|待核|缺少|缺失|unavailable|not implemented|unverified|not provided/i.test(line));
    return { label, status: !lines.length ? layoutLabels.some(value => normalized(value).includes(normalized(label))) ? "layout-declared" : "not-observed" : unavailable ? "unavailable-described" : "content-observed" };
  });
  const observedHeadings = (content.match(/^\s*#{1,4}\s+.+$/gm) ?? []).length;
  const missing = moduleStatus.filter(module => module.status === "not-observed");
  return { version: 1, modules: moduleStatus, requestedModuleCount: count, observedHeadingCount: observedHeadings,
    missingModules: missing.map(module => module.label), countUnconfirmed: count != null && modules.length === 0 && observedHeadings < count,
    nativeUnavailable: Boolean(nativeState?.nativeOutputError || nativeState?.dynamicContentError || nativeState?.nativeSequenceActive),
    hasReceivedData: receivedData(snapshots).tables.length > 0 || receivedData(snapshots).summaries.length > 0,
    note: "只检查用户要求的标题/已收到数据和原生序列状态；内容出现不是事实或实际交互已经验证。" };
}
function sourceRows(research, assessment = null) {
  const rows = new Map();
  for (const observation of research ?? []) {
    const result = observation.result;
    if (observation.isError || result?.ok === false) continue;
    const candidates = observation.tool === "read_webpage" && result?.status === "complete" ? [{ url: result.url, title: result.title, evidence: "page-read" }] : result?.sources ?? [];
    for (const source of candidates) {
      const url = publicUrl(source.url);
      if (!url || [...url.searchParams.keys()].some(key => /^(?:api[_-]?key|token|password|secret|signature|authorization)$/i.test(key))) continue;
      const digest = typeof result?.content === "string" ? createHash("sha256").update(result.content.slice(0, 60000)).digest("hex") : null;
      const direct = ["html", "markdown", "text", "json"].includes(result?.contentFormat) && result?.previousAccessFailure == null;
      const state = assessment?.sources?.find(item => item.url === url.href && item.contentSha256 === digest && item.directRead === direct && item.retrievedAt === result?.retrievedAt);
      const scope = state ? !state.related ? "与请求相关性不足" : state.readTimeEligible === false ? state.readTimeStatus === "before-request" ? "此前读取记录；本次未重新读取" : "读取时点未核对" : state.temporal === "reference-undated" ? direct ? "当前文档所列内容；最新发布日期未核实" : "中介读取且日期未声明；当前性未核实"
        : state.temporal === "dated-outside-window" ? "请求窗口外的历史资料" : state.temporal === "conflicting" ? "声明日期冲突" : state.temporal === "incomplete-source-date" ? "日期声明候选未完整核对；当前性未确认" : state.temporal === "future-source-date" ? "声明日期晚于核验时点" : state.eligible ? "本地请求范围查读通过；事实仍需对应核对" : "尚未满足本次核验范围" : "未做逐条事实核验";
      const transport = source.evidence === "page-read" ? direct ? "直接正文" : "工具正文" : "搜索线索";
      const identity = `${url.href}:${source.evidence}:${digest ?? ""}:${transport}:${result?.retrievedAt ?? ""}`;
      rows.set(identity, { title: source.title || url.hostname, url: url.href, evidence: source.evidence === "page-read" ? "已读正文" : source.evidence === "search-result" ? "搜索线索（未核正文）" : "工具来源", transport, scope,
        publishedDate: source.publishedDate ?? result?.publishedDate ?? "未声明", modifiedDate: source.modifiedDate ?? result?.modifiedDate ?? "未声明",
        retrievedAt: result?.retrievedAt ?? observation.queriedAt ?? "未提供", transportNote:require("./rea-chat-web-response-evidence.cjs").publicTransportNote(result?.transportEvidence) });
    }
  }
  return [...rows.values()].slice(-32);
}
function researchFactsSupplement(assessment) {
  if (!assessment) return "";
  const ledger = assessment.facts, facts = ledger?.facts ?? [], order = assessment.publicationOrder;
  if (!facts.length && !(order?.candidates?.length > 1)) return "";
  const parts = ["### 事实来源与发布顺序"];
  if(assessment.workflow){const workflow=assessment.workflow;parts.push(`研究链路：来源读取${workflow.sources.ready?"满足当前范围":"范围未完整"}；逐事实${workflow.facts.ready?"锚定准备完成":"仍有缺口"}；要求图表/表格${workflow.views.ready?"工具准备完成":"工具准备尚未完整"}。实际显示另行观察，不据此确认全网最新或语义真值。`);}
  if (facts.length) {
    parts.push("以下记录关联到本次实际读取的精确原文。原文锚定未替代语义核验；来源差异及未核实范围分别保留。");
    const status = { supported: "已锚定原文（语义未独立核验）", conflicting: "来源值存在差异", unverified: "事实关联或请求范围未核实" };
    parts.push(["| 主体 / 精确版本 | 属性与实际值 | 记录状态 | 原文与日期 |", "| --- | --- | --- | --- |", ...facts.slice(0, 64).map(fact => {
      const source = fact.source, url = publicUrl(source?.url);
      const sourceLink = url ? `[${md(source.title || url.hostname)}](${url.href.replace(/[()]/g, char => encodeURIComponent(char))})` : "来源不可读";
      const excerpt = Array.from(source.quote ?? "").slice(0, 160).join("");
      const valueType = { number: "数字", string: "文字", boolean: "布尔值" }[typeof fact.value] ?? "未核对";
      return `| ${md(fact.subject)}${fact.modelVersion ? ` / ${md(fact.modelVersion)}` : ""} | ${md(fact.property)}：${md(fact.value)}（原值类型：${valueType}）${fact.unit ? ` ${md(fact.unit)}` : ""}${fact.asOf ? `；所属日 ${md(fact.asOf)}` : ""} | ${status[fact.status] ?? "未核实"}${fact.association?.message ? `；${md(fact.association.message)}` : ""}${fact.modelVersion&&fact.versionBindingNote?`；${md(fact.versionBindingNote)}`:""}${fact.sourceRevision?`；来源 ${md(fact.sourceRevision.field)}=${md(fact.sourceRevision.value)}；${md(fact.sourceRevision.note)}`:""} | ${sourceLink}；引用“${md(excerpt)}”${excerpt.length < (source.quote?.length ?? 0) ? "（节选）" : ""}；原文 UTF-16 ${source.quoteStart}–${source.quoteEnd}；发布 ${md(source.publishedDate ?? "未声明")}；取回 ${md(source.retrievedAt)}${source.toolCallId?`；读取工具 ${md(source.toolCallId)}`:""} |`;
    })].join("\n"));
    if (facts.length > 64 || ledger.omitted) parts.push(`事实表只展示 ${Math.min(64, facts.length)} 条；完整接收记录仍保存在原回复，未把节选当全量核验。`);
    for(const fact of facts.filter(fact=>fact.source?.jsonRecord).slice(0,16)){
      const fields=require("./rea-chat-json-record-presentation.cjs").jsonRecordFields(fact);
      parts.push(`#### ${md(fact.subject)} · ${md(fact.property)}：JSON同记录原文片段`,
        ["| 原字段关联 | 原记录 |","| --- | --- |",...fields.map(row=>`| ${md(row.field)} | ${md(row.value)} |`)].join("\n"));
    }
    if(facts.filter(fact=>fact.source?.jsonRecord).length>16)parts.push("独立JSON片段补充展示前16条；全部已接收原字段片段保存在原事实与来源表详情，没有用节选代表全量核验。");
    for (const conflict of (ledger.conflicts ?? []).slice(0, 16)) parts.push(`来源差异：${md(conflict.subject)}${conflict.modelVersion ? ` / ${md(conflict.modelVersion)}` : ""} 的 ${md(conflict.property)}${conflict.asOf ? `（${md(conflict.asOf)}）` : ""} 有 ${conflict.values.length} 条不同来源记录；未自动选择正确值或用较晚取回覆盖原值。`);
    for(const comparison of (ledger.versionComparisons??[]).slice(0,16))parts.push(`版本对应：${md(comparison.subject)} 的 ${md(comparison.property)} 有 ${comparison.versions.length} 组不同或未声明版本；${md(comparison.note)}`);
    if (ledger.rejected?.length) parts.push(`${ledger.rejected.length} 条保存事实无法重新核对原文身份，未继续用于确定结论。`);
  }
  if (order?.candidates?.length > 1) {
    parts.push("#### 本次已读资料的发布时间比较", ["| 显示序号 | 来源 | 声明发布日期 | 精度 |", "| --- | --- | --- | --- |", ...order.candidates.slice(0, 32).map(source => {
      const url = publicUrl(source.url); if (!url) return null;
      return `| ${source.observedOrder} | [${md(source.title || url.hostname)}](${url.href.replace(/[()]/g, char => encodeURIComponent(char))}) | ${md(source.publicationValue)} | ${source.precision === "timestamp" ? "声明时间戳" : "仅日期；同日先后未知"} |`;
    }).filter(Boolean)].join("\n"), order.note);
    if (order.candidates.length > 32) parts.push(`发布顺序展示 ${Math.min(32, order.candidates.length)}/${order.candidates.length} 条已读候选；未读页面与无日期目录未排成“最新”。`);
    if(order.uncertainPairs?.length||order.omittedPairs)parts.push(`有 ${(order.uncertainPairs?.length??0)+(order.omittedPairs??0)} 对已读来源的声明时间精度不足以确认先后；显示序号不等于已确认发布时间名次。`);
  }
  return parts.join("\n\n");
}
function readableResearchFallback({ prompt, text = "", dynamicContent = null, nativeState = null, research = [], assessment = null, allowData = true, includeSources = true } = {}) {
  const quality = assessResearchReply({ prompt, text, dynamicContent, nativeState });
  const unverified = assessment != null && assessment.ready !== true;
  if (!unverified && !quality.nativeUnavailable && !quality.missingModules.length && !quality.countUnconfirmed) return { text: "", quality };
  const parts = ["### 本次呈现与保留内容"];
  if (unverified) parts.push(`本次尚未满足请求的来源核验范围：已取得 ${assessment.eligibleSourceCount ?? 0}/${assessment.minimumSources ?? 1} 篇适用正文${assessment.missingSubjects?.length ? `；仍缺 ${assessment.missingSubjects.map(md).join("、")} 的适用资料` : ""}。旧、无关或日期不明资料分别保留，未据此确认当前或最新结论。`);
  if (quality.nativeUnavailable) parts.push(nativeState?.retainedAfterUpdate === true
    ? "交互内容的后续更新出现错误。已经显示的正文和控件保留；下方整理实际收到的数据与来源。后续业务操作结果以原控件状态或服务回执为准。"
    : "部分交互内容未能完整显示。已收到的正文和原内容保留；下方仅整理实际返回的数据与来源，不表示交互已经成功。");
  if (quality.modules.length) {
    parts.push(["| 要求模块 | 当前收到的内容 |", "| --- | --- |", ...quality.modules.map(module => `| ${md(module.label)} | ${{ "not-observed": "尚未从收到内容确认此模块；原内容保留", "unavailable-described": "已有不可用或未核实说明", "layout-declared": "收到布局中的模块声明；实际显示尚未据此确认", "content-observed": "已有内容；交互状态见原呈现" }[module.status]} |`)].join("\n"));
  } else if (quality.countUnconfirmed) parts.push(`用户要求 ${quality.requestedModuleCount} 个模块，当前仅能从已收到正文确认 ${quality.observedHeadingCount} 个标题；其余模块尚未确认，未标记为完成。`);
  if (quality.nativeUnavailable && allowData && !unverified) {
    const data = receivedData(dataSnapshots(text, dynamicContent));
    parts.push(...data.summaries);
    let tableBudget = 90000, omittedTables = Math.max(0, data.totalTables - data.tables.length);
    for (const table of data.tables) {
      const block = [`| ${table.columns.map(key => md(table.labels?.[key] ?? key)).join(" | ")} |`, `| ${table.columns.map(() => "---").join(" | ")} |`, ...table.rows.map(row => `| ${table.columns.map(key => md(row[key])).join(" | ")} |`)].join("\n");
      if (block.length > tableBudget) { omittedTables++; continue; }
      tableBudget -= block.length;
      parts.push(`#### ${md(table.title)}`, block);
      if (table.rows.length < table.totalRows) parts.push(`表格为 ${table.rows.length}/${table.totalRows} 行节选；完整接收数据仍保留在原回复中。`);
      if (table.columns.length < table.totalColumns) parts.push(`表格为 ${table.columns.length}/${table.totalColumns} 列节选；完整接收数据仍保留在原回复中。`);
    }
    if (omittedTables) parts.push(`${omittedTables} 张可读表超过本次展示上限，完整接收数据仍保留在原回复中；未把这些模块标记为交互成功。`);
    if (!data.tables.length && !data.summaries.length) parts.push("该交互块没有可安全整理的完整数据；未补造结果。");
  } else if (!allowData || unverified) parts.push("尚未核实的数据没有用于补齐图表或事实结论；保留查询来源与具体未完成范围。");
  const sources = includeSources ? sourceRows(research, assessment) : [];
  if (sources.length) {
    parts.push("#### 查询来源与日期", ["| 来源 | 查读状态 | 适用范围 | 发布日 | 修改日 | 取回时点 |", "| --- | --- | --- | --- | --- | --- |",
      ...sources.map(source => `| [${md(source.title)}](${source.url.replace(/[()]/g, char => encodeURIComponent(char))}) | ${source.evidence} / ${source.transport} | ${md(source.scope)} | ${md(source.publishedDate)} | ${md(source.modifiedDate)} | ${md(source.retrievedAt)} |`)].join("\n"),
      "发布日期、修改日期与取回时点分别保留；未声明日期不能称为最新，搜索线索不等于正文已核实。");
    for(const source of sources)if(source.transportNote)parts.push(`来源 ${md(source.title)} 的传输记录：${md(source.transportNote)}`);
  }
  let output = parts.join("\n\n");
  // Keep the status and source section when large received data exceeds display.
  if (output.length > 192000) {
    const sourceSection = parts.findIndex(part => part === "#### 查询来源与日期");
    const retained = [parts[0], ...parts.slice(1, quality.modules.length || quality.countUnconfirmed ? 4 : 3), "可读数据超过本次展示上限，完整接收数据仍保留在原回复中；未把剩余模块标记为完成。"];
    if (sourceSection >= 0) retained.push(...parts.slice(sourceSection));
    output = retained.join("\n\n");
  }
  return { text: output, quality };
}
module.exports = { RESEARCH_QUALITY_INSTRUCTIONS, assessResearchReply, readableResearchFallback, researchFactsSupplement, nativeDocuments, sourceRows };
