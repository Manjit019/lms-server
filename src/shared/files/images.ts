import sharp from 'sharp';
import { BadRequestError } from '../errors/app-error.js';

const ALLOWED_FORMAT = new Set(['png', 'jpeg', 'webp']);

const invalidImage = () => new BadRequestError('Upload a PNG, JPEG or WebP image');

export async function processImage(
  input: Buffer,
  opts: { width: number; height: number; fit: 'cover' | 'inside'; quality?: number },
) {
  try {
    const image = sharp(input, { limitInputPixels: 25_000_000, failOn: 'error' });
    const { format } = await image.metadata();
    if (!format || !ALLOWED_FORMAT.has(format)) throw invalidImage();

    return await image
      .rotate()
      .resize(opts.width, opts.height, { fit: opts.fit, withoutEnlargement: opts.fit === 'inside' })
      .webp({ quality: opts.quality ?? 85 })
      .toBuffer();
  } catch (error) {
    throw error instanceof BadRequestError ? error : invalidImage();
  }
}
