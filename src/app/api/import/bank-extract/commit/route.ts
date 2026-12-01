import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { z } from 'zod';
import { authOptions } from '@/lib/auth';
import { commitBankExtract } from '@/lib/bankImportService';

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

  try {
    const body = await request.json();
    const parsed = commitRequestSchema.safeParse(body);
    if (!parsed.success) {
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
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Falha ao gravar importação';
    const isValidation = message.startsWith('Alocação inválida');
    if (!isValidation) {
      console.error('[BankImportCommit]', error);
    }
    return NextResponse.json(
      { error: message, success: false },
      { status: isValidation ? 400 : 500 }
    );
  }
}
