"use strict";

// Preview pixels come from the verified saved image. The queue keeps its
// original attachment references; thumbnails are a bounded presentation cache.
function createChatQueuePreview(imageStore) {
  const cache = new Map();
  return image => {
    if (!image) return null;
    const key = `${image.id}:${image.sha256}`;
    if (cache.has(key)) return cache.get(key);
    let preview = null;
    try {
      const loaded = imageStore.load(image);
      const { nativeImage } = require("electron");
      const original = nativeImage.createFromDataURL(loaded.dataUrl);
      if (!original.isEmpty()) {
        const size = original.getSize();
        const scale = Math.min(1, 120 / Math.max(size.width, size.height));
        const thumbnail = original.resize({ width: Math.max(1, Math.round(size.width * scale)),
          height: Math.max(1, Math.round(size.height * scale)), quality: "good" }).toDataURL();
        if (thumbnail.length <= 65536) preview = thumbnail;
      }
    } catch { /* Unavailable thumbnails do not replace or drop attachments. */ }
    cache.set(key, preview);
    while (cache.size > 64) cache.delete(cache.keys().next().value);
    return preview;
  };
}
module.exports = { createChatQueuePreview };
