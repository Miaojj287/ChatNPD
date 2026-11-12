"use strict";

// A narrowly scoped partial-result path for a user-requested *hypothetical*
// investment calculator. It never publishes the model's JavaScript or any
// asserted current fact. Only options from an exactly validated native carrier
// are reused; computation and display are a fixed local implementation.
const { createHash } = require("node:crypto");
const { validateNativeContent } = require("./rea-chat-native-validation.cjs");
const digest = value => createHash("sha256").update(value).digest("hex");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const keysExactly = (value, keys) => record(value) && Object.keys(value).every(key => keys.includes(key));
const INVESTMENT_REQUEST = /(?:投资|复利).{0,12}(?:模拟器|模拟|计算器)|(?:investment|compound).{0,20}(?:simulator|calculator)/i;
const DEMO_PERMISSION = /(?:示例|模拟|假设|演示)(?:数据|计算|用|模型|器|[，。；、\s]|$)|(?:example|simulat(?:ion|ed)|hypothetical|assumption)/i;
const REJECT_DEMO = /(?:不要|不必|无需|禁止|别|不需要|不做|不生成)[^，。；;!?\n]{0,15}(?:示例|模拟|假设)|\b(?:do not|don't|never) (?:use |show |produce )?(?:simulated|hypothetical|examples?|simulations?)\b/i;
const CONTINUATION = /^\s*(?:请\s*)?继续(?:完成)?(?:上一条|上一个|上次|之前的)(?:要求|请求|任务|回复|回答)/;

function requestedSimulation(messages) {
  if (!Array.isArray(messages)) return false;
  const users = messages.filter(value => value?.role === "user" && typeof value.text === "string");
  if (!users.length) return false;
  const current = users.at(-1).text;
  // A later explicit prohibition overrides an earlier example permission.
  if (REJECT_DEMO.test(current)) return false;
  const instruction = INVESTMENT_REQUEST.test(current) ? current : CONTINUATION.test(current) && users.length > 1 ? users.at(-2).text : "";
  return !REJECT_DEMO.test(instruction) && INVESTMENT_REQUEST.test(instruction) && DEMO_PERMISSION.test(instruction);
}

// Markdown fence scanner follows the existing native parser's rule: nested
// examples inside a larger fence are not independent published carriers.
function nativeCarriers(text) {
  if (typeof text !== "string" || Buffer.byteLength(text) > 8 * 1024 * 1024) return [];
  const found = []; let fence = null, offset = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!match[0]) continue;
    const line = match[0].replace(/[\r\n]+$/, "");
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.character && close[1].length >= fence.length) {
        if (fence.native) {
          const raw = text.slice(fence.contentStart, offset).trim();
          if (raw && Buffer.byteLength(raw) <= 1024 * 1024) try { const value = JSON.parse(raw); if (record(value)) found.push({ raw, value }); } catch { /* invalid carrier is not usable */ }
        }
        fence = null;
      }
    } else {
      const open = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (open && !(open[2][0] === "`" && open[3].includes("`"))) fence = { character: open[2][0], length: open[2].length,
        contentStart: offset + match[0].length, native: open[1] === "" && open[3].trim() === "chatnpd-native" };
    }
    offset += match[0].length;
    if (found.length > 64) return [];
  }
  return found;
}

function readOptions(rows, kind) {
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 12) return null;
  const result = [];
  for (const row of rows) {
    if (!keysExactly(row, ["value", "label"]) || typeof row.value !== "string" || typeof row.label !== "string"
      || row.value.length > 24 || row.label.length > 24 || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.value)) return null;
    const value = Number(row.value); if (!Number.isFinite(value)) return null;
    let label;
    if (kind === "amount") {
      const match = /^\$(\d+(?:\.\d+)?)(万|亿)?$/.exec(row.label);
      const displayed = match ? Number(match[1]) * (match[2] === "万" ? 10000 : match[2] === "亿" ? 100000000 : 1) : NaN;
      if (!Number.isSafeInteger(value) || value < 100 || value > 1000000000 || displayed !== value) return null;
      label = `$${value.toLocaleString("en-US")}`;
    } else if (kind === "rate") {
      const match = /^(\d+(?:\.\d+)?)%$/.exec(row.label);
      if (!match || value < 0 || value > 1 || Math.abs(Number(match[1]) / 100 - value) > 1e-10) return null;
      label = `${Number(match[1])}%`;
    } else {
      if (!Number.isInteger(value) || value < 1 || value > 50 || row.label !== `${value}年`) return null;
      label = `${value}年`;
    }
    if (result.some(item => item.value === row.value)) return null;
    result.push({ value: row.value, label });
  }
  return result;
}

// The structure, numeric ranges, labels and exact source hash are checked.
// Model-supplied code, text, labels, metadata and URLs are not executed/copied.
function candidateOptions(value) {
  if (value?.version !== 1 || !keysExactly(value, ["version", "model_dil_v2"])) return null;
  const program = value.model_dil_v2, c = program?.constants;
  if (!keysExactly(program, ["code", "constants", "appData", "requiredComponents"]) || !record(c)
    || !keysExactly(c, ["title", "subtitle", "note", "amounts", "rates", "yearOpts", "cols"])
    || typeof c.title !== "string" || !INVESTMENT_REQUEST.test(c.title)
    || typeof c.subtitle !== "string" || typeof c.note !== "string" || !DEMO_PERMISSION.test(c.subtitle) || !DEMO_PERMISSION.test(c.note)
    || !record(program.appData) || Object.keys(program.appData).length || !Array.isArray(program.requiredComponents) || program.requiredComponents.length) return null;
  const amounts = readOptions(c.amounts, "amount"), rates = readOptions(c.rates, "rate"), yearOpts = readOptions(c.yearOpts, "years");
  if (!amounts || !rates || !yearOpts) return null;
  const largest = Math.max(...amounts.map(row => Number(row.value)))
    * Math.pow(1 + Math.max(...rates.map(row => Number(row.value))), Math.max(...yearOpts.map(row => Number(row.value))));
  if (!Number.isFinite(largest) || largest > Number.MAX_SAFE_INTEGER / 100) return null;
  return { amounts, rates, yearOpts };
}

const CALCULATOR_CODE = `function HypotheticalInvestment(){
  const c=DIL.useConstants();
  const [amount,setAmount]=DIL.useState(c.amounts[0].value);
  const [rate,setRate]=DIL.useState(c.rates[0].value);
  const [years,setYears]=DIL.useState(c.yearOpts[0].value);
  const principal=Number(amount), annual=Number(rate), duration=Number(years);
  const data=Array.from({length:duration+1},(_,i)=>({label:String(i),value:Math.round(principal*Math.pow(1+annual,i)*100)/100}));
  const finalValue=data[data.length-1].value;
  return __dil.jsx('col',{gap:4},
    __dil.jsx('title',{size:'lg'},'交互式投资模拟器'),
    __dil.jsx('caption',{color:'secondary'},'以下数值仅为示例假设，并非已核实的市场数据或投资建议。'),
    __dil.jsx('segmented-control',{label:'初始金额（美元）',options:c.amounts,value:amount,onChange:setAmount}),
    __dil.jsx('segmented-control',{label:'假设年增长率',options:c.rates,value:rate,onChange:setRate}),
    __dil.jsx('segmented-control',{label:'投资年限',options:c.yearOpts,value:years,onChange:setYears}),
    __dil.jsx('text',{strong:true},'模拟期末价值（约）：$'+finalValue.toLocaleString('en-US')),
    __dil.jsx('chart',{data,series:[{type:'line',dataKey:'value',label:'模拟资产价值'}],xAxis:'label',height:220,width:'100%',showYAxis:true,showLegend:false}),
    __dil.jsx('caption',{color:'tertiary'},'按恒定年增长率复利计算；未计税费、通胀或波动。'));
}DIL.render(__dil.jsx(HypotheticalInvestment,{}));`;

function recoverRequestedSimulation({ messages, finalText, observations }) {
  if (!requestedSimulation(messages) || !Array.isArray(observations)) return null;
  const validated = new Set(observations.filter(row => row?.tool === "validate_native_content" && !row.isError
    && typeof row.toolCallId === "string" && row.toolCallId.length > 0
    && row.result?.status === "complete" && row.result.valid === true && row.result.executed === false
    && /^[a-f0-9]{64}$/.test(row.result.contentSha256 ?? "")).map(row => row.result.contentSha256));
  const candidates = nativeCarriers(finalText).filter(row => validated.has(digest(row.raw))).map(row => ({ hash: digest(row.raw), options: candidateOptions(row.value) })).filter(row => row.options);
  if (candidates.length !== 1) return null;
  const source = candidates[0], document = { version: 1, model_dil_v2: { code: CALCULATOR_CODE, constants: source.options, appData: {}, requiredComponents: [] } };
  const json = JSON.stringify(document), verification = validateNativeContent(json);
  if (!verification.valid) return null;
  return { text: `\n\n以下是仅使用示例假设的投资模拟器；其他需要真实来源的内容仍未核实。\n\n\`\`\`chatnpd-native\n${json}\n\`\`\`\n`,
    sourceContentSha256: source.hash, outputContentSha256: verification.contentSha256, kind: "hypothetical-investment", factualClaimsPublished: false };
}
module.exports = { recoverRequestedSimulation, requestedSimulation, nativeCarriers };
