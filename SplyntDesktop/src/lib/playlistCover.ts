import { drawPlaylistCover, playlistCoverSize } from "./playlistCoverImage";

export async function encodePlaylistCover(file: File): Promise<ArrayBuffer | null> {
  if (!file.size) return null;
  if (typeof OffscreenCanvas !== "undefined" && typeof Worker !== "undefined") {
    try {
      const worker = new Worker(new URL("./playlistCover.worker.ts", import.meta.url), { type: "module" });
      try {
        return await new Promise<ArrayBuffer | null>((resolve, reject) => {
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = reject;
          worker.postMessage(file);
        });
      } finally {
        worker.terminate();
      }
    } catch {
      // Some desktop webviews expose the API but cannot start the worker.
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const canvas = document.createElement("canvas");
    // Older webviews draw on the main thread. Cap that one draw at the
    // artwork proxy's display size, with asynchronous decode and encoding.
    canvas.width = canvas.height = playlistCoverSize(width, height, 800);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) return null;
    drawPlaylistCover(context, image, width, height, canvas.width);
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    return jpeg?.type === "image/jpeg" ? jpeg.arrayBuffer() : null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
