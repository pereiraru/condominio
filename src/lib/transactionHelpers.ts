export const EXPENSE_CATEGORIES = [
  { value: 'electricity', label: 'Eletricidade' },
  { value: 'water', label: 'Água' },
  { value: 'gas', label: 'Gás' },
  { value: 'maintenance', label: 'Manutenção' },
  { value: 'insurance', label: 'Seguro' },
  { value: 'cleaning', label: 'Limpeza' },
  { value: 'elevator', label: 'Elevador' },
  { value: 'bank_fee', label: 'Taxa Bancária' },
  { value: 'savings', label: 'Poupança / Fundo Reserva' },
  { value: 'other', label: 'Outro' },
] as const;

export type PaymentMethod = 'cash' | 'bank_transfer';
export type AdHocPaymentOption = 'cash' | 'bank_pending' | 'bank_paid';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Numerário (Caixa)',
  bank_transfer: 'Transferência / Débito',
};

export function normalizePaymentMethod(value: unknown): PaymentMethod {
  return value === 'cash' ? 'cash' : 'bank_transfer';
}

export function calculateNextCashBalance(currentBalance: number, expenseAmount: number): number {
  const safeCurrent = Number.isFinite(currentBalance) ? currentBalance : 0;
  const safeExpense = Number.isFinite(expenseAmount) ? Math.abs(expenseAmount) : 0;
  return Math.round((safeCurrent - safeExpense + Number.EPSILON) * 100) / 100;
}

export interface RawMonthAllocationInput {
  month: string;
  amount: number;
  extraChargeId?: string | null;
}

export interface NormalizedAllocation {
  month: string;
  amount: number;
  extraChargeId: string | null;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function normalizeManualTransactionAllocations(params: {
  totalAmount: number;
  isAdHoc?: boolean;
  monthAllocations?: RawMonthAllocationInput[];
  months?: string[];
}): NormalizedAllocation[] {
  const { totalAmount, isAdHoc, monthAllocations, months } = params;

  const validExplicit = Array.isArray(monthAllocations)
    ? monthAllocations
        .map((a) => ({
          month: typeof a.month === 'string' ? a.month.trim() : '',
          amount: round2(Number(a.amount)),
          extraChargeId: a.extraChargeId ?? null,
        }))
        .filter((a) => a.month.length > 0 && Number.isFinite(a.amount) && a.amount !== 0)
    : [];

  if (isAdHoc && validExplicit.length === 0) {
    return [];
  }

  if (validExplicit.length > 0) {
    return validExplicit;
  }

  const validMonths = Array.isArray(months)
    ? months.map((m) => (typeof m === 'string' ? m.trim() : '')).filter(Boolean)
    : [];

  if (validMonths.length === 0) {
    return [];
  }

  const absTotal = round2(Math.abs(totalAmount));
  if (!Number.isFinite(absTotal) || absTotal <= 0) {
    return [];
  }

  const baseShare = round2(absTotal / validMonths.length);
  const result: NormalizedAllocation[] = validMonths.map((month, idx) => {
    if (idx < validMonths.length - 1) {
      return { month, amount: baseShare, extraChargeId: null };
    }
    const allocatedSoFar = round2(baseShare * (validMonths.length - 1));
    const remainder = round2(absTotal - allocatedSoFar);
    return {
      month,
      amount: remainder > 0 ? remainder : baseShare,
      extraChargeId: null,
    };
  });

  return result;
}
