"use strict";

const { boundedClone } = require("./rea-chat-dynamic-content.cjs");
const { parseNativeCarrier, updateNativeProgram } = require("./rea-chat-native-carrier.cjs");
const FORMAT = "chatnpd-native";
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_BLOCKS = 64;
const OUTPUT_ERROR = "原生交互内容格式无效或未完整结束，已保留原回复";

const NATIVE_OUTPUT_INSTRUCTIONS = [
  "### Native interactive content in ChatNPD replies",
  "For an interactive explanation, calculator, simulation or visually detailed comparison that benefits the user, prefer the client original native DIL controls. Keep ordinary answers as Markdown when interaction adds no value.",
  "Emit standalone fenced blocks with exactly the language chatnpd-native. Every block must contain one complete JSON document using version:1 or the progressive version:2 operations described below. A short version:1 block has {version:1,model_dil_v2:{code,constants,appData,requiredComponents}}. code is complete DIL JavaScript, not JSX syntax or HTML. constants and appData are plain JSON objects. requiredComponents is an array of genuine original named registry components or [] for the built-in controls below. Prefer version:2 for longer interactive content so each complete small block can update the same control progressively.",
  "When a richer original named component fits the user's task, use native_component_source list to discover its exact name, then inspect that component's actual compiled source and observed props/state before authoring the surrounding DIL. Declare its exact name in requiredComponents and instantiate that registered name with genuine observed data; the original loader owns source assembly, controls and styling. Do not paste a source excerpt as a complete program or invent component names, required fields or defaults. The returned state paths/action names are static observations, not a complete schema or service availability. Source examples are not factual product/news data. Do not expose an operational button for an unconnected account/server action; omit unsupported business interactions while retaining actual sourced content.",
  "When validate_native_content is available, validate each new complete version:1 or version:2 start for a named original component before publishing its exact JSON. All four fields code, constants, appData and requiredComponents must be inside model_dil_v2. Fix a returned field path or syntax error and validate the corrected document; never claim that checking structure proves rendering or data correctness.",
  "Registered original component names are JavaScript identifiers supplied by the original source assembly. Instantiate __dil.jsx(PromptChecklist, props) for a required PromptChecklist, or the corresponding exact unquoted component identifier. A quoted capitalized name is not that registered function. Lowercase native primitives such as 'col', 'text' and 'button' use string names. Do not replace a registered component by a pasted copy of its code.",
  "For one original named widget whose actual state you obtained from user input or tools, prefer the original authored-widget path: a complete chatnpd-native block {version:1,dil:{component:'ExactOriginalName',state:{actualFields},appData?:{actualAdditionalData}}}. Do not include model_dil_v2 or code in this block. The existing original registry and canonical widget converter own its JavaScript wrapper, component binding and styles. Inspect the actual source before supplying state; do not invent account data or use this transport to call an unconnected service. More complex custom compositions can use model_dil_v2. validate_native_content checks this authored-widget structure, but source fields, runtime behavior and service availability remain separate.",
  "Keep end-user prose focused on their requested subject and useful controls. Do not narrate transport versions, validation hashes, component source code or internal field names unless the user asked to debug or inspect implementation; actual tool activity already records those checks.",
  "The original renderer deliberately removes class, className, style, as and dangerouslySetInnerHTML. Never use CSS utility classes or DOM styles in DIL; they have no effect. Use the real component properties below so layout, color, spacing and fonts follow the current desktop theme.",
  "Built-in layout: col and row accept gap, padding, align, justify, width, height, minWidth, maxWidth, wrap, background, border and radius. Numerical gap/padding uses 0.25rem spacing units (3=12px, 4=16px); width/height use pixels or CSS dimension strings. grid accepts columns (number), gap, columnGap, rowGap or minChildWidth. Use grid for equal product cards, not box with a grid class. card accepts padding, gap, radius, background, variant:\"soft\" and children. Theme surfaces include surface, surface-secondary, surface-tertiary and surface-soft. border:true uses the original border. radius:\"xl\" gives original rounded corners.",
  "Built-in typography: text accepts color, size, strong, weight, fontSize, lineHeight, textAlign and tabularNums; title accepts size and color; caption accepts color, size and weight. Use color:\"primary\", \"secondary\" or \"tertiary\" for readable theme text, and weight:\"semibold\" or strong:true for emphasis. Use a title for the meaningful comparison heading and captions for assumptions; avoid promotional slogans or unrelated branding.",
  "Built-in interaction: segmented-control accepts label, options:[{value,label}], value, onChange, size:\"sm\", variant:\"ghost\" and pill:true. Store the selected value with DIL.useState; its onChange receives the selected string. button accepts label or children, onClick, color, variant, size and disabled. Use onClick/onChange callbacks for real state updates. A size/configuration switch must update relevant rows; omit switches that do not change content.",
  "The renderer supplies host-owned appData.nativeComponentNames and appData.opGenui. Read opGenui.supportedClientActions before showing a follow-up or other host-operation control; these fields cannot be set by model output. The original host-modal primitive is available when opGenui.supportsHostModal is true: use {open,title,description,closeLabel,onOpenChange,maxWidth?} and keep open state with DIL.useState. Use it for useful detailed editing or choices with a real result. Voice sessions, account sharing, business/server actions, automation goal cards and flashcard motion are not advertised as connected by this local host. Preserve actual componentResults and other received data; do not invent service results to satisfy a component.",
  "Many original named components use the sourceObservedDataBinding returned by native_component_source. Their actual wrapper accepts __state for supplied local state, or __resolutionId pointing to appData.opGenui.componentResults[id]={status:'resolved',state:actualState}. A registered name alone does not provide data or invoke the original remote resolver. Use the observed binding and actual required state fields from the inspected source; do not emit a permanently pending widget or invent completed account data. The renderer preserves componentResults/componentData while supplying real capability flags.",
  "GenUI.dispatchAction and GenUI.dispatchWidgetAction share the same original client action contracts. Available local actions are copy {value:string|number|boolean}, open_url {url}, issue_new_turn {query,...actualWidgetFields}, open_image_lightbox and open_video_lightbox; log_event remains local without account telemetry. Use a real button callback for a follow-up action; it opens the existing same-chat confirmation before any message is sent. The approved source program, actual saved state and original parsed action payload accompany that follow-up as untrusted source data. Private message metadata, source-message attachment and branch flags do not grant account APIs or create another destination. Unsupported server/business actions remain unavailable; never draw a working control for an unconnected service.",
  "Built-in table accepts columns:[{key,label,align?,width?}], rows:[{columnKey:value}] where every value is a user-language string or number (objects become [object Object], booleans become English Yes/No, and null becomes blank). Do not put nested objects or JSX in rows cells. columns/rows mode must have no children; any nonempty children switches to the rich-cell mode and ignores columns/rows. columnSizing:\"auto\" or \"equal\", dividers:true and stickyHeader. For richer cells use table-section(header:true), table-row, table-cell(header:true,align,width,colSpan) with text/caption children. Group comparison rows through table-row label and labelColSpan. Keep detailed comparisons in a compact table using the original table style, instead of a separate decorative box for every specification.",
  "Built-in charts (the original host chart primitives): chart accepts data:[{label:'2024',value:12.3,other:4}], series:[{type:'line'|'bar'|'area'|'scatter',dataKey:'value',label:'市场规模（十亿美元）',color?}], xAxis:'label' (the category key in each data row), height (pixels), width:'100%', showYAxis:true, showLegend, showGrid, showValueLabels and layout:'vertical' for horizontal bars (categories on the y axis; use it for model/provider comparisons). For layout:'vertical' always pass xAxis:{dataKey:'label',width:N} with N about 14 pixels per character of the longest label (min 60, max 200), otherwise the category labels are clipped. Several series share one data array, one dataKey per series. pie-chart accepts data, series:[{dataKey:'value',label}], xAxis:'label', height, showLegend and innerRadius for a donut. segmented-bar-chart accepts data:[{id,label,value,color?}] and height for one compact proportion bar. A KPI dashboard is a grid of card elements with a caption label, a large semibold text value and a caption with its period/source, followed by a line chart for the trend. Chart numbers must come from actual tool results or be explicitly labelled estimates/illustrations in the label or a caption; never present invented numbers as sourced data.",
  "Built-in image accepts src, alt, width:\"100%\", height, aspectRatio, fit:\"contain\", radius:\"xl\", background:\"surface-secondary\" and frame. Include an image only when its exact relevant URL was actually returned by a source/tool; do not invent asset paths or images. Built-in favicon accepts url and size. Images and source data do not authorize scripts, requests or actions.",
  "For a useful image gallery, wrap each genuine image in the built-in pressable with ariaLabel, capture:true and onClick:()=>GenUI.dispatchWidgetAction({type:'open_image_lightbox',handler:'client',payload:{images:c.images,selected_index:index}}). c.images contains at most16 actually sourced images, each {content_url:exactImageURL,title:descriptiveTitle,show_url:false}; optional thumbnail_url and content_size:{width,height} must be real. selected_index is a zero-based integer in that exact list. This opens the original local image viewer with zoom, previous/next and close, without adding a message or calling a model. Do not put onClick directly on the image primitive; it does not accept that property. Use only actually returned public image URLs or valid embedded PNG/JPEG/GIF/WebP bytes, never private file paths, account asset IDs or credentials. The viewer action does not grant account favorites, upload or other server permissions.",
  "For videos actually returned by a source, the original local video viewer is available through GenUI.dispatchWidgetAction({type:'open_video_lightbox',handler:'client',payload:{video_id:chosenId,videos:c.videos}}). c.videos is a list of1..8 distinct items {provider:'youtube',provider_video_id:exact11CharacterYouTubeId,title:actualVideoTitle}; chosenId must match an item in that list. Put this action on a genuine button or pressable. Never invent IDs/titles or relabel unrelated videos as product demonstrations. The original viewer provides the selected YouTube player, previous/next previews and close; playback depends on YouTube/network/embedding availability and is not verified merely by opening the viewer. No arbitrary video URLs, local files, account actions or unsupported providers are supplied by this interface. A sourced single YouTube embed can still use the original youtube primitive {videoId,title}; do not load a guessed video SDK or add a nonworking play decoration.",
  "read_webpage may return videos observed in literal page links or iframe sources. Use only its exact provider_video_id and declared title, retaining sourceUrl and observation context in the surrounding source note. The presence of an iframe or link does not prove that the video is available, playable, current or relevant to every claim; playbackVerified:false must not be called successful playback. Missing titles remain unnamed rather than being invented from a nearby product heading. This metadata does not authorize arbitrary video pages or external server actions.",
  "For a visually detailed product comparison, use two product image cards when the tools actually returned relevant image URLs for each product. When verified tool data supports meaningful computed differences, place a compact 2-by-2 key-change summary before the detailed table using grid(columns:2), card and larger semibold text, with theme-aware positive emphasis for genuine improvements. Select the most useful changes rather than decorating every row. Omit missing images or unsupported metrics; do not fabricate images, calculations, performance gains, weights, prices or publication claims to fill the layout. A regenerated layout remains based on the observed data and the model output.",
  "For longer interactive replies, prefer the progressive version:2 transport. Every standalone chatnpd-native block must be a COMPLETE JSON document. First emit {version:2,id:\"stable-id\",operation:\"start\",model_dil_v2:{code,requiredComponents,constants,appData}}: send the complete valid layout code once, the full requiredComponents array, both data objects, and only already received data. Use an initially empty rows array and the original loading or loading-block component when actual rows are still arriving; code must handle missing values and empty arrays. Later complete {version:2,id:\"stable-id\",operation:\"update\",constants:{...},appData:{...}} blocks shallowly replace the supplied complete data values. Complete operation:\"append\" blocks with constants/appData objects append their complete arrays only to already existing array fields. Do not send code or requiredComponents again, change id, concatenate source fragments, emit JSON patches, or fabricate filler rows. Close each small block immediately so actual content can display while the rest is generated. Send {version:2,id:\"stable-id\",operation:\"finish\"} for that control; finish makes this reference ready without waiting for remaining prose. The client reserves appData.__nativeSequenceStatus as actual lifecycle state: in_progress while this sequence is open, finished_successfully on finish, stopped/error on interruption, or incomplete if the response ends without finish. Read it using the original DIL.useAppData hook to stop loading accurately; never provide or overwrite this reserved key in start/update/append data. A short complete version:1 block is still accepted. Both transports keep full original received source and use the original renderer.",
  "Use DIL.useState inside a component function, DIL.useConstants for complete received data, DIL.useAppData for actual local sequence status and __dil.jsx(type,props,...children); finish the complete layout code with DIL.render(__dil.jsx(Component,{})). For a detailed comparison, emit a small v2 start first with the actual verified title and available image cards, then an update with verified summary metrics, then append small batches of complete table rows. The following is a syntax example with placeholder labels, not product facts. Replace these with the user task and verified source values; omit missing images rather than inventing URLs:\n```chatnpd-native\n{\"version\":2,\"id\":\"comparison\",\"operation\":\"start\",\"model_dil_v2\":{\"code\":\"function Compare(){const c=DIL.useConstants();const status=DIL.useAppData().__nativeSequenceStatus;const rows=c.rows??[];return __dil.jsx('col',{gap:4},__dil.jsx('title',{size:'lg'},c.title),__dil.jsx('grid',{columns:2,gap:3},...(c.products??[]).map(p=>__dil.jsx('card',{padding:3,radius:'xl',background:'surface-secondary'},__dil.jsx('title',{size:'md'},p.name),p.image?__dil.jsx('image',{src:p.image,alt:p.name,fit:'contain',aspectRatio:'4 / 3'}):null))),c.summary?__dil.jsx('text',{color:'secondary'},c.summary):null,rows.length?__dil.jsx('table',{columns:c.columns??[],rows,dividers:true}):status==='in_progress'?__dil.jsx('loading',{label:'正在生成比较项目…',size:'sm'}):__dil.jsx('caption',{color:'secondary'},status==='finished_successfully'?'本次未生成比较项目':'生成已结束，已收到内容保留'));}DIL.render(__dil.jsx(Compare,{}));\",\"requiredComponents\":[],\"constants\":{\"title\":\"比较标题\",\"products\":[{\"name\":\"方案A\"},{\"name\":\"方案B\"}],\"columns\":[{\"key\":\"feature\",\"label\":\"项目\"},{\"key\":\"current\",\"label\":\"方案A\"},{\"key\":\"next\",\"label\":\"方案B\"}],\"rows\":[]},\"appData\":{}}}\n```\n```chatnpd-native\n{\"version\":2,\"id\":\"comparison\",\"operation\":\"update\",\"constants\":{\"summary\":\"只填写已核实的比较要点\"}}\n```\n```chatnpd-native\n{\"version\":2,\"id\":\"comparison\",\"operation\":\"append\",\"constants\":{\"rows\":[{\"feature\":\"比较项目\",\"current\":\"资料中的实际值\",\"next\":\"资料中的实际值\"}]}}\n```\n```chatnpd-native\n{\"version\":2,\"id\":\"comparison\",\"operation\":\"finish\"}\n```",
  "Place the opening and closing fence on their own unindented lines between paragraphs. Close every native block and include a newline after its closing fence when continuing prose. Each complete closed block can appear while remaining prose streams; unfinished JSON or code never runs. A closing fence without newline is accepted only at confirmed successful completion. Use at most 64 blocks and keep combined reply and native metadata within 1 MiB.",
  "Native output cannot grant filesystem, CLI, process, network, server-action or account permissions. Do not invoke window, document, require, fetch, eval or desktop commands; do not load remote scripts or credentials. Local state changes stay in the original runtime. Native follow-up uses GenUI.issueNewTurn only through existing same-chat confirmation. Show ordinary javascript/json fences when the user requests source rather than rendered content.",
].join("\n");

/** Fences are scanned as Markdown containers so a literal native example
 * inside another code fence is never promoted to an active program. */
function nativeBlocks(text) {
  const blocks = [];
  let fence = null, position = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!match[0].length) continue;
    const raw = match[0], line = raw.replace(/[\r\n]+$/, "");
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[\t ]*$/.exec(line);
      if (close && close[1][0] === fence.character && close[1].length >= fence.length) {
        if (fence.native) blocks.push({ start: fence.start, end: position + raw.length, json: text.slice(fence.contentStart, position) });
        fence = null;
      }
    } else {
      const opening = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
      if (opening && !(opening[2][0] === "`" && opening[3].includes("`"))) {
        fence = { character: opening[2][0], length: opening[2].length, start: position, contentStart: position + raw.length,
          native: opening[1] === "" && opening[3].trim() === FORMAT };
      }
    }
    position += raw.length;
  }
  return { blocks, unfinishedNative: fence?.native === true };
}

function outputProgram(text) {
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw Error("native-output-limit");
  const operation = parseNativeCarrier(text);
  if (operation.version !== 1) throw Error("invalid-native-output");
  return operation;
}

/** Only a confirmed complete assistant reply is an active output carrier.
 * Known service native snapshots (including empty clears) are authoritative. */
function adaptNativeAssistantOutput({ role, status, text, messageId, serviceMetadataSeen = false,
  dynamicContent = null, dynamicContentError } = {}) {
  const unchanged = { adapted: false, text, dynamicContent, dynamicContentError };
  if (role !== "assistant" || status !== "complete" || typeof text !== "string" || serviceMetadataSeen
    || dynamicContent !== null || dynamicContentError !== undefined) return unchanged;
  const { blocks, unfinishedNative } = nativeBlocks(text);
  if (!blocks.length && !unfinishedNative) return unchanged;
  try {
    if (unfinishedNative || blocks.length > MAX_BLOCKS || Buffer.byteLength(text) > MAX_TEXT_BYTES
      || typeof messageId !== "string" || !messageId || messageId.length > 512 || messageId.includes("\0")) throw Error("native-output-limit");
    if (blocks.some(block => JSON.parse(block.json)?.version === 2)) {
      const stream = createNativeAssistantOutputStream({ messageId });
      stream.push(text);
      const result = stream.finish({ status: "complete" });
      if (result.nativeOutputError) throw Error("invalid-native-output");
      return { adapted: true, text: result.text, dynamicContent: result.dynamicContent, dynamicContentError: undefined };
    }
    const programs = blocks.map(block => outputProgram(block.json));
    const references = [];
    let output = "", cursor = 0;
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      output += text.slice(cursor, block.start) + "\n\n";
      // Exact fixed-snapshot afr/sun directive spelling and source identity.
      const marker = `::chatgpt-content-reference{index="${index}" source_message_id=${JSON.stringify(messageId)}}`;
      const start = Array.from(output).length;
      output += marker + "\n\n";
      references.push({ type: "dil", start_idx: start, end_idx: start + Array.from(marker).length, matched_text: marker,
        source_message_id: messageId, source_message_status: "finished_successfully",
        ...(programs[index].prebuilt ? { dil: programs[index].prebuilt } : { model_dil_v2: programs[index].program }) });
      cursor = block.end;
    }
    output += text.slice(cursor);
    const metadata = boundedClone({ version: 1, contentReferences: references,
      nativeOutputSource: { version: 1, format: FORMAT, text } });
    return { adapted: true, text: output, dynamicContent: metadata, dynamicContentError: undefined };
  } catch { return { ...unchanged, dynamicContentError: OUTPUT_ERROR }; }
}

/** Incremental carrier parsing adds complete native programs at closed block
 * boundaries. Ordinary text deltas keep the exact native snapshot identity. */
function createNativeAssistantOutputStream({ messageId, narrationOnly = false } = {}) {
  if (typeof messageId !== "string" || !messageId || messageId.length > 512 || messageId.includes("\0")) throw Error("invalid-native-output-message");
  let rawText = "", visibleText = "", metadata = null, outputError;
  let lineStart = 0, searchedTo = 0, fence = null, closedBlocks = 0, ended = false;
  let serviceSeen = false, serviceMetadata = null, serviceError, contextMetadata = null;
  const accepted = [], suppressed = [], carrierBlocks = [], completedCarriers = [], sequences = new Map();
  let completedCarrierCount = 0;

  function pendingNativeStart() {
    if (fence?.native) return fence.start;
    if (fence) return null;
    const currentLine = rawText.slice(lineStart);
    const opening = /^( {0,3})(`{1,}|~{1,})([^\r\n]*)$/.exec(currentLine);
    if (!opening) return null;
    const info = opening[3].trim();
    return opening[2].length < 3 || FORMAT.startsWith(info) ? lineStart : null;
  }

  function presentation(records = accepted, status = "streaming", hidden = suppressed) {
    let text = "", cursor = 0;
    const references = [], sources = [];
    const sourceStatus = status === "complete" ? "finished_successfully" : status === "streaming" ? "in_progress" : "finished_partial_completion";
    const blocks = [...records, ...hidden].sort((a, b) => a.start - b.start);
    for (const block of blocks) {
      const index = references.length;
      text += rawText.slice(cursor, block.start) + "\n\n";
      if (!block.program && !block.prebuilt) { cursor = block.end; continue; }
      const marker = `::chatgpt-content-reference{index="${index}" source_message_id=${JSON.stringify(messageId)}}`;
      const start = Array.from(text).length;
      text += marker + "\n\n";
      references.push({ type: "dil", start_idx: start, end_idx: start + Array.from(marker).length, matched_text: marker,
        source_message_id: messageId, source_message_status: block.nativeId
          ? block.finished ? "finished_successfully" : status === "streaming" ? "in_progress" : "finished_partial_completion"
          : sourceStatus, ...(block.prebuilt ? { dil: block.prebuilt } : { model_dil_v2: block.program }) });
      sources.push({ startUTF16: block.start, endUTF16: block.end, text: rawText.slice(block.start, block.end) });
      cursor = block.end;
    }
    const pending = pendingNativeStart(), end = pending == null ? rawText.length : pending;
    text += rawText.slice(cursor, Math.max(cursor, end));
    return { text, references, sources };
  }

  function sourceMetadata(projected, status = "streaming", includeFullSource = false, sourceBlocks = carrierBlocks) {
    const source = includeFullSource ? { text: rawText, blocks: sourceBlocks.map(({ text, ...block }) => block), sourceTextComplete: true }
      : { blocks: sourceBlocks, sourceTextComplete: false };
    return boundedClone({ version: 1, contentReferences: projected.references,
      nativeOutputSource: { version: 1, format: FORMAT, replyStatus: status, ...source } });
  }

  function closeNativeBlock(start, end, contentStart, contentEnd) {
    if (++closedBlocks > MAX_BLOCKS) { suppressed.push({ start, end }); outputError = OUTPUT_ERROR; return; }
    const rawBlock = rawText.slice(start, end);
    // Delivery of public commentary may carry a native start before a later
    // answer carries its updates. Forward only exact, closed source blocks;
    // the owning full carrier still validates programs and sequence links.
    if (/[\r\n]$/.test(rawBlock) && Buffer.byteLength(rawBlock) <= MAX_TEXT_BYTES) {
      completedCarriers.push({ text: rawBlock, startUTF16: start, endUTF16: end });
      completedCarrierCount++;
    }
    if (narrationOnly) { suppressed.push({ start, end }); return; }
    try {
      if (Buffer.byteLength(rawText) > MAX_TEXT_BYTES) throw Error("native-output-limit");
      const operation = parseNativeCarrier(rawText.slice(contentStart, contentEnd));
      let block, index = accepted.length, revision = 0;
      if (operation.operation === "start") {
        if (operation.version === 2 && sequences.has(operation.id)) throw Error("duplicate-native-start");
        block = { start, end, program: operation.version === 2 ? { ...operation.program,
          appData: { ...operation.program.appData, __nativeSequenceStatus: "in_progress" }, appDirectiveSequenceActive: true } : operation.program,
          ...(operation.prebuilt ? { prebuilt: operation.prebuilt } : {}),
          ...(operation.version === 2 ? { nativeId: operation.id, revision: 0, finished: false } : {}) };
      } else {
        index = sequences.get(operation.id);
        const previous = index == null ? null : accepted[index];
        if (!previous || previous.finished) throw Error("unknown-native-update");
        revision = previous.revision + 1;
        block = { ...previous, program: updateNativeProgram(previous.program, operation), revision, finished: operation.operation === "finish" };
      }
      const records = operation.operation === "start" ? [...accepted, block] : accepted.map((value, position) => position === index ? block : value);
      const hidden = operation.operation === "start" ? suppressed : [...suppressed, { start, end }];
      const sourceBlock = { startUTF16: start, endUTF16: end, text: rawText.slice(start, end), referenceIndex: index,
        ...(operation.version === 2 ? { nativeId: operation.id, operation: operation.operation, revision } : {}) };
      const projected = presentation(records, "streaming", hidden);
      const nextMetadata = sourceMetadata(projected, "streaming", false, [...carrierBlocks, sourceBlock]);
      if (operation.operation === "start") { accepted.push(block); if (operation.version === 2) sequences.set(operation.id, index); }
      else { accepted[index] = block; suppressed.push({ start, end }); }
      carrierBlocks.push(sourceBlock); metadata = nextMetadata; visibleText = projected.text;
    } catch { suppressed.push({ start, end }); outputError = OUTPUT_ERROR; }
  }

  function line(start, end, contents) {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[\t ]*$/.exec(contents);
      if (closing && closing[1][0] === fence.character && closing[1].length >= fence.length) {
        if (fence.native) closeNativeBlock(fence.start, end, fence.contentStart, start);
        fence = null;
      }
    } else {
      const opening = /^( {0,3})(`{3,}|~{3,})([^\r\n]*)$/.exec(contents);
      if (opening && !(opening[2][0] === "`" && opening[3].includes("`"))) fence = {
        character: opening[2][0], length: opening[2].length, start, contentStart: end,
        native: opening[3].trim() === FORMAT,
      };
    }
  }

  function consumeLines(successfulFinal = false) {
    while (searchedTo < rawText.length) {
      const lf = rawText.indexOf("\n", searchedTo), cr = rawText.indexOf("\r", searchedTo);
      const next = lf < 0 ? cr : cr < 0 ? lf : Math.min(lf, cr);
      if (next < 0) { searchedTo = rawText.length; break; }
      if (rawText[next] === "\r" && next + 1 === rawText.length && !successfulFinal) { searchedTo = next; break; }
      const end = next + (rawText[next] === "\r" && rawText[next + 1] === "\n" ? 2 : 1);
      line(lineStart, end, rawText.slice(lineStart, next));
      lineStart = end; searchedTo = end;
    }
    if (successfulFinal && lineStart < rawText.length) {
      line(lineStart, rawText.length, rawText.slice(lineStart)); lineStart = rawText.length; searchedTo = rawText.length;
    }
  }

  const contextFields = ["conversation_context_citation_metadata", "conversation_context_citation_metadata_status", "pca_source_filter_mask",
    "skill_name", "skill_id", "skill_plugin_id", "skill_plugin_name"];
  const contextReference = ref => ref?.type === "conversation_context_citation" || ref?.category?.toLowerCase?.() === "memory"
    || ref?.attribution?.toLowerCase?.() === "past chat" || ref?.retrieval_origin === "pca" && ref?.source_type?.toLowerCase?.() === "memory";
  function withContext(visual) {
    if (!contextMetadata) return visual;
    return { ...(visual ?? { version: 1 }), ...contextMetadata,
      contentReferences: [...(visual?.contentReferences ?? []), ...(contextMetadata.contentReferences ?? [])] };
  }
  const snapshot = () => ({ text: visibleText, dynamicContent: withContext(serviceSeen ? serviceMetadata : metadata),
    nativeSequenceActive: !ended && !serviceSeen && accepted.some(block => block.nativeId && !block.finished),
    generatingNative: !ended && !serviceSeen && (pendingNativeStart() != null || accepted.some(block => block.nativeId && !block.finished)), closedNativeBlocks: closedBlocks,
    hasNativeProtocol: closedBlocks > 0 || fence?.native === true,
    dynamicContentError: serviceSeen ? serviceError : undefined, nativeOutputError: serviceSeen ? undefined : outputError });
  return {
    recoverySeed() { return { rawText, serviceSeen, serviceMetadata, serviceError, contextMetadata }; },
    checkpoint() {
      // A confirmed model-message boundary may end without a final newline.
      // Consume that actual last line without ending its open native sequence.
      if (!ended && !serviceSeen) {
        consumeLines(true);
        visibleText = presentation().text;
      }
      return { ...snapshot(), activeNativeIds: accepted.filter(block => block.nativeId && !block.finished).map(block => block.nativeId) };
    },
    drainCompletedCarriers() { return completedCarriers.splice(0); },
    get completedCarrierCount() { return completedCarrierCount; },
    push(delta) {
      if (ended || typeof delta !== "string") throw Error("invalid-native-output-delta");
      rawText += delta;
      if (serviceSeen) { visibleText = rawText; return snapshot(); }
      consumeLines();
      visibleText = presentation().text;
      return snapshot();
    },
    service(value) {
      if (ended) return snapshot();
      const incoming = value?.dynamicContent;
      // Skill/memory fields describe provenance and cannot replace a local
      // native layout. Retain their snapshot independently from render data.
      if (incoming && !value.dynamicContentError && !["model_dil_v2", "model_dil", "dil", "prebuiltWidget"].some(key => incoming[key] != null)
        && (contextFields.some(key => Object.hasOwn(incoming, key)) || incoming.contentReferences?.some(contextReference))
        && (incoming.contentReferences ?? []).every(contextReference)) {
        const next = { contentReferences: incoming.contentReferences ?? [] };
        for (const key of contextFields) if (Object.hasOwn(incoming, key)) next[key] = incoming[key];
        contextMetadata = boundedClone(next);
        return snapshot();
      }
      serviceSeen = true; serviceMetadata = value?.dynamicContent ?? null; serviceError = value?.dynamicContentError;
      contextMetadata = null;
      // Original service offsets address its raw assistant text. Restore that
      // text in the same update that removes any compatibility references.
      visibleText = rawText;
      return snapshot();
    },
    finish({ status } = {}) {
      if (!["complete", "stopped", "error"].includes(status)) throw Error("invalid-native-output-status");
      if (!serviceSeen) {
        if (!ended && status === "complete") consumeLines(true);
        if (fence?.native) outputError = OUTPUT_ERROR;
        for (const [index, block] of accepted.entries()) if (block.nativeId && !block.finished) {
          outputError = OUTPUT_ERROR;
          accepted[index] = { ...block, program: { ...block.program, appDirectiveSequenceActive: false,
            appData: { ...block.program.appData, __nativeSequenceStatus: status === "complete" ? "incomplete" : status } } };
        }
        if (!narrationOnly && (accepted.length || suppressed.length || fence?.native)) {
          const projected = presentation(accepted, status); visibleText = projected.text;
          try { metadata = sourceMetadata(projected, status, true); }
          catch { metadata = sourceMetadata(projected, status); }
        }
      }
      if (!serviceSeen) visibleText = presentation(accepted, status).text;
      ended = true;
      return snapshot();
    },
  };
}

module.exports = { adaptNativeAssistantOutput, createNativeAssistantOutputStream, NATIVE_OUTPUT_INSTRUCTIONS, OUTPUT_ERROR, FORMAT };
