import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { z } from 'zod';
import { authOptions } from '@/lib/auth';
import { commitBankExtract } from '@/lib/bankImportService';
import {
  recordBankImportLog,
  type BankImportLogRowDetail,
} from '@/lib/bankImportLog';
import { prisma } from '@/lib/prisma';

const allocationSchema = z.object({
  month: z.string().min(1),
  amount: z.number().finite(),
  extraChargeId: z.string().nullable().optional(),
  label: z.string().optional(),
});

const commitItemSchema = z.object({
  tempId: z.string().min(1),
  rowIndex: z.number().int().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  valueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  description: z.string().min(1),
  amount: z.number().finite().refine((n) => n !== 0, 'Amount must be non-zero'),
  balance: z.number().finite().nullable(),
  type: z.enum(['payment', 'expense', 'fee', 'transfer']),
  category: z.string().nullable(),
  unitId: z.string().nullable(),
  creditorId: z.string().nullable(),
  allocations: z.array(allocationSchema),
  matchedInvoiceId: z.string().nullable().optional(),
  reconcileInvoice: z.boolean().optional(),
  suggestedMappingPattern: z.string().nullable().optional(),
  saveMapping: z.boolean().optional(),
});

const commitRequestSchema = z.object({
  fileName: z.string().optional(),
  format: z.string().nullable().optional(),
  totalRows: z.number().int().min(0).optional(),
  duplicateCount: z.number().int().min(0).optional(),
  fileWarnings: z.array(z.string()).optional(),
  items: z.array(commitItemSchema),
  balanceUpdates: z.array(
    z.object({
      transactionId: z.string().min(1),
      balance: z.number().finite(),
    })
  ),
  monthlySnapshots: z.array(
    z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      balance: z.number().finite(),
    })
  ),
});

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  let meta: {
    fileName: string;
    format: string | null;
    totalRows: number;
    duplicateCount: number;
    fileWarnings: string[];
  } = {
    fileName: 'extrato-bancario',
    format: null,
    totalRows: 0,
    duplicateCount: 0,
    fileWarnings: [],
  };

  try {
    const body = await request.json();
    if (body && typeof body === 'object') {
      meta = {
        fileName:
          typeof body.fileName === 'string' && body.fileName.trim()
            ? body.fileName.trim()
            : 'extrato-bancario',
        format: typeof body.format === 'string' ? body.format : null,
        totalRows: typeof body.totalRows === 'number' ? body.totalRows : 0,
        duplicateCount: typeof body.duplicateCount === 'number' ? body.duplicateCount : 0,
        fileWarnings: Array.isArray(body.fileWarnings)
          ? body.fileWarnings.filter((w: unknown): w is string => typeof w === 'string')
          : [],
      };
    }

    const parsed = commitRequestSchema.safeParse(body);
    if (!parsed.success) {
      await recordBankImportLog({
        fileName: meta.fileName,
        format: meta.format,
        phase: 'commit',
        status: 'error',
        actorName: session.user.name,
        actorEmail: session.user.email,
        totalRows: meta.totalRows,
        duplicateCount: meta.duplicateCount,
        errorCount: 1,
        errors: [JSON.stringify(parsed.error.flatten())],
        warnings: meta.fileWarnings,
        summaryMessage: 'Dados de importação inválidos.',
      });

      return NextResponse.json(
        {
          error: 'Dados de importação inválidos.',
          details: parsed.error.flatten(),
          success: false,
        },
        { status: 400 }
      );
    }

    const result = await commitBankExtract(parsed.data);

    // Resolve human-readable labels for the audit log details
    const unitIds = Array.from(
      new Set(parsed.data.items.map((i) => i.unitId).filter((v): v is string => Boolean(v)))
    );
    const creditorIds = Array.from(
      new Set(parsed.data.items.map((i) => i.creditorId).filter((v): v is string => Boolean(v)))
    );
    const invoiceIds = Array.from(
      new Set(
        parsed.data.items
          .filter((i) => i.reconcileInvoice && i.matchedInvoiceId)
          .map((i) => i.matchedInvoiceId)
          .filter((v): v is string => Boolean(v))
      )
    );

    const [units, creditors, invoices] = await Promise.all([
      unitIds.length > 0
        ? prisma.unit.findMany({
            where: { id: { in: unitIds } },
            select: { id: true, code: true },
          })
        : Promise.resolve([]),
      creditorIds.length > 0
        ? prisma.creditor.findMany({
            where: { id: { in: creditorIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      invoiceIds.length > 0
        ? prisma.supplierInvoice.findMany({
            where: { id: { in: invoiceIds } },
            select: { id: true, invoiceNumber: true },
          })
        : Promise.resolve([]),
    ]);

    const unitMap = new Map(units.map((u) => [u.id, `Fração ${u.code}`]));
    const creditorMap = new Map(creditors.map((c) => [c.id, c.name]));
    const invoiceMap = new Map(invoices.map((inv) => [inv.id, inv.invoiceNumber || inv.id]));

    const details: BankImportLogRowDetail[] = parsed.data.items.map((item) => ({
      date: item.date,
      description: item.description,
      amount: item.amount,
      entity: item.unitId
        ? unitMap.get(item.unitId) ?? null
        : item.creditorId
          ? creditorMap.get(item.creditorId) ?? null
          : item.category === 'savings'
            ? 'Conta Poupança'
            : null,
      allocations: item.allocations.map((a) => `${a.month}: ${a.amount.toFixed(2)}€`),
      invoiceNumber:
        item.reconcileInvoice && item.matchedInvoiceId
          ? invoiceMap.get(item.matchedInvoiceId) ?? null
          : null,
    }));

    const finalTotalRows =
      parsed.data.totalRows ?? parsed.data.items.length + (parsed.data.duplicateCount ?? result.duplicateCount);
    const finalDuplicates = parsed.data.duplicateCount ?? result.duplicateCount;

    await recordBankImportLog({
      fileName: meta.fileName,
      format: meta.format,
      phase: 'commit',
      status: result.errors.length > 0 ? 'partial' : 'success',
      actorName: session.user.name,
      actorEmail: session.user.email,
      totalRows: finalTotalRows,
      importedCount: result.importedCount,
      duplicateCount: finalDuplicates,
      updatedCount: result.updatedCount,
      allocatedCount: result.allocatedCount,
      reconciledInvoicesCount: result.reconciledInvoicesCount,
      mappingsSavedCount: result.mappingsSavedCount,
      errorCount: result.errors.length,
      latestBalance: result.latestBalance,
      savingsBalance: result.savingsBalance,
      summaryMessage: result.message,
      errors: result.errors,
      warnings: meta.fileWarnings,
      details,
    });

    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Falha ao gravar importação';
    const isValidation = message.startsWith('Alocação inválida');
    if (!isValidation) {
      console.error('[BankImportCommit]', error);
    }

    await recordBankImportLog({
      fileName: meta.fileName,
      format: meta.format,
      phase: 'commit',
      status: 'error',
      actorName: session.user.name,
      actorEmail: session.user.email,
      totalRows: meta.totalRows,
      duplicateCount: meta.duplicateCount,
      errorCount: 1,
      errors: [message],
      warnings: meta.fileWarnings,
      summaryMessage: `Falha ao gravar importação: ${message}`,
    });

    return NextResponse.json(
      { error: message, success: false },
      { status: isValidation ? 400 : 500 }
    );
  }
}
