import { prisma } from '@/lib/prisma';
import {
  formatBankImportLogText,
  safeParseJsonArray,
  serializeBankImportLog,
  type BankImportLogDbRow,
  type BankImportLogEntry,
  type BankImportLogRowDetail,
} from '@/lib/bankImportLogHelpers';

export {
  formatBankImportLogText,
  safeParseJsonArray,
  serializeBankImportLog,
  type BankImportLogDbRow,
  type BankImportLogEntry,
  type BankImportLogRowDetail,
};

export interface RecordBankImportLogInput {
  fileName: string;
  format?: string | null;
  phase: 'preview' | 'commit';
  status: 'success' | 'partial' | 'error';
  actorName?: string | null;
  actorEmail?: string | null;
  totalRows?: number;
  importedCount?: number;
  duplicateCount?: number;
  updatedCount?: number;
  allocatedCount?: number;
  reconciledInvoicesCount?: number;
  mappingsSavedCount?: number;
  errorCount?: number;
  latestBalance?: number | null;
  savingsBalance?: number | null;
  summaryMessage: string;
  errors?: string[];
  warnings?: string[];
  details?: BankImportLogRowDetail[];
}

export async function recordBankImportLog(
  input: RecordBankImportLogInput
): Promise<void> {
  try {
    const errors = input.errors || [];
    const warnings = input.warnings || [];
    const details = input.details || [];

    await prisma.bankImportLog.create({
      data: {
        fileName: input.fileName || 'ficheiro-desconhecido',
        format: input.format ?? null,
        phase: input.phase,
        status: input.status,
        actorName: input.actorName ?? null,
        actorEmail: input.actorEmail ?? null,
        totalRows: input.totalRows ?? 0,
        importedCount: input.importedCount ?? 0,
        duplicateCount: input.duplicateCount ?? 0,
        updatedCount: input.updatedCount ?? 0,
        allocatedCount: input.allocatedCount ?? 0,
        reconciledInvoicesCount: input.reconciledInvoicesCount ?? 0,
        mappingsSavedCount: input.mappingsSavedCount ?? 0,
        errorCount: input.errorCount ?? errors.length,
        latestBalance: input.latestBalance ?? null,
        savingsBalance: input.savingsBalance ?? null,
        summaryMessage: input.summaryMessage,
        errorsJson: JSON.stringify(errors),
        warningsJson: JSON.stringify(warnings),
        detailsJson: JSON.stringify(details),
      },
    });
  } catch (err) {
    console.error('[BankImportLog] Failed to persist import log:', err);
  }
}
