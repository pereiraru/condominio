import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/lib/auth';
import { deductFromCashAccount } from '@/lib/cashAccount';

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const invoice = await prisma.supplierInvoice.findUnique({
      where: { id: params.id },
      include: { creditor: { select: { name: true, category: true } } },
    });

    if (!invoice) {
      return NextResponse.json({ error: 'Fatura/despesa pendente não encontrada' }, { status: 404 });
    }
    if (invoice.isPaid) {
      return NextResponse.json({ error: 'Esta despesa já se encontra liquidada' }, { status: 400 });
    }

    const body = await request.json();
    const mode = body.mode;

    if (mode === 'link_transaction') {
      const transactionId =
        typeof body.transactionId === 'string' && body.transactionId.trim()
          ? body.transactionId.trim()
          : '';
      if (!transactionId) {
        return NextResponse.json({ error: 'Selecione uma transação bancária para associar' }, { status: 400 });
      }

      const existingTx = await prisma.transaction.findUnique({
        where: { id: transactionId },
      });
      if (!existingTx) {
        return NextResponse.json({ error: 'Transação não encontrada' }, { status: 404 });
      }

      const result = await prisma.$transaction(async (tx) => {
        const updatedInvoice = await tx.supplierInvoice.update({
          where: { id: invoice.id },
          data: {
            isPaid: true,
            amountPaid: invoice.amountDue,
            transactionId,
            paymentMethod: 'bank_transfer',
          },
          include: { creditor: { select: { name: true, category: true } } },
        });

        if (!existingTx.creditorId) {
          await tx.transaction.update({
            where: { id: transactionId },
            data: {
              creditorId: invoice.creditorId,
              category: existingTx.category || invoice.category,
            },
          });
        }

        return { invoice: updatedInvoice, linkedTransactionId: transactionId };
      });

      return NextResponse.json(result);
    }

    if (mode === 'pay_cash') {
      const payDate = body.date ? new Date(body.date) : new Date();
      if (Number.isNaN(payDate.getTime())) {
        return NextResponse.json({ error: 'Data de pagamento inválida' }, { status: 400 });
      }

      const cashDescription = `${invoice.creditor?.name ? `${invoice.creditor.name} — ` : ''}${invoice.description}`;

      const result = await prisma.$transaction(async (tx) => {
        const createdTx = await tx.transaction.create({
          data: {
            date: payDate,
            description: invoice.description,
            amount: -Math.abs(invoice.amountDue),
            type: 'expense',
            category: invoice.category,
            creditorId: invoice.creditorId,
            paymentMethod: 'cash',
          },
        });

        const updatedInvoice = await tx.supplierInvoice.update({
          where: { id: invoice.id },
          data: {
            isPaid: true,
            amountPaid: invoice.amountDue,
            transactionId: createdTx.id,
            paymentMethod: 'cash',
          },
          include: { creditor: { select: { name: true, category: true } } },
        });

        const cashAccountUpdate = await deductFromCashAccount(
          tx,
          invoice.amountDue,
          payDate,
          cashDescription
        );

        return { invoice: updatedInvoice, transaction: createdTx, cashAccountUpdate };
      });

      return NextResponse.json(result);
    }

    return NextResponse.json({ error: 'Modo de reconciliação inválido' }, { status: 400 });
  } catch (error) {
    console.error('Error reconciling supplier invoice:', error);
    return NextResponse.json(
      { error: 'Erro ao reconciliar despesa pendente' },
      { status: 500 }
    );
  }
}
