import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/lib/auth';
import { normalizeManualTransactionAllocations, normalizePaymentMethod } from '@/lib/transactionHelpers';
import { deductFromCashAccount, CashAccountUpdateResult } from '@/lib/cashAccount';

export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const isAdmin = session?.user?.role === 'admin';
  const userUnitId = session?.user?.unitId;

  try {
    const searchParams = request.nextUrl.searchParams;
    const limit = parseInt(searchParams.get('limit') ?? '50');
    const offset = parseInt(searchParams.get('offset') ?? '0');
    const unitId = searchParams.get('unitId');
    const type = searchParams.get('type');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    const creditorId = searchParams.get('creditorId');
    const unassigned = searchParams.get('unassigned');
    const unallocated = searchParams.get('unallocated');

    const where: Record<string, unknown> = {};

    // Non-admin users can only see their own unit's transactions
    if (!isAdmin) {
      if (!userUnitId) {
        return NextResponse.json({ transactions: [], total: 0, limit, offset });
      }
      where.unitId = userUnitId;
    } else {
      if (unassigned === 'true') {
        where.unitId = null;
        where.creditorId = null;
        where.OR = [{ category: null }, { category: { not: 'savings' } }];
      } else if (unallocated === 'true') {
        where.monthAllocations = { none: {} };
        where.supplierInvoices = { none: {} };
        where.OR = [{ category: null }, { category: { not: 'savings' } }];
        if (unitId) where.unitId = unitId;
        if (creditorId) where.creditorId = creditorId;
      } else {
        if (unitId) where.unitId = unitId;
        if (creditorId) where.creditorId = creditorId;
      }
    }
    if (type) where.type = type;
    if (startDate || endDate) {
      where.date = {};
      if (startDate) (where.date as Record<string, Date>).gte = new Date(startDate);
      if (endDate) (where.date as Record<string, Date>).lte = new Date(endDate);
    }

    const [transactions, total] = await Promise.all([
      prisma.transaction.findMany({
        where,
        include: {
          unit: true,
          creditor: true,
          monthAllocations: true,
          supplierInvoices: { select: { id: true, invoiceNumber: true, isPaid: true } },
        },
        orderBy: { date: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.transaction.count({ where }),
    ]);

    return NextResponse.json({ transactions, total, limit, offset });
  } catch (error) {
    console.error('Error fetching transactions:', error);
    return NextResponse.json(
      { error: 'Failed to fetch transactions' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);

  if (!session || session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const body = await request.json();
    const totalAmount = Number(body.amount);
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const dateVal = body.date ? new Date(body.date) : null;
    const type = typeof body.type === 'string' ? body.type : '';

    if (!dateVal || Number.isNaN(dateVal.getTime())) {
      return NextResponse.json({ error: 'Data inválida' }, { status: 400 });
    }
    if (!description) {
      return NextResponse.json({ error: 'Descrição obrigatória' }, { status: 400 });
    }
    if (!Number.isFinite(totalAmount) || totalAmount === 0) {
      return NextResponse.json({ error: 'Valor inválido' }, { status: 400 });
    }
    if (!type) {
      return NextResponse.json({ error: 'Tipo de transação obrigatório' }, { status: 400 });
    }

    const isAdHoc = Boolean(body.isAdHoc && type === 'expense');
    const creditorId = typeof body.creditorId === 'string' && body.creditorId.trim() ? body.creditorId.trim() : null;
    const unitId = typeof body.unitId === 'string' && body.unitId.trim() ? body.unitId.trim() : null;

    let resolvedCategory: string | null =
      typeof body.category === 'string' && body.category.trim() ? body.category.trim() : null;

    if (!resolvedCategory && creditorId) {
      const creditor = await prisma.creditor.findUnique({
        where: { id: creditorId },
        select: { category: true },
      });
      resolvedCategory = creditor?.category ?? null;
    }
    if (!resolvedCategory && type === 'payment') {
      resolvedCategory = 'monthly_fee';
    }

    const allocations = normalizeManualTransactionAllocations({
      totalAmount,
      isAdHoc,
      monthAllocations: body.monthAllocations,
      months: body.months,
    });

    const singleMonth =
      allocations.length === 1 && /^\d{4}-\d{2}$/.test(allocations[0].month)
        ? allocations[0].month
        : (body.referenceMonth || null);

    const invoiceNumber =
      typeof body.invoiceNumber === 'string' && body.invoiceNumber.trim()
        ? body.invoiceNumber.trim()
        : null;
    const paymentMethod = normalizePaymentMethod(body.paymentMethod);
    const shouldRecordInvoice = isAdHoc && Boolean(creditorId) && body.recordSupplierInvoice !== false;

    const result = await prisma.$transaction(async (tx) => {
      const transaction = await tx.transaction.create({
        data: {
          date: dateVal,
          valueDate: body.valueDate ? new Date(body.valueDate) : null,
          description,
          amount: totalAmount,
          balance: body.balance ? parseFloat(body.balance) : null,
          type,
          category: resolvedCategory,
          paymentMethod,
          referenceMonth: singleMonth,
          unitId,
          creditorId,
        },
      });

      if (allocations.length > 0) {
        await tx.transactionMonth.createMany({
          data: allocations.map((a) => ({
            transactionId: transaction.id,
            month: a.month,
            amount: a.amount,
            extraChargeId: a.extraChargeId,
          })),
        });
      }

      if (shouldRecordInvoice && creditorId) {
        await tx.supplierInvoice.create({
          data: {
            invoiceNumber,
            date: dateVal,
            creditorId,
            description,
            category: resolvedCategory || 'other',
            amountDue: Math.abs(totalAmount),
            amountPaid: Math.abs(totalAmount),
            isPaid: true,
            paymentMethod,
            transactionId: transaction.id,
          },
        });
      }

      let cashAccountUpdate: CashAccountUpdateResult | undefined;
      if (type === 'expense' && paymentMethod === 'cash') {
        cashAccountUpdate = await deductFromCashAccount(tx, totalAmount, dateVal, description);
      }

      const fullTx = await tx.transaction.findUnique({
        where: { id: transaction.id },
        include: {
          unit: true,
          creditor: true,
          monthAllocations: true,
          supplierInvoices: true,
        },
      });

      return { fullTx, cashAccountUpdate };
    });

    return NextResponse.json(
      {
        ...result.fullTx,
        ...(result.cashAccountUpdate ? { cashAccountUpdate: result.cashAccountUpdate } : {}),
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('Error creating transaction:', error);
    return NextResponse.json(
      { error: 'Failed to create transaction' },
      { status: 500 }
    );
  }
}
