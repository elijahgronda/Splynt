// @ts-expect-error The test runs under Node, but the app tsconfig has no Node types.
import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePhoto } from "./wallpaperFiles";

function photo(bytes: number[]) {
  return new NodeBlob([Uint8Array.from(bytes)]) as unknown as Blob;
}

const jpeg = [0xff, 0xd8, 0xff, 0xe0];
const png = [137, 80, 78, 71, 13, 10, 26, 10];
const chunk = (name: string) => [0, 0, 0, 0, ...Array.from(name, (letter) => letter.charCodeAt(0)), 0, 0, 0, 0];
const webp = [82, 73, 70, 70, 22, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 88, 10, 0, 0, 0];

describe("wallpaper photos", () => {
  const create = vi.fn(() => "blob:photo");
  const revoke = vi.fn();
  const decode = vi.fn<() => Promise<void>>();

  beforeEach(() => {
    create.mockClear();
    revoke.mockClear();
    decode.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    });
    vi.stubGlobal("Image", class {
      naturalWidth = 1200;
      naturalHeight = 800;
      decode = decode;
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([jpeg, [...png, ...chunk("IDAT")], [...webp, 0]])("accepts static photo data and decodes it before use", async (...bytes) => {
    await expect(decodePhoto(photo(bytes))).resolves.toBe("blob:photo");
    expect(decode).toHaveBeenCalledOnce();
  });

  it.each([[], [60, 115, 118, 103], [...png, ...chunk("acTL"), ...chunk("IDAT")], [...webp, 2]])("rejects empty, unsupported and animated images before decoding", async (...bytes) => {
    await expect(decodePhoto(photo(bytes))).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it("releases the temporary URL if browser decoding fails", async () => {
    decode.mockRejectedValueOnce(new Error("Invalid image"));
    await expect(decodePhoto(photo(jpeg))).rejects.toThrow("Choose a static JPEG, PNG or WebP photo.");
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:photo");
  });
});
