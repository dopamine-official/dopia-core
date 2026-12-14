/** The longer side the server keeps for a situation image (CHARACTER `character.image_max_px`). */
export const IMAGE_MAX_PX = 2048;

/** The size a picture is drawn at: the same shape, its longer side at most `max`. Null when it already fits. */
export function shrunkSize(width: number, height: number, max = IMAGE_MAX_PX) {
  const longer = Math.max(width, height);
  if (longer <= max) return null;
  const scale = max / longer;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * A picture larger than the server keeps is made smaller here, so less is sent (4-4-3).
 * The file itself comes back when it already fits or the browser cannot do it.
 */
export async function shrinkImage(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const size = shrunkSize(bitmap.width, bitmap.height);
      if (!size) return file;
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, size.width, size.height);
      // A jpeg stays a jpeg; the rest become webp to keep what is see-through. A browser
      // that cannot write webp hands back a png instead.
      const type = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
      const blob = await new Promise<Blob | null>((done) =>
        canvas.toBlob(done, type, 0.9),
      );
      if (!blob) return file;
      return new File([blob], file.name, { type: blob.type });
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}
