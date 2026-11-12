"use strict";

// Finite module topic hints only. A page can concern an industry module without
// naming every provider in a separate comparison module. This never supplies
// a fact value, official identity, publication date or latest-model proof.
function readModuleCoverage(scope, body) {
  const text = String(body ?? ""), modules = Array.isArray(scope?.modules) ? scope.modules : [];
  const ai = /人工智能|\b(?:artificial intelligence|AI|LLM)\b/i.test(text);
  if (!ai) return [];
  return modules.filter(label => {
    if (/产业.*(?:Dashboard|仪表盘)|市场|投资|规模|\b(?:dashboard|market)\b/i.test(label))
      return /市场规模|市场增长|投资规模|\b(?:market size|market growth|private investment|corporate investment|investment|inference cost)\b/i.test(text);
    if (/生态|地理|地图|研究中心|\b(?:ecosystem|geograph|map)\b/i.test(label))
      return /企业|研究中心|实验室|地理|\b(?:companies|research centers?|research labs?|geographic|locations?)\b/i.test(text);
    if (/演进|时间轴|时间线|\b(?:timeline|evolution)\b/i.test(label))
      return /20\d{2}/.test(text) && /发布|推出|突破|\b(?:released?|introduced?|announced?|breakthrough)\b/i.test(text);
    return false;
  }).slice(0, 32);
}
function requestedHistoricalWindow(prompt, modules = []) {
  const labels = modules.filter(label => /演进|时间轴|时间线|\b(?:timeline|evolution)\b/i.test(label));
  if (!labels.length) return null;
  const match = /(?:从|自|\bfrom)\s*(20\d{2})\s*年?\s*(?:到|至|[-–—]|to)\s*(20\d{2})\s*年?/i.exec(String(prompt ?? ""));
  if (!match || Number(match[1]) > Number(match[2])) return null;
  return { version: 1, startYear: Number(match[1]), endYear: Number(match[2]), modules: labels,
    note: "用户声明的历史时间轴范围；不替代当前/最新模型的来源日期门禁，来源事件日期与数据所属期仍须明确核对。" };
}
module.exports = { readModuleCoverage, requestedHistoricalWindow };
