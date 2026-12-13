import { IMAGE_MAX_BYTES, IMAGE_SIDE, fitImageSize } from "./startPoints";

export interface ImagePixels {
  /** RGBA, four bytes per pixel. */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Decode a picked image in the browser and read its pixels at most 256
 * pixels on the long side. Nothing is uploaded, stored or turned into a
 * URL: the file goes to `createImageBitmap`, the bitmap to a canvas that
 * is never attached, and both are dropped. Null for a file that is not an
 * image, too large, or that does not decode.
 *
 * The bitmap is asked for at 256 by 256, so a phone photo is not held at
 * full size. Each pixel keeps its share of the area, which is all the
 * palette reads. A browser that refuses the resize decodes at full size,
 * and the canvas scales it down.
 */
export async function readImagePixels(file: Blob): Promise<ImagePixels | null> {
  if (!file.type.startsWith("image/") || file.size > IMAGE_MAX_BYTES) return null;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, {
      resizeWidth: IMAGE_SIDE,
      resizeHeight: IMAGE_SIDE,
      resizeQuality: "low",
    }).catch(() => createImageBitmap(file));
  } catch {
    return null;
  }
  try {
    const { width, height } = fitImageSize(bitmap.width, bitmap.height, IMAGE_SIDE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height);
    canvas.width = 0;
    canvas.height = 0;
    return { pixels: data.data, width, height };
  } catch {
    return null;
  } finally {
    bitmap.close();
  }
}
