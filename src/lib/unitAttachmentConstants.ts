export interface UnitAttachmentCategoryOption {
  value: 'payment_agreement' | 'notice' | 'receipt' | 'legal' | 'other';
  label: string;
  badgeClass: string;
}

export const UNIT_ATTACHMENT_CATEGORIES: UnitAttachmentCategoryOption[] = [
  {
    value: 'payment_agreement',
    label: 'Acordo de Pagamento',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  {
    value: 'notice',
    label: 'Carta / Aviso',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  {
    value: 'receipt',
    label: 'Recibo / Comprovativo',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  {
    value: 'legal',
    label: 'Processo / Jurídico',
    badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
  },
  {
    value: 'other',
    label: 'Outro',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
];

export const UNIT_ATTACHMENT_CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  UNIT_ATTACHMENT_CATEGORIES.map((c) => [c.value, c.label])
);

export const UNIT_ATTACHMENT_CATEGORY_BADGES: Record<string, string> = Object.fromEntries(
  UNIT_ATTACHMENT_CATEGORIES.map((c) => [c.value, c.badgeClass])
);

export const PREVIEWABLE_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
]);

export function isPreviewableAttachment(filename: string, mimeType?: string): boolean {
  const dotIdx = filename.lastIndexOf('.');
  const ext = dotIdx >= 0 ? filename.slice(dotIdx).toLowerCase() : '';
  if (PREVIEWABLE_EXTENSIONS.has(ext)) {
    return true;
  }
  if (!mimeType) return false;
  return (
    mimeType === 'application/pdf' ||
    mimeType === 'image/png' ||
    mimeType === 'image/jpeg' ||
    mimeType === 'image/webp' ||
    mimeType === 'image/gif'
  );
}
