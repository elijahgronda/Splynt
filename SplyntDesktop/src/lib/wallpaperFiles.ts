const maxBytes = 25 * 1024 * 1024;
const maxPixels = 32_000_000;
const invalidPhoto = "Choose a static JPEG, PNG or WebP photo.";

async function staticPhotoType(photo: Blob): Promise<string | undefined> {
  const header = new DataView(await photo.slice(0, 21).arrayBuffer());
  if (header.byteLength < 3) return;
  if (header.getUint16(0) === 0xffd8 && header.getUint8(2) === 0xff) return "image/jpeg";
  if (header.byteLength >= 8 && header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a) {
    const png = new DataView(await photo.arrayBuffer());
    // APNG declares animation before the first image data chunk.
    for (let offset = 8; offset + 12 <= png.byteLength; offset += 12 + png.getUint32(offset)) {
      const chunk = png.getUint32(offset + 4);
      if (chunk === 0x6163544c) return; // acTL: animation control
      if (chunk === 0x49444154) return "image/png"; // IDAT: image data
    }
  }
  if (header.byteLength >= 21 && header.getUint32(0) === 0x52494646 && header.getUint32(8) === 0x57454250) {
    // Extended WebP has an animation flag in the VP8X chunk.
    if (header.getUint32(12) === 0x56503858 && (header.getUint8(20) & 2)) return;
    return "image/webp";
  }
}

/** Decode asynchronously with the WebView. The caller owns the returned URL. */
export async function decodePhoto(photo: Blob): Promise<string> {
  if (photo.size > maxBytes) throw new Error("Choose a photo that is 25 MB or smaller.");
  const type = await staticPhotoType(photo);
  if (!type) throw new Error(invalidPhoto);
  const url = URL.createObjectURL(photo.slice(0, photo.size, type));
  const image = new Image();
  image.src = url;
  try {
    await image.decode().catch(() => { throw new Error(invalidPhoto); });
    if (image.naturalWidth * image.naturalHeight > maxPixels) {
      throw new Error("Choose a photo that is 32 megapixels or smaller.");
    }
    return url;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function photoTransaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("splice.appearance", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("wallpaper");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction("wallpaper", mode);
      const request = run(transaction.objectStore("wallpaper"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export function readPhoto(): Promise<Blob | undefined> {
  return photoTransaction("readonly", (store) => store.get("photo"));
}

export async function writePhoto(photo?: Blob): Promise<void> {
  if (photo) {
    // Store the image bytes without the original file's name or path.
    await photoTransaction("readwrite", (store) => store.put(photo.slice(), "photo"));
  } else {
    await photoTransaction("readwrite", (store) => store.delete("photo"));
  }
}
