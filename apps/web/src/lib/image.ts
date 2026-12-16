/**
 * Turns a picture someone picked into a small square one for a profile picture: the middle
 * of the image, scaled to `size` pixels. Returns it as a `data:` URL. Rejects if the file is
 * not an image the browser can read.
 */
export async function squareImage(file: File, size = 256): Promise<string> {
  const bitmap = await createImageBitmap(file)
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas is not available.')
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size)
    // WebP is smallest; browsers that cannot write it hand back a PNG instead, which is also accepted.
    return canvas.toDataURL('image/webp', 0.85)
  } finally {
    bitmap.close()
  }
}
