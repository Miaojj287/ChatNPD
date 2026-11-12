/** Host-owned capability fields match the original Ue renderer contract.
 * Authored data cannot advertise an unconnected account or service action. */
import { nativeClientActionNames } from "./rea-chat-native-actions.js";

const visibleActions = nativeClientActionNames.filter(name => name !== "log_event" && name !== "open_image_generation_composer");

export function nativeHostAppData(appData, { components, canFollowUp = false } = {}) {
  const names = Object.keys(components ?? {});
  return {
    ...appData,
    nativeComponentNames: names,
    opGenui: {
      ...(appData?.opGenui?.componentResults !== undefined ? { componentResults: appData.opGenui.componentResults } : {}),
      ...(appData?.opGenui?.componentData !== undefined ? { componentData: appData.opGenui.componentData } : {}),
      supportsHostModal: typeof components?.["host-modal"] === "function",
      supportsAutomationGoalCard: false,
      supportedClientActions: visibleActions.filter(name => name !== "issue_new_turn" || canFollowUp),
      supportsWidgetVoiceSessions: false,
      supportsFlashcardMotion: false,
    },
  };
}
