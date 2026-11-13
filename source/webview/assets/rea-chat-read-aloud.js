// "朗读" beneath a completed reply (original chatgptConversations.readAloud.*,
// chatgpt-audio-playback-button). The original synthesizes speech on the
// ChatGPT account service; ChatNPD speaks the rendered reply with the system
// voices (speechSynthesis), keeping the original labels, icons and states.
import { NB as Tooltip, T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, k6 as Spinner,
  XVt as reactRuntime, YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";
// rating
import { n as OriginalRatingControl, r as initializeRatingControl } from "./response-rating-control-155811012151.js";
import { t as SoundOnIcon, n as initializeSoundOnIcon } from "./sound-on-30f880294018.js";

let active = null; const listeners = new Set();
const publish = () => { for (const listener of listeners) listener(); };
function stopSpeaking() { try { speechSynthesis.cancel(); } catch {} active = null; publish(); }
function pickVoice(text) {
  const voices = speechSynthesis.getVoices?.() ?? [], chinese = /[㐀-鿿]/.test(text);
  const wanted = chinese ? /^zh(-|_)?(CN|Hans)?/i : new RegExp("^" + (navigator.language || "en").split("-")[0], "i");
  return voices.find(voice => wanted.test(voice.lang) && voice.localService) ?? voices.find(voice => wanted.test(voice.lang)) ?? null;
}
function speak(id, text, onError) {
  stopSpeaking();
  const chunks = text.replace(/\s+\n/g, "\n").split(/(?<=[。！？!?.;；\n])\s*/).reduce((rows, part) => {
    if (!part.trim()) return rows; const last = rows.at(-1);
    if (last != null && last.length + part.length < 220) rows[rows.length - 1] = last + part; else rows.push(part); return rows; }, []);
  if (!chunks.length) { onError(); return; }
  active = { id, status: "loading" }; publish();
  const voice = pickVoice(text);
  chunks.forEach((chunk, index) => {
    const utterance = new SpeechSynthesisUtterance(chunk);
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang; }
    if (index === 0) utterance.onstart = () => { if (active?.id === id) { active = { id, status: "playing" }; publish(); } };
    // canceled/interrupted: speech stopped elsewhere (another reply, system) — reset quietly.
    utterance.onerror = event => { if (active?.id !== id) return; const quiet = event.error === "canceled" || event.error === "interrupted"; stopSpeaking(); if (!quiet) onError(); };
    if (index === chunks.length - 1) utterance.onend = () => { if (active?.id === id) stopSpeaking(); };
    speechSynthesis.speak(utterance);
  });
}
function plainText(element, fallback) {
  const clone = element?.cloneNode?.(true);
  if (clone) { for (const node of clone.querySelectorAll("[data-markdown-copy=exclude], button, pre, svg, img, video, audio, [aria-hidden=true]")) node.remove(); }
  return (clone?.innerText ?? clone?.textContent ?? "").trim() || String(fallback ?? "").replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#*_`>|-]+/g, " ").trim();
}
// "/朗读": read the latest reply aloud (original read-aloud slash command).
export function toggleReadAloud(message, onError) {
  if (typeof speechSynthesis === "undefined" || !message?.id) { onError?.("无法朗读此回复"); return; }
  if (active?.id === message.id) { stopSpeaking(); return; }
  const element = document.querySelector(`article[data-message-id="${CSS.escape(message.id)}"] [data-chatnpd-original-body]`)
    ?? document.querySelector(`article[data-message-id="${CSS.escape(message.id)}"]`);
  speak(message.id, plainText(element, message.text), () => onError?.("无法朗读此回复"));
}
export function ReadAloudButton({ message, contentRef, onError }) {
  const React = reactRuntime(), h = jsxRuntime().jsx;
  const status = React.useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); },
    () => active?.id === message?.id ? active.status : "idle");
  React.useEffect(() => () => { if (active?.id === message?.id) stopSpeaking(); }, [message?.id]);
  if (typeof speechSynthesis === "undefined" || message?.role !== "assistant" || message.status === "streaming") return null;
  initializeButton(); initializeButtonStyles(); initializeSoundOnIcon();
  const label = status === "playing" ? "停止朗读" : status === "loading" ? "正在加载音频…" : "朗读";
  const icon = status === "loading" ? h(Spinner, { className: "icon-xs" }) : status === "playing"
    ? h("svg", { width: 20, height: 20, viewBox: "0 0 20 20", fill: "currentColor", className: "icon-xs", "aria-hidden": true,
      children: h("path", { fillRule: "evenodd", clipRule: "evenodd", d: "M10 2.08496C14.3713 2.08496 17.915 5.62867 17.915 10C17.915 14.3713 14.3713 17.915 10 17.915C5.62867 17.915 2.08496 14.3713 2.08496 10C2.08496 5.62867 5.62867 2.08496 10 2.08496ZM8.25 7.25C7.69772 7.25 7.25 7.69772 7.25 8.25V11.75C7.25 12.3023 7.69772 12.75 8.25 12.75H11.75C12.3023 12.75 12.75 12.3023 12.75 11.75V8.25C12.75 7.69772 12.3023 7.25 11.75 7.25H8.25Z" }) })
    : h(SoundOnIcon, { className: "icon-xs" });
  const toggle = () => {
    if (status !== "idle") { stopSpeaking(); return; }
    speak(message.id, plainText(contentRef?.current, message.text), () => onError?.("无法朗读此回复"));
  };
  return h(Tooltip, { tooltipContent: label, children: h(Button, { color: status === "playing" ? "ghostActive" : "ghost", size: "icon",
    "aria-label": label, "aria-pressed": status === "playing", "aria-busy": status === "loading" || undefined, "data-chatnpd-read-aloud": message.id,
    disabled: status === "loading" ? false : undefined, onClick: toggle, children: h("span", { "aria-hidden": "true", className: "inline-flex shrink-0 items-center justify-center icon-xs", children: icon }) }) });
}

// Original response rating control (thumbs up / down) with a local store: the
// rating is saved on the reply; it is not sent to any feedback service.
export function ReplyRating({ threadId, message, onError }) {
  const React = reactRuntime(), h = jsxRuntime().jsx;
  const [rating, setRating] = React.useState(message?.rating ?? null), [saving, setSaving] = React.useState(false);
  React.useEffect(() => { setRating(message?.rating ?? null); }, [message?.id, message?.rating]);
  if (!threadId || message?.role !== "assistant" || message.status === "streaming") return null;
  initializeRatingControl();
  const rate = async value => {
    const next = rating === value ? null : value, previous = rating;
    setRating(next); setSaving(true);
    try { await globalThis.electronBridge.reaChat.rate({ id: threadId, messageId: message.id, rating: next }); }
    catch { setRating(previous); onError?.("评价未保存，请重试"); }
    finally { setSaving(false); }
  };
  return h("span", { className: "contents", "data-chatnpd-reply-rating": rating ?? "none",
    children: h(OriginalRatingControl, { variant: "response", disabled: saving, hideUnselectedRating: true, rating, onRate: value => void rate(value), shouldRestoreFocus: value => value !== "thumbsDown" }) });
}
