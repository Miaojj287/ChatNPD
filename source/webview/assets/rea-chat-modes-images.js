import { ChatImageCards } from "./rea-chat-attachment-cards.js";
const MAX_IMAGES = 4, MAX_IMAGE_BYTES = 5 * 1024 * 1024, MAX_TOTAL_BYTES = 10 * 1024 * 1024;
function mimeFor(bytes) {
  if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value,index) => bytes[index] === value)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  const text = String.fromCharCode(...bytes.subarray(0, 12));
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
  if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) return "image/gif";
  return null;
}
export async function readChatImages(files, existing = []) {
  if (existing.length + files.length > MAX_IMAGES) throw Error("每条 Chat 消息最多添加 4 张图片");
  let total = existing.reduce((sum,image) => sum + image.bytes, 0), output = [];
  for (const file of files) {
    if (!file.size || file.size > MAX_IMAGE_BYTES) throw Error("单张图片不能超过 5 MiB");
    total += file.size; if (total > MAX_TOTAL_BYTES) throw Error("每条消息的图片总大小不能超过 10 MiB");
    const bytes = new Uint8Array(await file.arrayBuffer()), mime = mimeFor(bytes);
    if (!mime) throw Error("Chat 支持 PNG、JPEG、WebP 和 GIF 图片");
    const dataUrl = await new Promise((resolve,reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(Error("无法读取图片")); reader.readAsDataURL(new Blob([bytes], { type: mime })); });
    output.push({ id: crypto.randomUUID(), name: file.name, mime, bytes: file.size, dataUrl });
  }
  return [...existing, ...output];
}
export function useChatImageDraft({ React, api, getThread, getText, onThreadCreated, onError }) {
  const [images, setImages] = React.useState([]), [loading, setLoading] = React.useState(false), ref = React.useRef([]), picker = React.useRef(null), generation = React.useRef(0);
  React.useEffect(() => () => { generation.current += 1; }, []);
  function adopt(thread) { generation.current += 1; const next = thread?.draftImages ?? []; ref.current = next; setImages(next); setLoading(false); }
  function restore(next) { ref.current = next; setImages(next); }
  async function persist(next) {
    let thread = getThread();
    if (!thread) { thread = await api.create(); onThreadCreated(thread); }
    await api.draft({ id: thread.id, text: getText(), images: next });
    ref.current = next; setImages(next);
  }
  async function add(files) {
    if (!files.length || loading) return;
    const current = ++generation.current; setLoading(true);
    try { const next = await readChatImages(files, ref.current); if (generation.current === current) await persist(next); }
    catch (error) { onError(error.message ?? "无法添加图片"); }
    finally { if (generation.current === current) setLoading(false); if (picker.current) picker.current.value = ""; }
  }
  async function remove(id) {
    setLoading(true); try { await persist(ref.current.filter(image => image.id !== id)); } catch (error) { onError(error.message ?? "无法移除图片"); } finally { setLoading(false); }
  }
  return { images, loading, picker, adopt, restore, clear: () => restore([]), add, remove };
}
export function ChatImagePicker({ jsx, jsxs, control, disabled, supportsImages }) {
  return jsxs("div", { className: "rea-chat-images-picker", children: [
    jsx("input", { ref: control.picker, type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", multiple: true, disabled: disabled || control.loading || supportsImages !== true, className: "rea-chat-images-file-input", tabIndex: -1, onChange: event => { void control.add(Array.from(event.target.files ?? [])); } }),
    jsx("button", { type: "button", className: "rea-chat-modes-button", disabled: disabled || control.loading || supportsImages !== true, title: supportsImages === true ? "PNG、JPEG、WebP、GIF；最多 4 张，单张 5 MiB，总计 10 MiB" : "请先在模型设置启用图像输入", "aria-label": "添加图片", onClick: () => control.picker.current?.click(), children: control.loading ? "读取图片…" : "添加图片" }),
  ] });
}
export function ChatImagePreviews({ jsx, jsxs, images, onRemove, onMarkup, threadId, disabled }) {
  return jsx(ChatImageCards, { jsx, images, onRemove, onMarkup, threadId, disabled });
}
