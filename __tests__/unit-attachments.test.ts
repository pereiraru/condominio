import path from 'path';
import {
  buildStoredFilename,
  canViewUnitAttachment,
  getMimeTypeForExtension,
  getUnitAttachmentsDir,
  isAllowedAttachmentExtension,
  isPreviewableAttachment,
  isValidUnitAttachmentCategory,
  resolveSafeAttachmentPath,
  sanitizeDownloadFilename,
} from '@/lib/unitAttachments';

describe('Unit attachment access control & helpers', () => {
  describe('canViewUnitAttachment', () => {
    const attachmentVisible = { unitId: 'unit-6d', visibleToResident: true };
    const attachmentHidden = { unitId: 'unit-6d', visibleToResident: false };

    it('denies unauthenticated or null viewer', () => {
      expect(canViewUnitAttachment(null, attachmentVisible)).toBe(false);
      expect(canViewUnitAttachment(undefined, attachmentVisible)).toBe(false);
    });

    it('allows admin to view both visible and hidden attachments on any unit', () => {
      const admin = { role: 'admin', unitId: null };
      expect(canViewUnitAttachment(admin, attachmentVisible)).toBe(true);
      expect(canViewUnitAttachment(admin, attachmentHidden)).toBe(true);
    });

    it('allows resident of the same unit to view visible attachments', () => {
      const resident6D = { role: 'user', unitId: 'unit-6d' };
      expect(canViewUnitAttachment(resident6D, attachmentVisible)).toBe(true);
    });

    it('blocks resident of the same unit from hidden admin-only attachments', () => {
      const resident6D = { role: 'user', unitId: 'unit-6d' };
      expect(canViewUnitAttachment(resident6D, attachmentHidden)).toBe(false);
    });

    it('blocks resident of another unit from viewing attachments of 6D', () => {
      const resident5E = { role: 'user', unitId: 'unit-5e' };
      expect(canViewUnitAttachment(resident5E, attachmentVisible)).toBe(false);
      expect(canViewUnitAttachment(resident5E, attachmentHidden)).toBe(false);
    });
  });

  describe('resolveSafeAttachmentPath', () => {
    it('resolves a normal stored filename inside data/unit-attachments', () => {
      const resolved = resolveSafeAttachmentPath('unit-6d-123456-abcdef.pdf');
      expect(resolved).toBe(
        path.resolve(getUnitAttachmentsDir(), 'unit-6d-123456-abcdef.pdf')
      );
    });

    it('rejects path traversal and directory separators', () => {
      expect(resolveSafeAttachmentPath('../secret.pdf')).toBeNull();
      expect(resolveSafeAttachmentPath('../../etc/passwd')).toBeNull();
      expect(resolveSafeAttachmentPath('/etc/passwd')).toBeNull();
      expect(resolveSafeAttachmentPath('subdir/file.pdf')).toBeNull();
      expect(resolveSafeAttachmentPath('subdir\\file.pdf')).toBeNull();
      expect(resolveSafeAttachmentPath('.')).toBeNull();
      expect(resolveSafeAttachmentPath('..')).toBeNull();
      expect(resolveSafeAttachmentPath('')).toBeNull();
    });
  });

  describe('file validation & metadata helpers', () => {
    it('validates allowed extensions', () => {
      expect(isAllowedAttachmentExtension('acordo.pdf')).toBe(true);
      expect(isAllowedAttachmentExtension('COMPROVATIVO.JPG')).toBe(true);
      expect(isAllowedAttachmentExtension('tabela.xlsx')).toBe(true);
      expect(isAllowedAttachmentExtension('script.sh')).toBe(false);
      expect(isAllowedAttachmentExtension('payload.html')).toBe(false);
      expect(isAllowedAttachmentExtension('noextension')).toBe(false);
    });

    it('identifies previewable PDF and image attachments', () => {
      expect(isPreviewableAttachment('acordo.pdf')).toBe(true);
      expect(isPreviewableAttachment('foto.jpeg')).toBe(true);
      expect(isPreviewableAttachment('doc.docx')).toBe(false);
      expect(isPreviewableAttachment('unknown.bin', 'application/pdf')).toBe(true);
      expect(isPreviewableAttachment('script.txt', 'text/plain')).toBe(false);
    });

    it('validates attachment categories', () => {
      expect(isValidUnitAttachmentCategory('payment_agreement')).toBe(true);
      expect(isValidUnitAttachmentCategory('notice')).toBe(true);
      expect(isValidUnitAttachmentCategory('receipt')).toBe(true);
      expect(isValidUnitAttachmentCategory('legal')).toBe(true);
      expect(isValidUnitAttachmentCategory('other')).toBe(true);
      expect(isValidUnitAttachmentCategory('invalid_cat')).toBe(false);
    });

    it('sanitizes download filenames to safe ASCII with fallback extension', () => {
      expect(
        sanitizeDownloadFilename('Acordo de Pagamento — Fração 6D', '.pdf')
      ).toBe('Acordo_de_Pagamento_Fracao_6D.pdf');
      expect(sanitizeDownloadFilename('recibo.pdf', '.pdf')).toBe('recibo.pdf');
      expect(sanitizeDownloadFilename('///', '.pdf')).toBe('documento.pdf');
    });

    it('builds safe stored filenames and maps mime types', () => {
      const generated = buildStoredFilename('cml24ruwo/..', 'Acordo 6D.PDF');
      expect(generated).toMatch(/^unit-cml24ruwo-\d+-[a-f0-9]{12}\.pdf$/);
      expect(getMimeTypeForExtension(generated)).toBe('application/pdf');
      expect(getMimeTypeForExtension('unknown.xyz')).toBe('application/octet-stream');
    });
  });
});
