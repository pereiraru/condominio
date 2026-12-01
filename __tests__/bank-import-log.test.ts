import {
  formatBankImportLogText,
  safeParseJsonArray,
  serializeBankImportLog,
  type BankImportLogDbRow,
} from '@/lib/bankImportLogHelpers';

describe('bankImportLogHelpers', () => {
  it('safeParseJsonArray parses valid arrays and safely falls back on malformed JSON', () => {
    expect(safeParseJsonArray<string>('["a","b"]')).toEqual(['a', 'b']);
    expect(safeParseJsonArray<string>('not-json')).toEqual([]);
    expect(safeParseJsonArray<string>('{"a":1}')).toEqual([]);
    expect(safeParseJsonArray<string>(null)).toEqual([]);
  });

  it('serializeBankImportLog converts Prisma row with valid and invalid JSON payloads', () => {
    const row: BankImportLogDbRow = {
      id: 'log-1',
      fileName: 'extrato-2026-11.csv',
      format: 'csv',
      phase: 'commit',
      status: 'partial',
      actorName: 'Admin',
      actorEmail: 'admin@condominio.local',
      totalRows: 25,
      importedCount: 7,
      duplicateCount: 18,
      updatedCount: 0,
      allocatedCount: 8,
      reconciledInvoicesCount: 1,
      mappingsSavedCount: 0,
      errorCount: 1,
      latestBalance: 2787.94,
      savingsBalance: 6546.44,
      summaryMessage: 'Sucesso: 7 nova(s) transação(ões).',
      errorsJson: JSON.stringify(['Linha 12: aviso de teste']),
      warningsJson: 'malformed-json',
      detailsJson: JSON.stringify([
        {
          date: '2026-11-30',
          description: 'DD-ENDESA ENERGIA',
          amount: -136.44,
          entity: 'Endesa Energia',
          allocations: ['2026-11: -136.44€'],
          invoiceNumber: '26110310121914499',
        },
      ]),
      createdAt: new Date('2026-12-01T14:40:00.000Z'),
    };

    const serialized = serializeBankImportLog(row);
    expect(serialized.createdAt).toBe('2026-12-01T14:40:00.000Z');
    expect(serialized.errors).toEqual(['Linha 12: aviso de teste']);
    expect(serialized.warnings).toEqual([]);
    expect(serialized.details).toHaveLength(1);
    expect(serialized.details[0].invoiceNumber).toBe('26110310121914499');
  });

  it('formatBankImportLogText includes counters, errors, warnings, and row details', () => {
    const text = formatBankImportLogText({
      id: 'log-2',
      fileName: 'extrato.csv',
      format: 'csv',
      phase: 'commit',
      status: 'error',
      actorName: 'Rui',
      actorEmail: null,
      totalRows: 10,
      importedCount: 2,
      duplicateCount: 8,
      updatedCount: 0,
      allocatedCount: 2,
      reconciledInvoicesCount: 0,
      mappingsSavedCount: 1,
      errorCount: 1,
      latestBalance: 1500,
      savingsBalance: 6000,
      summaryMessage: 'Importação com erro na linha 4',
      errors: ['Alocação inválida na linha 4'],
      warnings: ['Saldo inicial difere em 10.00€'],
      details: [
        {
          date: '2026-11-23',
          description: 'TR-IPS-MIGUEL',
          amount: 45,
          entity: 'Fração 3E',
          allocations: ['2026-11: 45.00€'],
          invoiceNumber: null,
        },
      ],
      createdAt: '2026-12-01T14:40:00.000Z',
    });

    expect(text).toContain('Ficheiro: extrato.csv (CSV)');
    expect(text).toContain('Estado: ERROR');
    expect(text).toContain('Saldo Corrente Final: 1500.00 EUR');
    expect(text).toContain('1. Alocação inválida na linha 4');
    expect(text).toContain('1. Saldo inicial difere em 10.00€');
    expect(text).toContain('2026-11-23 | TR-IPS-MIGUEL | +45.00 EUR | Fração 3E | Aloc: 2026-11: 45.00€');
  });
});
