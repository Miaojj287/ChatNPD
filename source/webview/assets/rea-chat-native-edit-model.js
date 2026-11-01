/** The UI view is the shipped Cn editor. This non-visual page_dil model adapts
 * its original mount/transaction contract to an explicit local edit draft. */
import { cTt as Schema, kwt as EditorState, MM as originalHistory } from "./app-shared-2cae01273bae.js";
import { BA as initializeTransactions, VA as settleTransactions } from "./app-initial-feb30b196d11.js";
import * as original from "./snapshot-5a776e2a87e6.js";
import { inspectNativeSource, prepareNativeSource } from "./rea-chat-native-edit-core.js";

export function createNativeEditDraftModel({ source, metadata, onChange, isCurrent }) {
  original.n(); original.i(); initializeTransactions();
  const prepared = prepareNativeSource(source, metadata);
  if (!prepared.editable) throw Error("原始动态文档不可编辑");
  const initial = prepared.metadata.model_dil_v2;
  const schema = new Schema({ nodes: { doc: { content: "page_dil" }, text: {}, page_dil: { atom: true,
    // The required parent node must be generatable while the schema is built.
    // Each draft has its own schema, so defaults are its validated baseline.
    attrs: { source: { default: prepared.source }, sourceMarkdown: { default: prepared.source },
      dilMetadata: { default: prepared.metadata } } } } });
  let destroyed = false, editable = true, inner = null;
  let state = EditorState.create({ schema, doc: schema.node("doc", null, [schema.node("page_dil", {
    source: prepared.source, sourceMarkdown: prepared.source, dilMetadata: prepared.metadata })]), plugins: [originalHistory()] });
  const compatible = metadata => ["code", "constants", "sourceFingerprint", "sourceMap", "compiledSource", "compiledReferences"].every(key => JSON.stringify(metadata.model_dil_v2[key]) === JSON.stringify(initial[key]));
  const view = {
    get state() { return state; }, get isDestroyed() { return destroyed; }, get editable() { return editable && !destroyed && isCurrent(); },
    focus() { inner?.focus(); },
    dispatch(transaction) {
      try {
        if (!view.editable) throw Error("编辑上下文已变化");
        const next = state.apply(transaction), node = next.doc.nodeAt(0);
        const checked = inspectNativeSource(node?.attrs.source, node?.attrs.dilMetadata);
        if (!checked.editable || !compatible(checked.metadata)) throw Error("编辑不符合原源映射");
        const changed = next.doc !== state.doc && !next.doc.eq(state.doc);
        state = next; settleTransactions([transaction], { status: "accepted" });
        if (changed) onChange?.({ source: checked.source, metadata: checked.metadata });
      } catch { settleTransactions([transaction], { status: "rejected" }); }
    },
  };
  return {
    get source() { return state.doc.nodeAt(0).attrs.source; }, get metadata() { return state.doc.nodeAt(0).attrs.dilMetadata; },
    setEditable(value) { editable = value === true; },
    createProseView(container, region, onError, register) {
      const child = original.a({ container, region, mount: { view, getPos: () => destroyed ? undefined : 0 }, onError, register });
      if (!child) return undefined;
      inner = child;
      const dispose = child.destroy.bind(child); child.destroy = () => { if (inner === child) inner = null; dispose(); };
      return child;
    },
    documents() { const value = inspectNativeSource(state.doc.nodeAt(0).attrs.source, state.doc.nodeAt(0).attrs.dilMetadata);
      if (!value.editable) throw Error("当前编辑文档无法读取"); return value.regions.map(region => ({ id: region.id, document: region.document })); },
    dispose() { destroyed = true; editable = false; },
  };
}
