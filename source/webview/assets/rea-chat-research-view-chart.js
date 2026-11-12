import { createOriginalLegacyContent } from "./rea-chat-legacy-content.js";
import { createNativeActionHandlers } from "./rea-chat-native-actions.js";

/** The original modern primitive map has no chart. The original raw chart
 * renderer owns its WidgetContext, parser, ShadowRoot CSS and plot controls. */
export function originalResearchChartComponents({ React, theme, referenceId, referenceRevision, messageId, persistState, isCurrent, onError, onRuntimeEvent }) {
  const h = React.createElement, LegacyContent = createOriginalLegacyContent({ React, createActionHandlers: createNativeActionHandlers });
  function OriginalResearchChart(props) {
    const plotId = React.useId();
    const statePrefix = `report-plot:${plotId}:`;
    const plotState = React.useMemo(() => persistState ? {
      getItem: key => persistState.getItem(statePrefix + key),
      setItem: (key, value) => persistState.setItem(statePrefix + key, value),
    } : undefined, [persistState, statePrefix]);
    // Fixed host composition passes literal data only. DIL callback objects,
    // expression props and arbitrary authored widget trees cannot enter here.
    const data = Array.isArray(props.data) ? props.data : [], series = Array.isArray(props.series) ? props.series : [];
    const legacy = { type: "Chart", props: { data, series, xAxis: props.xAxis, height: props.height,
      width: props.width, showLegend: props.showLegend, showYAxis: props.showYAxis } };
    const reference = { id: `${referenceId}:plot:${plotId}`, index: -1, kind: "legacy_dil", legacy, initialState: {},
      sourceMessageId: messageId, revision: referenceRevision, availability: "ready", safeUrls: [] };
    return h(LegacyContent, { reference, theme, streaming: false, persistState: plotState, isCurrent,
      canOpenUrl: () => false, disableExternalMedia: true, onError, onRuntimeEvent,
      onAction: () => Promise.reject(Error("此来源图表没有外部操作")) });
  }
  return Object.freeze({ chart: OriginalResearchChart });
}
