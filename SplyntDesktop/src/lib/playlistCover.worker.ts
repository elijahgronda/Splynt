import { drawPlaylistCover, playlistCoverSize } from "./playlistCoverImage";

const worker = self as unknown as {
  onmessage: (event: MessageEvent<File>) => void;
  postMessage: (data: ArrayBuffer | null, transfer?: Transferable[]) => void;
};

worker.onmessage = async ({ data: file }) => {
  try {
    const image = await createImageBitmap(file);
    const size = playlistCoverSize(image.width, image.height);
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext("2d", { alpha: false });
    try {
      if (!context) throw new Error("Canvas unavailable");
      drawPlaylistCover(context, image, image.width, image.height, size);
    } finally {
      image.close();
    }
    const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    if (jpeg.type !== "image/jpeg") throw new Error("JPEG unavailable");
    const bytes = await jpeg.arrayBuffer();
    worker.postMessage(bytes, [bytes]);
  } catch {
    worker.postMessage(null);
  }
};
