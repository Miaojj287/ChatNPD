"use strict";

// Finite client request projection. Presentation labels and explicit negative
// tool/output constraints do not become factual search topics. The original
// user request, source URL offsets and request time remain the owning contract.
// Unknown or mixed substantive instructions stay visible to the existing gate.
const { createHash } = require("node:crypto");
const hash = text => createHash("sha256").update(text).digest("hex");
const NEGATIVE = "(?:不要|不用|无需|不需要|不必|禁止|不准|不许|别)";
const WEB_SCOPE = new RegExp(`${NEGATIVE}(?:再|重新|继续)?(?:进行|调用|使用)?(?:联网|上网|搜索|查网页|浏览网页)(?:[、，,\\s]*(?:文件|外部工具|网页|搜索|联网|上网|浏览器|或|和|与|及))*`, "giu");
const WEB_EN = /\b(?:do not|don't|don’t|never|no need to)\s+(?:browse|search the web|search online)(?:\s+again)?\b/gi;
const OUTPUT_NEGATIVE = new RegExp(`^(?:[ \\t]*(?:请(?:你)?[ \\t]*|please[ \\t]+))?${NEGATIVE}(?:再|重新)?(?:输出|返回|展示|生成|提供|呈现|使用)[ \\t]*(?:JSON|Markdown|HTML|XML|YAML|DSML|代码|源码|源代码|分析过程|思考过程|内部(?:工具)?(?:格式|标记)|交互程序|可视化程序)`, "iu");
const OUTPUT_EN = /^(?:please\s+)?(?:do not|don't|don’t|never|no need to)\s+(?:output|return|show|generate|include|use)\s+(?:json|markdown|html|xml|yaml|code|source code|analysis|reasoning|internal (?:tool )?(?:markup|format)|interactive (?:code|program))\b/i;
const STRUCTURED_OUTPUT = /^(?:请(?:你)?[ \t]*)?(?:(?:确认|核对)(?:工具)?结果后[，, \t]*)?(?:用|以|使用)(?:Markdown|JSON|HTML|XML|YAML|纯文本|文本|表格)[ \t]*(?:格式)?(?:输出|返回|展示|呈现|排版)[：:]/iu;
const STRUCTURED_EN = /^(?:please\s+)?(?:output|return|format|render)\s+(?:in|as|using)\s+(?:markdown|json|html|xml|yaml|plain text)\s*:/i;
const SUBSTANTIVE = /研究|核实|查证|查询|比较|对比|联网核对|(?:最新|当前|今日|今天|近期).{0,24}(?:发布|模型|产品|价格|规格|新闻|趋势|行业)|\b(?:research|verify|compare|investigate|latest|current (?:price|models?|news)|sources? for)\b/i;
const LABEL = /小标题|标题|标签|列名|列标题|数据行|(?:一|两|二|三|\d+)列(?:表格)?|\b(?:heading|label|column|row)\b/i;
const QUOTED_LITERAL = /[“「『][^”」』]*[”」』]|`[^`\r\n]*`/gu;
function clauses(text) {
  const rows = []; let start = 0, quote = null;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (!quote && ["“","「","『"].includes(char)) quote = { "“":"”", "「":"」", "『":"』" }[char];
    else if (quote === char) quote = null;
    if (!quote && /[。！？!?；;\r\n]/u.test(char)) { rows.push({ start, end: index, text: text.slice(start,index) }); start=index+1; }
  }
  rows.push({ start, end: text.length, text: text.slice(start) }); return rows;
}
function projection(prompt) {
  const original = String(prompt ?? "").slice(0,30000), spans = []; let networkDisabled = false;
  for (const clause of clauses(original)) {
    const lead = clause.text.match(/^\s*/u)?.[0].length ?? 0, content = clause.text.slice(lead);
    const substantive = content.replace(QUOTED_LITERAL," ");
    const negativeOutput = OUTPUT_NEGATIVE.test(content) || OUTPUT_EN.test(content);
    const structuredOutput = (STRUCTURED_OUTPUT.test(content) || STRUCTURED_EN.test(content)) && LABEL.test(content);
    if ((negativeOutput || structuredOutput) && !SUBSTANTIVE.test(substantive)) {
      spans.push({ start:clause.start+lead,end:clause.end,kind:"output-constraint" }); continue;
    }
    for (const pattern of [WEB_SCOPE, WEB_EN]) for (const match of content.matchAll(pattern)) {
      const before=content.slice(Math.max(0,match.index-32),match.index);
      // Conditional and qualified prohibitions remain uncertain and retain
      // existing interpretation; this projection cannot grant extra browsing.
      if (/如果|除非|是否|并非|不只是|不但|\b(?:if|unless|whether|not only)\b/i.test(before)) continue;
      spans.push({start:clause.start+lead+match.index,end:clause.start+lead+match.index+match[0].length,kind:"negative-tool-scope"});networkDisabled=true;
    }
  }
  spans.sort((a,b)=>a.start-b.start||b.end-a.end);const ignored=[];
  for(const span of spans)if(span.end>span.start&&(ignored.length===0||span.start>=ignored.at(-1).end))ignored.push(span);
  let matchText=original;
  for(const span of ignored.slice().reverse())matchText=matchText.slice(0,span.start)+matchText.slice(span.start,span.end).replace(/[^\r\n]/g," ")+matchText.slice(span.end);
  return { version:1, originalPromptSha256:hash(original), matchText, ignoredSpans:ignored, networkDisabled,
    coordinateUnit:"utf16-code-units", interpretation:"finite-client-constraints; unknown-substantive-text-kept" };
}
function preservedRequestIntent(value,prompt) {
  const original=String(prompt??"").slice(0,30000);
  const fail=()=>{throw Object.assign(Error("原研究请求意图投影无法核对，未重解析旧作用域"),{code:"RESEARCH_SCOPE_CHANGED"});};
  if(!value||value.version!==1||value.originalPromptSha256!==hash(original)||typeof value.matchText!=="string"||value.matchText.length!==original.length
    ||!Array.isArray(value.ignoredSpans)||value.ignoredSpans.length>1024||typeof value.networkDisabled!=="boolean")fail();
  let prior=0,expected=original;
  for(const span of value.ignoredSpans){if(!Number.isSafeInteger(span.start)||!Number.isSafeInteger(span.end)||span.start<prior||span.end<=span.start||span.end>original.length||!["output-constraint","negative-tool-scope"].includes(span.kind))fail();prior=span.end;}
  for(const span of value.ignoredSpans.slice().reverse())expected=expected.slice(0,span.start)+expected.slice(span.start,span.end).replace(/[^\r\n]/g," ")+expected.slice(span.end);
  if(expected!==value.matchText)fail();
  return JSON.parse(JSON.stringify(value));
}
// Research admission for a NEW Chat request (persisted/resumed scopes keep the
// legacy rule in rea-chat-grounding-policy.cjs). Like ordinary ChatGPT, plain
// explanations, writing and coding answer directly; the source-bound research
// pipeline starts only for an explicit web/verification request, fresh facts
// (latest/today/news/prices), or an explicit report/analysis with sources.
const NEGATED_WEB = /(?:不要|不用|无需|不需要|禁止|不必|不准|不许|别|不|没有|没|未|无)(?:再|重新|继续|必要)?(?:进行|调用|使用|去)?(?:联网|上网|搜索|搜|查网页|浏览网页|网络搜索|网上搜索|web_search)|(?:离线|断网)(?:回答|作答|模式)?|\b(?:do not|don't|don’t|never|no need to|without)\s+(?:browse|browsing|search(?:ing)?(?: the web| online)?|web search|using the (?:web|internet))\b|\boffline\b/giu;
const LOCAL_LATEST = /(?:最新|最近)(?:的|一次|一条|一版)?(?:文档|文件|附件|草稿|代码|源码|提交|一条|回复|消息|对话|保存|上传|截图|日志|输出|结果|修改|改动|版本的?(?:代码|文件))|\b(?:latest|most recent)\s+(?:file|commit|message|log|draft|reply|upload|attachment|output|change|edit)s?\b/giu;
const EXPLICIT_WEB = /联网|上网|网上(?:搜|查|找)|全网|搜一下|搜一搜|帮我搜|(?:搜索|查一下|查查|查找|检索)(?:一下)?.{0,8}(?:网上|网络|互联网|最新|新闻|官网|报道|消息|公开资料)|(?:查|看|读|打开|访问)(?:一下)?.{0,6}(?:官网|官方(?:网站|文档|公告|博客))|web_search|read_webpage|\b(?:search the web|search online|web search|browse (?:the web|online)|look (?:it |this )?up online|verify online|google it)\b/iu;
const VERIFY = /(?<![待未已没无])(?:核实|查证)(?!标记|状态|标签|过)|\b(?:fact-?check|verify (?:whether|if|that|the claim))\b/iu;
const FRESH = /最新|新出|刚(?:刚)?(?:发布|上市|推出|宣布)|近期发布|新闻(?!稿|学|体)|头条|热搜|(?:今天|今日|昨天|昨日|本周|这周|本月|今晚|刚才).{0,16}(?:新闻|发布|公告|消息|行情|价格|股价|天气|比分|热搜|汇率|发生|大事|上映|开盘|收盘|规格)|实时(?:价格|行情|股价|汇率|数据|新闻|比分|路况|天气)|现价|股价|行情|汇率|天气|比分|赛果|(?:现在|当前|目前|当下|最近|近期|今年).{0,24}(?:AI|人工智能|大模型|产业|行业|市场|格局|趋势|进展|发布|价格|报价|排名|榜单|政策|局势|赛况)|(?:最强|最好|最先进|排名第一|最火)的?.{0,6}(?:模型|大模型|AI|芯片|显卡|手机)|\b(?:latest|newest|breaking|news|headlines?|as of (?:today|now)|current (?:price|state|landscape|models?|events?|version|ceo|president)|recent (?:news|releases?|models?|developments?)|newly released|stock price|share price|exchange rate|weather (?:today|forecast|in)|what happened (?:today|yesterday|this week))\b|\b(?:today|yesterday|tonight|this week)'?s?\s+(?:news|prices?|weather|match|game|headlines|events|releases?|announcements?)\b/iu;
const REPORTISH = /报告|研报|调研|综述|仪表盘|看板|dashboard|对比|比较|分析|测评|评测|\b(?:research|report|comparison|compare|analysis|analy[sz]e|benchmark|review)\b/iu;
const SOURCED = /来源|出处|引用|参考(?:资料|文献|链接)|数据来源|附(?:上)?链接|给出链接|带链接|\b(?:cite|citations?|sources?|references|with links)\b/iu;
const RESEARCH_VERB = /调研|深度研究|深入研究|做(?:一份|一个|个)?(?:研究|调研)|研究(?:一下|下)(?!代码|这段|这个(?:函数|bug|报错|错误))|帮我研究|\b(?:deep research|research (?:on|into|about)|do (?:some )?research)\b/iu;
const CODE_CONTEXT = /代码|函数|报错|异常|bug|编译|脚本|正则|算法|SQL|数据库|接口|组件|```|\b(?:python|javascript|typescript|java|rust|golang|c\+\+|kotlin|swift|react|vue|node(?:\.js)?|stack trace|error:|exception|function|class|regex|compile|refactor)\b/iu;
function researchGateSignals(text) {
  const raw = String(text ?? "").slice(0, 30000);
  const scrubbed = raw.replace(NEGATED_WEB, match => " ".repeat(match.length)).replace(LOCAL_LATEST, match => " ".repeat(match.length));
  const explicitWeb = EXPLICIT_WEB.test(scrubbed), fresh = FRESH.test(scrubbed);
  const sourcedReport = REPORTISH.test(scrubbed) && SOURCED.test(scrubbed), researchVerb = RESEARCH_VERB.test(scrubbed), verify = VERIFY.test(scrubbed);
  const codeContext = CODE_CONTEXT.test(scrubbed);
  // Coding and local analysis keep web_search optional unless the user asked
  // for the web or for fresh facts; a "report"/"research" word alone is not.
  const research = explicitWeb || fresh || (sourcedReport || researchVerb || verify) && !codeContext;
  return { research, explicitWeb, fresh, sourcedReport, researchVerb, verify, codeContext, matchText: scrubbed };
}
// Native interactive docs are loaded only for visual/report/data requests.
const VISUAL = /(?:丰富|多样|精美|好看|直观|生动)(?:的)?(?:样式|形式|排版|版式|呈现|展示|讲解|方式)|图文|样式丰富|卡片|流程|步骤图|图表|可视化|图解|示意图|流程图|架构图|思维导图|画(?:一?(?:个|张|幅))?图|柱状图|条形图|折线图|饼图|环形图|雷达图|散点图|面积图|热力图|趋势图|统计图|地图|仪表盘|看板|大屏|KPI|交互|互动|可点击|滑块|计算器|模拟器|小工具|原生(?:组件|控件|交互|界面)|报告|研报|时间轴|时间线|画廊|轮播|数据(?:分析|展示|对比)|对比表|比较表|\b(?:dashboard|charts?|graphs?|plot|diagram|visuali[sz](?:e|ation)|interactive|slider|calculator|simulat(?:or|ion)|widget|report|infographic|timeline|kpi)\b/iu;
// A product/option comparison is answered by the original with image cards, a
// spec table and charts, so it loads the native docs too; code comparisons
// ("这两个函数的区别") stay plain.
const COMPARISON = /对比|比较|哪个(?:更)?(?:好|强|值得|合适)|区别|\b(?:compar(?:e|ison)|vs\.?|versus|which (?:one )?is better|difference between)\b/iu;
function visualRequestIntent(text) {
  const raw = String(text ?? "").slice(0, 30000);
  return VISUAL.test(raw) || COMPARISON.test(raw) && !CODE_CONTEXT.test(raw);
}
module.exports = { researchRequestIntent:projection, preservedRequestIntent, researchGateSignals, visualRequestIntent };
