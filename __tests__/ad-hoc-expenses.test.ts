import {
  calculateNextCashBalance,
  normalizeManualTransactionAllocations,
  normalizePaymentMethod,
} from '@/lib/transactionHelpers';

describe('normalizeManualTransactionAllocations', () => {
  it('returns empty allocations for ad-hoc expenses when no explicit allocations are given', () => {
    expect(
      normalizeManualTransactionAllocations({
        totalAmount: -152.52,
        isAdHoc: true,
        months: ['2026-12'],
      })
    ).toEqual([]);
  });

  it('preserves explicit monthAllocations including PREV-DEBT and extraChargeId', () => {
    const result = normalizeManualTransactionAllocations({
      totalAmount: 182,
      monthAllocations: [
        { month: 'PREV-DEBT', amount: 137 },
        { month: '2026-12', amount: 45, extraChargeId: null },
      ],
    });

    expect(result).toEqual([
      { month: 'PREV-DEBT', amount: 137, extraChargeId: null },
      { month: '2026-12', amount: 45, extraChargeId: null },
    ]);
  });

  it('splits legacy months array evenly and absorbs rounding cents on the last month', () => {
    const result = normalizeManualTransactionAllocations({
      totalAmount: 100,
      months: ['2026-10', '2026-11', '2026-12'],
    });

    expect(result).toEqual([
      { month: '2026-10', amount: 33.33, extraChargeId: null },
      { month: '2026-11', amount: 33.33, extraChargeId: null },
      { month: '2026-12', amount: 33.34, extraChargeId: null },
    ]);
    const total = result.reduce((sum, item) => sum + item.amount, 0);
    expect(Math.round(total * 100) / 100).toBe(100);
  });
});

describe('payment methods & cash balance deduction', () => {
  it('normalizes payment methods safely defaulting to bank_transfer', () => {
    expect(normalizePaymentMethod('cash')).toBe('cash');
    expect(normalizePaymentMethod('bank_transfer')).toBe('bank_transfer');
    expect(normalizePaymentMethod(undefined)).toBe('bank_transfer');
    expect(normalizePaymentMethod('unknown')).toBe('bank_transfer');
  });

  it('calculates exact next cash balance with cent rounding and handles negative expense inputs', () => {
    expect(calculateNextCashBalance(39, 12.35)).toBe(26.65);
    expect(calculateNextCashBalance(39, -15.4)).toBe(23.6);
    expect(calculateNextCashBalance(10, 25)).toBe(-15);
  });
});
