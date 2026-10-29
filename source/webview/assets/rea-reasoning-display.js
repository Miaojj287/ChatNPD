// For zero selectable choices, only pass a verified locked effort as this argument.
// The original picker modelSettings effort may be a display-only global preference.
// Display catalog uncertainty without inventing an effective request setting.
export function reasoningDisplay(model, requestedEffort, locale, effortLabels) {
  if (!model) return null;
  const declaredEfforts = Object.hasOwn(model, "reaDeclaredReasoningEfforts")
    ? model.reaDeclaredReasoningEfforts : model.supportedReasoningEfforts;
  const declaredDefault = Object.hasOwn(model, "reaDeclaredDefaultReasoningEffort")
    ? model.reaDeclaredDefaultReasoningEffort : model.defaultReasoningEffort;
  if (!Array.isArray(declaredEfforts) || declaredEfforts.length !== 0) return null;

  if (requestedEffort != null) {
    const descriptor = Object.hasOwn(effortLabels, requestedEffort) ? effortLabels[requestedEffort] : null;
    return descriptor == null ? null : { kind: "explicit", descriptor,
      cacheKey: `explicit:${requestedEffort}:${locale ?? ""}` };
  }

  if (declaredDefault != null) {
    const descriptor = Object.hasOwn(effortLabels, declaredDefault) ? effortLabels[declaredDefault] : null;
    return descriptor == null ? null : { kind: "model-default", descriptor,
      cacheKey: `model-default:${declaredDefault}:${locale ?? ""}` };
  }

  return { kind: "provider-default", cacheKey: `provider-default:${locale ?? ""}`,
    descriptor: { id: "chatnpd.reasoning.providerDefault",
      defaultMessage: String(locale ?? "").toLowerCase().startsWith("zh") ? "供应商默认" : "Provider default",
      description: "No selectable or default reasoning effort is declared by this model catalog; the provider chooses its request default." } };
}

export function withReasoningDisplayLabel(selection, label) {
  if (selection == null || label == null) return selection;
  return { ...selection, labels: { ...selection.labels, effort: label } };
}
