import { readChatImages } from "./rea-chat-modes-images.js";
import { readChatFiles } from "./rea-chat-modes-files.js";

// The main process supplies only hash-checked app-owned upload bytes; these
// are passed through the same readers as the desktop attachment picker.
export async function readPhoneAttachments(rows) {
  const originals = rows.map(row => ({ row, file: new File([Uint8Array.from(atob(row.data), char => char.charCodeAt(0))], row.name,
    { type: row.kind === "image" ? row.mime : "application/octet-stream" }) }));
  const images = originals.filter(item => item.row.kind === "image"), files = originals.filter(item => item.row.kind !== "image");
  const parsedImages = await readChatImages(images.map(item => item.file));
  const parsedFiles = await readChatFiles(files.map(item => item.file));
  return { images: parsedImages.map((value, index) => ({ ...value, id: images[index].row.id })),
    files: parsedFiles.map((value, index) => ({ ...value, id: files[index].row.id })) };
}
