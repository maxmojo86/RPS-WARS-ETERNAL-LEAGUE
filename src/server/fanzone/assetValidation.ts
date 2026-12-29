import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

export const FANZONE_MAX_IMAGE_BYTES = 6 * 1024 * 1024; // 6 MB
export const FANZONE_MIN_DIMENSION = 32;
export const FANZONE_MAX_DIMENSION = 4096;

export interface ValidatedCommercialImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  extension: 'png' | 'jpg' | 'webp';
  width: number;
  height: number;
  hasAlpha: boolean;
  byteSize: number;
  sha256: string;
}

export class CommercialAssetValidationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'CommercialAssetValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function resolveSafeChildPath(baseDir: string, relativeParts: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, ...relativeParts);
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    throw new CommercialAssetValidationError(
      'INVALID_ASSET_PATH',
      'Asset storage path escapes permitted directory.',
      400,
    );
  }
  return candidate;
}

function parseWebpHeader(buf: Buffer): { width: number; height: number; hasAlpha: boolean } | null {
  if (buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    const flags = buf.readUInt8(20);
    const hasAlpha = (flags & 0x10) !== 0;
    const width = 1 + (buf.readUInt8(24) | (buf.readUInt8(25) << 8) | (buf.readUInt8(26) << 16));
    const height = 1 + (buf.readUInt8(27) | (buf.readUInt8(28) << 8) | (buf.readUInt8(29) << 16));
    return { width, height, hasAlpha };
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    if (buf.readUInt8(20) !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    const hasAlpha = ((bits >> 28) & 1) === 1;
    return { width, height, hasAlpha };
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    if (buf.readUInt8(23) !== 0x9d || buf.readUInt8(24) !== 0x01 || buf.readUInt8(25) !== 0x2a) {
      return null;
    }
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height, hasAlpha: false };
  }
  return null;
}

/**
 * Strictly validates uploaded commercial/fan artwork via magic bytes, pixel decoding,
 * file size limits, and safe image dimensions.
 */
export function validateCommercialImageBuffer(
  buffer: Buffer,
  opts?: { requireAlpha?: boolean },
): ValidatedCommercialImage {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new CommercialAssetValidationError(
      'EMPTY_FILE',
      'Uploaded image file is empty.',
      400,
    );
  }
  if (buffer.length > FANZONE_MAX_IMAGE_BYTES) {
    throw new CommercialAssetValidationError(
      'IMAGE_TOO_LARGE',
      `Image exceeds maximum permitted size of ${Math.round(FANZONE_MAX_IMAGE_BYTES / (1024 * 1024))} MB.`,
      413,
    );
  }

  const isPng =
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a;

  const isJpeg =
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;

  const isWebp =
    buffer.length >= 16 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP';

  let mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  let extension: 'png' | 'jpg' | 'webp';
  let width = 0;
  let height = 0;
  let hasAlpha = false;

  if (isPng) {
    let decoded: PNG;
    try {
      decoded = PNG.sync.read(buffer);
    } catch {
      throw new CommercialAssetValidationError(
        'CORRUPT_PNG',
        'Uploaded PNG file could not be decoded cleanly.',
        400,
      );
    }
    mimeType = 'image/png';
    extension = 'png';
    width = decoded.width;
    height = decoded.height;
    // Detect whether any pixel actually uses transparency
    for (let i = 3; i < decoded.data.length; i += 4) {
      if (decoded.data[i] < 250) {
        hasAlpha = true;
        break;
      }
    }
  } else if (isJpeg) {
    let decoded: { width: number; height: number; data: Uint8Array };
    try {
      decoded = jpeg.decode(buffer, { useTArray: true, maxResolutionInMP: 25 });
    } catch {
      throw new CommercialAssetValidationError(
        'CORRUPT_JPEG',
        'Uploaded JPEG file could not be decoded cleanly.',
        400,
      );
    }
    mimeType = 'image/jpeg';
    extension = 'jpg';
    width = decoded.width;
    height = decoded.height;
    hasAlpha = false;
  } else if (isWebp) {
    const parsed = parseWebpHeader(buffer);
    if (!parsed) {
      throw new CommercialAssetValidationError(
        'CORRUPT_WEBP',
        'Uploaded WebP header is malformed or unsupported.',
        400,
      );
    }
    mimeType = 'image/webp';
    extension = 'webp';
    width = parsed.width;
    height = parsed.height;
    hasAlpha = parsed.hasAlpha;
  } else {
    throw new CommercialAssetValidationError(
      'UNSUPPORTED_IMAGE_FORMAT',
      'Only valid PNG, WebP, or JPEG images are accepted.',
      400,
    );
  }

  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < FANZONE_MIN_DIMENSION ||
    height < FANZONE_MIN_DIMENSION ||
    width > FANZONE_MAX_DIMENSION ||
    height > FANZONE_MAX_DIMENSION
  ) {
    throw new CommercialAssetValidationError(
      'INVALID_DIMENSIONS',
      `Image dimensions (${width}x${height}) must be between ${FANZONE_MIN_DIMENSION}px and ${FANZONE_MAX_DIMENSION}px.`,
      400,
    );
  }

  if (opts?.requireAlpha && !hasAlpha) {
    throw new CommercialAssetValidationError(
      'TRANSPARENCY_REQUIRED',
      'Jersey sponsor logos should be uploaded as transparent PNG or WebP.',
      400,
    );
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    mimeType,
    extension,
    width,
    height,
    hasAlpha,
    byteSize: buffer.length,
    sha256,
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    return [
      Number.parseInt(clean.slice(0, 2), 16) || 245,
      Number.parseInt(clean.slice(2, 4), 16) || 158,
      Number.parseInt(clean.slice(4, 6), 16) || 11,
    ];
  }
  return [56, 189, 248];
}

/**
 * Generates crisp, valid PNG demo artwork (with true alpha transparency when requested)
 * for seeded fictional RPSN sponsors and Fan Wall banners without external image dependencies.
 */
export function generateSeedDemoPng(opts: {
  width: number;
  height: number;
  primaryHex: string;
  secondaryHex: string;
  transparentBg: boolean;
  motif: 'chevron' | 'hexagon' | 'stripes' | 'burst' | 'shield' | 'crown';
}): Buffer {
  const png = new PNG({ width: opts.width, height: opts.height });
  const [pr, pg, pb] = hexToRgb(opts.primaryHex);
  const [sr, sg, sb] = hexToRgb(opts.secondaryHex);

  const cx = opts.width / 2;
  const cy = opts.height / 2;
  const minDim = Math.min(opts.width, opts.height);

  for (let y = 0; y < opts.height; y++) {
    for (let x = 0; x < opts.width; x++) {
      const idx = (opts.width * y + x) << 2;
      const nx = (x - cx) / (opts.width / 2);
      const ny = (y - cy) / (opts.height / 2);
      const dist = Math.hypot(x - cx, y - cy) / (minDim * 0.45);

      let r = 10;
      let g = 18;
      let b = 34;
      let a = opts.transparentBg ? 0 : 255;

      // Subtle solid banner backdrop with framed edges
      if (!opts.transparentBg) {
        const edge =
          x < 8 || x >= opts.width - 8 || y < 8 || y >= opts.height - 8;
        const innerEdge =
          x >= 14 && x < 18 || x < opts.width - 14 && x >= opts.width - 18 ||
          y >= 14 && y < 18 || y < opts.height - 14 && y >= opts.height - 18;
        if (edge) {
          r = pr;
          g = pg;
          b = pb;
        } else if (innerEdge) {
          r = sr;
          g = sg;
          b = sb;
        } else {
          const grad = (x / opts.width) * 0.35 + (y / opts.height) * 0.25;
          r = Math.round(12 + grad * sr * 0.35);
          g = Math.round(20 + grad * sg * 0.35);
          b = Math.round(38 + grad * sb * 0.35);
        }
      }

      let hitPrimary = false;
      let hitSecondary = false;

      if (opts.motif === 'hexagon') {
        const ax = Math.abs(x - cx) / (minDim * 0.36);
        const ay = Math.abs(y - cy) / (minDim * 0.36);
        const hexDist = Math.max(ax * 0.866 + ay * 0.5, ay);
        if (hexDist >= 0.72 && hexDist <= 1.0) hitPrimary = true;
        else if (hexDist >= 0.35 && hexDist <= 0.56) hitSecondary = true;
        else if (hexDist < 0.22) hitPrimary = true;
      } else if (opts.motif === 'chevron') {
        const band1 = Math.abs(ny + Math.abs(nx) * 0.7 - 0.12);
        const band2 = Math.abs(ny + Math.abs(nx) * 0.7 + 0.32);
        if (band1 < 0.16 && Math.abs(nx) < 0.78) hitPrimary = true;
        else if (band2 < 0.13 && Math.abs(nx) < 0.68) hitSecondary = true;
      } else if (opts.motif === 'shield') {
        const inShield =
          Math.abs(nx) < 0.55 - Math.max(0, ny) * 0.32 &&
          ny > -0.68 &&
          ny < 0.74;
        const border =
          inShield &&
          (Math.abs(nx) > 0.42 - Math.max(0, ny) * 0.32 ||
            ny < -0.54 ||
            ny > 0.58);
        if (border) hitPrimary = true;
        else if (inShield && Math.abs(nx) < 0.12) hitSecondary = true;
        else if (inShield && Math.abs(ny + 0.06) < 0.12) hitSecondary = true;
        else if (inShield && opts.transparentBg) {
          r = 15;
          g = 23;
          b = 42;
          a = 235;
        }
      } else if (opts.motif === 'stripes') {
        const diag = ((x + y) / (minDim * 0.18)) % 2;
        if (Math.abs(ny) < 0.52 && Math.abs(nx) < 0.86) {
          if (diag < 0.65) hitPrimary = true;
          else if (diag < 1.0) hitSecondary = true;
        }
      } else if (opts.motif === 'burst') {
        const ang = Math.atan2(y - cy, x - cx);
        const rays = Math.cos(ang * 8);
        if (dist < 0.92 && dist > 0.44 && rays > 0.35) hitPrimary = true;
        else if (dist <= 0.44 && dist >= 0.24) hitSecondary = true;
        else if (dist < 0.24) hitPrimary = true;
      } else if (opts.motif === 'crown') {
        const inBase = Math.abs(nx) < 0.64 && ny > 0.15 && ny < 0.46;
        const peak =
          Math.abs(nx) < 0.62 &&
          ny <= 0.15 &&
          ny > -0.45 + Math.abs(Math.sin(nx * Math.PI * 2.5)) * 0.42;
        if (inBase) hitSecondary = true;
        else if (peak) hitPrimary = true;
      }

      if (hitPrimary) {
        r = pr;
        g = pg;
        b = pb;
        a = 255;
      } else if (hitSecondary) {
        r = sr;
        g = sg;
        b = sb;
        a = 255;
      }

      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = a;
    }
  }

  return PNG.sync.write(png);
}

export function ensureDirSync(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}
