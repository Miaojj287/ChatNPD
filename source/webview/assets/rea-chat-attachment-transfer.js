import { yit as originalTransferFiles } from "./app-initial-feb30b196d11.js";
import { readChatImages } from "./rea-chat-modes-images.js";
import { readChatFiles } from "./rea-chat-modes-files.js";

const hasFiles = transfer => Array.from(transfer?.types ?? []).includes("Files") || transfer?.files?.length > 0;

// One import owns both sets of attachments. Parse the complete batch before
// saving so an unsupported file cannot leave half a paste in the draft.
export async function prepareChatAttachmentTransfer(files, { transfer, images = [], documents = [], supportsImages } = {}) {
  if (Array.from(transfer?.items ?? []).some(item => item.kind === "file" && item.webkitGetAsEntry?.()?.isDirectory === true)) {
    throw Error("Chat 暂不支持文件夹，请选择其中的图片或文件");
  }
  const source = transfer ?? { files, items: [] };
  const selected = originalTransferFiles(source, { includeDirectories: false });
  if (!selected.files.length) throw Error("没有读取到可添加的图片或文件");
  // Like the original, images the model cannot take as image input (no vision
  // model, or formats such as HEIC/BMP/TIFF) are still attached, as data files.
  const visual = supportsImages === true ? selected.imageFiles.filter(file => /^image\/(png|jpeg|webp|gif)$/.test(file.type)) : [];
  const nextImages = await readChatImages(visual, images);
  const nextFiles = await readChatFiles([...selected.imageFiles.filter(file => !visual.includes(file)), ...selected.otherFiles], documents);
  return { images: nextImages, files: nextFiles };
}

export function useChatAttachmentTransfer(React, { composerController, getState, save, onError }) {
  const [loading, setLoading] = React.useState(false), [isDragActive, setDragActive] = React.useState(false);
  const pending = React.useRef(false), depth = React.useRef(0), mounted = React.useRef(true);
  const current = React.useRef(null); current.current = { getState, save, onError };
  React.useEffect(() => () => { mounted.current = false; }, []);
  const add = async (files, transfer) => {
    const state = current.current.getState();
    if (!files?.length) return;
    if (pending.current || state.blocked || !state.isCurrent()) { current.current.onError("请等待当前操作结束后添加附件"); return; }
    pending.current = true; setLoading(true); current.current.onError("");
    try {
      const prepared = await prepareChatAttachmentTransfer(files, { transfer, images: state.images, documents: state.files, supportsImages: state.supportsImages });
      if (!state.isCurrent()) throw Error("当前聊天已切换，附件未加入新聊天");
      await current.current.save(prepared, state);
    } catch (error) { if (mounted.current && state.isCurrent()) current.current.onError(error.message || "无法添加附件"); }
    finally { pending.current = false; if (mounted.current) setLoading(false); }
  };
  const addRef = React.useRef(add); addRef.current = add;
  React.useEffect(() => {
    const images = files => { void addRef.current(files); };
    const files = (files, transfer) => { void addRef.current(files, transfer); };
    composerController.addPastedImagesHandler(images); composerController.addPastedFilesHandler(files);
    return () => { composerController.removePastedImagesHandler(images); composerController.removePastedFilesHandler(files); };
  }, [composerController]);
  const reset = () => { depth.current = 0; setDragActive(false); };
  return { loading, pending,
    interaction: {
      isDragActive,
      onDragEnter: event => { if (!hasFiles(event.dataTransfer)) return; event.preventDefault(); if (!current.current.getState().blocked) { depth.current++; setDragActive(true); } },
      onDragOver: event => { if (hasFiles(event.dataTransfer)) { event.preventDefault(); event.dataTransfer.dropEffect = current.current.getState().blocked ? "none" : "copy"; } },
      onDragLeave: event => { if (!hasFiles(event.dataTransfer)) return; if (--depth.current <= 0) reset(); },
      onDrop: event => {
        reset(); if (!hasFiles(event.dataTransfer)) return;
        event.preventDefault(); event.stopPropagation();
        const transfer = event.dataTransfer, files = Array.from(transfer.files ?? []);
        if (!files.length) { current.current.onError("没有读取到拖入文件，请从加号选择文件"); return; }
        void addRef.current(files, transfer);
      },
    },
  };
}
