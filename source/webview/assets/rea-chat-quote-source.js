import { reaOriginalSourcePhraseHighlight as highlightSource, reaOriginalSourcePhraseRanges as sourceRanges,
  reaOriginalSourcePhraseInit as initializeSource } from "./chatgpt-conversation-page-60cdba72de29.js";

export function useQuoteSourceHighlight(React, { containerRef, quote, messages, enabled, onError }) {
  React.useEffect(() => {
    if (!quote || !enabled || !messages.some(message => message.id === quote.sourceMessageId)) return;
    initializeSource();
    let disposed = false, cleanup = null, frame = null;
    const body = () => containerRef.current?.querySelector(`article[data-message-id="${quote.sourceMessageId}"] [data-chatnpd-answer]`);
    const start = performance.now();
    const apply = () => {
      if (disposed) return;
      const element = body();
      if (!element || !element.isConnected) {
        if (performance.now() - start < 1500) { frame = requestAnimationFrame(apply); return; }
        onError?.("来源回答暂时未显示，请重新打开对应版本"); return;
      }
      element.scrollIntoView({ block: "center", behavior: "auto" });
      // The shipped phrase scanner excludes hidden/input/action content and
      // maps repeated text across formatting nodes to its original Range.
      frame = requestAnimationFrame(() => {
        if (disposed) return;
        const ranges = [...sourceRanges(element, quote.text.trim())];
        if (!ranges[quote.sourceOccurrence]) { onError?.("已定位来源回答，但这段原句当前无法高亮"); return; }
        cleanup = highlightSource(element, quote.text, range => {
          if (disposed) return;
          const target = range instanceof Range ? range.startContainer.parentElement : range;
          target?.scrollIntoView?.({ block: "center", behavior: "auto" });
        }, "phrase", quote.sourceOccurrence);
      });
    };
    frame = requestAnimationFrame(apply);
    return () => { disposed = true; cancelAnimationFrame(frame); cleanup?.(); };
  }, [containerRef, quote, enabled, messages]);
}
