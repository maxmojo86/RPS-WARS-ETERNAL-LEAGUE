import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import Busboy from 'busboy';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import type { CharacterLabErrorCode } from '../../shared/characterLabTypes.ts';

export const MAX_REFERENCE_IMAGE_BYTES = 12 * 1024 * 1024; // 12 MB per image
export const MAX_MULTIPART_BODY_BYTES = 15 * 1024 * 1024; // 15 MB HTTP body cap
export const MIN_IMAGE_DIMENSION = 128;
export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_COLLAGE_ASPECT_RATIO = 3.2;

export type AllowedImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export class ImageValidationError extends Error {
  public readonly code: CharacterLabErrorCode;
  public readonly remedy: string;
  public readonly httpStatus: number;

  constructor(
    code: CharacterLabErrorCode,
    message: string,
    remedy: string,
    httpStatus = 400,
  ) {
    super(message);
    this.name = 'ImageValidationError';
    this.code = code;
    this.remedy = remedy;
    this.httpStatus = httpStatus;
  }
}

export interface ValidatedImageInfo {
  mimeType: AllowedImageMime;
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
  pixelDecoded: boolean;
  warnings: string[];
}

function decodeAndVerifyPng(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'PNG header is truncated or missing required IHDR chunk.',
      'Re-save the reference image as a valid PNG (128x128 to 8192x8192 px).',
    );
  }
  const headerWidth = buf.readUInt32BE(16);
  const headerHeight = buf.readUInt32BE(20);
  if (
    headerWidth < MIN_IMAGE_DIMENSION ||
    headerHeight < MIN_IMAGE_DIMENSION ||
    headerWidth > MAX_IMAGE_DIMENSION ||
    headerHeight > MAX_IMAGE_DIMENSION
  ) {
    throw new ImageValidationError(
      'INVALID_IMAGE_DIMENSIONS',
      `Image dimensions (${headerWidth}x${headerHeight} px) are outside the supported ${MIN_IMAGE_DIMENSION}x${MIN_IMAGE_DIMENSION} to ${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION} px range.`,
      'Crop or resize the character view between 128x128 px and 8192x8192 px.',
    );
  }

  let decoded: { width: number; height: number; data: Buffer };
  try {
    decoded = PNG.sync.read(buf);
  } catch (err) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      `PNG pixel decoding failed: ${err instanceof Error ? err.message : 'corrupted PNG data'}.`,
      'Re-export a clean, non-corrupted PNG image.',
    );
  }

  if (
    decoded.width !== headerWidth ||
    decoded.height !== headerHeight ||
    decoded.data.length < decoded.width * decoded.height * 4
  ) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'Decoded PNG pixel buffer does not match IHDR dimensions.',
      'Re-export the reference image from your image editor.',
    );
  }

  return { width: decoded.width, height: decoded.height };
}

function decodeAndVerifyJpeg(buf: Buffer): { width: number; height: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'JPEG file has an invalid SOI marker.',
      'Re-export the reference image as a valid JPEG, PNG, or WebP.',
    );
  }

  let decoded: { width: number; height: number; data: Uint8Array };
  try {
    decoded = jpeg.decode(buf, {
      useTArray: true,
      maxResolutionInMP: 68, // up to 8192x8192 (~67.1 MP)
      maxMemoryUsageInMB: 300,
    });
  } catch (err) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      `JPEG pixel decoding failed: ${err instanceof Error ? err.message : 'corrupted JPEG stream'}.`,
      'Re-export a clean standard JPEG, PNG, or WebP image.',
    );
  }

  if (
    !decoded ||
    decoded.width <= 0 ||
    decoded.height <= 0 ||
    decoded.data.byteLength < decoded.width * decoded.height * 4
  ) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'Decoded JPEG pixel buffer is empty or truncated.',
      'Re-export a valid JPEG image.',
    );
  }

  return { width: decoded.width, height: decoded.height };
}

function verifyWebpContainerAndDimensions(buf: Buffer): {
  width: number;
  height: number;
} {
  if (
    buf.length < 30 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'WebP container header is invalid or truncated.',
      'Re-export the reference image as a valid WebP, PNG, or JPEG.',
    );
  }

  const riffDeclaredSize = buf.readUInt32LE(4) + 8;
  if (riffDeclaredSize > buf.length + 1 || riffDeclaredSize < 24) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'WebP RIFF chunk size does not match file length (truncated or malformed file).',
      'Re-export the reference image as a valid PNG, JPEG, or WebP.',
    );
  }

  const chunkHeader = buf.toString('ascii', 12, 16);
  const chunkPayloadLen = buf.readUInt32LE(16);
  if (20 + chunkPayloadLen > buf.length) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      `WebP ${chunkHeader} chunk payload is truncated.`,
      'Re-save the image as PNG or standard WebP.',
    );
  }

  if (chunkHeader === 'VP8 ') {
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      throw new ImageValidationError(
        'INVALID_IMAGE_FILE',
        'Invalid VP8 bitstream signature in WebP image.',
        'Re-save the image as PNG or standard WebP.',
      );
    }
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }

  if (chunkHeader === 'VP8L') {
    if (buf[20] !== 0x2f) {
      throw new ImageValidationError(
        'INVALID_IMAGE_FILE',
        'Invalid VP8L lossless signature in WebP image.',
        'Re-save the image as PNG or standard WebP.',
      );
    }
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }

  if (chunkHeader === 'VP8X') {
    const width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
    const height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
    // Verify at least one image bitstream chunk follows VP8X
    let cursor = 20 + chunkPayloadLen + (chunkPayloadLen % 2);
    let hasBitstream = false;
    while (cursor + 8 <= buf.length) {
      const fourcc = buf.toString('ascii', cursor, cursor + 4);
      const len = buf.readUInt32LE(cursor + 4);
      if (fourcc === 'VP8 ' || fourcc === 'VP8L') {
        hasBitstream = true;
        break;
      }
      cursor += 8 + len + (len % 2);
    }
    if (!hasBitstream) {
      throw new ImageValidationError(
        'INVALID_IMAGE_FILE',
        'Extended WebP (VP8X) contains no valid VP8/VP8L image bitstream.',
        'Re-export the image as PNG or standard WebP.',
      );
    }
    return { width, height };
  }

  throw new ImageValidationError(
    'INVALID_IMAGE_FILE',
    `Unsupported WebP chunk format "${chunkHeader}".`,
    'Convert the reference image to PNG or standard WebP.',
  );
}

/**
 * Inspects actual magic bytes, MIME consistency, byte size, real pixel decoding
 * (pngjs/jpeg-js + WebP bitstream verification), pixel dimensions, and collage
 * aspect heuristics for a Character Lab reference upload.
 */
export function validateReferenceImageBuffer(
  buf: Buffer,
  declaredMimeType?: string,
): ValidatedImageInfo {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'Uploaded image file is empty.',
      'Select a valid PNG, JPEG, or WebP reference image of a single character view.',
    );
  }

  if (buf.length > MAX_REFERENCE_IMAGE_BYTES) {
    const mb = (buf.length / (1024 * 1024)).toFixed(2);
    throw new ImageValidationError(
      'IMAGE_TOO_LARGE',
      `Image size (${mb} MB) exceeds the 12 MB maximum limit.`,
      'Resize or compress the reference image below 12 MB before uploading.',
      413,
    );
  }

  let detectedMime: AllowedImageMime | null = null;
  let dims: { width: number; height: number };
  let pixelDecoded = false;

  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    detectedMime = 'image/png';
    dims = decodeAndVerifyPng(buf);
    pixelDecoded = true;
  } else if (
    buf.length >= 3 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff
  ) {
    detectedMime = 'image/jpeg';
    dims = decodeAndVerifyJpeg(buf);
    pixelDecoded = true;
  } else if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    detectedMime = 'image/webp';
    dims = verifyWebpContainerAndDimensions(buf);
    pixelDecoded = true;
  } else {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'Unsupported or corrupted file format (magic byte verification failed). Only PNG, JPEG, and WebP images are accepted.',
      'Upload an authentic PNG, JPEG, or WebP image file.',
    );
  }

  const normalizedDeclared = declaredMimeType?.trim().toLowerCase();
  if (
    normalizedDeclared &&
    normalizedDeclared !== 'application/octet-stream' &&
    normalizedDeclared !== detectedMime &&
    !(normalizedDeclared === 'image/jpg' && detectedMime === 'image/jpeg')
  ) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      `Declared MIME type "${normalizedDeclared}" does not match actual file signature "${detectedMime}".`,
      'Ensure the file extension and MIME type match the actual image encoding.',
    );
  }

  if (
    dims.width < MIN_IMAGE_DIMENSION ||
    dims.height < MIN_IMAGE_DIMENSION ||
    dims.width > MAX_IMAGE_DIMENSION ||
    dims.height > MAX_IMAGE_DIMENSION
  ) {
    throw new ImageValidationError(
      'INVALID_IMAGE_DIMENSIONS',
      `Image dimensions (${dims.width}x${dims.height} px) are outside the supported ${MIN_IMAGE_DIMENSION}x${MIN_IMAGE_DIMENSION} to ${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION} px range.`,
      'Crop or resize the character view between 128x128 px and 8192x8192 px.',
    );
  }

  const aspect = dims.width / dims.height;
  if (
    aspect > MAX_COLLAGE_ASPECT_RATIO ||
    aspect < 1 / MAX_COLLAGE_ASPECT_RATIO
  ) {
    throw new ImageValidationError(
      'MULTI_CHARACTER_COLLAGE_SUSPECTED',
      `Extreme aspect ratio (${dims.width}x${dims.height} px) resembles a multi-view turnaround strip, multi-character collage, or texture atlas.`,
      'Split turnaround sheets into 1 to 5 individual single-view images of the same character (front, side, rear, 3/4).',
    );
  }

  const warnings: string[] = [];
  if (aspect > 1.85) {
    warnings.push(
      `Wide aspect ratio (${dims.width}x${dims.height} px): verify this image shows a single character view rather than a side-by-side collage or UV atlas.`,
    );
  }
  if (dims.width < 512 || dims.height < 512) {
    warnings.push(
      `Low resolution (${dims.width}x${dims.height} px): 1024x1024 px or higher is recommended for clean Rodin v2.5 geometry and PBR textures.`,
    );
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  return {
    mimeType: detectedMime,
    width: dims.width,
    height: dims.height,
    sizeBytes: buf.length,
    sha256,
    pixelDecoded,
    warnings,
  };
}

export interface ParsedMultipartUpload {
  fields: Record<string, string>;
  file: {
    fieldName: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
  } | null;
}

/**
 * Streaming multipart/form-data parser backed by maintained `busboy`.
 * Enforces file size limit (12 MB), single file count, and field size limits
 * during streaming without buffering unbounded payloads into memory.
 */
export function parseMultipartUploadStream(
  req: IncomingMessage,
): Promise<ParsedMultipartUpload> {
  return new Promise((resolve, reject) => {
    const contentType = req.headers['content-type'];
    if (
      typeof contentType !== 'string' ||
      !contentType.toLowerCase().includes('multipart/form-data')
    ) {
      reject(
        new ImageValidationError(
          'INVALID_IMAGE_FILE',
          'Upload request must use Content-Type: multipart/form-data.',
          'Submit the image file using FormData.',
        ),
      );
      return;
    }

    let settled = false;
    const fail = (err: ImageValidationError) => {
      if (settled) return;
      settled = true;
      req.unpipe();
      req.resume();
      reject(err);
    };

    let bb: ReturnType<typeof Busboy>;
    try {
      bb = Busboy({
        headers: req.headers,
        limits: {
          fileSize: MAX_REFERENCE_IMAGE_BYTES,
          files: 1,
          fields: 10,
          fieldSize: 2048,
          parts: 12,
        },
      });
    } catch (err) {
      fail(
        new ImageValidationError(
          'INVALID_IMAGE_FILE',
          `Invalid multipart headers: ${err instanceof Error ? err.message : 'malformed boundary'}`,
          'Retry uploading the reference image.',
        ),
      );
      return;
    }

    const fields: Record<string, string> = {};
    let parsedFile: ParsedMultipartUpload['file'] = null;
    let fileLimitHit = false;

    bb.on('field', (name, val) => {
      fields[name] = String(val).slice(0, 512);
    });

    bb.on('file', (fieldName, stream, info) => {
      const safeFileName =
        (info.filename || 'reference.png')
          .replace(/[/\\]/g, '_')
          .replace(/[^\w.\- ()]/g, '_')
          .slice(0, 120) || 'reference.png';

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      stream.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_REFERENCE_IMAGE_BYTES) {
          fileLimitHit = true;
          stream.resume();
          return;
        }
        chunks.push(chunk);
      });

      stream.on('limit', () => {
        fileLimitHit = true;
        stream.resume();
      });

      stream.on('end', () => {
        if (fileLimitHit) return;
        parsedFile = {
          fieldName,
          fileName: safeFileName,
          mimeType: (info.mimeType || 'application/octet-stream')
            .trim()
            .toLowerCase(),
          buffer: Buffer.concat(chunks, totalBytes),
        };
      });
    });

    bb.on('filesLimit', () => {
      fail(
        new ImageValidationError(
          'INVALID_IMAGE_FILE',
          'Upload one reference image file per request.',
          'Submit each reference image individually.',
        ),
      );
    });

    bb.on('error', (err) => {
      fail(
        new ImageValidationError(
          'INVALID_IMAGE_FILE',
          `Multipart stream parsing failed: ${err instanceof Error ? err.message : String(err)}`,
          'Re-select the image file and retry upload.',
        ),
      );
    });

    bb.on('close', () => {
      if (settled) return;
      if (fileLimitHit) {
        fail(
          new ImageValidationError(
            'IMAGE_TOO_LARGE',
            'Uploaded image exceeds the 12 MB maximum limit.',
            'Resize or compress the reference image below 12 MB before uploading.',
            413,
          ),
        );
        return;
      }
      settled = true;
      resolve({ fields, file: parsedFile });
    });

    req.on('error', (err) => {
      fail(
        new ImageValidationError(
          'INVALID_IMAGE_FILE',
          `Upload request interrupted: ${err.message}`,
          'Retry uploading the reference image.',
        ),
      );
    });

    req.pipe(bb);
  });
}
