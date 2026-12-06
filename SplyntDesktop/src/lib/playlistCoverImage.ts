// Bound the JPEG to twice the size served by the desktop artwork proxy.
export function playlistCoverSize(width: number, height: number, maxSize = 1600) {
  return Math.min(width, height, maxSize);
}

export function drawPlaylistCover(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  image: CanvasImageSource,
  width: number,
  height: number,
  size: number,
) {
  const side = Math.min(width, height);
  context.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
}
