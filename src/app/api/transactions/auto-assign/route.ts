import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/lib/auth';
import { matchTransactionEntity, simulateBatchAllocations } from '@/lib/bankImportEngine';
import { loadImportContext, toIsoDate } from '@/lib/bankImportService';
import type { PreviewRowItem } from '@/lib/bankImportTypes';

export async function POST() {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const ctx = await loadImportContext();

    // Include both unassigned transactions AND already-assigned transactions missing allocations
    const targets = await prisma.transaction.findMany({
      where: {
        OR: [
          { creditorId: null, unitId: null },
          {
            monthAllocations: { none: {} },
            OR: [
              { unitId: { not: null } },
              { creditorId: { not: null } },
              { category: 'savings' },
            ],
          },
        ],
      },
      include: {
        monthAllocations: { take: 1 },
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });

    const unitNameById = new Map(
      ctx.unitsList.map((u) => [
        u.id,
        `${u.code}${u.owners[0] ? ` (${u.owners[0].name})` : ''}`,
      ])
    );
    const creditorNameById = new Map(ctx.creditors.map((c) => [c.id, c.name]));

    const candidateItems: PreviewRowItem[] = [];
    const targetByTempId = new Map<string, (typeof targets)[number]>();

    for (const tx of targets) {
      const dateIso = toIsoDate(tx.date);
      const hasExistingEntity = Boolean(
        tx.unitId || tx.creditorId || tx.category === 'savings'
      );

      let unitId = tx.unitId;
      let creditorId = tx.creditorId;
      let category = tx.category;
      let type = tx.type as PreviewRowItem['type'];
      let matchedOwnerId: string | null = null;
      let matchSource: PreviewRowItem['matchSource'] = hasExistingEntity ? 'manual' : 'unmatched';
      let confidence: PreviewRowItem['confidence'] = hasExistingEntity ? 'high' : 'none';

      if (!hasExistingEntity || (tx.category === 'savings' && !tx.creditorId)) {
        const match = matchTransactionEntity({
          description: tx.description,
          amount: tx.amount,
          date: dateIso,
          mappings: ctx.mappings,
          units: ctx.unitsList,
          creditors: ctx.creditors,
        });

        if (!unitId && !creditorId) {
          unitId = match.unitId;
          creditorId = match.creditorId;
          if (!category) category = match.category;
          if (match.unitId || match.creditorId || match.category === 'savings') {
            type = match.type;
          }
          matchedOwnerId = match.matchedOwnerId;
          matchSource = match.matchSource;
          confidence = match.confidence;
        }
      }

      if (!unitId && !creditorId && category !== 'savings') {
        continue;
      }

      const tempId = tx.id;
      targetByTempId.set(tempId, tx);

      candidateItems.push({
        tempId,
        rowIndex: candidateItems.length + 1,
        status: 'new',
        date: dateIso,
        valueDate: tx.valueDate ? toIsoDate(tx.valueDate) : null,
        description: tx.description,
        amount: tx.amount,
        balance: tx.balance,
        include: true,
        type,
        category,
        unitId,
        creditorId,
        matchedOwnerId,
        matchSource,
        confidence,
        allocations: [],
        allocationsCustomized: tx.monthAllocations.length > 0,
        matchedInvoice: null,
        reconcileInvoice: false,
        suggestedMappingPattern: null,
        saveMapping: false,
        warnings: [],
      });
    }

    const simulated = simulateBatchAllocations({
      items: candidateItems,
      unitLedgers: ctx.unitLedgers,
      creditors: ctx.creditors,
      pendingInvoices: ctx.pendingInvoices,
    });

    let assignedCount = 0;
    let allocatedCount = 0;
    let skippedSavings = 0;
    let ownerMatchCount = 0;
    let needsManualAllocation = 0;
    let reconciledInvoices = 0;
    const details: { description: string; assignedTo: string; month: string; status: string }[] = [];

    await prisma.$transaction(
      async (txPrisma) => {
        for (const item of simulated) {
          const orig = targetByTempId.get(item.tempId);
          if (!orig) continue;

          const txMonth = item.date.slice(0, 7);
          const needsEntityUpdate =
            (!orig.unitId && item.unitId) ||
            (!orig.creditorId && item.creditorId) ||
            (orig.category !== 'savings' && item.category === 'savings') ||
            (orig.type !== item.type && (!orig.unitId && !orig.creditorId));

          if (needsEntityUpdate) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const updateData: any = {};
            if (!orig.unitId && item.unitId) updateData.unitId = item.unitId;
            if (!orig.creditorId && item.creditorId) updateData.creditorId = item.creditorId;
            if (!orig.category && item.category) updateData.category = item.category;
            if (item.category === 'savings') {
              updateData.category = 'savings';
              updateData.type = 'transfer';
            } else if (!orig.unitId && !orig.creditorId) {
              updateData.type = item.type;
            }

            await txPrisma.transaction.update({
              where: { id: orig.id },
              data: updateData,
            });
            assignedCount++;
            if (item.unitId && !orig.unitId) ownerMatchCount++;
            if (item.category === 'savings') skippedSavings++;
          }

          if (orig.monthAllocations.length === 0) {
            if (item.allocations.length > 0) {
              await txPrisma.transactionMonth.createMany({
                data: item.allocations.map((a) => ({
                  transactionId: orig.id,
                  month: a.month,
                  amount: a.amount,
                  extraChargeId: a.extraChargeId || null,
                })),
              });
              if (item.category !== 'savings') {
                allocatedCount++;
              }

              const targetLabel = item.unitId
                ? unitNameById.get(item.unitId) || '?'
                : item.category === 'savings'
                  ? 'Conta Poupança'
                  : creditorNameById.get(item.creditorId || '') || 'Unknown';

              const monthsList = Array.from(
                new Set(item.allocations.map((a) => a.month))
              );
              const monthSummary =
                monthsList.length === 1
                  ? monthsList[0]
                  : `${monthsList[0]}→${monthsList[monthsList.length - 1]}`;

              if (item.category !== 'savings') {
                details.push({
                  description: orig.description.substring(0, 40),
                  assignedTo: targetLabel,
                  month: monthSummary,
                  status:
                    monthsList.length === 1
                      ? 'auto-alocado'
                      : `${monthsList.length} alocações criadas`,
                });
              }
            } else if (item.unitId) {
              needsManualAllocation++;
              details.push({
                description: orig.description.substring(0, 40),
                assignedTo: unitNameById.get(item.unitId) || '?',
                month: txMonth,
                status: 'sem meses em falta',
              });
            }
          }

          if (item.reconcileInvoice && item.matchedInvoice) {
            const inv = await txPrisma.supplierInvoice.findUnique({
              where: { id: item.matchedInvoice.id },
            });
            if (inv && !inv.isPaid && !inv.transactionId) {
              await txPrisma.supplierInvoice.update({
                where: { id: inv.id },
                data: {
                  isPaid: true,
                  amountPaid: inv.amountDue,
                  transactionId: orig.id,
                },
              });
              reconciledInvoices++;
            }
          }
        }
      },
      { maxWait: 10000, timeout: 60000 }
    );

    return NextResponse.json({
      success: true,
      totalUnassigned: targets.length,
      assigned: assignedCount,
      allocated: allocatedCount,
      skippedSavings,
      ownerMatches: ownerMatchCount,
      needsManualAllocation,
      reconciledInvoices,
      details: details.slice(0, 50),
    });
  } catch (error) {
    console.error('Error auto-assigning transactions:', error);
    return NextResponse.json({ error: 'Failed to auto-assign' }, { status: 500 });
  }
}
