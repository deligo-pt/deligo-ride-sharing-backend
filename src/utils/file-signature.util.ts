export type DetectedFileType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export const FILE_EXTENSIONS: Record<DetectedFileType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const hasBytes = (buffer: Buffer, expected: Buffer, offset = 0): boolean =>
  buffer.subarray(offset, offset + expected.length).equals(expected);

const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The type a file's leading bytes say it is, or null. This catches a wrong or spoofed MIME type;
 * it does not prove the rest of the file is well formed or harmless.
 */
export const detectFileType = (buffer: Buffer): DetectedFileType | null => {
  if (hasBytes(buffer, JPEG)) return 'image/jpeg';
  if (hasBytes(buffer, PNG)) return 'image/png';
  if (hasBytes(buffer, Buffer.from('RIFF')) && hasBytes(buffer, Buffer.from('WEBP'), 8)) {
    return 'image/webp';
  }
  if (hasBytes(buffer, Buffer.from('%PDF-'))) return 'application/pdf';
  return null;
};
