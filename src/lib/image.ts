import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { getRetainedDir } from './env';
import { AppError, sha256Hex } from './http';
import type { SourceType } from './validators';

export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
export const MAX_PIXELS = 20_000_000;

export interface ProcessedImage {
  position: number;
  sha256: string;
  mimeType: 'image/jpeg';
  buffer: Buffer;
  dataUrl: string;
}

function detectImageSignature(buf: Buffer): 'jpeg' | 'png' | 'webp' | 'heic' | 'unknown' {
  if (buf.length < 12) return 'unknown';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'png';
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'webp';
  }
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'heic';
  }
  return 'unknown';
}

export async function preprocessImages(
  files: File[],
  sourceType?: SourceType
): Promise<ProcessedImage[]> {
  if (files.length === 0 || files.length > MAX_FILES) {
    throw new AppError(400, 'INVALID_FILE_COUNT', `每次需上传 1–${MAX_FILES} 张图片`);
  }

  let totalBytes = 0;
  for (const f of files) {
    if (f.size > MAX_FILE_BYTES) {
      throw new AppError(413, 'FILE_TOO_LARGE', '单张图片不能超过 10 MB');
    }
    totalBytes += f.size;
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new AppError(413, 'TOTAL_TOO_LARGE', '图片总大小不能超过 25 MB');
  }

  const maxEdge = sourceType === 'food_photo' ? 1600 : 2400;
  const results: ProcessedImage[] = [];

  for (let i = 0; i < files.length; i += 1) {
    const rawBuf = Buffer.from(await files[i].arrayBuffer());
    const sig = detectImageSignature(rawBuf);
    if (sig === 'unknown') {
      throw new AppError(415, 'UNSUPPORTED_IMAGE_FORMAT', '仅支持 JPEG / PNG / WebP 图片');
    }

    try {
      const meta = await sharp(rawBuf, { limitInputPixels: MAX_PIXELS }).metadata();
      const pixels = (meta.width || 0) * (meta.height || 0);
      if (pixels <= 0 || pixels > MAX_PIXELS) {
        throw new AppError(413, 'IMAGE_PIXELS_EXCEEDED', '图片像素超出 20 MP 安全上限');
      }

      // Rotate by EXIF, strip all metadata (EXIF/GPS), resize and re-encode JPEG
      const jpegBuf = await sharp(rawBuf, { limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer();

      results.push({
        position: i,
        sha256: sha256Hex(rawBuf),
        mimeType: 'image/jpeg',
        buffer: jpegBuf,
        dataUrl: `data:image/jpeg;base64,${jpegBuf.toString('base64')}`,
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (sig === 'heic') {
        throw new AppError(415, 'HEIC_NOT_SUPPORTED', '当前镜像不支持 HEIC 解码，请先转为 JPEG 或 PNG');
      }
      throw new AppError(415, 'INVALID_IMAGE', '图片损坏或格式不支持');
    }
  }

  return results;
}

export function saveRetainedImage(buffer: Buffer): string {
  const retainedDir = getRetainedDir();
  fs.mkdirSync(retainedDir, { recursive: true });
  const filename = `${crypto.randomUUID()}.jpg`;
  const target = path.resolve(retainedDir, filename);
  if (!target.startsWith(path.resolve(retainedDir) + path.sep)) {
    throw new Error('Invalid retained image path');
  }
  fs.writeFileSync(target, buffer);
  return filename;
}

export function resolveRetainedImagePath(storedFilename: string): string | null {
  const safeName = path.basename(storedFilename);
  if (safeName !== storedFilename || safeName.includes('..')) {
    return null;
  }
  const retainedDir = path.resolve(getRetainedDir());
  const resolved = path.resolve(retainedDir, safeName);
  if (!resolved.startsWith(retainedDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}

export function deleteRetainedImage(storedFilename: string | null) {
  if (!storedFilename) return;
  const resolved = resolveRetainedImagePath(storedFilename);
  if (resolved) {
    fs.rmSync(resolved, { force: true });
  }
}
