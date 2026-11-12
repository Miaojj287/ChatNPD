"use strict";
const { createHash } = require("node:crypto");
const { boundedClone } = require("./rea-chat-dynamic-content.cjs");
const { validateNativeContent } = require("./rea-chat-native-validation.cjs");
const { assessResearchFacts, researchReadReceipt } = require("./rea-chat-research-facts.cjs");
const hash = text => createHash("sha256").update(text).digest("hex");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value, max = 256) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\0\r\n]/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fail = message => { throw Object.assign(Error(message), { code: "NATIVE_REPORT_DATA" }); };
const fields = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const TYPES = ["cards", "models", "locations", "timeline", "media", "simulator", "poll", "metrics", "series"];

function calculateReportProjection(amount, rate, years) {
  if (![amount, rate, years].every(Number.isFinite) || amount < 0 || amount > 1e12 || rate <= -100 || rate > 500 ||
      !Number.isInteger(years) || years < 0 || years > 100) return null;
  const value = amount * Math.pow(1 + rate / 100, years);
  return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : null;
}
function reportPollState(options, selected) {
  const option = options.find(item => item.value === selected);
  return option ? { selected: option.value, label: option.label, analysis: option.analysis } : { selected: null, label: "尚未选择", analysis: "选择后显示对应的条件分析；没有真实投票统计。" };
}
function reportLabelText(label) {
  if (typeof label !== "string" || !label.trim() || label.length > 40) return null;
  if (label === "原文摘录 · 语义解释未核验" || label.startsWith("原值与字段直接关联")) return null;
  if (label.startsWith("本请求已读城市坐标快照")) return "城市坐标";
  return label;
}
function reportSplitTitle(value, splitDash) {
  let main = typeof value === "string" ? value.trim() : "";
  const notes = [], bar = main.indexOf("｜");
  if (bar > 0) { notes.push(main.slice(bar + 1).trim()); main = main.slice(0, bar).trim(); }
  const paren = /^([\s\S]{2,}?)\s*[（(]([^（）()]{6,})[）)]$/.exec(main);
  if (paren) { notes.unshift(paren[2].trim()); main = paren[1].trim(); }
  const dash = splitDash ? main.indexOf(" — ") : -1;
  if (dash > 0) { notes.unshift(main.slice(dash + 3).trim()); main = main.slice(0, dash).trim(); }
  return { main, note: notes.filter(Boolean).join(" · ") || null };
}
function reportKindLabel(kind) {
  return kind === "derived" ? "推算" : kind === "estimate" ? "估计" : kind === "illustrative" ? "示意" : null;
}
function reportDay(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}
function reportSourceCount(report) {
  const urls = new Set();
  for (const section of report.sections) {
    for (const quote of section.quotes ?? []) urls.add(quote.url);
    for (const fact of section.facts ?? []) if (fact.source?.url) urls.add(fact.source.url);
    for (const image of section.images ?? []) urls.add(image.sourceUrl);
    for (const item of [...(section.kpis ?? []), ...(section.chart?.points ?? [])]) if (item.source?.url) urls.add(item.source.url);
  }
  urls.delete(undefined); urls.delete(null);
  return urls.size;
}
function ReportSourceLine({ source, compact }) {
  const published = reportDay(source.publishedDate), modified = reportDay(source.modifiedDate), retrieved = reportDay(source.retrievedAt);
  const dates = [published ? "发布 " + published : null, modified && modified !== published ? "更新 " + modified : null, retrieved ? "取回 " + retrieved : null].filter(Boolean);
  // Narrow cards stack the link above its dates instead of squeezing both.
  return __dil.jsx(compact ? "col" : "row", compact ? { gap: 0 } : { gap: 2, wrap: true, align: "center" },
    source.url ? __dil.jsx("link", { href: source.url }, source.title || source.url) : null,
    dates.length ? __dil.jsx("caption", { color: "tertiary" }, dates.join(" · ")) : null);
}
function ReportQuote({ quote }) {
  const label = reportLabelText(quote.statusLabel);
  return __dil.jsx("card", { padding: 3, gap: 2, radius: "xl", background: "surface-secondary" },
    label ? __dil.jsx("caption", { color: "secondary" }, label) : null,
    __dil.jsx("blockquote", {}, quote.text),
    __dil.jsx(ReportSourceLine, { source: quote }));
}
function ReportFactCard({ fact }) {
  const period = fact.asOf ? "数据日期 " + fact.asOf : fact.period ? fact.period + " 口径" : null;
  const label = reportLabelText(fact.source?.statusLabel);
  const quote = typeof fact.source?.text === "string" && !fact.auxiliaryGeography ? fact.source.text.trim() : "";
  return __dil.jsx("card", { padding: 4, gap: 2, radius: "xl", background: "surface-secondary" },
    __dil.jsx("caption", { color: "secondary" }, fact.subject + (fact.modelVersion ? " · " + fact.modelVersion : "")),
    __dil.jsx("text", { size: "xl", weight: "semibold" }, fact.valueText),
    __dil.jsx("text", {}, fact.property),
    period || label ? __dil.jsx("caption", { color: "tertiary" }, [label, period].filter(Boolean).join(" · ")) : null,
    quote ? __dil.jsx("caption", { color: "secondary" }, "“" + (quote.length > 220 ? quote.slice(0, 220) + "…" : quote) + "”") : null,
    fact.source ? __dil.jsx(ReportSourceLine, { source: fact.source }) : null);
}
function ReportQuotes({ quotes, stateKey }) {
  const [selected, setSelected] = DIL.useState("all", { key: stateKey });
  const options = [{ value: "all", label: "全部摘录" }, ...quotes.map((quote, index) => ({ value: quote.identity, label: quote.title + " · 摘录 " + (index + 1) }))];
  const choice = options.some(option => option.value === selected) ? selected : "all";
  const visible = choice === "all" ? quotes : quotes.filter(quote => quote.identity === choice);
  return __dil.jsx("col", { gap: 2 }, quotes.length > 1 ? __dil.jsx("select", { ariaLabel: "来源摘录", value: choice, options, size: "sm", onChange: value => setSelected(value) }) : null,
    ...visible.map(quote => __dil.jsx(ReportQuote, { key: quote.identity, quote })));
}
function ReportFacts({ section }) {
  const [selected, setSelected] = DIL.useState("all", { key: "report:" + section.id + ":metric" });
  const choice = section.selectors.some(item => item.value === selected) ? selected : "all";
  const facts = choice === "all" ? section.facts : section.facts.filter(item => item.group === choice);
  const metric = section.metrics.length === 1 ? section.metrics[0] : section.metrics.find(item => item.value === choice);
  const chartFacts = metric?.chartable ? facts.filter(item => item.group === metric.value && item.valueType === "number") : [];
  return __dil.jsx("col", { gap: 3 },
    section.selectors.length > 2 ? __dil.jsx("select", { ariaLabel: section.type === "models" ? "模型与版本" : "数据指标", value: choice, options: section.selectors.map(option => option.value === "all" ? { ...option, label: "全部数据" } : option), size: "sm", onChange: value => setSelected(value) }) : null,
    facts.length ? __dil.jsx("grid", { columns: 2, gap: 3 }, ...facts.map(fact => __dil.jsx(ReportFactCard, { key: fact.id, fact }))) : null,
    chartFacts.length > 1 ? __dil.jsx("chart", { data: chartFacts.map(item => ({ label: item.subject + (item.modelVersion ? " " + item.modelVersion : "") + (item.asOf ? " " + item.asOf : item.period ? " " + item.period : ""), value: item.value })), series: [{ type: "bar", dataKey: "value", label: metric.label }], xAxis: "label", height: 260, width: "100%", showYAxis: true, showLegend: false }) : null);
}
function ReportKpis({ items }) {
  return __dil.jsx("grid", { columns: items.length === 1 ? 1 : items.length % 3 === 0 ? 3 : 2, gap: 3 },
    ...items.map(item => {
      const kind = reportKindLabel(item.dataKind);
      const meta = [item.period, kind ? kind + "值" : null].filter(Boolean).join(" · ");
      return __dil.jsx("card", { key: item.id, padding: 4, gap: 1, radius: "xl", background: "surface-secondary" },
        __dil.jsx("caption", { color: "secondary" }, item.label),
        __dil.jsx("text", { size: "xl", weight: "semibold", tabularNums: true }, item.valueText),
        meta ? __dil.jsx("caption", { color: "tertiary" }, meta) : null,
        item.basis ? __dil.jsx("caption", { color: "tertiary" }, item.basis) : null,
        item.note ? __dil.jsx("caption", { color: "tertiary" }, item.note) : null,
        item.source ? __dil.jsx(ReportSourceLine, { source: item.source, compact: true }) : null);
    }));
}
function ReportSeries({ chart, stateKey }) {
  const data = chart.points.map(point => ({ label: point.label + (reportKindLabel(point.dataKind) ? "（" + reportKindLabel(point.dataKind) + "）" : ""), value: point.value }));
  const kinds = [...new Set(chart.points.map(point => reportKindLabel(point.dataKind)).filter(Boolean))];
  const sources = [...new Map(chart.points.filter(point => point.source?.url).map(point => [point.source.url, point.source])).values()];
  const meta = [chart.unit ? "单位 " + chart.unit : null, chart.period, kinds.length ? "含" + kinds.join("、") + "值" : null].filter(Boolean).join(" · ");
  const label = chart.valueLabel || chart.unit || "数值";
  const horizontal = chart.kind === "horizontal-bar";
  return __dil.jsx("col", { gap: 2 },
    chart.kind === "pie"
      ? __dil.jsx("pie-chart", { data, series: [{ dataKey: "value", label }], xAxis: "label", height: 280, width: "100%", showLegend: true })
      : __dil.jsx("chart", { data, series: [{ type: chart.kind === "line" ? "line" : "bar", dataKey: "value", label }], xAxis: "label",
        layout: horizontal ? "vertical" : "horizontal", height: horizontal ? Math.max(200, 40 * data.length + 40) : 280, width: "100%", showYAxis: true, showLegend: false }),
    meta ? __dil.jsx("caption", { color: "tertiary" }, meta) : null,
    ...sources.map(source => __dil.jsx(ReportSourceLine, { key: source.url, source })));
}
function reportGeoPoints(section) {
  if (Array.isArray(section.geo)) return section.geo;
  const byCity = new Map();
  for (const fact of section.facts) {
    const geo = fact.auxiliaryGeography;
    if (!geo || typeof geo.city !== "string" || !Number.isFinite(geo.latitude) || !Number.isFinite(geo.longitude) || byCity.has(geo.city)) continue;
    byCity.set(geo.city, { id: geo.city, label: geo.city, lat: geo.latitude, lon: geo.longitude, entities: [], source: fact.source });
  }
  return [...byCity.values()];
}
function ReportMap({ points, stateKey }) {
  const [selected, setSelected] = DIL.useState(points[0].id, { key: stateKey });
  const current = points.find(point => point.id === selected) ?? points[0];
  // Fit the view to the points (2:1, padded) so clustered cities spread out.
  const lons = points.map(point => point.lon), lats = points.map(point => point.lat);
  let lonSpan = Math.max(60, Math.max(...lons) - Math.min(...lons) + 40), latSpan = Math.max(30, Math.max(...lats) - Math.min(...lats) + 24);
  if (lonSpan / 2 > latSpan) latSpan = lonSpan / 2; else lonSpan = latSpan * 2;
  lonSpan = Math.min(360, lonSpan); latSpan = Math.min(180, latSpan);
  const lon0 = Math.max(-180, Math.min(180 - lonSpan, (Math.max(...lons) + Math.min(...lons)) / 2 - lonSpan / 2));
  const lat1 = Math.min(90, Math.max(-90 + latSpan, (Math.max(...lats) + Math.min(...lats)) / 2 + latSpan / 2));
  const x = lon => Math.round((lon - lon0) * 720 / lonSpan * 10) / 10, y = lat => Math.round((lat1 - lat) * 360 / latSpan * 10) / 10;
  const step = lonSpan > 180 ? 30 : lonSpan > 90 ? 15 : 10;
  const grid = [];
  for (let lon = Math.ceil(lon0 / step) * step; lon <= lon0 + lonSpan; lon += step) grid.push(__dil.jsx("line", { key: "lon" + lon, x1: x(lon), y1: 0, x2: x(lon), y2: 360, stroke: "currentColor", strokeOpacity: 0.1, strokeWidth: 1 }));
  for (let lat = Math.ceil((lat1 - latSpan) / step) * step; lat <= lat1; lat += step) grid.push(__dil.jsx("line", { key: "lat" + lat, x1: 0, y1: y(lat), x2: 720, y2: y(lat), stroke: "currentColor", strokeOpacity: lat === 0 ? 0.25 : 0.1, strokeWidth: 1 }));
  // Labels that would overlap an already placed one are left to the selector;
  // the selected city is always labelled first.
  // Near the right edge a label is drawn to the left of its dot.
  const labelWidth = point => point.label.length * 7.5 + 4;
  const labelX = point => x(point.lon) + 9 + labelWidth(point) > 716 ? x(point.lon) - 9 - labelWidth(point) : x(point.lon) + 9;
  const placed = [], ordered = [current, ...points.filter(point => point.id !== current.id)];
  const labelled = new Set(ordered.filter(point => {
    const box = { x: labelX(point), y: y(point.lat) - 9, w: labelWidth(point), h: 16 };
    if (placed.some(other => box.x < other.x + other.w && other.x < box.x + box.w && box.y < other.y + other.h && other.y < box.y + box.h)) return false;
    placed.push(box); return true; }).map(point => point.id));
  const marks = points.flatMap(point => [
    __dil.jsx("circle", { key: "dot" + point.id, cx: x(point.lon), cy: y(point.lat), r: point.id === current.id ? 7 : 5, fill: "currentColor", fillOpacity: point.id === current.id ? 0.95 : 0.55 }),
    labelled.has(point.id) ? __dil.jsx("text", { key: "label" + point.id, x: labelX(point), y: y(point.lat) + 4, fontSize: 13, fill: "currentColor", fillOpacity: point.id === current.id ? 1 : 0.7 }, point.label) : null].filter(Boolean));
  return __dil.jsx("col", { gap: 3 },
    points.length > 1 ? __dil.jsx("select", { ariaLabel: "选择城市", value: current.id, options: points.map(point => ({ value: point.id, label: point.label })), size: "sm", onChange: value => setSelected(value) }) : null,
    __dil.jsx("card", { padding: 2, radius: "xl", background: "surface-secondary" },
      __dil.jsx("svg", { viewBox: "0 0 720 360", width: "100%", fill: "none", preserveAspectRatio: "xMidYMid meet" },
        __dil.jsx("rect", { x: 0, y: 0, width: 720, height: 360, rx: 12, fill: "currentColor", fillOpacity: 0.03 }), ...grid, ...marks)),
    __dil.jsx("card", { padding: 3, gap: 1, radius: "xl", background: "surface-secondary" },
      __dil.jsx("text", { weight: "semibold" }, current.label),
      __dil.jsx("caption", { color: "tertiary" }, "纬度 " + current.lat.toFixed(2) + " · 经度 " + current.lon.toFixed(2)),
      ...(current.entities ?? []).map(entity => __dil.jsx("col", { key: entity.label, gap: 1 }, __dil.jsx("text", {}, entity.label), entity.source ? __dil.jsx(ReportSourceLine, { source: entity.source }) : null)),
      current.source ? __dil.jsx(ReportSourceLine, { source: current.source }) : null));
}
function ReportLocations({ section }) {
  const points = reportGeoPoints(section);
  const facts = section.facts.filter(fact => !fact.auxiliaryGeography);
  return __dil.jsx("col", { gap: 3 },
    points.length ? __dil.jsx(ReportMap, { points, stateKey: "report:" + section.id + ":city" }) : null,
    facts.length ? __dil.jsx("grid", { columns: 2, gap: 3 }, ...facts.map(fact => __dil.jsx(ReportFactCard, { key: fact.id, fact }))) : null);
}
function ReportSimulator({ section }) {
  const config = section.assumptions;
  const [amount, setAmount] = DIL.useState(config.amount.initial, { key: "report:" + section.id + ":amount" });
  const [rate, setRate] = DIL.useState(config.rate.initial, { key: "report:" + section.id + ":rate" });
  const [years, setYears] = DIL.useState(config.years.initial, { key: "report:" + section.id + ":years" });
  const result = calculateReportProjection(amount, rate, years);
  const series = Array.from({ length: years + 1 }, (_, year) => ({ label: String(year), value: calculateReportProjection(amount, rate, year) }));
  return __dil.jsx("card", { padding: 4, gap: 3, radius: "xl", background: "surface-secondary" },
    __dil.jsx("caption", { color: "secondary" }, "假设参数 · 结果按固定公式在本机计算"),
    ...["amount", "rate", "years"].map(key => {
      const input = config[key], value = key === "amount" ? amount : key === "rate" ? rate : years;
      const change = key === "amount" ? setAmount : key === "rate" ? setRate : setYears;
      return __dil.jsx("col", { key, gap: 1 }, __dil.jsx("text", {}, input.label + "：" + String(value)),
        __dil.jsx("slider", { value, min: input.min, max: input.max, step: input.step, onChange: next => change(next) }));
    }),
    __dil.jsx("text", { size: "xl", weight: "semibold" }, result === null ? "参数超出可计算范围" : "条件结果：" + result.toFixed(2) + " " + config.unit),
    __dil.jsx("caption", { color: "secondary" }, "公式：初始值 × (1 + 每期变化率 / 100) ^ 期数"),
    result !== null && series.every(item => item.value !== null) ? __dil.jsx("chart", { data: series, series: [{ type: "line", dataKey: "value", label: "条件计算" }], xAxis: "label", height: 240, width: "100%", showYAxis: true, showLegend: false }) : null);
}
function ReportPoll({ section }) {
  const [selected, setSelected] = DIL.useState(null, { key: "report:" + section.id + ":poll" });
  const state = reportPollState(section.options, selected);
  return __dil.jsx("card", { padding: 4, gap: 3, radius: "xl", background: "surface-secondary" },
    __dil.jsx("caption", { color: "secondary" }, "本地选择 · 选项与分析为条件推演，不含真实投票"),
    __dil.jsx("row", { gap: 2, wrap: true }, ...section.options.map(option => __dil.jsx("button", { key: option.value, onClick: () => setSelected(option.value) }, option.label))),
    __dil.jsx("text", { weight: "semibold" }, state.selected === null ? state.label : "你的选择：" + state.label),
    __dil.jsx("text", {}, state.analysis));
}
function ReportSection({ section }) {
  const heading = reportSplitTitle(section.title, true);
  const note = [heading.note, section.note].filter(Boolean).join(" · ");
  const hasMap = section.type === "locations" && reportGeoPoints(section).length > 0;
  const unknown = [...new Set(section.unknown)].filter(text => !/此坐标只定位城市|：同一横轴类别有多个来源值/.test(text) && !(hasMap && text === "本模块暂无可核对的来源数据。"));
  return __dil.jsx("col", { gap: 3 }, __dil.jsx("title", { size: "lg" }, heading.main),
    note ? __dil.jsx("caption", { color: "tertiary" }, note) : null,
    section.kpis?.length ? __dil.jsx(ReportKpis, { items: section.kpis }) : null,
    section.chart?.points?.length > 1 ? __dil.jsx(ReportSeries, { chart: section.chart, stateKey: "report:" + section.id + ":series" }) : null,
    section.type === "simulator" && section.assumptions ? __dil.jsx(ReportSimulator, { section }) : null,
    section.type === "poll" && section.options.length ? __dil.jsx(ReportPoll, { section }) : null,
    section.type === "cards" || section.type === "models" ? __dil.jsx(ReportFacts, { section }) : null,
    section.type === "timeline" && section.facts.length ? __dil.jsx("table", { columns: [{ key: "date", label: "日期" }, { key: "subject", label: "主体" }, { key: "property", label: "项目" }, { key: "value", label: "数值" }], rows: section.facts.map(fact => ({ date: fact.asOf || fact.period || "—", subject: fact.subject + (fact.modelVersion ? " " + fact.modelVersion : ""), property: fact.property, value: fact.valueText })), dividers: true, stickyHeader: true }) : null,
    section.type === "locations" ? __dil.jsx(ReportLocations, { section }) : null,
    section.images.length ? __dil.jsx("grid", { columns: 2, gap: 3 }, ...section.images.map((image, index) => __dil.jsx("card", { key: image.identity, padding: 3, gap: 2, radius: "xl", background: "surface-secondary" },
      __dil.jsx("pressable", { ariaLabel: image.title, capture: true, onClick: () => GenUI.dispatchWidgetAction({ type: "open_image_lightbox", handler: "client", payload: { images: section.images.map(item => ({ content_url: item.url, title: item.title, show_url: false })), selected_index: index } }) }, __dil.jsx("image", { src: image.url, alt: image.title, width: "100%", height: 180, fit: "contain", radius: "xl" })),
      __dil.jsx("link", { href: image.sourceUrl }, image.sourceTitle)))) : null,
    section.quotes.length ? __dil.jsx(ReportQuotes, { quotes: section.quotes, stateKey: "report:" + section.id + ":quote" }) : null,
    !["cards", "models", "locations"].includes(section.type) && section.facts.length ? __dil.jsx("col", { gap: 2 }, ...section.facts.map(fact => __dil.jsx(ReportQuote, { key: fact.id, quote: fact.source }))) : null,
    unknown.length ? __dil.jsx("card", { padding: 3, gap: 2, radius: "xl", background: "surface-secondary" }, __dil.jsx("caption", { color: "secondary" }, "待补充或待核实"), ...unknown.map(text => __dil.jsx("text", {}, text))) : null);
}
function NativeReport() {
  const report = DIL.useConstants().nativeReport;
  const [selected, setSelected] = DIL.useState("all", { key: "report:module" });
  const choice = report.selector.some(item => item.value === selected) ? selected : "all";
  const sections = choice === "all" ? report.sections : report.sections.filter(section => section.id === choice);
  const heading = reportSplitTitle(report.title, false), count = reportSourceCount(report);
  const subtitle = [count ? "来源：" + count + " 个网页" : null, heading.note, report.note].filter(Boolean).join(" · ");
  return __dil.jsx("col", { gap: 5, width: "100%" }, __dil.jsx("title", { size: "xl" }, heading.main),
    subtitle ? __dil.jsx("caption", { color: "tertiary" }, subtitle) : null,
    report.selector.length > 2 ? __dil.jsx("select", { ariaLabel: "报告模块", value: choice, options: report.selector.map(option => ({ ...option, label: option.value === "all" ? option.label : reportSplitTitle(option.label, true).main })), size: "sm", onChange: value => setSelected(value) }) : null,
    ...sections.map(section => __dil.jsx(ReportSection, { key: section.id, section })));
}
const NATIVE_REPORT_CODE = [calculateReportProjection, reportPollState, reportLabelText, reportSplitTitle, reportKindLabel, reportDay, reportSourceCount, ReportSourceLine, ReportQuote, ReportFactCard, ReportQuotes, ReportFacts, ReportKpis, ReportSeries, reportGeoPoints, ReportMap, ReportLocations, ReportSimulator, ReportPoll, ReportSection, NativeReport].map(fn => fn.toString()).join("\n") + "\nDIL.render(__dil.jsx(NativeReport,{}));";

function checkedOwner(owner) {
  if (!fields(owner, ["threadId", "messageId", "requestId", "sourceCallId"]) ||
      ![owner.threadId, owner.messageId, owner.requestId].every(value => id(value, 128)) || !id(owner.sourceCallId)) fail("报告工具缺少实际父回合与工具调用归属");
  return { ...owner };
}
function bindingFor(context, presentation, pointer) {
  const sourceKeys = ["source_url", "source_sha256", "retrieved_at"];
  const suppliedSource = sourceKeys.filter(key => pointer[key] != null);
  if (suppliedSource.length !== 0 && suppliedSource.length !== sourceKeys.length
    || suppliedSource.length === 0 && !id(pointer.read_tool_call_id)
    || suppliedSource.length === sourceKeys.length && (typeof pointer.source_url !== "string" || !digest(pointer.source_sha256) || typeof pointer.retrieved_at !== "string"))
    fail("来源须提供实际读取编号，或完整URL/摘要/取回时间；不能混用残缺快照字段");
  const bindings = presentation.readBindings.filter(value => (pointer.read_tool_call_id == null || value.toolCallId === pointer.read_tool_call_id)
    && (suppliedSource.length === 0 || value.url === pointer.source_url && value.contentSha256 === pointer.source_sha256 && value.retrievedAt === pointer.retrieved_at));
  if (bindings.length !== 1) fail("来源快照需要唯一原读取；多次匹配时须提供实际read_tool_call_id");
  const binding = bindings[0], reads = context.observations.filter(value => value?.tool === "read_webpage" && value.isError === false && value.toolCallId === binding.toolCallId);
  if (reads.length !== 1) fail("摘录或媒体不是本请求已完成的唯一网页读取");
  const read = reads[0], receipt = researchReadReceipt(read.result, context.scope), saved = read.result.sourceSnapshot;
  if (!receipt || !saved || receipt.source_url !== binding.url || receipt.source_sha256 !== binding.contentSha256 || receipt.retrieved_at !== binding.retrievedAt ||
      !["version", "requestedAt", "source_url", "source_sha256", "retrieved_at", "returnedCharacters", "coordinateUnit", "excerpt"].every(key => JSON.stringify(receipt[key]) === JSON.stringify(saved[key]))) fail("来源正文快照与本请求读取记录不一致");
  return { binding: { ...binding, title: read.result.title }, read, receipt, content: read.result.content.slice(0, receipt.returnedCharacters) };
}
function sourceQuote(binding, text, start, end) {
  return { identity: hash(JSON.stringify([binding.toolCallId, binding.contentSha256, start, end])), text, url: binding.url,
    title: binding.title || new URL(binding.url).hostname, publishedDate: binding.publishedDate ?? null, modifiedDate: binding.modifiedDate ?? null,
    retrievedAt: binding.retrievedAt, dateStatus: binding.dateStatus, sourceSha256: binding.contentSha256, readToolCallId: binding.toolCallId,
    quoteStart: start, quoteEnd: end, coordinateUnit: "utf16-code-units", quoteSha256: hash(text),
    statusLabel: null };
}
function quoteFrom(context, presentation, pointer) {
  if (!fields(pointer, ["source_url", "source_sha256", "retrieved_at", "read_tool_call_id", "quote", "quote_start", "quote_end"]) ||
      pointer.source_sha256 != null && !digest(pointer.source_sha256) || pointer.read_tool_call_id != null && !id(pointer.read_tool_call_id) ||
      pointer.quote != null && (typeof pointer.quote !== "string" || pointer.quote.length < 8 || pointer.quote.length > 2400 || pointer.quote.includes("\0"))) fail("摘录须指定实际来源快照，不能提交自写正文");
  const { binding, content } = bindingFor(context, presentation, pointer);
  let start = pointer.quote_start, end = pointer.quote_end;
  if (start == null && end == null && pointer.quote != null) {
    start = content.indexOf(pointer.quote); end = start + pointer.quote.length;
    // A verbatim repeat is the same excerpt; the first occurrence is used.
    if (start < 0) fail("原文摘录未在已读取正文中逐字出现；请复制原文中的连续文字");
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end - start > 2400 || end > content.length ||
      pointer.quote != null && content.slice(start, end) !== pointer.quote) fail("摘录超出实际正文或与指定范围不一致");
  return sourceQuote(binding, content.slice(start, end), start, end);
}
// KPI and chart values. A "sourced" number must literally appear in its cited
// excerpt (formatting such as $581.69B vs 581.69 billion is tolerated); other
// kinds are allowed but carried with a visible kind label.
const DATA_KINDS = ["sourced", "derived", "estimate", "illustrative"];
const SCALE_WORDS = [[/^万亿/, 1e12], [/^亿/, 1e8], [/^万/, 1e4], [/^(?:trillion|tn|t)(?![a-z])/i, 1e12], [/^(?:billion|bn|b)(?![a-z])/i, 1e9],
  [/^(?:million|mn|mm|m)(?![a-z])/i, 1e6], [/^(?:thousand|k)(?![a-z])/i, 1e3]];
const CURRENCY = /^(?:US\$|\$|USD|RMB|CNY|¥|￥|€|£|美元|人民币)\s*/i;
function scaleAt(text) { for (const [pattern, factor] of SCALE_WORDS) if (pattern.test(text)) return factor; return 1; }
function unitScale(unit) { return typeof unit === "string" ? scaleAt(unit.trim().replace(CURRENCY, "")) : 1; }
function quotedNumbers(text) {
  const values = [];
  for (const match of String(text).matchAll(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/g)) {
    const base = Number(match[1].replace(/,/g, "") + (match[2] ? "." + match[2] : ""));
    if (Number.isFinite(base)) values.push({ base, scale: scaleAt(String(text).slice(match.index + match[0].length).replace(/^\s+/, "")) });
  }
  return values;
}
const sameNumber = (a, b) => Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-9);
function numberInText(value, unit, text) {
  if (typeof value !== "number" || !Number.isFinite(value) || typeof text !== "string") return false;
  const plain = Math.abs(value), scaled = plain * unitScale(unit);
  return quotedNumbers(text).some(({ base, scale }) => sameNumber(plain, base) || sameNumber(scaled, base * scale) || sameNumber(plain, base * scale) || sameNumber(scaled, base));
}
function reportNumberText(value, unit) {
  const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 }).format(value);
  if (!unit) return number;
  if (unit === "%" || /^[㐀-鿿]/u.test(unit)) return number + unit;
  const symbol = /^(?:US\$|\$|¥|￥|€|£)/.exec(unit)?.[0];
  if (symbol) { const rest = unit.slice(symbol.length).trim(); return symbol + number + (rest ? (/^[A-Za-z]{1,2}$/.test(rest) ? rest : " " + rest) : ""); }
  return number + " " + unit;
}
const shortText = (value, max) => value == null || typeof value === "string" && value.trim().length > 0 && value.length <= max && !value.includes("\0");
function sourcePeriod(source, today) {
  if (!source?.url) return null;
  try { return require("./rea-chat-research-evidence.cjs").declaredSourcePeriod(source.title, new URL(source.url), today); } catch { return null; }
}
// Returns { value } or { rejected: reason }. Pointer/number problems reject
// only this value; the rest of the report still compiles.
function checkedReportValue(context, presentation, input, path, { unit: defaultUnit = null, positive = false } = {}) {
  if (!fields(input, ["label", "value", "unit", "period", "data_kind", "quote", "basis", "note"]) || !id(input.label, 120)
      || typeof input.value !== "number" || !Number.isFinite(input.value) || Math.abs(input.value) > 1e18 || !DATA_KINDS.includes(input.data_kind)
      || input.unit != null && !id(input.unit, 40) || input.period != null && !id(input.period, 40) || !shortText(input.basis, 300) || !shortText(input.note, 300))
    fail(`${path}须为label/value(number)/data_kind(${DATA_KINDS.join("|")})及可选unit/period/quote/basis/note。`);
  const label = input.label, unit = input.unit ?? defaultUnit;
  if (positive && input.value < 0) return { rejected: label + "：饼图数值不能为负，未显示。" };
  let source = null;
  if (input.quote != null) {
    try { source = quoteFrom(context, presentation, input.quote); }
    catch (error) { return { rejected: label + "：引用摘录无法在已读网页中定位（" + error.message + "），未显示此数值。" }; }
  }
  if (input.data_kind === "sourced") {
    if (!source) return { rejected: label + "：标为来源数值但未提供摘录，未显示。" };
    if (!numberInText(input.value, unit, source.text)) return { rejected: label + "：数值 " + input.value + (unit ? " " + unit : "") + " 未在所引原文中找到，未显示。" };
  }
  const periodFound = input.period != null && [source?.text, source?.title, source?.url].some(text => typeof text === "string" && text.includes(input.period));
  const period = periodFound || input.period != null && input.data_kind !== "sourced" ? input.period : sourcePeriod(source, context.scope.today);
  return { value: { id: hash(JSON.stringify([path, label, input.value])).slice(0, 16), label, value: input.value, unit, valueText: reportNumberText(input.value, unit),
    period: period ?? null, dataKind: input.data_kind, basis: input.basis ?? null, note: input.note ?? null,
    source: source ? { ...source, statusLabel: null } : null } };
}
// Rendering resource only: approximate city-centre coordinates for drawing a
// map. They are not research facts; a company-to-city relation still needs
// its own quoted source.
const CITY_COORDINATES = Object.freeze({
  "san francisco": [37.77, -122.42], "旧金山": [37.77, -122.42], "mountain view": [37.39, -122.08], "palo alto": [37.44, -122.14],
  "menlo park": [37.45, -122.18], "santa clara": [37.35, -121.96], "sunnyvale": [37.37, -122.04], "cupertino": [37.32, -122.03],
  "san jose": [37.34, -121.89], "seattle": [47.61, -122.33], "西雅图": [47.61, -122.33], "redmond": [47.67, -122.12],
  "los angeles": [34.05, -118.24], "austin": [30.27, -97.74], "boston": [42.36, -71.06], "cambridge": [42.37, -71.11],
  "new york": [40.71, -74.01], "纽约": [40.71, -74.01], "washington": [38.91, -77.04], "toronto": [43.65, -79.38], "多伦多": [43.65, -79.38],
  "montreal": [45.5, -73.57], "蒙特利尔": [45.5, -73.57], "london": [51.51, -0.13], "伦敦": [51.51, -0.13], "paris": [48.86, 2.35], "巴黎": [48.86, 2.35],
  "berlin": [52.52, 13.4], "柏林": [52.52, 13.4], "munich": [48.14, 11.58], "zurich": [47.38, 8.54], "amsterdam": [52.37, 4.9],
  "stockholm": [59.33, 18.07], "tel aviv": [32.09, 34.78], "dubai": [25.2, 55.27], "abu dhabi": [24.45, 54.38],
  "beijing": [39.9, 116.41], "北京": [39.9, 116.41], "shanghai": [31.23, 121.47], "上海": [31.23, 121.47],
  "hangzhou": [30.27, 120.16], "杭州": [30.27, 120.16], "shenzhen": [22.54, 114.06], "深圳": [22.54, 114.06],
  "guangzhou": [23.13, 113.26], "广州": [23.13, 113.26], "hong kong": [22.32, 114.17], "香港": [22.32, 114.17],
  "taipei": [25.03, 121.57], "台北": [25.03, 121.57], "hsinchu": [24.8, 120.97], "新竹": [24.8, 120.97],
  "tokyo": [35.68, 139.69], "东京": [35.68, 139.69], "seoul": [37.57, 126.98], "首尔": [37.57, 126.98],
  "singapore": [1.35, 103.82], "新加坡": [1.35, 103.82], "bangalore": [12.97, 77.59], "bengaluru": [12.97, 77.59],
  "sydney": [-33.87, 151.21], "悉尼": [-33.87, 151.21] });
const cityKey = value => String(value ?? "").normalize("NFKC").trim().toLowerCase();
const mentions = (text, value) => typeof text === "string" && typeof value === "string" && text.normalize("NFKC").toLowerCase().includes(value.normalize("NFKC").trim().toLowerCase());
function reportGeo(context, presentation, facts, places, path, unknown) {
  const byCity = new Map();
  for (const fact of facts) {
    const geo = fact.auxiliaryGeography;
    if (geo && typeof geo.city === "string" && Number.isFinite(geo.latitude) && Number.isFinite(geo.longitude) && !byCity.has(cityKey(geo.city)))
      byCity.set(cityKey(geo.city), { id: geo.city, label: geo.city, lat: geo.latitude, lon: geo.longitude, entities: [], source: fact.source, coordinates: "read-snapshot" });
  }
  if (!Array.isArray(places) || places.length > 24) fail(`${path}.places须为0至24个{label,city,quote}。`);
  for (const [index, place] of places.entries()) {
    if (!fields(place, ["label", "city", "quote"]) || !id(place.label, 120) || !id(place.city, 80) || place.quote == null) fail(`${path}.places[${index}]须有label/city及quote摘录。`);
    let source;
    try { source = quoteFrom(context, presentation, place.quote); }
    catch (error) { unknown.push(place.label + "：所在城市的摘录无法定位，未标注到地图。"); continue; }
    if (!mentions(source.text, place.city) || !(mentions(source.text, place.label) || mentions(source.title, place.label))) {
      unknown.push(place.label + "：所引摘录未同时写明主体与城市“" + place.city + "”，未标注到地图。"); continue;
    }
    const key = cityKey(place.city), builtin = CITY_COORDINATES[key];
    if (!byCity.has(key) && builtin) byCity.set(key, { id: place.city, label: place.city, lat: builtin[0], lon: builtin[1], entities: [], source: null, coordinates: "builtin-city" });
    const point = byCity.get(key);
    if (!point) { unknown.push(place.label + "：暂无“" + place.city + "”的城市坐标，未标注到地图。"); continue; }
    if (!point.entities.some(entity => entity.label === place.label)) point.entities.push({ label: place.label, source: { ...source, statusLabel: null } });
  }
  return [...byCity.values()];
}
function checkedAssumptions(value) {
  if (!fields(value, ["kind", "unit", "amount", "rate", "years"]) || value.kind !== "hypothesis" || !id(value.unit, 40)) fail("模拟参数须明确声明hypothesis与单位");
  for (const key of ["amount", "rate", "years"]) {
    const input = value[key];
    if (!fields(input, ["label", "initial", "min", "max", "step"]) || !id(input.label, 80) ||
        ![input.initial, input.min, input.max, input.step].every(Number.isFinite) || input.step <= 0 || input.min >= input.max || input.initial < input.min || input.initial > input.max) fail("模拟输入范围须为完整有限假设");
  }
  if (value.amount.min < 0 || value.amount.max > 1e12 || value.rate.min <= -100 || value.rate.max > 500 || value.years.min < 0 || value.years.max > 100 ||
      ![value.years.initial, value.years.min, value.years.max, value.years.step].every(Number.isInteger) ||
      calculateReportProjection(value.amount.max, value.rate.max, value.years.max) === null) fail("模拟假设超出固定公式可安全计算范围");
  return boundedClone(value);
}
function checkedPoll(value) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 6) fail("本地选择需要2至6个明确条件选项");
  const seen = new Set();
  return value.map(item => {
    if (!fields(item, ["value", "label", "analysis", "kind"]) || item.kind !== "hypothesis" || !id(item.value, 64) || !id(item.label, 120) ||
        typeof item.analysis !== "string" || !item.analysis.trim() || item.analysis.length > 800 || item.analysis.includes("\0") || seen.has(item.value)) fail("选项与分析须为明确的条件推演，不能提交投票统计");
    seen.add(item.value); return { value: item.value, label: item.label, analysis: "条件分析：" + item.analysis };
  });
}
function sourceBoundReportNative(context, args, options = {}) {
  const owner = checkedOwner(options.owner ?? context?.owner);
  if (!context?.scope || context.assessment?.requestedAt !== context.scope.requestedAt || !Array.isArray(context.observations)) fail("报告来源缺少当前原请求作用域");
  const { REPORT_FIELDS, REPORT_SECTION_FIELDS } = require("./rea-chat-report-completeness.cjs");
  if (!fields(args, REPORT_FIELDS) || !id(args.title, 200) || !shortText(args.note, 300) || !Array.isArray(args.sections) || !args.sections.length || args.sections.length > 7) fail("报告须有简短标题、可选note及1至7个完整模块，不接受代码");
  require("./rea-chat-report-completeness.cjs").assertRequestedReportModules(context.scope,args.sections);
  const presentation = require("./rea-chat-research-presentation-scope.cjs").researchPresentationScope(context);
  const supported = new Set(presentation.supportedFactIds), displayable = new Set(presentation.displayFactIds ?? []), ledger = assessResearchFacts(context.scope, context.observations, context.assessment.sources);
  const selectedFacts = [], selectedAuxiliaryFacts = [], selectedQuotes = [], selectedImages = [], rejectedValues = [];
  const sections = args.sections.map((section, index) => {
    if (!fields(section, REPORT_SECTION_FIELDS))
      fail(`sections[${index}]只接受${REPORT_SECTION_FIELDS.join("/")}字段；不要附加正文、rows或代码。`);
    if (!TYPES.includes(section.type)) fail(`sections[${index}].type须为${TYPES.join("/")}之一。`);
    if (!id(section.title, 160)) fail(`sections[${index}].title须为1至160字符的模块标题。`);
    if (!shortText(section.note, 300)) fail(`sections[${index}].note须为不超过300字符的简短说明。`);
    if (section.assumptions != null && section.type !== "simulator") fail(`sections[${index}].assumptions只用于simulator模块。`);
    if (section.options != null && !(Array.isArray(section.options) && section.options.length === 0) && section.type !== "poll")
      fail(`sections[${index}].options只用于poll模块；其它模块可省略或传空数组。`);
    const rawIds = section.fact_ids ?? [], pointers = section.quotes ?? [], media = section.media ?? [];
    if (!Array.isArray(rawIds) || rawIds.length > 32 || new Set(rawIds).size !== rawIds.length || rawIds.some(value => !/^rf_[a-f0-9]{32}$/.test(value)) ||
        !Array.isArray(pointers) || pointers.length > 12 || !Array.isArray(media) || media.length > 16) fail("模块来源选择超过范围或编号无效");
    const facts = [], quotes = pointers.map(pointer => quoteFrom(context, presentation, pointer)), unknown = [];
    for (const factId of rawIds) {
      const fact = ledger.facts.find(value => value.id === factId);
      if (!fact) fail("事实编号不属于本次实际事实记录");
      const pointer = { source_url: fact.source?.url, source_sha256: fact.source?.contentSha256, retrieved_at: fact.source?.retrievedAt,
        read_tool_call_id: fact.source?.toolCallId, quote_start: fact.source?.quoteStart, quote_end: fact.source?.quoteEnd };
      const auxiliary = presentation.auxiliaryGeographyFactIds?.includes(factId) && fact.status === "auxiliary-snapshot"
        && require("./rea-chat-research-auxiliary-geography.cjs").isAuxiliaryGeographyFact(fact, {scope:context.scope,observations:context.observations});
      if (auxiliary && section.type !== "locations") fail("辅助城市坐标只用于locations模块；不能作为产业指标、模型规格或最新事实数据。");
      const quote = quoteFrom(context, auxiliary ? {...presentation,readBindings:presentation.auxiliaryReadBindings} : presentation, pointer);
      if (auxiliary) {
        facts.push({ id: fact.id, subject: fact.subject, modelVersion: null, property: fact.property, value: fact.value, valueType: "number",
          valueText: String(fact.value), unit: null, asOf: null, group: "auxiliary-coordinate-snapshot", auxiliaryGeography: fact.auxiliaryGeography,
          source: { ...quote, statusLabel: "城市坐标" } });
        selectedAuxiliaryFacts.push(fact.id); continue;
      }
      const directFact = supported.has(factId) && fact.status === "supported" && fact.association?.status === "direct";
      const periodFact = !directFact && displayable.has(factId) && fact.display?.allowed === true && typeof fact.display.period === "string";
      if (!directFact && !periodFact) {
        quotes.push(quote); unknown.push(fact.subject + " · " + fact.property + "：数值未能与原文字段直接对应，仅保留原文摘录。"); continue;
      }
      if (!["string", "number", "boolean"].includes(typeof fact.value) || typeof fact.value === "number" && !Number.isFinite(fact.value)) fail("事实值不是可读取的原标量");
      const group = hash(JSON.stringify(section.type === "models" ? [fact.subject, fact.modelVersion ?? null] : [fact.property, fact.unit ?? null]));
      facts.push({ id: fact.id, subject: fact.subject, modelVersion: fact.modelVersion ?? null, property: fact.property, value: fact.value,
        valueType: typeof fact.value, valueText: (typeof fact.value === "boolean" ? fact.value ? "是" : "否" : String(fact.value)) + (fact.unit ? " " + fact.unit : ""), unit: fact.unit ?? null,
        asOf: fact.asOf ?? null, period: fact.period ?? fact.display?.period ?? null, group, source: { ...quote, statusLabel: null } }); selectedFacts.push(fact.id);
    }
    const images = media.map(pointer => {
      if (!fields(pointer, ["source_url", "source_sha256", "retrieved_at", "read_tool_call_id", "image_index"]) || !Number.isInteger(pointer.image_index) || pointer.image_index < 0 || pointer.image_index > 255) fail("图片须选择实际网页读取返回的媒体索引");
      const { binding, read } = bindingFor(context, presentation, pointer), image = read.result.images?.[pointer.image_index];
      const url = require("./rea-chat-research-evidence.cjs").publicUrl(image?.url);
      if (!url || [...url.searchParams.keys()].some(key => /^(?:access_token|api_key|apikey|key|token|signature|sig|secret)$/i.test(key)) ||
          read.result.contentFormat !== "html" || !Array.isArray(read.result.images)) fail("媒体不属于实际公开HTML网页观察范围");
      const value = { identity: hash(JSON.stringify([binding.toolCallId, pointer.image_index, image.url])), url: image.url,
        title: typeof image.alt === "string" && image.alt.trim() ? image.alt : "原网页图片", sourceUrl: binding.url,
        sourceTitle: read.result.title || new URL(binding.url).hostname, readToolCallId: binding.toolCallId, sourceSha256: binding.contentSha256, retrievedAt: binding.retrievedAt,
        sourceImageIndex: pointer.image_index, capabilityVerified: false }; selectedImages.push(value); return value;
    });
    const kpis = [], unknownValues = [];
    if (section.metrics != null) {
      if (!Array.isArray(section.metrics) || section.metrics.length > 12) fail(`sections[${index}].metrics须为0至12个KPI。`);
      for (const [itemIndex, item] of section.metrics.entries()) {
        const checked = checkedReportValue(context, presentation, item, `sections[${index}].metrics[${itemIndex}]`);
        if (checked.value) kpis.push(checked.value); else { unknownValues.push(checked.rejected); rejectedValues.push({ path: `sections[${index}].metrics[${itemIndex}]`, reason: checked.rejected }); }
      }
    }
    let chart = null;
    if (section.series != null) {
      const input = section.series, path = `sections[${index}].series`;
      if (!fields(input, ["chart", "value_label", "unit", "period", "points"]) || !["line", "bar", "horizontal-bar", "pie"].includes(input.chart)
          || input.value_label != null && !id(input.value_label, 80) || input.unit != null && !id(input.unit, 40) || input.period != null && !id(input.period, 40)
          || !Array.isArray(input.points) || input.points.length < 2 || input.points.length > 24) fail(`${path}须为{chart:line|bar|horizontal-bar|pie,value_label?,unit?,period?,points:2至24项}。`);
      const points = [];
      for (const [pointIndex, point] of input.points.entries()) {
        const checked = checkedReportValue(context, presentation, point, `${path}.points[${pointIndex}]`, { unit: input.unit ?? null, positive: input.chart === "pie" });
        if (checked.value) points.push(checked.value); else { unknownValues.push(checked.rejected); rejectedValues.push({ path: `${path}.points[${pointIndex}]`, reason: checked.rejected }); }
      }
      if (points.length >= 2) chart = { kind: input.chart, valueLabel: input.value_label ?? null, unit: input.unit ?? null, period: input.period ?? null, points };
      else unknownValues.push("图表可用数据少于2项，未生成图表。");
    }
    if (section.places != null && section.type !== "locations") fail(`sections[${index}].places只用于locations模块。`);
    const geo = section.type === "locations" ? reportGeo(context, presentation, facts, section.places ?? [], `sections[${index}]`, unknownValues) : null;
    unknown.push(...unknownValues);
    const metrics = [...new Map(facts.filter(fact => !fact.auxiliaryGeography).map(fact => [fact.group, { value: fact.group, label: section.type === "models" ? fact.subject + (fact.modelVersion ? " · " + fact.modelVersion : "") : fact.property + (fact.unit ? " (" + fact.unit + ")" : "") }])).values()];
    for (const metric of metrics) {
      const rows = facts.filter(fact => fact.group === metric.value && fact.valueType === "number"), labels = rows.map(fact => JSON.stringify([fact.subject, fact.modelVersion, fact.asOf]));
      metric.chartable = new Set(labels).size === labels.length;
      if (!metric.chartable) unknown.push(metric.label + "：同一横轴类别有多个来源值；卡片与来源均保留，未隐选或合并成对比图。");
    }
    let assumptions = null, poll = [];
    try { assumptions = section.assumptions == null ? null : checkedAssumptions(section.assumptions); }
    // An unusable simulator or poll leaves that control out and says why; the
    // rest of the report is still published instead of costing a correction round.
    catch (error) { assumptions = null; unknown.push(`模拟参数未采用：${error.message}`); }
    try { poll = section.options == null || Array.isArray(section.options) && section.options.length === 0 ? [] : checkedPoll(section.options); }
    catch (error) { poll = []; unknown.push(`选项未采用：${error.message}`); }
    if (!facts.length && !quotes.length && !images.length && !assumptions && !poll.length && !kpis.length && !chart && !geo?.length) unknown.push("本模块暂无可核对的来源数据。");
    if (section.type === "simulator" && !assumptions) unknown.push("尚未提供完整、明确的模拟假设，未生成可操作的计算器。");
    if (section.type === "poll" && !poll.length) unknown.push("尚未提供条件选项与对应分析，未生成选择控件。");
    if (section.type === "media" && !images.length) unknown.push("尚无实际网页图片选择，未生成图像展示或虚构视频演示。");
    if (section.type === "metrics" && !kpis.length) unknown.push("尚无可显示的指标数值。");
    if (section.type === "series" && !chart) unknown.push("尚无可显示的图表数据。");
    if (section.type === "timeline") facts.sort((a, b) => (a.asOf ?? a.period ?? "9999").localeCompare(b.asOf ?? b.period ?? "9999"));
    const distinctQuotes = [...new Map(quotes.map(quote => [quote.identity, quote])).values()];
    selectedQuotes.push(...distinctQuotes);
    return { id: "section-" + index, type: section.type, title: section.title, note: section.note ?? null, facts, quotes: distinctQuotes, images, assumptions, options: poll, unknown,
      metrics: section.type === "models" ? [] : metrics, selectors: [{ value: "all", label: "全部数据" }, ...metrics], kpis, chart,
      ...(geo ? { geo } : {}), mapVerified: false };
  });
  const nativeReport = { version: 1, title: args.title, note: args.note ?? null, requestedAt: context.scope.requestedAt, owner, sections,
    selector: [{ value: "all", label: "全部模块" }, ...sections.map(section => ({ value: section.id, label: section.title }))],
    globalResearchReady: presentation.completeResearch === true, latestClaimSupported: false };
  if (Buffer.byteLength(JSON.stringify(nativeReport)) > 512 * 1024) fail("来源报告超过完整数据大小限制");
  const carrier = { version: 1, model_dil_v2: { code: NATIVE_REPORT_CODE, constants: { nativeReport }, appData: {}, requiredComponents: [] } }, text = JSON.stringify(carrier);
  const compiled = validateNativeContent(text); if (compiled.valid !== true) fail("固定报告程序未通过载体结构与语法检查");
  return { version: 1, status: "complete", source: "source_bound_native_report", format: "chatnpd-native", owner, requestedAt: context.scope.requestedAt,
    carrier, carrierSha256: hash(text), markdown: "```chatnpd-native\n" + text + "\n```\n", compiler: { valid: true, codeSha256: hash(NATIVE_REPORT_CODE), executed: false },
    factIds: [...new Set(selectedFacts)], auxiliaryGeographyFactIds: [...new Set(selectedAuxiliaryFacts)], quoteCount: selectedQuotes.length, imageCount: selectedImages.length, sectionCount: sections.length,
    kpiCount: sections.reduce((count, section) => count + section.kpis.length, 0), chartCount: sections.filter(section => section.chart).length,
    mapPointCount: sections.reduce((count, section) => count + (section.geo?.length ?? 0), 0), rejectedValues: rejectedValues.slice(0, 64),
    readBindings: presentation.readBindings, globalResearchReady: presentation.completeResearch === true, renderingVerified: false };
}
function checkedReportResult(result, owner) {
  checkedOwner(owner);
  const program = result?.carrier?.model_dil_v2, report = program?.constants?.nativeReport;
  if (result?.source !== "source_bound_native_report" || result.status !== "complete" || result.carrier?.version !== 1 || program?.code !== NATIVE_REPORT_CODE ||
      program.requiredComponents?.length !== 0 || Object.keys(program.appData ?? {}).length !== 0 || result.compiler?.valid !== true || result.compiler.executed !== false ||
      result.compiler.codeSha256 !== hash(NATIVE_REPORT_CODE) || JSON.stringify(result.owner) !== JSON.stringify(owner) || JSON.stringify(report?.owner) !== JSON.stringify(owner) ||
      report?.version !== 1 || report.requestedAt !== result.requestedAt || !Array.isArray(report.sections) || report.sections.length !== result.sectionCount ||
      !digest(result.carrierSha256) || hash(JSON.stringify(result.carrier)) !== result.carrierSha256 || result.markdown !== "```chatnpd-native\n" + JSON.stringify(result.carrier) + "\n```\n") fail("报告结果不是当前工具已完成的固定来源载体");
  return result;
}
const sourcePointer = { type: "object", properties: { source_url: { type: "string", maxLength: 8192 }, source_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" }, retrieved_at: { type: "string", maxLength: 100 }, read_tool_call_id: { type: "string", maxLength: 256 }, quote: { type: "string", minLength: 8, maxLength: 2400 }, quote_start: { type: "integer", minimum: 0 }, quote_end: { type: "integer", minimum: 1 } }, allOf: [{ anyOf: [{ required: ["read_tool_call_id"] }, { required: ["source_url", "source_sha256", "retrieved_at"] }] }, { anyOf: [{ required: ["quote"] }, { required: ["quote_start", "quote_end"] }] }], additionalProperties: false };
const inputAssumption = { type: "object", properties: { label: { type: "string", maxLength: 80 }, initial: { type: "number" }, min: { type: "number" }, max: { type: "number" }, step: { type: "number" } }, required: ["label", "initial", "min", "max", "step"], additionalProperties: false };
const reportValue = { type: "object", properties: { label: { type: "string", minLength: 1, maxLength: 120 }, value: { type: "number" }, unit: { type: "string", minLength: 1, maxLength: 40 }, period: { type: "string", minLength: 1, maxLength: 40 }, data_kind: { type: "string", enum: DATA_KINDS }, quote: sourcePointer, basis: { type: "string", minLength: 1, maxLength: 300 }, note: { type: "string", minLength: 1, maxLength: 300 } }, required: ["label", "value", "data_kind"], additionalProperties: false };
const NATIVE_REPORT_VIEW_TOOL_DEFINITION = { name: "native_report_view", label: "来源交互报告", description: "一次将1至7个模块编译成原生交互报告：KPI指标卡、原生图表（折线/柱状/横向条形/饼图）、带城市坐标的地图、来源摘录、模块选择器、网页图片、本地条件模拟器与本地选择。只传结构化模块，不传JavaScript。title保持简短干净，不放限定语；需要的说明放在报告或模块的note字段（显示为小号灰字）。\n摘录：传实际read_tool_call_id加逐字quote或准确quote_start/quote_end；客户端核对唯一原读取与URL/SHA/取回时间。图片仅传read_tool_call_id+image_index。\nmetrics（KPI卡，任意模块可用；type:'metrics'为纯指标模块）：每项{label,value:number,unit?,period?,data_kind,quote?,basis?,note?}。data_kind=sourced时必须带quote，且该数字须逐字出现在摘录中（允许$581.69B与581.69 billion等格式差异），不符的单项被拒绝并列入模块的未取得数据；period写来源中的年份或报告期（如2025、FY2025）。derived（由来源数推算，basis写算式）、estimate、illustrative允许，但会被明确标注。\nseries（图表；type:'series'为纯图表模块）：{chart:'line'|'bar'|'horizontal-bar'|'pie',value_label?,unit?,period?,points:[2至24个同上结构的值]}；趋势用line，模型/厂商对比用horizontal-bar，占比用pie。\nlocations可传places:[{label,city,quote}]把主体标注到城市地图：quote须同时写明主体与城市；坐标来自已读坐标快照或内置主要城市坐标（渲染资源，不是研究事实）。\n已record的fact_ids：直接关联或带明确报告期的值进入卡片/图表，其余保留原文摘录。simulator assumptions及poll options必须kind:hypothesis。工具完成不等于实际显示通过；返回后客户端以同一回复发布，不要复制其代码。", parameters: { type: "object", properties: { title: { type: "string", minLength: 1, maxLength: 200 }, note: { type: "string", minLength: 1, maxLength: 300 }, sections: { type: "array", minItems: 1, maxItems: 7, items: { type: "object", properties: { type: { type: "string", enum: TYPES }, title: { type: "string", minLength: 1, maxLength: 160 }, note: { type: "string", minLength: 1, maxLength: 300 }, fact_ids: { type: "array", maxItems: 32, uniqueItems: true, items: { type: "string", pattern: "^rf_[a-f0-9]{32}$" } }, quotes: { type: "array", maxItems: 12, items: sourcePointer }, media: { type: "array", maxItems: 16, items: { type: "object", additionalProperties: false, properties: { source_url: sourcePointer.properties.source_url, source_sha256: sourcePointer.properties.source_sha256, retrieved_at: sourcePointer.properties.retrieved_at, read_tool_call_id: sourcePointer.properties.read_tool_call_id, image_index: { type: "integer", minimum: 0, maximum: 255 } }, required: ["image_index"], anyOf: [{ required: ["read_tool_call_id"] }, { required: ["source_url", "source_sha256", "retrieved_at"] }] } }, metrics: { type: "array", maxItems: 12, items: reportValue }, series: { type: "object", properties: { chart: { type: "string", enum: ["line", "bar", "horizontal-bar", "pie"] }, value_label: { type: "string", minLength: 1, maxLength: 80 }, unit: { type: "string", minLength: 1, maxLength: 40 }, period: { type: "string", minLength: 1, maxLength: 40 }, points: { type: "array", minItems: 2, maxItems: 24, items: reportValue } }, required: ["chart", "points"], additionalProperties: false }, places: { type: "array", maxItems: 24, items: { type: "object", properties: { label: { type: "string", minLength: 1, maxLength: 120 }, city: { type: "string", minLength: 1, maxLength: 80 }, quote: sourcePointer }, required: ["label", "city", "quote"], additionalProperties: false } }, assumptions: { type: "object", properties: { kind: { const: "hypothesis" }, unit: { type: "string", minLength: 1, maxLength: 40 }, amount: inputAssumption, rate: inputAssumption, years: inputAssumption }, required: ["kind", "unit", "amount", "rate", "years"], additionalProperties: false }, options: { type: "array", minItems: 2, maxItems: 6, items: { type: "object", properties: { value: { type: "string", maxLength: 64 }, label: { type: "string", maxLength: 120 }, analysis: { type: "string", maxLength: 800 }, kind: { const: "hypothesis" } }, required: ["value", "label", "analysis", "kind"], additionalProperties: false } } }, required: ["type", "title"], additionalProperties: false } } }, required: ["title", "sections"], additionalProperties: false } };
module.exports = { NATIVE_REPORT_CODE, NATIVE_REPORT_VIEW_TOOL_DEFINITION, sourceBoundReportNative, checkedReportResult, calculateReportProjection, reportPollState, numberInText, reportNumberText };
