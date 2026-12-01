export interface BankImportLogRowDetail {
  date: string;
  description: string;
  amount: number;
  entity?: string | null;
  allocations: string[];
  invoiceNumber?: string | null;
}

export interface BankImportLogEntry {
  id: string;
  fileName: string;
  format: string | null;
  phase: 'preview' | 'commit' | string;
  status: 'success' | 'partial' | 'error' | string;
  actorName: string | null;
  actorEmail: string | null;
  totalRows: number;
  importedCount: number;
  duplicateCount: number;
  updatedCount: number;
  allocatedCount: number;
  reconciledInvoicesCount: number;
  mappingsSavedCount: number;
  errorCount: number;
  latestBalance: number | null;
  savingsBalance: number | null;
  summaryMessage: string;
  errors: string[];
  warnings: string[];
  details: BankImportLogRowDetail[];
  createdAt: string;
}

export interface BankImportLogDbRow {
  id: string;
  fileName: string;
  format: string | null;
  phase: string;
  status: string;
  actorName: string | null;
  actorEmail: string | null;
  totalRows: number;
  importedCount: number;
  duplicateCount: number;
  updatedCount: number;
  allocatedCount: number;
  reconciledInvoicesCount: number;
  mappingsSavedCount: number;
  errorCount: number;
  latestBalance: number | null;
  savingsBalance: number | null;
  summaryMessage: string;
  errorsJson: string;
  warningsJson: string;
  detailsJson: string;
  createdAt: Date | string;
}

export function safeParseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function serializeBankImportLog(row: BankImportLogDbRow): BankImportLogEntry {
  return {
    id: row.id,
    fileName: row.fileName,
    format: row.format,
    phase: row.phase,
    status: row.status,
    actorName: row.actorName,
    actorEmail: row.actorEmail,
    totalRows: row.totalRows,
    importedCount: row.importedCount,
    duplicateCount: row.duplicateCount,
    updatedCount: row.updatedCount,
    allocatedCount: row.allocatedCount,
    reconciledInvoicesCount: row.reconciledInvoicesCount,
    mappingsSavedCount: row.mappingsSavedCount,
    errorCount: row.errorCount,
    latestBalance: row.latestBalance,
    savingsBalance: row.savingsBalance,
    summaryMessage: row.summaryMessage,
    errors: safeParseJsonArray<string>(row.errorsJson),
    warnings: safeParseJsonArray<string>(row.warningsJson),
    details: safeParseJsonArray<BankImportLogRowDetail>(row.detailsJson),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
  };
}

export function formatBankImportLogText(entry: BankImportLogEntry): string {
  const lines: string[] = [
    `=== LOG DE IMPORTAÇÃO DE EXTRATO ===`,
    `ID: ${entry.id}`,
    `Data/Hora: ${entry.createdAt}`,
    `Ficheiro: ${entry.fileName}${entry.format ? ` (${entry.format.toUpperCase()})` : ''}`,
    `Fase: ${entry.phase === 'commit' ? 'Importação' : 'Pré-análise'}`,
    `Estado: ${entry.status.toUpperCase()}`,
    `Utilizador: ${entry.actorName || entry.actorEmail || 'Administração'}`,
    `Resumo: ${entry.summaryMessage}`,
    ``,
    `Contadores: Total=${entry.totalRows}, Novas=${entry.importedCount}, Alocações=${entry.allocatedCount}, Duplicadas=${entry.duplicateCount}, Saldos Atualizados=${entry.updatedCount}, Faturas=${entry.reconciledInvoicesCount}, Regras=${entry.mappingsSavedCount}, Erros=${entry.errorCount}`,
  ];

  if (entry.latestBalance !== null) {
    lines.push(`Saldo Corrente Final: ${entry.latestBalance.toFixed(2)} EUR`);
  }
  if (entry.savingsBalance !== null) {
    lines.push(`Saldo Poupança: ${entry.savingsBalance.toFixed(2)} EUR`);
  }

  if (entry.errors.length > 0) {
    lines.push('', '--- ERROS ---');
    entry.errors.forEach((err, i) => lines.push(`${i + 1}. ${err}`));
  }

  if (entry.warnings.length > 0) {
    lines.push('', '--- AVISOS ---');
    entry.warnings.forEach((w, i) => lines.push(`${i + 1}. ${w}`));
  }

  if (entry.details.length > 0) {
    lines.push('', '--- MOVIMENTOS IMPORTADOS ---');
    for (const row of entry.details) {
      const amtStr = `${row.amount > 0 ? '+' : ''}${row.amount.toFixed(2)} EUR`;
      const entityStr = row.entity ? ` | ${row.entity}` : '';
      const allocStr = row.allocations.length > 0 ? ` | Aloc: ${row.allocations.join(', ')}` : '';
      const invStr = row.invoiceNumber ? ` | Fatura: ${row.invoiceNumber}` : '';
      lines.push(`${row.date} | ${row.description} | ${amtStr}${entityStr}${allocStr}${invStr}`);
    }
  }

  return lines.join('\n');
}
