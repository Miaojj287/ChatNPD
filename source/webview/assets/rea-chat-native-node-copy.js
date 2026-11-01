import { bmt as z } from "./app-initial-feb30b196d11.js";
import { a as Hn, o as initializeSvgCopy } from "./widget-analytics-7af4a2f1fe9f.js";
import { xN as writeOriginalClipboard } from "./app-shared-2cae01273bae.js";

const encoder = new TextEncoder();
const MAX_COPY_BYTES = 262144;

// Exact fixed 26.1021.31345 Ti serializer. The renderer supplies the actual
// node from its closed shadow tree; no document-wide target lookup occurs.
function Ti(e){let t=document.createElement(`div`);t.append(e.cloneNode(!0));let n=[e,...e.querySelectorAll(`*`)],r=Array.from(t.querySelectorAll(`*`)),i=[];n.forEach((e,t)=>{let n=r[t],a=getComputedStyle(e);if(e.matches(`button, input, textarea, select, script, style, template, [hidden], [aria-hidden=true]`)||a.display===`none`||a.visibility===`hidden`)n.remove();else if(e.matches(`[data-w-component="chart"], [data-d-component="chart"], [data-w-component="pie-chart"], [data-d-component="pie-chart"]`)){let t=e.querySelector(`svg`);if(t!=null){let e=`DIL_CHART_${crypto.randomUUID()}`;i.push({marker:e,html:Hn(t)}),n.replaceChildren(document.createTextNode(e))}}});let a=z(t,{includeImages:!0});return a==null?null:{"text/plain":i.reduce((e,{marker:t})=>e.replaceAll(t,``),a.plainText),"text/html":i.length===0?a.htmlText:Promise.all(i.map(async({marker:e,html:t})=>({marker:e,html:await t}))).then(e=>{let t=e.reduce((e,{marker:t,html:n})=>e.replaceAll(t,()=>n),a.htmlText);return new Blob([t],{type:`text/html`})})}}

export async function copyCurrentNativeNode({ targetId, getRenderedNode, isCurrent, writeClipboard = writeOriginalClipboard }) {
  if (typeof targetId !== "string" || !targetId.trim() || targetId.length > 256 || targetId.includes("\0")) throw Error("复制节点标识无效");
  const node = typeof getRenderedNode === "function" ? getRenderedNode(targetId) : null;
  const current = () => isCurrent?.() === true && getRenderedNode(targetId) === node && node?.isConnected === true;
  if (!node || node.nodeType !== 1 || !current()) throw Error("当前动态节点已变化，内容未复制");
  initializeSvgCopy();
  const copied = Ti(node);
  if (!copied || typeof copied["text/plain"] !== "string") throw Error("这个动态节点没有可复制内容");
  const formats = {};
  for (const type of ["text/plain", "text/html"]) {
    const value = await copied[type];
    const bytes = typeof value === "string" ? encoder.encode(value).byteLength : value instanceof Blob ? value.size : -1;
    if (bytes < 0 || bytes > MAX_COPY_BYTES) throw Error("动态节点复制内容无效或超过大小限制");
    formats[type] = value;
  }
  // SVG serialization may finish asynchronously. Recheck the original host
  // and exact live node before handing both formats to the shipped clipboard.
  if (!current()) throw Error("当前动态节点已变化，内容未复制");
  const result = await writeClipboard(formats);
  if (result !== true) throw Error("复制失败，请重试");
  return true;
}
