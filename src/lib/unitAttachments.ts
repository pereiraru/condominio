import crypto from 'crypto';
import path from 'path';
import {
  UNIT_ATTACHMENT_CATEGORIES,
  UNIT_ATTACHMENT_CATEGORY_LABELS,
  UNIT_ATTACHMENT_CATEGORY_BADGES,
  PREVIEWABLE_EXTENSIONS,
  isPreviewableAttachment,
} from './unitAttachmentConstants';

export {
  UNIT_ATTACHMENT_CATEGORIES,
  UNIT_ATTACHMENT_CATEGORY_LABELS,
  UNIT_ATTACHMENT_CATEGORY_BADGES,
  PREVIEWABLE_EXTENSIONS,
  isPreviewableAttachment,
};
export type { UnitAttachmentCategoryOption } from './unitAttachmentConstants';

export const MAX_UNIT_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

export const ALLOWED_UNIT_ATTACHMENT_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.txt',
  '.csv',
]);

const MIME_TYPE_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

const VALID_CATEGORY_SET = new Set<string>(UNIT_ATTACHMENT_CATEGORIES.map((c) => c.value));

export function isValidUnitAttachmentCategory(category: string): boolean {
  return VALID_CATEGORY_SET.has(category);
}

export function isAllowedAttachmentExtension(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  return Boolean(ext) && ALLOWED_UNIT_ATTACHMENT_EXTENSIONS.has(ext);
}

export function getUnitAttachmentsDir(): string {
  return path.join(process.cwd(), 'data', 'unit-attachments');
}

export function buildStoredFilename(unitId: string, originalName: string): string {
  const rawExt = path.extname(originalName).toLowerCase();
  const ext = ALLOWED_UNIT_ATTACHMENT_EXTENSIONS.has(rawExt) ? rawExt : '.bin';
  const safeUnitId = unitId.replace(/[^a-zA-Z0-9_-]/g, '') || 'unit';
  const rand = crypto.randomBytes(6).toString('hex');
  return `unit-${safeUnitId}-${Date.now()}-${rand}${ext}`;
}

export function resolveSafeAttachmentPath(filename: string): string | null {
  if (!filename || typeof filename !== 'string') return null;
  if (filename.includes('/') || filename.includes('\\')) return null;

  const base = path.basename(filename);
  if (!base || base === '.' || base === '..' || base !== filename) {
    return null;
  }

  const baseDir = path.resolve(getUnitAttachmentsDir());
  const resolved = path.resolve(baseDir, base);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }

  return resolved;
}

export function sanitizeDownloadFilename(name: string, fallbackExt: string): string {
  const normalizedExt = fallbackExt.startsWith('.')
    ? fallbackExt.toLowerCase()
    : fallbackExt
      ? `.${fallbackExt.toLowerCase()}`
      : '';

  const ascii = (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w.\- ]+/g, '_')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');

  const safeBase = ascii || 'documento';
  if (normalizedExt && !safeBase.toLowerCase().endsWith(normalizedExt)) {
    return `${safeBase}${normalizedExt}`;
  }
  return safeBase;
}

export function getMimeTypeForExtension(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_TYPE_BY_EXTENSION[ext] || 'application/octet-stream';
}

export function canViewUnitAttachment(
  viewer: { role?: string | null; unitId?: string | null } | null | undefined,
  attachment: { unitId: string; visibleToResident: boolean }
): boolean {
  if (!viewer) return false;
  if (viewer.role === 'admin') return true;
  return Boolean(
    viewer.unitId &&
      viewer.unitId === attachment.unitId &&
      attachment.visibleToResident
  );
}
