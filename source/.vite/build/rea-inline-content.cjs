"use strict";

const INLINE_CONTENT_INSTRUCTIONS = [
  "### Inline visualizations in replies",
  "When a diagram, simulation, explorable explanation, timeline, or interactive comparison materially helps the user, you can place a self-contained HTML visualization directly between paragraphs of your reply.",
  "Emit a fenced code block whose language is visualization. Its entire contents must be a JSON object with exactly html (a non-empty HTML string) and optionally title (a short display title). Example:\n```visualization\n{\"title\":\"Comparison\",\"html\":\"<div>...</div>\"}\n```",
  "Close the fence before continuing your prose. The client waits for the closing fence and then renders the HTML in its existing isolated visualization sandbox. Multiple visualization blocks may be interspersed with ordinary Markdown.",
  "Use inline HTML, CSS, SVG, canvas, and JavaScript as appropriate; do not reduce every explanation to a fixed table or card. Match the user's language and provide accessible labels for controls. Keep ordinary answers concise and do not add a visualization when it does not help.",
  "Prefer the original native output controls for product comparisons. When HTML is needed, match the desktop light/dark theme with prefers-color-scheme and use high-contrast text, restrained surfaces and useful content; avoid unrelated decorative banners. Do not force a white comparison card inside a dark conversation.",
  "Keep the visualization data self-contained. Prefer the verified original pinned chart module and the explicitly described static geographic modules when their native interaction materially helps. Other remote scripts, API calls and credentials are not available; do not pretend sandbox code can run desktop commands or read local files. Interaction inside the visual may update its local state. Follow-up messages, downloads and file access remain subject to the host's existing authorization and attachment rules.",
  "For an existing HTML output file you may continue to use the native ::codex-inline-vis{path=\"/absolute/path/example.html\" title=\"Example\"} directive. Use ordinary code fences when the user asks to see source code instead of a rendered visualization."
].join("\n");

function appendInlineContentInstructions(instructions, { isLocal = false } = {}) {
  if (!isLocal) return instructions;
  if (typeof instructions === "string" && instructions.includes("### Inline visualizations in replies")) return instructions;
  return typeof instructions === "string" && instructions.length > 0
    ? `${instructions}\n\n${INLINE_CONTENT_INSTRUCTIONS}` : INLINE_CONTENT_INSTRUCTIONS;
}

module.exports = { INLINE_CONTENT_INSTRUCTIONS, appendInlineContentInstructions };
