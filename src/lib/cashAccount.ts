import type { Prisma } from '@prisma/client';
import { calculateNextCashBalance } from './transactionHelpers';

export interface CashAccountUpdateResult {
  updated: boolean;
  accountId?: string;
  accountName?: string;
  previousBalance?: number;
  newBalance?: number;
}

/**
 * Deducts a cash expense amount from the condominium's Caixa ("cash") bank account
 * by appending a monotonically dated BankAccountSnapshot inside the caller's Prisma transaction.
 */
export async function deductFromCashAccount(
  tx: Prisma.TransactionClient,
  amount: number,
  date: Date,
  description: string
): Promise<CashAccountUpdateResult> {
  const cashAccount = await tx.bankAccount.findFirst({
    where: { accountType: 'cash' },
    include: {
      snapshots: {
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: 1,
      },
    },
  });

  if (!cashAccount) {
    return { updated: false };
  }

  const latest = cashAccount.snapshots[0];
  const previousBalance = latest?.balance ?? 0;
  const newBalance = calculateNextCashBalance(previousBalance, amount);

  // Ensure new snapshot sorts strictly after any existing snapshot with the same or newer timestamp.
  const snapshotDate =
    latest && date.getTime() <= latest.date.getTime()
      ? new Date(latest.date.getTime() + 1000)
      : date;

  await tx.bankAccountSnapshot.create({
    data: {
      bankAccountId: cashAccount.id,
      date: snapshotDate,
      balance: newBalance,
      description: `Pagamento numerário: ${description}`,
    },
  });

  return {
    updated: true,
    accountId: cashAccount.id,
    accountName: cashAccount.name,
    previousBalance,
    newBalance,
  };
}
