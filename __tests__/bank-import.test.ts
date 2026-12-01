/** @jest-environment node */

import iconv from 'iconv-lite';
import * as XLSX from 'xlsx';
import {
  parseBankExtractFile,
  parseAmount,
  cleanDescription,
} from '@/lib/bankImportParser';
import {
  findMatchingExistingTransaction,
  matchTransactionEntity,
  simulateBatchAllocations,
  computeMonthlySnapshotsFromRows,
  computeSavingsUpdatesFromRows,
  planCurrentAccountSnapshotActions,
  planSavingsAccountSnapshotActions,
} from '@/lib/bankImportEngine';
import type {
  CreditorSnapshot,
  DescriptionMappingSnapshot,
  ExistingTxRecord,
  PendingInvoiceSnapshot,
  PreviewRowItem,
  UnitLedgerSnapshot,
} from '@/lib/bankImportTypes';

function makeBaseUnits(): UnitLedgerSnapshot[] {
  const stdFees = [
    { amount: 37.5, effectiveFrom: '2024-01', effectiveTo: '2024-05' },
    { amount: 45.0, effectiveFrom: '2024-06', effectiveTo: null },
  ];

  // Fill 2024-01..2026-10 as paid for units that are up to date
  const paidThrough202610: Record<string, number> = {};
  for (let y = 2024; y <= 2026; y++) {
    const maxM = y === 2026 ? 10 : 12;
    for (let m = 1; m <= maxM; m++) {
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      paidThrough202610[ym] = y === 2024 && m <= 5 ? 37.5 : 45.0;
    }
  }

  return [
    {
      id: 'u-5d',
      code: '5D',
      monthlyFee: 45,
      feeHistory: stdFees,
      extraCharges: [],
      owners: [
        {
          id: 'o-luis',
          name: 'Luís António Caeiro Dias',
          startMonth: '2024-01',
          endMonth: null,
          previousDebt: 0,
        },
      ],
      basePaidByMonth: { ...paidThrough202610 },
      extraPaidByKey: {},
      prevDebtPaid: 0,
    },
    {
      id: 'u-rce',
      code: 'RCE',
      monthlyFee: 45,
      feeHistory: stdFees,
      extraCharges: [],
      owners: [
        {
          id: 'o-marisia',
          name: 'Marisia Conceição Quint',
          startMonth: '2024-01',
          endMonth: null,
          previousDebt: 1636.13,
        },
      ],
      basePaidByMonth: { ...paidThrough202610 },
      extraPaidByKey: {},
      prevDebtPaid: 165.0,
    },
    {
      id: 'u-6d',
      code: '6D',
      monthlyFee: 45,
      feeHistory: stdFees,
      extraCharges: [],
      owners: [
        {
          id: 'o-claudia',
          name: 'Claudia Rute Nunes Carrico',
          startMonth: '2024-01',
          endMonth: null,
          previousDebt: 2149.85,
        },
      ],
      basePaidByMonth: {
        '2024-01': 37.5,
        '2024-02': 37.5,
        '2024-03': 37.5,
      },
      extraPaidByKey: {},
      prevDebtPaid: 0,
    },
    {
      id: 'u-2d',
      code: '2D',
      monthlyFee: 45,
      feeHistory: stdFees,
      extraCharges: [],
      owners: [
        {
          id: 'o-cesar-2d',
          name: 'Cesar David Santos Sa',
          startMonth: '2024-01',
          endMonth: '2024-08',
          previousDebt: 0,
        },
        {
          id: 'o-neide',
          name: 'Neide Patricia Henriques So',
          startMonth: '2024-09',
          endMonth: null,
          previousDebt: 0,
        },
      ],
      basePaidByMonth: { ...paidThrough202610 },
      extraPaidByKey: {},
      prevDebtPaid: 0,
    },
    {
      id: 'u-2e',
      code: '2E',
      monthlyFee: 45,
      feeHistory: stdFees,
      extraCharges: [],
      owners: [
        {
          id: 'o-cesar-2e',
          name: 'Cesar David Santos Sa',
          startMonth: '2024-01',
          endMonth: '2025-02',
          previousDebt: 0,
        },
        {
          id: 'o-nuno',
          name: 'Nuno Filipe Santos Barr',
          startMonth: '2025-03',
          endMonth: null,
          previousDebt: 0,
        },
      ],
      basePaidByMonth: { ...paidThrough202610 },
      extraPaidByKey: {},
      prevDebtPaid: 0,
    },
    {
      id: 'u-garagem',
      code: 'Garagem',
      monthlyFee: 45,
      feeHistory: stdFees,
      extraCharges: [],
      owners: [
        {
          id: 'o-manuel',
          name: 'Manuel Rocha Rodrigues',
          startMonth: '2024-01',
          endMonth: null,
          previousDebt: 0,
        },
      ],
      basePaidByMonth: { ...paidThrough202610 },
      extraPaidByKey: {},
      prevDebtPaid: 0,
    },
  ];
}

function makeCreditors(): CreditorSnapshot[] {
  return [
    {
      id: 'c-otis',
      name: 'Otis Elevadores',
      category: 'elevator',
      isFixed: true,
      amountDue: 118.42,
      feeHistory: [
        { amount: 218.92, effectiveFrom: '2024-01', effectiveTo: '2025-10' },
        { amount: 110.68, effectiveFrom: '2025-11', effectiveTo: '2026-10' },
      ],
    },
    {
      id: 'c-endesa',
      name: 'Endesa Energia',
      category: 'electricity',
      isFixed: false,
      amountDue: 150.0,
      feeHistory: [],
    },
    {
      id: 'c-bank',
      name: 'Despesas Bancárias',
      category: 'bank_fee',
      isFixed: false,
      amountDue: 9.0,
      feeHistory: [],
    },
    {
      id: 'c-savings',
      name: 'Conta Poupança',
      category: 'savings',
      isFixed: false,
      amountDue: 60.0,
      feeHistory: [],
    },
  ];
}

describe('Bank extract parser', () => {
  it('parses Windows-1252 CSV with garbled PT characters and quoted Portuguese amounts', () => {
    const csvText = [
      '"DATA OPERAÇÃO","DATA VALOR","DESCRIÇÃO","IMPORTÂNCIA","MOEDA","SALDO CONTABILÍSTICO","MOEDA"',
      '"2026-11-01","2026-11-01","TRF.DE LU¿S ANTøNIO CAEIRO DIA","45,00","EUR","2.414,24","EUR"',
      '"2026-11-05","2026-11-05","TRF.DE MARISIA CONCEI¸¶O QUINT","50,00","EUR","2.464,24","EUR"',
      '"2026-11-11","2026-11-11","DD-OTIS-ELEVADORES            ","-118,42","EUR","2.345,82","EUR"',
      '"2026-11-14","2026-11-14","SOLU¸¶O E.CONDOM¿NIO          ","-9,00","EUR","2.336,82","EUR"',
    ].join('\r\n');
    const buf = iconv.encode(csvText, 'win1252');

    const res = parseBankExtractFile(buf, 'extrato.CSV');
    expect(res.format).toBe('csv');
    expect(res.dateOrder).toBe('iso');
    expect(res.wasReversed).toBe(false);
    expect(res.parseErrors).toHaveLength(0);
    expect(res.balanceChainCheck.verified).toBe(true);
    expect(res.balanceChainCheck.checkedLinks).toBe(3);
    expect(res.rows).toHaveLength(4);
    expect(res.rows[0].description).toBe('TRF.DE LUÍS ANTÓNIO CAEIRO DIA');
    expect(res.rows[1].description).toBe('TRF.DE MARISIA CONCEIÇÃO QUINT');
    expect(res.rows[3].description).toBe('SOLUÇÃO E.CONDOMÍNIO');
    expect(res.rows[2].amount).toBe(-118.42);
    expect(res.rows[2].balance).toBe(2345.82);
  });

  it('parses tab-separated TXT with M/D/YY dates and multi-dot/PT numbers', () => {
    const txt = [
      'DATA MOVIMENTO\tDATA OPERAÇÃO\tDESCRIÇÃO\tIMPORTÂNCIA\tMOEDA\tSALDO CONTABILÍSTICO\tMOEDA',
      '2/5/24\t2/5/24\tTRF.DE MARISIA CONCEI¸¶O QUINT\t"50,00"\tEUR\t"917,56"\tEUR',
      '2/5/24\t2/5/24\tSP-30003908685 ENDESA ENERGIA \t"-114,08"\tEUR\t"803,48"\tEUR',
    ].join('\r\n');
    const buf = iconv.encode(txt, 'win1252');

    const res = parseBankExtractFile(buf, 'extract.txt');
    expect(res.format).toBe('txt');
    expect(res.dateOrder).toBe('mdy');
    expect(res.rows[0].date).toBe('2024-02-05');
    expect(res.rows[1].amount).toBe(-114.08);
    expect(res.balanceChainCheck.verified).toBe(true);
    expect(parseAmount('1.193.54')).toBe(1193.54);
    expect(cleanDescription('EMISS¶O EXTR. CONTA-2025-01-31')).toBe('EMISSÃO EXTR. CONTA-2025-01-31');
  });

  it('parses in-memory XLSX and auto-detects European DD/MM/YYYY dates', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['DATA MOVIMENTO', 'DATA VALOR', 'DESCRIÇÃO', 'IMPORTÂNCIA', 'SALDO CONTABILÍSTICO'],
      ['05/11/2026', '05/11/2026', 'TRF.DE HUGO TAVARES MARTINS', '45,00', '1.045,00'],
      ['25/11/2026', '25/11/2026', 'DD-ENDESA ENERGIA', '-145,00', '900,00'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const res = parseBankExtractFile(buf, 'extract.xlsx');
    expect(res.format).toBe('xlsx');
    expect(res.dateOrder).toBe('dmy');
    expect(res.rows[0].date).toBe('2026-11-05');
    expect(res.rows[1].date).toBe('2026-11-25');
    expect(res.balanceChainCheck.verified).toBe(true);
  });

  it('auto-reverses reverse-chronological files and flags balance chain mismatches', () => {
    const reverseCsv = [
      '"DATA OPERAÇÃO","DATA VALOR","DESCRIÇÃO","IMPORTÂNCIA","MOEDA","SALDO CONTABILÍSTICO","MOEDA"',
      '"2026-11-05","2026-11-05","TR-MARTA","45,00","EUR","1.085,00","EUR"',
      '"2026-11-03","2026-11-03","DD-OTIS","-100,00","EUR","1.040,00","EUR"',
      '"2026-11-01","2026-11-01","TR-LUIS","45,00","EUR","1.140,00","EUR"',
    ].join('\n');
    const resRev = parseBankExtractFile(Buffer.from(reverseCsv, 'utf8'), 'rev.csv');
    expect(resRev.wasReversed).toBe(true);
    expect(resRev.rows.map((r) => r.date)).toEqual(['2026-11-01', '2026-11-03', '2026-11-05']);
    expect(resRev.balanceChainCheck.verified).toBe(true);

    const brokenCsv = [
      '"DATA OPERAÇÃO","DATA VALOR","DESCRIÇÃO","IMPORTÂNCIA","MOEDA","SALDO CONTABILÍSTICO","MOEDA"',
      '"2026-11-01","2026-11-01","TR-LUIS","45,00","EUR","1.045,00","EUR"',
      '"2026-11-03","2026-11-03","DD-OTIS","-100,00","EUR","900,00","EUR"', // expected 945.00
    ].join('\n');
    const resBroken = parseBankExtractFile(Buffer.from(brokenCsv, 'utf8'), 'broken.csv');
    expect(resBroken.balanceChainCheck.verified).toBe(false);
    expect(resBroken.balanceChainCheck.mismatches).toHaveLength(1);
    expect(resBroken.balanceChainCheck.mismatches[0].expectedBalance).toBe(945);
    expect(resBroken.balanceChainCheck.mismatches[0].diff).toBe(-45);
  });

  it('auto-detects TAB delimiters for both .csv and .tsv Montepio extracts', () => {
    const tsvText = [
      'DATA MOVIMENTO\tDATA OPERAÇÃO\tDESCRIÇÃO\tIMPORTÂNCIA\tMOEDA\tSALDO CONTABILÍSTICO\tMOEDA',
      '2026-11-01\t2026-11-01\tTRF.DE LU¿S ANTøNIO CAEIRO DIA\t45,00\tEUR\t2.414,24\tEUR',
      '2026-11-05\t2026-11-05\tTRF.DE MARISIA CONCEI¸¶O QUINT\t50,00\tEUR\t2.464,24\tEUR',
      '2026-11-14\t2026-11-14\tSOLU¸¶O E.CONDOM¿NIO          \t-9,00\tEUR\t2.455,24\tEUR',
    ].join('\n');
    const buf = Buffer.from(tsvText, 'utf8');

    const resCsv = parseBankExtractFile(buf, 'extrato-2026-11.csv');
    expect(resCsv.format).toBe('csv');
    expect(resCsv.dateOrder).toBe('iso');
    expect(resCsv.parseErrors).toHaveLength(0);
    expect(resCsv.balanceChainCheck.verified).toBe(true);
    expect(resCsv.balanceChainCheck.checkedLinks).toBe(2);
    expect(resCsv.rows.map((r) => r.description)).toEqual([
      'TRF.DE LUÍS ANTÓNIO CAEIRO DIA',
      'TRF.DE MARISIA CONCEIÇÃO QUINT',
      'SOLUÇÃO E.CONDOMÍNIO',
    ]);

    const resTsv = parseBankExtractFile(buf, 'extrato-2026-11.tsv');
    expect(resTsv.format).toBe('tsv');
    expect(resTsv.dateOrder).toBe('iso');
    expect(resTsv.parseErrors).toHaveLength(0);
    expect(resTsv.balanceChainCheck.verified).toBe(true);
    expect(resTsv.rows).toHaveLength(3);
  });
});

describe('1-to-1 duplicate detection', () => {
  it('handles same-day identical LEV.ATM pairs 1-to-1 and matches edited descriptions via balance', () => {
    const incomingA = {
      date: '2026-10-01',
      amount: -200,
      description: 'LEV.ATM 8887',
      balance: 2100.0,
    };
    const incomingB = {
      date: '2026-10-01',
      amount: -200,
      description: 'LEV.ATM 8887',
      balance: 1900.0,
    };

    // 0 in DB -> both new
    const consumed0 = new Set<string>();
    expect(findMatchingExistingTransaction(incomingA, [], consumed0)).toBeNull();
    expect(findMatchingExistingTransaction(incomingB, [], consumed0)).toBeNull();

    // 1 in DB (without balance) -> 1 dup, 1 new
    const dbOneNoBal: ExistingTxRecord[] = [
      {
        id: 'tx-1',
        date: '2026-10-01',
        amount: -200,
        description: 'LEV.ATM 8887',
        balance: null,
        unitId: 'c-atm',
        creditorId: null,
        category: null,
        hasAllocations: true,
      },
    ];
    const consumed1 = new Set<string>();
    expect(findMatchingExistingTransaction(incomingA, dbOneNoBal, consumed1)?.id).toBe('tx-1');
    expect(findMatchingExistingTransaction(incomingB, dbOneNoBal, consumed1)).toBeNull();

    // 2 in DB (with edited descriptions & exact balances) -> both matched 1-to-1
    const dbTwoEdited: ExistingTxRecord[] = [
      {
        id: 'tx-a',
        date: '2026-10-01',
        amount: -200,
        description: 'LEV.ATM 8887 - Limpeza 2026',
        balance: 2100.0,
        unitId: null,
        creditorId: 'c-luar',
        category: 'cleaning',
        hasAllocations: true,
      },
      {
        id: 'tx-b',
        date: '2026-10-01',
        amount: -200,
        description: 'LEV.ATM 8887 - Limpeza 2026',
        balance: 1900.0,
        unitId: null,
        creditorId: 'c-luar',
        category: 'cleaning',
        hasAllocations: true,
      },
    ];
    const consumed2 = new Set<string>();
    expect(findMatchingExistingTransaction(incomingA, dbTwoEdited, consumed2)?.id).toBe('tx-a');
    expect(findMatchingExistingTransaction(incomingB, dbTwoEdited, consumed2)?.id).toBe('tx-b');

    // Never collide when both non-null balances differ
    const consumedDiff = new Set<string>();
    expect(
      findMatchingExistingTransaction(
        { date: '2026-10-01', amount: -200, description: 'LEV.ATM 8887', balance: 1700.0 },
        dbTwoEdited,
        consumedDiff
      )
    ).toBeNull();
  });
});

describe('Entity matching & disambiguation', () => {
  it('respects longest mapping precedence, accent-insensitive mappings, and multi-unit owner tenure', () => {
    const units = makeBaseUnits();
    const creditors = makeCreditors();
    const mappings: DescriptionMappingSnapshot[] = [
      { id: 'm1', pattern: 'LUIS', unitId: 'u-6d', creditorId: null },
      { id: 'm2', pattern: 'LUÍS ANTÓNIO CAEIRO', unitId: 'u-5d', creditorId: null },
    ];

    // Longest pattern wins + accent-insensitive matching
    const mLuis = matchTransactionEntity({
      description: 'TRF.DE LUIS ANTONIO CAEIRO DIA',
      amount: 45,
      date: '2026-11-01',
      mappings,
      units,
      creditors,
    });
    expect(mLuis.unitId).toBe('u-5d');
    expect(mLuis.matchSource).toBe('mapping');

    // Built-in creditor pattern
    const mOtis = matchTransactionEntity({
      description: 'DD-OTIS-ELEVADORES',
      amount: -118.42,
      date: '2026-11-11',
      mappings: [],
      units,
      creditors,
    });
    expect(mOtis.creditorId).toBe('c-otis');
    expect(mOtis.type).toBe('expense');

    // Multi-unit owner (Cesar was on 2D until 2024-08 and on 2E until 2025-02):
    // In 2024-11 only 2E is inside Cesar's period!
    const mCesar = matchTransactionEntity({
      description: 'TR-CESAR DAVID SANTOS SA',
      amount: 45,
      date: '2024-11-10',
      mappings: [],
      units,
      creditors,
    });
    expect(mCesar.unitId).toBe('u-2e');
    expect(mCesar.confidence).toBe('medium');

    // In 2024-05 BOTH 2D and 2E are inside Cesar's period -> low confidence ambiguity
    const mCesarAmbig = matchTransactionEntity({
      description: 'TR-CESAR DAVID SANTOS SA',
      amount: 45,
      date: '2024-05-10',
      mappings: [],
      units,
      creditors,
    });
    expect(mCesarAmbig.confidence).toBe('low');
  });
});

describe('Batch allocation & anomaly simulation', () => {
  function makePreviewItem(partial: Partial<PreviewRowItem> & { tempId: string; date: string; description: string; amount: number }): PreviewRowItem {
    return {
      rowIndex: 1,
      status: 'new',
      valueDate: partial.date,
      balance: null,
      include: true,
      type: partial.amount > 0 ? 'payment' : 'expense',
      category: partial.unitId ? 'monthly_fee' : null,
      unitId: null,
      creditorId: null,
      matchedOwnerId: null,
      matchSource: 'manual',
      confidence: 'high',
      allocations: [],
      matchedInvoice: null,
      reconcileInvoice: false,
      suggestedMappingPattern: null,
      saveMapping: false,
      warnings: [],
      ...partial,
    };
  }

  it('allocates exact month, RCE surplus to PREV-DEBT, 6D FIFO to oldest month without PREV-DEBT, and Garagem lump sum', () => {
    const units = makeBaseUnits();
    const unitLedgers = Object.fromEntries(units.map((u) => [u.id, u]));
    const creditors = makeCreditors();

    const items: PreviewRowItem[] = [
      // Exact month payment for 5D
      makePreviewItem({
        tempId: '1',
        rowIndex: 1,
        date: '2026-11-01',
        description: 'TRF.DE LUÍS ANTÓNIO',
        amount: 45,
        unitId: 'u-5d',
      }),
      // Marisia RCE: 45 EUR for 2026-11 + 5 EUR to PREV-DEBT
      makePreviewItem({
        tempId: '2',
        rowIndex: 2,
        date: '2026-11-05',
        description: 'TRF.DE MARISIA CONCEIÇÃO',
        amount: 50,
        unitId: 'u-rce',
      }),
      // Claudia 6D: unpaid from 2024-04 -> allocates 37.50 to 2024-04, zero PREV-DEBT
      makePreviewItem({
        tempId: '3',
        rowIndex: 3,
        date: '2026-11-06',
        description: 'TR-CLAUDIA RUTE',
        amount: 37.5,
        unitId: 'u-6d',
      }),
      // Garagem lump sum 450 EUR -> 10 sequential months starting 2026-11
      makePreviewItem({
        tempId: '4',
        rowIndex: 4,
        date: '2026-11-10',
        description: 'TR-MANUEL ROCHA RODRIGUES',
        amount: 450,
        unitId: 'u-garagem',
      }),
      // Same unit second payment in same batch (5D pays 2026-12 early in Nov)
      makePreviewItem({
        tempId: '5',
        rowIndex: 5,
        date: '2026-11-28',
        description: 'TRF.DE LUÍS ANTÓNIO',
        amount: 45,
        unitId: 'u-5d',
      }),
    ];

    const simulated = simulateBatchAllocations({
      items,
      unitLedgers,
      creditors,
      pendingInvoices: [],
    });

    // 5D first payment -> 2026-11
    expect(simulated[0].allocations).toEqual([
      { month: '2026-11', amount: 45, extraChargeId: null },
    ]);

    // RCE -> 2026-11 (45) + PREV-DEBT (5) with info badge and NO warning
    expect(simulated[1].allocations).toEqual([
      { month: '2026-11', amount: 45, extraChargeId: null },
      { month: 'PREV-DEBT', amount: 5, extraChargeId: null, label: 'Dívida Anterior' },
    ]);
    expect(simulated[1].warnings.some((w) => w.code === 'prev_debt_applied')).toBe(true);
    expect(simulated[1].warnings.some((w) => w.code === 'unusual_unit_amount')).toBe(false);

    // 6D -> 2024-04 (37.50), NO PREV-DEBT, flagged past month + unusual amount
    expect(simulated[2].allocations).toEqual([
      { month: '2024-04', amount: 37.5, extraChargeId: null },
    ]);
    expect(simulated[2].warnings.some((w) => w.code === 'allocated_to_past_month')).toBe(true);
    expect(simulated[2].warnings.some((w) => w.code === 'unusual_unit_amount')).toBe(true);

    // Garagem -> 10 months starting 2026-11 through 2027-08
    expect(simulated[3].allocations).toHaveLength(10);
    expect(simulated[3].allocations[0].month).toBe('2026-11');
    expect(simulated[3].allocations[9].month).toBe('2027-08');

    // 5D second payment in same batch rolls cleanly onto 2026-12 without colliding with 2026-11
    expect(simulated[4].allocations).toEqual([
      { month: '2026-12', amount: 45, extraChargeId: null },
    ]);
  });

  it('allocates base fee + ExtraCharge (global & unit-specific) in combined and separate payments', () => {
    const units = makeBaseUnits();
    const u5d = units.find((u) => u.id === 'u-5d')!;
    u5d.extraCharges = [
      {
        id: 'ex-global',
        description: 'Telhado',
        amount: 25,
        effectiveFrom: '2026-11',
        effectiveTo: '2026-11',
        unitId: null,
      },
      {
        id: 'ex-unit',
        description: 'Comando Garagem',
        amount: 15,
        effectiveFrom: '2026-11',
        effectiveTo: '2026-11',
        unitId: 'u-5d',
      },
    ];
    const unitLedgers = { 'u-5d': u5d };

    // Case 1: Combined single payment 85 EUR (45 + 25 + 15)
    const combined = simulateBatchAllocations({
      items: [
        makePreviewItem({
          tempId: 'ex1',
          date: '2026-11-05',
          description: 'LUÍS ANTÓNIO',
          amount: 85,
          unitId: 'u-5d',
        }),
      ],
      unitLedgers,
      creditors: [],
      pendingInvoices: [],
    });
    expect(combined[0].allocations).toEqual([
      { month: '2026-11', amount: 45, extraChargeId: null },
      { month: '2026-11', amount: 25, extraChargeId: 'ex-global', label: 'Telhado' },
      { month: '2026-11', amount: 15, extraChargeId: 'ex-unit', label: 'Comando Garagem' },
    ]);

    // Case 2: Split payment (45 EUR first, then 40 EUR extra-only)
    const split = simulateBatchAllocations({
      items: [
        makePreviewItem({
          tempId: 'sp1',
          rowIndex: 1,
          date: '2026-11-01',
          description: 'LUÍS ANTÓNIO',
          amount: 45,
          unitId: 'u-5d',
        }),
        makePreviewItem({
          tempId: 'sp2',
          rowIndex: 2,
          date: '2026-11-10',
          description: 'LUÍS ANTÓNIO EXTRA',
          amount: 40,
          unitId: 'u-5d',
        }),
      ],
      unitLedgers,
      creditors: [],
      pendingInvoices: [],
    });
    expect(split[0].allocations).toEqual([
      { month: '2026-11', amount: 45, extraChargeId: null },
    ]);
    expect(split[1].allocations).toEqual([
      { month: '2026-11', amount: 25, extraChargeId: 'ex-global', label: 'Telhado' },
      { month: '2026-11', amount: 15, extraChargeId: 'ex-unit', label: 'Comando Garagem' },
    ]);
  });

  it('flags fixed creditor price mismatch and matches pending SupplierInvoice within ±45 days', () => {
    const creditors = makeCreditors();
    const pendingInvoices: PendingInvoiceSnapshot[] = [
      {
        id: 'inv-endesa',
        creditorId: 'c-endesa',
        invoiceNumber: 'FT-2026-99',
        description: 'Eletricidade Nov',
        date: '2026-11-15',
        amountDue: 136.44,
      },
    ];

    const simulated = simulateBatchAllocations({
      items: [
        // Otis price jumped from 110.68 (effective through 2026-10) -> wait, in 2026-10 expected is 110.68
        makePreviewItem({
          tempId: 'ot-1',
          rowIndex: 1,
          date: '2026-10-13',
          description: 'DD-OTIS-ELEVADORES',
          amount: -118.42,
          type: 'expense',
          category: 'elevator',
          creditorId: 'c-otis',
        }),
        // Endesa matches pending invoice 136.44 within 45 days
        makePreviewItem({
          tempId: 'en-1',
          rowIndex: 2,
          date: '2026-11-28',
          description: 'DD-ENDESA ENERGIA',
          amount: -136.44,
          type: 'expense',
          category: 'electricity',
          creditorId: 'c-endesa',
        }),
      ],
      unitLedgers: {},
      creditors,
      pendingInvoices,
    });

    expect(simulated[0].allocations).toEqual([
      { month: '2026-10', amount: -118.42, extraChargeId: null },
    ]);
    expect(simulated[0].warnings.some((w) => w.code === 'creditor_amount_mismatch')).toBe(true);

    expect(simulated[1].matchedInvoice?.id).toBe('inv-endesa');
    expect(simulated[1].reconcileInvoice).toBe(true);
  });
});

describe('Snapshot safety & savings cascades', () => {
  it('never regresses current account snapshot when importing an older extract', () => {
    const snapshots = computeMonthlySnapshotsFromRows([
      { date: '2026-11-05', balance: 2500.0 },
      { date: '2026-11-10', balance: 2450.0 },
    ]);
    expect(snapshots).toEqual([{ month: '2026-11', date: '2026-11-10', balance: 2450 }]);

    const actions = planCurrentAccountSnapshotActions(
      [{ id: 's-nov', month: '2026-11', date: '2026-11-18', balance: 2634.38 }],
      snapshots
    );
    // Incoming date 2026-11-10 < existing 2026-11-18 -> no regression update!
    expect(actions).toHaveLength(0);

    const forwardActions = planCurrentAccountSnapshotActions(
      [{ id: 's-nov', month: '2026-11', date: '2026-11-18', balance: 2634.38 }],
      [{ month: '2026-11', date: '2026-11-30', balance: 2710.0 }]
    );
    expect(forwardActions).toEqual([
      {
        op: 'update',
        id: 's-nov',
        month: '2026-11',
        date: '2026-11-30',
        balance: 2710.0,
        description: 'Saldo final de 2026-11',
      },
    ]);
  });

  it('applies signed savings deltas (-60 adds +60, +100 subtracts 100) and cascades forward on backfill', () => {
    const deltas = computeSavingsUpdatesFromRows([
      { date: '2026-09-01', amount: -60, category: 'savings' },
      { date: '2026-11-01', amount: 100, category: 'savings' }, // withdrawal back to current account
    ]);
    expect(deltas).toEqual([
      { month: '2026-09', date: '2026-09-01', delta: 60 },
      { month: '2026-11', date: '2026-11-01', delta: -100 },
    ]);

    const actions = planSavingsAccountSnapshotActions(
      [
        { id: 'sav-08', month: '2026-08', date: '2026-08-01', balance: 6000 },
        { id: 'sav-10', month: '2026-10', date: '2026-10-01', balance: 6060 },
      ],
      deltas
    );

    expect(actions).toEqual([
      {
        op: 'create',
        month: '2026-09',
        date: '2026-09-01',
        balance: 6060,
        description: 'Saldo mensal 2026-09',
      },
      {
        op: 'update',
        id: 'sav-10',
        month: '2026-10',
        date: '2026-10-01',
        balance: 6120, // cascaded +60 from September backfill!
      },
      {
        op: 'create',
        month: '2026-11',
        date: '2026-11-01',
        balance: 6020, // 6120 - 100 withdrawal
        description: 'Saldo mensal 2026-11',
      },
    ]);
  });
});
