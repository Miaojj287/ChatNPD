"use strict";
const { createHash } = require("node:crypto");
const { selectResearchFacts } = require("./rea-chat-research-facts.cjs");
const { validateNativeContent } = require("./rea-chat-native-validation.cjs");
const { createResearchSelectorTableCode } = require("./rea-chat-research-selectors.cjs");
const {jsonRecordFields,createJsonRecordTableCode}=require("./rea-chat-json-record-presentation.cjs");
const fail = message => { throw Object.assign(Error(message), { code: "RESEARCH_VIEW_DATA" }); };
const scalar = value => typeof value === "string" || typeof value === "number" && Number.isFinite(value);

// Fixed composition of the original modern table/select/col primitives and
// the host bridge to the original legacy chart renderer. Data comes from the
// source-bound fact selector; authored JavaScript is not accepted.
const RESEARCH_VIEW_CODE = `function ResearchView(){
 const c=DIL.useConstants().researchView;
 const [choice,setChoice]=DIL.useState(c.metrics[0].value);
 const metric=c.metrics.find(m=>m.value===choice)??c.metrics[0];
 const rows=c.rows.filter(r=>r.metric===metric.value);
 const data=rows.map(r=>({label:r.label,value:r.value}));
 const table=rows.map(r=>({subject:r.subject,version:r.modelVersion||'未声明',value:String(r.value)+(r.unit?' '+r.unit:''),date:r.asOf||'未声明',source:r.sourceLabel}));
 return __dil.jsx('col',{gap:3,width:'100%'},
  __dil.jsx('title',{size:'lg'},c.title),
  c.metrics.length>1?__dil.jsx('select',{label:'指标',value:metric.value,options:c.metrics,onChange:v=>setChoice(v),size:'sm'}):null,
  __dil.jsx('caption',{color:'secondary'},metric.label),
  __dil.jsx('chart',{data,series:[{type:c.chartType,dataKey:'value',label:metric.label}],xAxis:'label',height:300,width:'100%',showYAxis:true,showLegend:false}),
  __dil.jsx('table',{columns:[{key:'subject',label:'主体'},{key:'version',label:'版本'},{key:'value',label:'值'},{key:'date',label:'数据日期'},{key:'source',label:'来源'}],rows:table,dividers:true,stickyHeader:true}),
  __dil.jsx('caption',{color:'secondary'},'图表与表格使用同一组已关联来源的数值；来源摘录匹配不等于全部语义已经核实。')
 );
}DIL.render(__dil.jsx(ResearchView,{}));`;

// Same original modern primitives; all selected scalar facts are visible by
// default. The optional selector filters the actual table rows, not labels.
const RESEARCH_TABLE_VIEW_CODE = `function ResearchTableView(){
 const c=DIL.useConstants().researchView;
 const [choice,setChoice]=DIL.useState('all');
 const rows=choice==='all'?c.rows:c.rows.filter(r=>r.metric===choice);
 const table=rows.map(r=>({subject:r.subject,property:r.property,type:r.valueType==='string'?'字符串':r.valueType==='boolean'?'布尔值':'数字',value:String(r.value),literal:r.sourceValueLiteral,unit:r.unit===null?'未声明':r.unit,version:r.modelVersion===null?'未声明':r.modelVersion,date:r.asOf===null?'未声明':r.asOf,published:r.publishedDate===null?'未声明':r.publishedDate,retrieved:r.retrievedAt,source:r.sourceLabel,url:r.sourceUrl}));
 return __dil.jsx('col',{gap:3,width:'100%'},
  __dil.jsx('title',{size:'lg'},c.title),
  c.metrics.length>1?__dil.jsx('select',{label:'指标',value:choice,options:[{value:'all',label:'全部已选事实'},...c.metrics],onChange:v=>setChoice(v),size:'sm'}):null,
  __dil.jsx('table',{columns:[{key:'subject',label:'主体'},{key:'property',label:'属性'},{key:'type',label:'值类型'},{key:'value',label:'事实值'},{key:'literal',label:'原文值'},{key:'unit',label:'单位'},{key:'version',label:'模型版本'},{key:'date',label:'数据所属日期'},{key:'published',label:'来源发布日期'},{key:'retrieved',label:'实际读取时间'},{key:'source',label:'来源'},{key:'url',label:'来源地址'}],rows:table,dividers:true,stickyHeader:true}),
  __dil.jsx('caption',{color:'secondary'},'仅列本请求实际读取且字段与原值直接关联的所选事实。未声明字段保留未知；不裁定来源冲突、语义真伪或全网最新。')
 );
}DIL.render(__dil.jsx(ResearchTableView,{}));`;

// Existing saved programs remain immutable. New output uses selector-safe
// identities and the original cell/box minimum-width and table scroll contract.
const RESEARCH_READABLE_VIEW_CODE = RESEARCH_VIEW_CODE.replace("{label:'指标'", "{ariaLabel:'指标'");
const RESEARCH_READABLE_TABLE_VIEW_CODE = `function ResearchTableView(){
 const c=DIL.useConstants().researchView;
 const [choice,setChoice]=DIL.useState('all');
 const [showSources,setShowSources]=DIL.useState(false);
 const rows=choice==='all'?c.rows:c.rows.filter(r=>r.metric===choice);
 const unknown=v=>v===null?'未声明':String(v);
 const columns=[{key:'subject',label:'主体',width:144},{key:'property',label:'属性',width:136},{key:'value',label:'事实值',width:136},{key:'unit',label:'单位',width:80},{key:'modelVersion',label:'模型版本',width:112},{key:'asOf',label:'数据所属日期',width:136}];
 const cell=(value,width,header)=>__dil.jsx('table-cell',{header,width:width+'px'},__dil.jsx('box',{minWidth:width+'px'},String(value)));
 const table=(columns,values)=>__dil.jsx('table',{columnSizing:'auto',dividers:true,stickyHeader:true},
  __dil.jsx('table-section',{header:true},__dil.jsx('table-row',{},...columns.map(column=>cell(column.label,column.width,true)))),
  __dil.jsx('table-section',{},...values.map(value=>__dil.jsx('table-row',{},...columns.map(column=>cell(unknown(value[column.key]),column.width,false))))));
 const details=rows.map(r=>__dil.jsx('col',{gap:2,width:'100%'},
  __dil.jsx('title',{size:'sm'},r.subject+' · '+r.property),
  table([{key:'field',label:'来源字段',width:144},{key:'value',label:'原记录',width:360}],
   [{field:'值类型',value:r.valueType==='string'?'字符串':r.valueType==='boolean'?'布尔值':'数字'},
    {field:'原文值',value:r.sourceValueLiteral},{field:'来源',value:r.sourceLabel},{field:'来源地址',value:r.sourceUrl},
    {field:'来源发布日期',value:r.publishedDate},{field:'来源修改日期',value:r.modifiedDate},
    {field:'日期核对状态',value:r.dateStatus},{field:'实际读取时间',value:r.retrievedAt},
    {field:'请求开始时间',value:r.requestedAt},{field:'原文摘录',value:r.quote}])));
 return __dil.jsx('col',{gap:3,width:'100%'},
  __dil.jsx('title',{size:'lg'},c.title),
  c.metrics.length>1?__dil.jsx('select',{ariaLabel:'指标',value:choice,options:[{value:'all',label:'全部已选事实'},...c.metrics],onChange:v=>setChoice(v),size:'sm'}):null,
  table(columns,rows),
  __dil.jsx('button',{label:showSources?'收起完整来源字段':'查看完整来源字段',onClick:()=>setShowSources(!showSources),variant:'outline',color:'secondary',size:'sm'}),
  showSources?__dil.jsx('col',{gap:4,width:'100%'},...details):null,
  __dil.jsx('caption',{color:'secondary'},'主表与完整来源使用同一组所选事实；未声明字段保留未知。仅列本请求实际读取且字段与原值直接关联的记录，不裁定来源冲突、语义真伪或全网最新。')
 );
}DIL.render(__dil.jsx(ResearchTableView,{}));`;

const RESEARCH_SELECTOR_TABLE_VIEW_CODE = createResearchSelectorTableCode(RESEARCH_READABLE_TABLE_VIEW_CODE);
// Existing five successful programs remain exact. Only new JSON record facts
// choose this composition with the same original detail table primitives.
const RESEARCH_JSON_RECORD_TABLE_VIEW_CODE=createJsonRecordTableCode(RESEARCH_READABLE_TABLE_VIEW_CODE);
const RESEARCH_JSON_RECORD_SELECTOR_TABLE_VIEW_CODE=createResearchSelectorTableCode(RESEARCH_JSON_RECORD_TABLE_VIEW_CODE);
const metricId = key => 'metric-' + createHash('sha256').update(key).digest('hex').slice(0, 24);

function buildNativeResearchTable({ title, facts, xField = "subject", sourceSelectors = false } = {}) {
  if (typeof title !== "string" || !title.trim() || title.length > 200 || /[\x00-\x1f]/.test(title)) fail("研究表格标题无效");
  if (!Array.isArray(facts) || facts.length < 1 || facts.length > 64 || !["subject", "as_of"].includes(xField)) fail("研究表格须选择1–64条本请求事实");
  const ids = new Set(), metrics = new Map(), rows = [];
  for (const fact of facts) {
    const id = fact.id ?? fact.factId, source = fact.source, valueType = typeof fact.value;
    if (typeof id !== "string" || ids.has(id) || fact.status !== "supported" || fact.association?.status !== "direct"
      || !["string", "boolean", "number"].includes(valueType) || valueType === "number" && (!Number.isFinite(fact.value) || Number.isInteger(fact.value) && !Number.isSafeInteger(fact.value))
      || valueType === "string" && (!fact.value || fact.value.length > 512 || /[\0\r\n]/.test(fact.value))
      || typeof fact.subject !== "string" || !fact.subject || typeof fact.property !== "string" || !fact.property
      || typeof source?.url !== "string" || !/^https?:\/\//.test(source.url) || new URL(source.url).username || new URL(source.url).password
      || !/^[a-f0-9]{64}$/.test(source.contentSha256 ?? "") || !/^[a-f0-9]{64}$/.test(source.quoteSha256 ?? "")
      || typeof source.quote !== "string" || !source.quote || !Number.isInteger(source.quoteStart) || !Number.isInteger(source.quoteEnd)
      || source.quoteEnd - source.quoteStart !== source.quote.length || source.coordinateUnit !== "utf16-code-units"
      || createHash("sha256").update(source.quote).digest("hex") !== source.quoteSha256
      || typeof source.retrievedAt !== "string" || !Number.isFinite(Date.parse(source.retrievedAt))
      || typeof fact.requestedAt !== "string" || Date.parse(source.retrievedAt) < Date.parse(fact.requestedAt)) fail("研究表格需要当前已读取、无冲突且直接对应原标量值的事实；未知值未转成确定结果");
    const start = fact.association.valueStart, end = fact.association.valueEnd;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > source.quote.length) fail("研究表格的原文值坐标无法核对");
    const sourceValueLiteral = source.quote.slice(start, end);
    if (valueType === "number" && fact.value === 0 && /^-0(?:\.0*)?(?:[eE][+-]?\d+)?$/.test(sourceValueLiteral)) fail("研究表格未把原文负零改写为普通零");
    const unit = fact.unit ?? null, modelVersion = fact.modelVersion ?? fact.model_version ?? null, asOf = fact.asOf ?? fact.as_of ?? null;
    if ([unit, modelVersion, asOf].some(value => value !== null && typeof value !== "string")) fail("研究表格单位、版本和日期须保留实际记录的文字或未声明状态");
    if (xField === "as_of" && asOf === null) fail("按数据日期排列的表格需要每条事实明确声明所属日期");
    ids.add(id); const metricKey = JSON.stringify([fact.property, unit]), metric = metricId(metricKey);
    metrics.set(metricKey, { value: metric, label: fact.property + (unit === null ? "" : ` (${unit})`) });
    rows.push({ factId: id, subject: fact.subject, property: fact.property, value: fact.value, valueType, sourceValueLiteral,
      unit, modelVersion, asOf, metric, status: "supported", associationStatus: "direct", requestedAt: fact.requestedAt,
      sourceLabel: source.title || new URL(source.url).hostname, sourceUrl: source.url, sourceSha256: source.contentSha256,
      publishedDate: source.publishedDate ?? null, modifiedDate: source.modifiedDate ?? null, dateStatus: source.dateStatus ?? null,
      retrievedAt: source.retrievedAt, quote: source.quote, quoteStart: source.quoteStart, quoteEnd: source.quoteEnd,
      quoteSha256: source.quoteSha256, valueStart: start, valueEnd: end, coordinateUnit: source.coordinateUnit,
      ...(source.jsonRecord?{jsonRecordFields:jsonRecordFields(fact)}:{}) });
  }
  if (xField === "as_of") rows.sort((a,b) => a.asOf.localeCompare(b.asOf));
  const researchView = { version: 1, title: title.trim(), chartType: "table", xField, metrics: [...metrics.values()], rows };
  if (Buffer.byteLength(JSON.stringify(researchView)) > 512 * 1024) fail("完整来源表格超出本次数据大小限制");
  const jsonRecords=rows.some(row=>Array.isArray(row.jsonRecordFields));
  const code=jsonRecords?(sourceSelectors===true?RESEARCH_JSON_RECORD_SELECTOR_TABLE_VIEW_CODE:RESEARCH_JSON_RECORD_TABLE_VIEW_CODE)
    :sourceSelectors===true?RESEARCH_SELECTOR_TABLE_VIEW_CODE:RESEARCH_READABLE_TABLE_VIEW_CODE;
  const carrier = { version: 1, model_dil_v2: { code, constants: { researchView }, appData: {}, requiredComponents: [] } };
  const text = JSON.stringify(carrier), compiled = validateNativeContent(text);
  if (compiled.valid !== true) fail("固定研究表格未通过当前生产载体验证，原文和来源保持");
  return { status: "complete", format: "chatnpd-native", carrier, carrierSha256: createHash("sha256").update(text).digest("hex"),
    factIds: [...ids], rowCount: rows.length, metricCount: metrics.size, renderingVerified: false,
    markdown: "```chatnpd-native\n" + text + "\n```\n", source: "source_bound_research_facts", compiler: { valid: true, codeSha256: compiled.codeSha256, executed: false } };
}

function numeric(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) && Math.abs(result) <= Number.MAX_SAFE_INTEGER ? result : null;
}

function buildNativeResearchView({ title, facts, chartType = "bar", xField = "subject" } = {}) {
  if (chartType === "table") return buildNativeResearchTable({ title, facts, xField, sourceSelectors: true });
  if (typeof title !== "string" || !title.trim() || title.length > 200 || /[\x00-\x1f]/.test(title)) fail("图表标题无效");
  if (!Array.isArray(facts) || facts.length < 1 || facts.length > 2000 || !["bar", "line"].includes(chartType)
    || !["subject", "as_of"].includes(xField)) fail("图表范围须为1–2000条实际来源事实");
  const ids = new Set(), metrics = new Map(), rows = [];
  for (const fact of facts) {
    const id = fact.id ?? fact.factId, value = numeric(fact.value);
    const source = fact.source;
    if (typeof id !== "string" || ids.has(id) || value === null
      || typeof fact.subject !== "string" || !fact.subject || typeof fact.property !== "string" || !fact.property
      || typeof source?.url !== "string" || !/^https?:\/\//.test(source.url)
      || typeof source.contentSha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.contentSha256)
      || typeof source.quote !== "string" || !source.quote || !Number.isInteger(source.quoteStart) || !Number.isInteger(source.quoteEnd)
      || source.quoteEnd - source.quoteStart !== source.quote.length) fail("图表需要本请求内无冲突、可核对的数值事实；没有替换或补造数据");
    ids.add(id);
    const unit = fact.unit == null ? "" : fact.unit;
    if (!scalar(unit)) fail("图表单位须为已记录的标量");
    const metricKey = JSON.stringify([fact.property, unit]);
    const metricLabel = `${fact.property}${unit ? ` (${unit})` : ""}`;
    const metric = metricId(metricKey);
    metrics.set(metricKey, { value: metric, label: metricLabel });
    const asOf = fact.asOf ?? fact.as_of ?? "", modelVersion = fact.modelVersion ?? fact.model_version ?? "";
    if (xField === "as_of" && !asOf) fail("时间序列事实必须声明数据日期");
    const label = xField === "as_of" ? String(asOf) : `${fact.subject}${modelVersion ? ` ${modelVersion}` : ""}`;
    rows.push({ factId: id, label, subject: fact.subject, modelVersion, metric, value, unit: String(unit), asOf,
      sourceLabel: source.title || new URL(source.url).hostname, sourceUrl: source.url,
      sourceSha256: source.contentSha256, retrievedAt: source.retrievedAt ?? null });
  }
  if (metrics.size > 16) fail("图表指标超过16项，请缩小实际事实范围");
  if (xField === "as_of") rows.sort((a,b) => String(a.asOf).localeCompare(String(b.asOf)));
  const labels = new Set();
  for (const row of rows) {
    const key = JSON.stringify([row.metric, row.label]);
    if (labels.has(key)) fail("同一图表指标和横轴有多条记录，请明确日期或主体后再绘图；未隐选其中一条");
    labels.add(key);
  }
  const researchView = { version: 1, title: title.trim(), chartType, xField, metrics: [...metrics.values()], rows };
  if (Buffer.byteLength(JSON.stringify(researchView)) > 512 * 1024) fail("完整来源图表超出本次数据大小限制");
  const carrier = { version: 1, model_dil_v2: { code: RESEARCH_READABLE_VIEW_CODE, constants: { researchView }, appData: {}, requiredComponents: [] } };
  const text = JSON.stringify(carrier);
  const compiled = validateNativeContent(text);
  if (compiled.valid !== true) fail("固定研究图表未通过当前生产载体验证，原文和来源保持");
  return { status: "complete", format: "chatnpd-native", carrier, carrierSha256: createHash("sha256").update(text).digest("hex"),
    factIds: [...ids], rowCount: rows.length, metricCount: metrics.size, renderingVerified: false,
    markdown: "```chatnpd-native\n" + text + "\n```\n", source: "source_bound_research_facts", compiler: { valid: true, codeSha256: compiled.codeSha256, executed: false } };
}
function sourceBoundNativeResearchView(context, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)
    || Object.keys(args).some(key => !["title", "fact_ids", "chart_type", "x_field"].includes(key))) fail("请仅选择当前事实编号和图表字段");
  const selected = selectResearchFacts(context, args.fact_ids);
  return buildNativeResearchView({ title: args.title, facts: selected.facts, chartType: args.chart_type ?? "bar", xField: args.x_field ?? "subject" });
}
const NATIVE_RESEARCH_VIEW_TOOL_DEFINITION = {
  name: "native_research_view",
  description: "将本次record_research_facts中无冲突且supported的准确fact IDs转换为客户端固定原图表/表格/有效指标选择器。bar/line仅用实际已读数值；table保留直接来源关联的字符串、布尔、数字、原文值、单位、版本及日期，未声明仍未知。不接受裸rows、无原文值、未核或冲突事实、不同单位强行比较。客户端从真实工具记录独立呈现，请只总结所选事实，不重绘或复制代码/数据。结构成立不表示实际渲染，语义真伪与全网最新仍需核对；复杂数据继续原正文。",
  parameters: { type: "object", properties: {
    title: { type: "string", minLength: 1, maxLength: 200 },
    fact_ids: { type: "array", minItems: 1, maxItems: 64, uniqueItems: true, items: { type: "string", pattern: "^rf_[a-f0-9]{32}$" } },
    chart_type: { type: "string", enum: ["bar", "line", "table"] }, x_field: { type: "string", enum: ["subject", "as_of"] },
  }, required: ["title", "fact_ids"], additionalProperties: false },
};
function researchViewModelResult(result) {
  return { status: result.status, factIds: result.factIds, rowCount: result.rowCount, metricCount: result.metricCount,
    source: result.source, renderingVerified: false,
    note: "客户端将从本次真实工具记录独立呈现原图表与表格；请保原文来源并只总结事实，不重绘、修改或复制其图表代码/数据。实际显示和语义事实仍须核对。" };
}
module.exports = { RESEARCH_JSON_RECORD_TABLE_VIEW_CODE, RESEARCH_JSON_RECORD_SELECTOR_TABLE_VIEW_CODE, RESEARCH_SELECTOR_TABLE_VIEW_CODE, RESEARCH_VIEW_CODE, RESEARCH_TABLE_VIEW_CODE, RESEARCH_READABLE_VIEW_CODE, RESEARCH_READABLE_TABLE_VIEW_CODE, NATIVE_RESEARCH_VIEW_TOOL_DEFINITION, sourceBoundNativeResearchView, buildNativeResearchView, buildNativeResearchTable, researchViewModelResult, numeric };
