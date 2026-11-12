"use strict";

/** Ordered facets over the exact source-bound rows. Values remain case and
 * Unicode exact. The reserved all value cannot collide with JSON tuple values
 * or the host-produced metric IDs. An invalid persisted value only changes
 * its effective selection; this function never writes a state or source row. */
function researchSelectorState(rows, metrics, stored) {
  const all = "all", selection = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  const current = [], effective = {}, sourceRows = rows;
  let selected = sourceRows;
  const facets = [
    { key: "metric", label: "指标", allLabel: "全部已选指标", options: values => metrics.filter(metric => values.some(row => row.metric === metric.value)) },
    { key: "subject", label: "主体", allLabel: "全部已选主体", tuple: row => ["subject", row.subject], text: row => row.subject },
    { key: "modelVersion", label: "模型版本", allLabel: "全部已选版本", tuple: row => ["modelVersion", row.modelVersion], text: row => row.modelVersion === null ? "未声明" : row.modelVersion === "" ? "空字符串（原记录）" : row.modelVersion },
    { key: "source", label: "来源", allLabel: "全部已选来源", tuple: row => ["source", row.sourceUrl, row.sourceSha256, row.retrievedAt, row.sourceRef === undefined ? null : row.sourceRef], text: row => row.sourceLabel }
  ];
  for (const facet of facets) {
    const candidates = facet.options ? facet.options(selected) : selected.map(row => ({ value: JSON.stringify(facet.tuple(row)), label: String(facet.text(row)), row }));
    const values = candidates.filter((option, index) => candidates.findIndex(other => other.value === option.value) === index);
    const options = values.map((option, index) => ({ value: option.value, label: facet.key === "source" && values.some(other => other.value !== option.value && other.label === option.label)
      ? option.label + " · " + option.row.sourceUrl + " · 读取 " + option.row.retrievedAt + (values.some(other => other.value !== option.value && other.label === option.label && other.row.sourceUrl === option.row.sourceUrl && other.row.retrievedAt === option.row.retrievedAt) ? " · 来源记录 " + (index + 1) : "")
      : facet.key === "modelVersion" && values.some(other => other.value !== option.value && other.label === option.label)
        ? option.label + (option.row.modelVersion === null ? "（原记录未提供）" : "（声明文字）") : option.label }));
    const value = options.some(option => option.value === selection[facet.key]) ? selection[facet.key] : all;
    effective[facet.key] = value;
    if (options.length > 1) current.push({ key: facet.key, label: facet.label, value, options: [{ value: all, label: facet.allLabel }, ...options] });
    if (value !== all) selected = selected.filter(row => facet.key === "metric" ? row.metric === value : JSON.stringify(facet.tuple(row)) === value);
  }
  return { rows: selected, controls: current, effective };
}

/** Build one new immutable composition from the already reviewed readable
 * table program. It still enters the original DIL runner and original Bi
 * select component; no replacement DOM selector or callback bridge is used. */
function createResearchSelectorTableCode(baseCode) {
  const state = " const [choice,setChoice]=DIL.useState('all');";
  const rows = " const rows=choice==='all'?c.rows:c.rows.filter(r=>r.metric===choice);";
  const select = "  c.metrics.length>1?__dil.jsx('select',{ariaLabel:'指标',value:choice,options:[{value:'all',label:'全部已选事实'},...c.metrics],onChange:v=>setChoice(v),size:'sm'}):null,";
  for (const anchor of [state, rows, select]) if (typeof baseCode !== "string" || baseCode.split(anchor).length !== 2) throw Error("来源表程序锚点已变化，请核当前源码后接线");
  return researchSelectorState.toString() + "\n" + baseCode
    .replace(state, " const [choice,setChoice]=DIL.useState({metric:'all',subject:'all',modelVersion:'all',source:'all'});")
    .replace(rows, " const selectors=researchSelectorState(c.rows,c.metrics,choice);\n const rows=selectors.rows;")
    .replace(select, "  ...selectors.controls.map(control=>__dil.jsx('select',{ariaLabel:control.label,value:control.value,options:control.options,onChange:v=>setChoice({...choice,[control.key]:v}),size:'sm'})),");
}

module.exports = { researchSelectorState, createResearchSelectorTableCode };
