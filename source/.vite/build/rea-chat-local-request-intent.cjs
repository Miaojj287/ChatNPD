"use strict";

// A finite local-work admission rule, not the original cloud intent parser.
// It receives the existing negative-tool/output projection, while the original
// request and any persisted research scope remain unchanged.
const LOCAL_SOURCE = /(?:项目|仓库|代码库|本地|工作区)(?:的)?(?:源码|源代码|代码|配置|文件)|本机(?:的)?(?:模型)?(?:配置|设置|文件|环境)|(?:已(?:经)?提供|已(?:经)?上传|上传|提供|附上)(?:的)?(?:附件|文件|源码|代码|资料|文档)|(?:附件|粘贴(?:的)?(?:内容|代码|源码|文本))(?:中|里|内|内容|的)|\b(?:project source|repository source|local (?:source|code|config(?:uration)?|files?)|workspace (?:source|code|files?)|(?:provided|uploaded|attached) (?:files?|documents?|source|code|attachments?))\b/i;
const LOCAL_ACTION = /排查|调试|修复|修改|实现|检查|核对|分析|对照|定位|解释|重构|编译|运行|编辑|整理|提取|\b(?:debug|fix|edit|implement|inspect|check|analy[sz]e|compare|locate|explain|refactor|compile|run|extract)\b/i;
const PUBLIC_LOOKUP = /(?:联网|上网)(?:查|搜|核|验|研究|获取)|(?:搜索|搜一下|搜一搜|查询|查找).{0,24}(?:官网|网页|网络|全网|最新|新闻|发布)|(?:核实|查证|验证).{0,16}(?:官网|在线|网上|公开资料)|\b(?:search the web|search online|browse (?:the web|online)|verify online|look up (?:online|the latest))\b/i;
const PUBLIC_FACT = /新闻|最新(?:的)?(?:模型|版本|发布|价格|报价|排名|榜单|产品|规格)|(?:最近|近期|刚(?:刚)?|今天|今日).{0,16}(?:发布|上线|公告|榜单|排名)|(?:模型|产品|版本).{0,20}(?:发布日期|发布顺序|最新发布|版本对应|版本排名|排行榜|性能排名)|(?:对比|比较|核实|查证).{0,24}(?:模型版本|最新版本|模型排名|公开参数)|(?:官网|官方网站|公开资料|全网|全球|市场上|业界|行业|产业).{0,24}(?:模型|版本|现状|格局|趋势|排名|发布|价格)|\b(?:latest (?:models?|versions?|releases?|prices?|products?|specs?|rankings?)|newly released|release (?:date|order)|model (?:version mapping|rankings?)|current (?:news|industry|landscape|price))\b/i;

function explicitLocalWorkIntent(projectedPrompt) {
  const text = String(projectedPrompt ?? "").slice(0, 30000);
  if (!LOCAL_SOURCE.test(text) || !LOCAL_ACTION.test(text)) return false;
  // Standalone positive browsing commands and mixed public fact requests keep
  // the normal source/date gate. A prohibition has already been projected out.
  if (text.split(/[。！？!?；;\r\n，,]/u).some(clause => /^(?:\s*(?:请(?:你)?|please)\s*)?(?:联网|上网|搜索|search the web|browse online)\s*$/i.test(clause))) return false;
  return !PUBLIC_LOOKUP.test(text) && !PUBLIC_FACT.test(text);
}

module.exports = { explicitLocalWorkIntent };
