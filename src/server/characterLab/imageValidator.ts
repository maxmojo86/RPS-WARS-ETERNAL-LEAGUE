import crypto from 'node:crypto';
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
  warnings: string[];
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A + IHDR length(4) + "IHDR"(4) + width(4) + height(4)
  if (buf.length < 24) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'PNG file is truncated or corrupted.',
      'Export a complete PNG image (128x128 to 8192x8192 px).',
    );
  }
  const chunkType = buf.toString('ascii', 12, 16);
  if (chunkType !== 'IHDR') {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'PNG header is missing required IHDR chunk.',
      'Re-save the reference image as a standard PNG.',
    );
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'JPEG file has an invalid SOI marker.',
      'Re-export the reference image as a valid JPEG, PNG, or WebP.',
    );
  }

  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset += 1;

    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      break;
    }

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof) {
      if (segLen < 7) {
        throw new ImageValidationError(
          'INVALID_IMAGE_FILE',
          'Corrupted JPEG Start-Of-Frame segment.',
          'Re-export the JPEG image from an image editor.',
        );
      }
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { width, height };
    }

    offset += segLen;
  }

  throw new ImageValidationError(
    'INVALID_IMAGE_FILE',
    'Could not read image dimensions from JPEG file.',
    'Ensure the file is a valid standard JPEG image.',
  );
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } {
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

  const chunkHeader = buf.toString('ascii', 12, 16);
  if (chunkHeader === 'VP8 ') {
    // Lossy VP8: frame tag(3) + start code 9D 01 2A at offset 23..25, width(uint16LE) at 26, height(uint16LE) at 28
    if (
      buf[23] !== 0x9d ||
      buf[24] !== 0x01 ||
      buf[25] !== 0x2a
    ) {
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
    // Lossless VP8L: signature 0x2f at byte 20, packed 14-bit width-1 & 14-bit height-1 at 21..24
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
    // Extended VP8X: 24-bit width-1 at 24..26, 24-bit height-1 at 27..29
    const width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
    const height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
    return { width, height };
  }

  throw new ImageValidationError(
    'INVALID_IMAGE_FILE',
    `Unsupported WebP chunk format "${chunkHeader}".`,
    'Convert the reference image to PNG or standard WebP.',
  );
}

/**
 * Inspects actual magic bytes, MIME consistency, byte size, pixel dimensions,
 * and collage/atlas aspect heuristics for a Character Lab reference upload.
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
    dims = parsePngDimensions(buf);
  } else if (
    buf.length >= 3 &&
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff
  ) {
    detectedMime = 'image/jpeg';
    dims = parseJpegDimensions(buf);
  } else if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    detectedMime = 'image/webp';
    dims = parseWebpDimensions(buf);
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
  if (aspect > MAX_COLLAGE_ASPECT_RATIO || aspect < 1 / MAX_COLLAGE_ASPECT_RATIO) {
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
 * Parses a multipart/form-data buffer with strict byte bounds and zero external dependencies.
 */
export function parseMultipartFormData(
  rawBody: Buffer,
  contentTypeHeader: string | undefined,
): ParsedMultipartUpload {
  if (!contentTypeHeader || !contentTypeHeader.toLowerCase().includes('multipart/form-data')) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'Upload request must use Content-Type: multipart/form-data.',
      'Submit the image file using FormData.',
    );
  }

  const boundaryMatch = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  const boundary = (boundaryMatch?.[1] ?? boundaryMatch?.[2])?.trim();
  if (!boundary || boundary.length > 200) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'Missing or invalid multipart boundary header.',
      'Retry the image upload from the Character Lab file picker.',
    );
  }

  const delimiter = Buffer.from(`--${boundary}`, 'utf8');
  const headerSep = Buffer.from('\r\n\r\n', 'utf8');

  const fields: Record<string, string> = {};
  let parsedFile: ParsedMultipartUpload['file'] = null;

  let cursor = rawBody.indexOf(delimiter);
  if (cursor === -1) {
    throw new ImageValidationError(
      'INVALID_IMAGE_FILE',
      'Multipart body contained no valid boundary segments.',
      'Select a valid PNG, JPEG, or WebP file and retry.',
    );
  }

  let partCount = 0;
  while (cursor !== -1 && partCount < 16) {
    partCount += 1;
    const partStart = cursor + delimiter.length;
    if (
      partStart + 2 <= rawBody.length &&
      rawBody[partStart] === 0x2d &&
      rawBody[partStart + 1] === 0x2d
    ) {
      break; // "--boundary--" closing marker
    }

    const afterCrLf =
      rawBody[partStart] === 0x0d && rawBody[partStart + 1] === 0x0a
        ? partStart + 2
        : partStart;

    const nextDelimiter = rawBody.indexOf(delimiter, afterCrLf);
    if (nextDelimiter === -1) break;

    const headerEnd = rawBody.indexOf(headerSep, afterCrLf);
    if (headerEnd === -1 || headerEnd >= nextDelimiter) {
      cursor = nextDelimiter;
      continue;
    }

    const rawHeaders = rawBody.toString('utf8', afterCrLf, headerEnd);
    let contentEnd = nextDelimiter;
    if (
      contentEnd >= 2 &&
      rawBody[contentEnd - 2] === 0x0d &&
      rawBody[contentEnd - 1] === 0x0a
    ) {
      contentEnd -= 2;
    }
    const partBuffer = rawBody.subarray(headerEnd + 4, contentEnd);

    const dispMatch = rawHeaders.match(/content-disposition:\s*form-data;([^\r\n]+)/i);
    if (dispMatch) {
      const dispParams = dispMatch[1];
      const nameMatch = dispParams.match(/\bname="([^"]+)"/i);
      const fileNameMatch = dispParams.match(/\bfilename="([^"]*)"/i);
      const fieldName = nameMatch?.[1] ?? '';

      if (fileNameMatch) {
        const typeMatch = rawHeaders.match(/content-type:\s*([^\r\n;]+)/i);
        const safeFileName =
          fileNameMatch[1]
            .replace(/[/\\]/g, '_')
            .replace(/[^\w.\- ()]/g, '_')
            .slice(0, 120) || 'reference.png';
        if (!parsedFile) {
          parsedFile = {
            fieldName,
            fileName: safeFileName,
            mimeType: (typeMatch?.[1] ?? 'application/octet-stream').trim().toLowerCase(),
            buffer: Buffer.from(partBuffer),
          };
        }
      } else if (fieldName) {
        fields[fieldName] = partBuffer.toString('utf8').slice(0, 512);
      }
    }

    cursor = nextDelimiter;
  }

  return { fields, file: parsedFile };
}
