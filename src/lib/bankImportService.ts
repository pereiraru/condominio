import { prisma } from '@/lib/prisma';
import type { FeeHistoryRecord, ExtraChargeRecord } from '@/lib/feeHistory';
import { parseBankExtractFile } from '@/lib/bankImportParser';
import {
  computeMonthlySnapshotsFromRows,
  computeSavingsUpdatesFromRows,
  findMatchingExistingTransaction,
  matchTransactionEntity,
  planCurrentAccountSnapshotActions,
  planSavingsAccountSnapshotActions,
  round2,
  simulateBatchAllocations,
} from '@/lib/bankImportEngine';
import type {
  BankImportBalanceUpdate,
  BankImportCommitRequest,
  BankImportCommitResponse,
  BankImportPreviewResponse,
  CreditorSnapshot,
  DescriptionMappingSnapshot,
  ExistingTxRecord,
  ImportWarning,
  OpeningBalanceCheck,
  PendingInvoiceSnapshot,
  PreviewRowItem,
  UnitLedgerSnapshot,
} from '@/lib/bankImportTypes';

export function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function parseIsoDateToUtc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
}

export interface LoadedImportContext {
  unitLedgers: Record<string, UnitLedgerSnapshot>;
  unitsList: UnitLedgerSnapshot[];
  creditors: CreditorSnapshot[];
  mappings: DescriptionMappingSnapshot[];
  pendingInvoices: PendingInvoiceSnapshot[];
}

export async function loadImportContext(): Promise<LoadedImportContext> {
  const [units, extraCharges, creditors, mappings, pendingInvoices, incomeAllocations] =
    await Promise.all([
      prisma.unit.findMany({
        include: {
          feeHistory: { orderBy: { effectiveFrom: 'asc' } },
          owners: { orderBy: { startMonth: 'asc' } },
        },
        orderBy: { code: 'asc' },
      }),
      prisma.extraCharge.findMany(),
      prisma.creditor.findMany({
        include: {
          feeHistory: { orderBy: { effectiveFrom: 'asc' } },
        },
        orderBy: { name: 'asc' },
      }),
      prisma.descriptionMapping.findMany(),
      prisma.supplierInvoice.findMany({
        where: { isPaid: false, transactionId: null },
        orderBy: { date: 'asc' },
      }),
      prisma.transactionMonth.findMany({
        where: { transaction: { amount: { gt: 0 } } },
        select: {
          month: true,
          amount: true,
          extraChargeId: true,
          transaction: { select: { unitId: true } },
        },
      }),
    ]);

  const baseByUnit: Record<string, Record<string, number>> = {};
  const extraByUnit: Record<string, Record<string, number>> = {};
  const prevDebtByUnit: Record<string, number> = {};

  for (const alloc of incomeAllocations) {
    const unitId = alloc.transaction.unitId;
    if (!unitId) continue;
    if (alloc.month === 'PREV-DEBT') {
      prevDebtByUnit[unitId] = round2((prevDebtByUnit[unitId] || 0) + alloc.amount);
    } else if (alloc.extraChargeId) {
      if (!extraByUnit[unitId]) extraByUnit[unitId] = {};
      const key = `${alloc.month}|${alloc.extraChargeId}`;
      extraByUnit[unitId][key] = round2((extraByUnit[unitId][key] || 0) + alloc.amount);
    } else {
      if (!baseByUnit[unitId]) baseByUnit[unitId] = {};
      baseByUnit[unitId][alloc.month] = round2((baseByUnit[unitId][alloc.month] || 0) + alloc.amount);
    }
  }

  const unitLedgers: Record<string, UnitLedgerSnapshot> = {};
  const unitsList: UnitLedgerSnapshot[] = [];

  for (const u of units) {
    const unitExtras: ExtraChargeRecord[] = extraCharges
      .filter((ec) => ec.unitId === null || ec.unitId === u.id)
      .map((ec) => ({
        id: ec.id,
        description: ec.description,
        amount: ec.amount,
        effectiveFrom: ec.effectiveFrom,
        effectiveTo: ec.effectiveTo,
        unitId: ec.unitId,
      }));

    const ledger: UnitLedgerSnapshot = {
      id: u.id,
      code: u.code,
      monthlyFee: u.monthlyFee,
      feeHistory: u.feeHistory.map((fh): FeeHistoryRecord => ({
        amount: fh.amount,
        effectiveFrom: fh.effectiveFrom,
        effectiveTo: fh.effectiveTo,
      })),
      extraCharges: unitExtras,
      owners: u.owners.map((o) => ({
        id: o.id,
        name: o.name,
        startMonth: o.startMonth,
        endMonth: o.endMonth,
        previousDebt: o.previousDebt,
      })),
      basePaidByMonth: baseByUnit[u.id] || {},
      extraPaidByKey: extraByUnit[u.id] || {},
      prevDebtPaid: prevDebtByUnit[u.id] || 0,
    };

    unitLedgers[u.id] = ledger;
    unitsList.push(ledger);
  }

  const creditorSnapshots: CreditorSnapshot[] = creditors.map((c) => ({
    id: c.id,
    name: c.name,
    category: c.category,
    isFixed: c.isFixed,
    amountDue: c.amountDue,
    feeHistory: c.feeHistory.map((fh): FeeHistoryRecord => ({
      amount: fh.amount,
      effectiveFrom: fh.effectiveFrom,
      effectiveTo: fh.effectiveTo,
    })),
  }));

  const mappingSnapshots: DescriptionMappingSnapshot[] = mappings.map((m) => ({
    id: m.id,
    pattern: m.pattern,
    unitId: m.unitId,
    creditorId: m.creditorId,
  }));

  const pendingInvoiceSnapshots: PendingInvoiceSnapshot[] = pendingInvoices.map((inv) => ({
    id: inv.id,
    creditorId: inv.creditorId,
    invoiceNumber: inv.invoiceNumber,
    description: inv.description,
    date: toIsoDate(inv.date),
    amountDue: inv.amountDue,
  }));

  return {
    unitLedgers,
    unitsList,
    creditors: creditorSnapshots,
    mappings: mappingSnapshots,
    pendingInvoices: pendingInvoiceSnapshots,
  };
}

export async function analyzeBankExtract(
  buffer: Buffer,
  fileName: string
): Promise<BankImportPreviewResponse> {
  const parsed = parseBankExtractFile(buffer, fileName);
  const rows = parsed.rows;
  const fromDate = rows.length > 0 ? rows[0].date : null;
  const toDate = rows.length > 0 ? rows[rows.length - 1].date : null;

  const rangeStart = fromDate
    ? new Date(parseIsoDateToUtc(fromDate).getTime() - 24 * 60 * 60 * 1000)
    : new Date(0);
  const rangeEnd = toDate
    ? new Date(parseIsoDateToUtc(toDate).getTime() + 48 * 60 * 60 * 1000)
    : new Date();

  const [ctx, existingRaw, bankAccounts] = await Promise.all([
    loadImportContext(),
    prisma.transaction.findMany({
      where: {
        date: { gte: rangeStart, lte: rangeEnd },
        paymentMethod: { not: 'cash' },
      },
      include: {
        monthAllocations: { select: { id: true }, take: 1 },
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    }),
    prisma.bankAccount.findMany({
      include: {
        snapshots: { orderBy: { date: 'desc' }, take: 1 },
      },
    }),
  ]);

  const existingTxs: ExistingTxRecord[] = existingRaw.map((t) => ({
    id: t.id,
    date: toIsoDate(t.date),
    amount: t.amount,
    description: t.description,
    balance: t.balance,
    unitId: t.unitId,
    creditorId: t.creditorId,
    category: t.category,
    hasAllocations: t.monthAllocations.length > 0,
  }));

  const currentAccount =
    bankAccounts.find(
      (b) => b.accountType === 'current' && b.name.toLowerCase().includes('montepio')
    ) ||
    bankAccounts.find((b) => b.accountType === 'current') ||
    null;
  const savingsAccount =
    bankAccounts.find(
      (b) => b.accountType === 'savings' && b.name.toLowerCase().includes('montepio')
    ) ||
    bankAccounts.find((b) => b.accountType === 'savings') ||
    null;

  const currentAccountName = currentAccount?.name || 'Montepio Corrente';
  const savingsAccountName = savingsAccount?.name || 'Montepio Poupança';
  const latestCurrentSnap = currentAccount?.snapshots?.[0] || null;
  const latestSavingsSnap = savingsAccount?.snapshots?.[0] || null;
  const currentDbBalance = latestCurrentSnap ? round2(latestCurrentSnap.balance) : null;
  const currentSavingsBalance = latestSavingsSnap ? round2(latestSavingsSnap.balance) : null;

  const consumedIds = new Set<string>();
  const rawPreviewItems: PreviewRowItem[] = rows.map((row) => {
    const existing = findMatchingExistingTransaction(row, existingTxs, consumedIds);
    if (existing) {
      const willUpdateBalance = existing.balance === null && row.balance !== null;
      const existingIsUnassigned =
        !existing.unitId && !existing.creditorId && existing.category !== 'savings';
      const existingIsUnallocated =
        !existing.hasAllocations && existing.category !== 'savings';

      return {
        tempId: `row-${row.rowIndex}`,
        rowIndex: row.rowIndex,
        status: 'duplicate',
        date: row.date,
        valueDate: row.valueDate,
        description: row.description,
        amount: row.amount,
        balance: row.balance,
        existingTransactionId: existing.id,
        willUpdateBalance,
        existingIsUnassigned,
        existingIsUnallocated,
        include: false,
        type: row.amount > 0 ? 'payment' : 'expense',
        category: existing.category,
        unitId: existing.unitId,
        creditorId: existing.creditorId,
        matchedOwnerId: null,
        matchSource: 'unmatched',
        confidence: 'none',
        allocations: [],
        matchedInvoice: null,
        reconcileInvoice: false,
        suggestedMappingPattern: null,
        saveMapping: false,
        warnings: [],
      };
    }

    const match = matchTransactionEntity({
      description: row.description,
      amount: row.amount,
      date: row.date,
      mappings: ctx.mappings,
      units: ctx.unitsList,
      creditors: ctx.creditors,
    });

    return {
      tempId: `row-${row.rowIndex}`,
      rowIndex: row.rowIndex,
      status: 'new',
      date: row.date,
      valueDate: row.valueDate,
      description: row.description,
      amount: row.amount,
      balance: row.balance,
      include: true,
      type: match.type,
      category: match.category,
      unitId: match.unitId,
      creditorId: match.creditorId,
      matchedOwnerId: match.matchedOwnerId,
      matchSource: match.matchSource,
      confidence: match.confidence,
      allocations: [],
      matchedInvoice: null,
      reconcileInvoice: false,
      suggestedMappingPattern: match.suggestedMappingPattern,
      saveMapping: match.saveMapping,
      warnings: [],
    };
  });

  const simulatedItems = simulateBatchAllocations({
    items: rawPreviewItems,
    unitLedgers: ctx.unitLedgers,
    creditors: ctx.creditors,
    pendingInvoices: ctx.pendingInvoices,
  });

  // Opening balance continuity check against latest DB snapshot when file starts after DB
  const fileWarnings: ImportWarning[] = [];
  if (!parsed.balanceChainCheck.verified) {
    fileWarnings.push({
      code: 'balance_chain_warning',
      severity: 'warning',
      message: `Foram detetadas ${parsed.balanceChainCheck.mismatches.length} quebra(s) na sequência de saldos do ficheiro.`,
    });
  }

  let openingBalanceCheck: OpeningBalanceCheck = {
    checked: false,
    matches: true,
    dbLastDate: latestCurrentSnap ? toIsoDate(latestCurrentSnap.date) : null,
    dbLastBalance: currentDbBalance,
    expectedOpeningBalance: null,
    diff: null,
  };

  const anchorItem = simulatedItems.find((i) => i.status === 'new');
  if (
    anchorItem &&
    anchorItem.balance !== null &&
    latestCurrentSnap &&
    toIsoDate(latestCurrentSnap.date) < anchorItem.date
  ) {
    const expectedOpeningBalance = round2(anchorItem.balance - anchorItem.amount);
    const diff = round2(expectedOpeningBalance - latestCurrentSnap.balance);
    const matches = Math.abs(diff) <= 0.02;
    openingBalanceCheck = {
      checked: true,
      matches,
      dbLastDate: toIsoDate(latestCurrentSnap.date),
      dbLastBalance: round2(latestCurrentSnap.balance),
      expectedOpeningBalance,
      diff,
    };
    if (!matches) {
      fileWarnings.push({
        code: 'opening_balance_mismatch',
        severity: 'warning',
        message: `Saldo inicial calculado (${expectedOpeningBalance.toFixed(2)}€) difere do último saldo registado em ${toIsoDate(latestCurrentSnap.date)} (${latestCurrentSnap.balance.toFixed(2)}€ — diferença de ${diff.toFixed(2)}€). Podem faltar movimentos entre datas.`,
      });
    }
  }

  // Summary calculation
  const newItems = simulatedItems.filter((i) => i.status === 'new');
  const dupItems = simulatedItems.filter((i) => i.status === 'duplicate');
  const balanceBackfillCount = dupItems.filter((i) => i.willUpdateBalance).length;
  const existingNeedsAttentionCount = dupItems.filter(
    (i) => i.existingIsUnassigned || i.existingIsUnallocated
  ).length;
  const unassignedCount = newItems.filter(
    (i) => !i.unitId && !i.creditorId && i.category !== 'savings'
  ).length;
  const errorCount = newItems.filter((i) =>
    i.warnings.some((w) => w.severity === 'error')
  ).length;
  const needsReviewCount = newItems.filter(
    (i) => i.warnings.some((w) => w.severity === 'warning' || w.severity === 'error')
  ).length;
  const readyCount = newItems.length - needsReviewCount;
  const matchedInvoicesCount = newItems.filter((i) => Boolean(i.matchedInvoice)).length;

  let totalNewIncome = 0;
  let totalNewExpenses = 0;
  let totalNewSavings = 0;
  for (const item of newItems) {
    if (item.category === 'savings') {
      totalNewSavings = round2(totalNewSavings + round2(-item.amount));
    } else if (item.amount > 0) {
      totalNewIncome = round2(totalNewIncome + item.amount);
    } else {
      totalNewExpenses = round2(totalNewExpenses + item.amount);
    }
  }
  const netChange = round2(
    newItems.reduce((sum, i) => sum + i.amount, 0)
  );

  const lastBalanceItem = [...simulatedItems]
    .reverse()
    .find((i) => i.balance !== null);
  const projectedCurrentBalance = lastBalanceItem?.balance ?? currentDbBalance;
  const projectedSavingsBalance =
    currentSavingsBalance !== null ? round2(currentSavingsBalance + totalNewSavings) : null;

  return {
    success: true,
    fileName,
    format: parsed.format,
    dateRange: { from: fromDate, to: toDate },
    balanceChainCheck: parsed.balanceChainCheck,
    openingBalanceCheck,
    summary: {
      totalRows: simulatedItems.length,
      newCount: newItems.length,
      duplicateCount: dupItems.length,
      balanceBackfillCount,
      readyCount,
      needsReviewCount,
      unassignedCount,
      matchedInvoicesCount,
      errorCount,
      existingNeedsAttentionCount,
      totalNewIncome,
      totalNewExpenses,
      totalNewSavings,
      netChange,
      currentAccountName,
      currentDbBalance,
      projectedCurrentBalance,
      savingsAccountName,
      currentSavingsBalance,
      projectedSavingsBalance,
    },
    fileWarnings,
    parseErrors: parsed.parseErrors,
    items: simulatedItems,
    unitLedgers: ctx.unitLedgers,
    creditors: ctx.creditors,
    pendingInvoices: ctx.pendingInvoices,
  };
}

export async function commitBankExtract(
  payload: BankImportCommitRequest
): Promise<BankImportCommitResponse> {
  const orderedItems = [...payload.items].sort((a, b) => a.rowIndex - b.rowIndex);

  for (const item of orderedItems) {
    if (item.allocations.length > 0) {
      const allocSum = round2(
        item.allocations.reduce((sum, a) => sum + Math.abs(a.amount), 0)
      );
      if (allocSum > Math.abs(item.amount) + 0.02) {
        throw new Error(
          `Alocação inválida em "${item.description}" (${item.date}): soma (${allocSum.toFixed(2)}€) excede o valor do movimento (${Math.abs(item.amount).toFixed(2)}€).`
        );
      }
    }
  }

  let minDate: Date | null = null;
  let maxDate: Date | null = null;
  for (const item of orderedItems) {
    const d = parseIsoDateToUtc(item.date);
    if (!minDate || d < minDate) minDate = d;
    if (!maxDate || d > maxDate) maxDate = d;
  }

  const result = await prisma.$transaction(
    async (tx) => {
      let importedCount = 0;
      let duplicateCount = 0;
      let updatedCount = 0;
      let autoAssignedCount = 0;
      let allocatedCount = 0;
      let reconciledInvoicesCount = 0;
      let mappingsSavedCount = 0;
      const errors: string[] = [];
      const savedPatterns = new Set<string>();
      const actuallyCreatedRows: { date: string; amount: number; category: string | null }[] = [];

      // Load existing transactions in date span for idempotent duplicate protection
      let existingInSpan: ExistingTxRecord[] = [];
      if (minDate && maxDate) {
        const rawExisting = await tx.transaction.findMany({
          where: {
            date: {
              gte: new Date(minDate.getTime() - 24 * 60 * 60 * 1000),
              lte: new Date(maxDate.getTime() + 48 * 60 * 60 * 1000),
            },
            paymentMethod: { not: 'cash' },
          },
          include: {
            monthAllocations: { select: { id: true }, take: 1 },
          },
        });
        existingInSpan = rawExisting.map((r) => ({
          id: r.id,
          date: toIsoDate(r.date),
          amount: r.amount,
          description: r.description,
          balance: r.balance,
          unitId: r.unitId,
          creditorId: r.creditorId,
          category: r.category,
          hasAllocations: r.monthAllocations.length > 0,
        }));
      }

      const consumedIds = new Set<string>();
      const balanceBackfilledIds = new Set<string>();

      for (const item of orderedItems) {
        const dup = findMatchingExistingTransaction(item, existingInSpan, consumedIds);
        if (dup) {
          if (dup.balance === null && item.balance !== null) {
            await tx.transaction.update({
              where: { id: dup.id },
              data: { balance: item.balance },
            });
            balanceBackfilledIds.add(dup.id);
            updatedCount++;
          }
          duplicateCount++;
          continue;
        }

        const createdTx = await tx.transaction.create({
          data: {
            date: parseIsoDateToUtc(item.date),
            valueDate: item.valueDate ? parseIsoDateToUtc(item.valueDate) : null,
            description: item.description,
            amount: item.amount,
            balance: item.balance,
            type: item.type,
            category: item.category || null,
            paymentMethod: 'bank_transfer',
            unitId: item.unitId || null,
            creditorId: item.creditorId || null,
          },
        });

        importedCount++;
        actuallyCreatedRows.push({
          date: item.date,
          amount: item.amount,
          category: item.category || null,
        });

        if (item.unitId || item.creditorId || item.category === 'savings') {
          autoAssignedCount++;
        }

        if (item.allocations.length > 0) {
          await tx.transactionMonth.createMany({
            data: item.allocations.map((a) => ({
              transactionId: createdTx.id,
              month: a.month,
              amount: a.amount,
              extraChargeId: a.extraChargeId || null,
            })),
          });
          allocatedCount++;
        }

        if (item.reconcileInvoice && item.matchedInvoiceId) {
          const inv = await tx.supplierInvoice.findUnique({
            where: { id: item.matchedInvoiceId },
          });
          if (inv && !inv.isPaid && !inv.transactionId) {
            await tx.supplierInvoice.update({
              where: { id: inv.id },
              data: {
                isPaid: true,
                amountPaid: inv.amountDue,
                transactionId: createdTx.id,
              },
            });
            reconciledInvoicesCount++;
          }
        }

        if (
          item.saveMapping &&
          item.suggestedMappingPattern &&
          (item.unitId || item.creditorId)
        ) {
          const pattern = item.suggestedMappingPattern.trim();
          if (pattern.length >= 3 && !savedPatterns.has(pattern)) {
            await tx.descriptionMapping.upsert({
              where: { pattern },
              update: {
                unitId: item.unitId || null,
                creditorId: item.creditorId || null,
              },
              create: {
                pattern,
                unitId: item.unitId || null,
                creditorId: item.creditorId || null,
              },
            });
            savedPatterns.add(pattern);
            mappingsSavedCount++;
          }
        }
      }

      // Explicit balance backfills on duplicate rows from preview
      for (const bu of payload.balanceUpdates as BankImportBalanceUpdate[]) {
        if (balanceBackfilledIds.has(bu.transactionId)) continue;
        const existing = await tx.transaction.findUnique({
          where: { id: bu.transactionId },
          select: { id: true, balance: true },
        });
        if (existing && existing.balance === null) {
          await tx.transaction.update({
            where: { id: existing.id },
            data: { balance: bu.balance },
          });
          updatedCount++;
        }
      }

      // Current account monthly snapshots (never regress newer snapshots)
      let currentAccount = await tx.bankAccount.findFirst({
        where: { name: { contains: 'Montepio' }, accountType: 'current' },
      });
      if (!currentAccount) {
        currentAccount = await tx.bankAccount.findFirst({
          where: { accountType: 'current' },
        });
      }
      if (!currentAccount && payload.monthlySnapshots.length > 0) {
        currentAccount = await tx.bankAccount.create({
          data: { name: 'Montepio Corrente', accountType: 'current' },
        });
      }

      if (currentAccount && payload.monthlySnapshots.length > 0) {
        const existingCurrSnaps = await tx.bankAccountSnapshot.findMany({
          where: { bankAccountId: currentAccount.id },
          orderBy: { date: 'asc' },
        });
        const snapActions = planCurrentAccountSnapshotActions(
          existingCurrSnaps.map((s) => ({
            id: s.id,
            month: toIsoDate(s.date).slice(0, 7),
            date: toIsoDate(s.date),
            balance: s.balance,
          })),
          payload.monthlySnapshots
        );
        for (const act of snapActions) {
          if (act.op === 'update') {
            await tx.bankAccountSnapshot.update({
              where: { id: act.id },
              data: {
                date: parseIsoDateToUtc(act.date),
                balance: act.balance,
                ...(act.description ? { description: act.description } : {}),
              },
            });
          } else {
            await tx.bankAccountSnapshot.create({
              data: {
                bankAccountId: currentAccount.id,
                date: parseIsoDateToUtc(act.date),
                balance: act.balance,
                description: act.description,
              },
            });
          }
        }
      }

      // Savings account monthly snapshots (signed deltas + forward cascade)
      const savingsDeltas = computeSavingsUpdatesFromRows(actuallyCreatedRows);
      let savingsBalance: number | null = null;

      if (savingsDeltas.length > 0) {
        let savAccount = await tx.bankAccount.findFirst({
          where: { name: { contains: 'Montepio' }, accountType: 'savings' },
        });
        if (!savAccount) {
          savAccount = await tx.bankAccount.findFirst({
            where: { accountType: 'savings' },
          });
        }
        if (!savAccount) {
          savAccount = await tx.bankAccount.create({
            data: { name: 'Montepio Poupança', accountType: 'savings' },
          });
        }

        const existingSavSnaps = await tx.bankAccountSnapshot.findMany({
          where: { bankAccountId: savAccount.id },
          orderBy: { date: 'asc' },
        });
        const savActions = planSavingsAccountSnapshotActions(
          existingSavSnaps.map((s) => ({
            id: s.id,
            month: toIsoDate(s.date).slice(0, 7),
            date: toIsoDate(s.date),
            balance: s.balance,
          })),
          savingsDeltas
        );
        for (const act of savActions) {
          if (act.op === 'update') {
            await tx.bankAccountSnapshot.update({
              where: { id: act.id },
              data: {
                date: parseIsoDateToUtc(act.date),
                balance: act.balance,
              },
            });
          } else {
            await tx.bankAccountSnapshot.create({
              data: {
                bankAccountId: savAccount.id,
                date: parseIsoDateToUtc(act.date),
                balance: act.balance,
                description: act.description,
              },
            });
          }
        }

        const latestSav = await tx.bankAccountSnapshot.findFirst({
          where: { bankAccountId: savAccount.id },
          orderBy: { date: 'desc' },
        });
        savingsBalance = latestSav ? round2(latestSav.balance) : null;
      } else {
        const savAccount = await tx.bankAccount.findFirst({
          where: { accountType: 'savings' },
          include: { snapshots: { orderBy: { date: 'desc' }, take: 1 } },
        });
        savingsBalance = savAccount?.snapshots[0]
          ? round2(savAccount.snapshots[0].balance)
          : null;
      }

      // Determine latest current balance to return
      let latestBalance = 0;
      if (currentAccount) {
        const latestCurr = await tx.bankAccountSnapshot.findFirst({
          where: { bankAccountId: currentAccount.id },
          orderBy: { date: 'desc' },
        });
        latestBalance = latestCurr ? round2(latestCurr.balance) : 0;
      }
      if (latestBalance === 0 && payload.monthlySnapshots.length > 0) {
        latestBalance = payload.monthlySnapshots[payload.monthlySnapshots.length - 1].balance;
      }

      const parts = [
        `${importedCount} nova(s) transação(ões)`,
        `${allocatedCount} alocação(ões)`,
      ];
      if (reconciledInvoicesCount > 0) {
        parts.push(`${reconciledInvoicesCount} fatura(s) reconciliada(s)`);
      }
      if (mappingsSavedCount > 0) {
        parts.push(`${mappingsSavedCount} mapeamento(s) guardado(s)`);
      }
      if (duplicateCount > 0) {
        parts.push(`${duplicateCount} duplicada(s) ignorada(s)`);
      }
      if (updatedCount > 0) {
        parts.push(`${updatedCount} saldo(s) atualizado(s)`);
      }

      return {
        success: true,
        message: `Sucesso: ${parts.join(', ')}.`,
        importedCount,
        duplicateCount,
        updatedCount,
        autoAssignedCount,
        allocatedCount,
        reconciledInvoicesCount,
        mappingsSavedCount,
        latestBalance,
        savingsBalance,
        errors,
      };
    },
    { maxWait: 10000, timeout: 60000 }
  );

  return result;
}

export function buildCommitPayloadFromPreview(
  preview: BankImportPreviewResponse
): BankImportCommitRequest {
  const includedNew = preview.items.filter((i) => i.status === 'new' && i.include);
  const balanceUpdates: BankImportBalanceUpdate[] = preview.items
    .filter(
      (i) =>
        i.status === 'duplicate' &&
        i.willUpdateBalance &&
        i.existingTransactionId &&
        i.balance !== null
    )
    .map((i) => ({
      transactionId: i.existingTransactionId!,
      balance: i.balance!,
    }));

  const monthlySnapshots = computeMonthlySnapshotsFromRows(preview.items);

  return {
    items: includedNew.map((i) => ({
      tempId: i.tempId,
      rowIndex: i.rowIndex,
      date: i.date,
      valueDate: i.valueDate,
      description: i.description,
      amount: i.amount,
      balance: i.balance,
      type: i.type,
      category: i.category,
      unitId: i.unitId,
      creditorId: i.creditorId,
      allocations: i.allocations,
      matchedInvoiceId: i.matchedInvoice?.id || null,
      reconcileInvoice: i.reconcileInvoice,
      suggestedMappingPattern: i.suggestedMappingPattern,
      saveMapping: i.saveMapping,
    })),
    balanceUpdates,
    monthlySnapshots,
  };
}
