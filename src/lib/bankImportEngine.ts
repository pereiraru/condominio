import {
  getFeeForMonth,
  getExtraChargesForMonth,
  getTotalFeeForMonth,
} from '@/lib/feeHistory';
import { isMonthInOwnerPeriod, getOwnerForMonth } from '@/lib/ownerPeriod';
import type {
  CreditorSnapshot,
  DescriptionMappingSnapshot,
  ExistingTxRecord,
  ImportWarning,
  MatchConfidence,
  MatchedInvoiceInfo,
  MatchSource,
  ParsedBankRow,
  PendingInvoiceSnapshot,
  PreviewRowItem,
  ProposedAllocation,
  TransactionKind,
  UnitLedgerSnapshot,
} from '@/lib/bankImportTypes';

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s.\-]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripNonAscii(s: string): string {
  return s.replace(/[^\x20-\x7E]/g, '').trim();
}

export function wordSimilar(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.startsWith(b) || b.startsWith(a)) return true;

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 3 && longer.includes(shorter)) return true;

  if (shorter.length >= 3) {
    let j = 0;
    for (let i = 0; i < longer.length && j < shorter.length; i++) {
      if (longer[i] === shorter[j]) j++;
    }
    if (j === shorter.length && shorter.length >= longer.length * 0.6) return true;
  }
  return false;
}

export function namesMatch(bankName: string, ownerPattern: string): boolean {
  if (!bankName || !ownerPattern) return false;

  if (bankName.startsWith(ownerPattern) || ownerPattern.startsWith(bankName)) {
    const minLen = Math.min(bankName.length, ownerPattern.length);
    if (minLen >= 3) return true;
  }

  const bankWords = bankName.split(' ').filter((w) => w.length >= 2);
  const ownerWords = ownerPattern.split(' ').filter((w) => w.length >= 2);

  if (bankWords.length < 2 || ownerWords.length < 2) return false;
  if (!wordSimilar(bankWords[0], ownerWords[0])) return false;

  const shorter = bankWords.length <= ownerWords.length ? bankWords : ownerWords;
  const longer = bankWords.length <= ownerWords.length ? ownerWords : bankWords;

  let wordMatches = 0;
  for (const word of shorter.slice(1)) {
    if (longer.some((w) => wordSimilar(word, w))) {
      wordMatches++;
    }
  }

  const threshold = shorter.length <= 2 ? 1 : 2;
  return wordMatches >= threshold;
}

export function stripBankPrefixes(normalizedDesc: string): string {
  return normalizedDesc
    .replace(/^TR-IPS-/, '')
    .replace(/^TRF\.IPS\s+P\/\s+/, '')
    .replace(/^TRF\.P\/\s+/, '')
    .replace(/^TRF\.DE\s+/, '')
    .replace(/^TRF\.CRED\s+/, '')
    .replace(/^TRF\.\s+/, '')
    .replace(/^TR-/, '')
    .trim();
}

export function suggestMappingPattern(description: string): string | null {
  const cleaned = description
    .trim()
    .toUpperCase()
    .replace(/^TR-IPS-/, '')
    .replace(/^TRF\.IPS\s+P\/\s+/, '')
    .replace(/^TRF\.P\/\s+/, '')
    .replace(/^TRF\.DE\s+/, '')
    .replace(/^TRF\.CRED\s+/, '')
    .replace(/^TRF\.\s+/, '')
    .replace(/^TR-/, '')
    .replace(/^DD-/, '')
    .replace(/^SP-\d+\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned.length >= 5 ? cleaned : null;
}

export function nextMonth(ym: string): string {
  const [yStr, mStr] = ym.split('-');
  let y = parseInt(yStr, 10);
  let m = parseInt(mStr, 10) + 1;
  if (m > 12) {
    m = 1;
    y += 1;
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

function diffDaysUtc(dateA: string, dateB: string): number {
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  return Math.abs(a - b) / (1000 * 60 * 60 * 24);
}

function balancesCompatible(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return true;
  return Math.abs(a - b) <= 0.01;
}

function balancesExact(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return false;
  return Math.abs(a - b) <= 0.01;
}

function fuzzyAsciiPrefixMatch(a: string, b: string): boolean {
  const aa = stripNonAscii(a).toUpperCase().replace(/\s+/g, ' ').trim();
  const ab = stripNonAscii(b).toUpperCase().replace(/\s+/g, ' ').trim();
  if (!aa || !ab) return false;
  if (aa === ab) return true;
  if (aa.length >= 4 && ab.length >= 4 && (aa.startsWith(ab) || ab.startsWith(aa))) {
    return true;
  }
  return aa.length >= 6 && ab.length >= 6 && aa.slice(0, 20) === ab.slice(0, 20);
}

export function findMatchingExistingTransaction(
  row: Pick<ParsedBankRow, 'date' | 'amount' | 'description' | 'balance'>,
  existingTxs: ExistingTxRecord[],
  consumedIds: Set<string>
): ExistingTxRecord | null {
  const candidates = existingTxs.filter(
    (c) =>
      !consumedIds.has(c.id) &&
      c.date === row.date &&
      Math.abs(c.amount - row.amount) < 0.01
  );

  if (candidates.length === 0) return null;

  const rowNorm = normalizeName(row.description);

  // 1. Exact balance AND normalized description
  let match = candidates.find(
    (c) => balancesExact(c.balance, row.balance) && normalizeName(c.description) === rowNorm
  );
  if (match) {
    consumedIds.add(match.id);
    return match;
  }

  // 2. Exact/normalized description with compatible balances (never cross differing non-null balances)
  match = candidates.find(
    (c) =>
      balancesCompatible(c.balance, row.balance) &&
      (c.description.trim() === row.description.trim() || normalizeName(c.description) === rowNorm)
  );
  if (match) {
    consumedIds.add(match.id);
    return match;
  }

  // 3. Exact balance match on same day + same amount (catches admin-edited descriptions)
  if (row.balance !== null) {
    match = candidates.find((c) => balancesExact(c.balance, row.balance));
    if (match) {
      consumedIds.add(match.id);
      return match;
    }
  }

  // 4. Fuzzy ASCII description match ONLY when at least one balance is null
  match = candidates.find(
    (c) =>
      (c.balance === null || row.balance === null) &&
      fuzzyAsciiPrefixMatch(c.description, row.description)
  );
  if (match) {
    consumedIds.add(match.id);
    return match;
  }

  return null;
}

export interface EntityMatchResult {
  type: TransactionKind;
  category: string | null;
  unitId: string | null;
  creditorId: string | null;
  matchedOwnerId: string | null;
  matchSource: MatchSource;
  confidence: MatchConfidence;
  suggestedMappingPattern: string | null;
  saveMapping: boolean;
}

const BUILTIN_CREDITOR_RULES: {
  patterns: string[];
  creditorKeywords: string[];
  fallbackCategory: string;
}[] = [
  { patterns: ['OTIS'], creditorKeywords: ['OTIS'], fallbackCategory: 'elevator' },
  { patterns: ['ENDESA'], creditorKeywords: ['ENDESA'], fallbackCategory: 'electricity' },
  { patterns: ['LUAR', 'RUI MIGUEL RED'], creditorKeywords: ['LUAR'], fallbackCategory: 'cleaning' },
  {
    patterns: [
      'EMISS',
      'I.SELO',
      'IMP.SELO',
      'I.S. COM',
      'COMISS',
      'COM. MAN',
      'CONDOM',
      'SOLUÇÃO',
      'SOLUCAO',
    ],
    creditorKeywords: ['DESPESAS BANC'],
    fallbackCategory: 'bank_fee',
  },
  {
    patterns: ['EXTINTORES', 'JCSS', 'JOSE CARLOS SANDE'],
    creditorKeywords: ['EXTINTORES', 'JCSS'],
    fallbackCategory: 'maintenance',
  },
  {
    patterns: ['MUN SINTRA', 'CAMARA MUNICIPAL', 'CÂMARA MUNICIPAL'],
    creditorKeywords: ['SINTRA', 'INSPE'],
    fallbackCategory: 'elevator',
  },
  {
    patterns: ['JOSE NICOLE'],
    creditorKeywords: ['BOMBA', 'NICOLE'],
    fallbackCategory: 'maintenance',
  },
  {
    patterns: ['FABIO HENRIQUE'],
    creditorKeywords: ['FABIO'],
    fallbackCategory: 'maintenance',
  },
  { patterns: ['LEV.ATM'], creditorKeywords: ['ATM'], fallbackCategory: 'other' },
  { patterns: ['PAG.SERV'], creditorKeywords: ['SERVI'], fallbackCategory: 'other' },
];

export function matchTransactionEntity(params: {
  description: string;
  amount: number;
  date: string;
  mappings: DescriptionMappingSnapshot[];
  units: UnitLedgerSnapshot[];
  creditors: CreditorSnapshot[];
}): EntityMatchResult {
  const { description, amount, date, mappings, units, creditors } = params;
  const descUpper = description.toUpperCase();
  const descNorm = normalizeName(description);
  const txMonth = date.slice(0, 7);

  const unitById = new Map(units.map((u) => [u.id, u]));
  const creditorById = new Map(creditors.map((c) => [c.id, c]));

  // 1. Savings transfers always resolve deterministically
  if (
    descUpper.includes('POUPANÇA') ||
    descUpper.includes('POUPANCA') ||
    descUpper.includes('027-15.010650-1')
  ) {
    const savingsCreditor = creditors.find((c) => c.category === 'savings') || null;
    return {
      type: 'transfer',
      category: 'savings',
      unitId: null,
      creditorId: savingsCreditor?.id || null,
      matchedOwnerId: null,
      matchSource: 'built_in',
      confidence: 'high',
      suggestedMappingPattern: null,
      saveMapping: false,
    };
  }

  // 2. DescriptionMapping (longest pattern first)
  const sortedMappings = [...mappings].sort((a, b) => b.pattern.length - a.pattern.length);
  const matchedMapping = sortedMappings.find((m) => {
    const pUp = m.pattern.toUpperCase();
    const pNorm = normalizeName(m.pattern);
    return descUpper.includes(pUp) || (pNorm.length >= 4 && descNorm.includes(pNorm));
  });

  if (matchedMapping) {
    if (matchedMapping.unitId) {
      const unit = unitById.get(matchedMapping.unitId);
      const nameFromDesc = stripBankPrefixes(descNorm);
      const matchedOwner =
        unit?.owners.find((o) => namesMatch(nameFromDesc, normalizeName(o.name))) ||
        (unit ? getOwnerForMonth(unit.owners, txMonth) : null) ||
        null;

      return {
        type: amount < 0 ? 'expense' : 'payment',
        category: 'monthly_fee',
        unitId: matchedMapping.unitId,
        creditorId: null,
        matchedOwnerId: matchedOwner?.id || null,
        matchSource: 'mapping',
        confidence: 'high',
        suggestedMappingPattern: null,
        saveMapping: false,
      };
    }

    if (matchedMapping.creditorId) {
      const creditor = creditorById.get(matchedMapping.creditorId);
      const kind: TransactionKind =
        creditor?.category === 'bank_fee'
          ? 'fee'
          : creditor?.category === 'savings'
            ? 'transfer'
            : 'expense';
      return {
        type: kind,
        category: creditor?.category || null,
        unitId: null,
        creditorId: matchedMapping.creditorId,
        matchedOwnerId: null,
        matchSource: 'mapping',
        confidence: 'high',
        suggestedMappingPattern: null,
        saveMapping: false,
      };
    }
  }

  // 3. Built-in creditor patterns (for outgoing amounts)
  if (amount < 0) {
    for (const rule of BUILTIN_CREDITOR_RULES) {
      if (rule.patterns.some((p) => descUpper.includes(p.toUpperCase()))) {
        const creditor =
          creditors.find((c) => {
            const cNameUp = normalizeName(c.name);
            return (
              rule.creditorKeywords.some((kw) => cNameUp.includes(normalizeName(kw))) ||
              (rule.fallbackCategory === 'bank_fee' && c.category === 'bank_fee')
            );
          }) || null;

        const category = creditor?.category || rule.fallbackCategory;
        const kind: TransactionKind =
          category === 'bank_fee' ? 'fee' : category === 'savings' ? 'transfer' : 'expense';

        return {
          type: kind,
          category,
          unitId: null,
          creditorId: creditor?.id || null,
          matchedOwnerId: null,
          matchSource: 'built_in',
          confidence: creditor ? 'high' : 'low',
          suggestedMappingPattern: null,
          saveMapping: false,
        };
      }
    }
  }

  // 4. Fuzzy owner name matching (for incoming amounts)
  if (amount > 0) {
    const nameFromDesc = stripBankPrefixes(descNorm);
    const ownerCandidates: {
      unitId: string;
      ownerId: string;
      pattern: string;
      inPeriod: boolean;
    }[] = [];

    for (const unit of units) {
      for (const owner of unit.owners) {
        const ownerNorm = normalizeName(owner.name);
        if (!ownerNorm) continue;
        if (namesMatch(nameFromDesc, ownerNorm)) {
          ownerCandidates.push({
            unitId: unit.id,
            ownerId: owner.id,
            pattern: ownerNorm,
            inPeriod: isMonthInOwnerPeriod(txMonth, owner.startMonth, owner.endMonth),
          });
        }
      }
    }

    if (ownerCandidates.length > 0) {
      ownerCandidates.sort((a, b) => {
        if (a.inPeriod !== b.inPeriod) return a.inPeriod ? -1 : 1;
        return b.pattern.length - a.pattern.length;
      });

      const distinctUnitsAll = new Set(ownerCandidates.map((c) => c.unitId));
      const inPeriodCandidates = ownerCandidates.filter((c) => c.inPeriod);
      const distinctUnitsInPeriod = new Set(inPeriodCandidates.map((c) => c.unitId));

      let chosen = ownerCandidates[0];
      let confidence: MatchConfidence = 'medium';

      if (distinctUnitsAll.size > 1) {
        if (distinctUnitsInPeriod.size === 1) {
          chosen = inPeriodCandidates[0];
          confidence = 'medium';
        } else {
          confidence = 'low';
        }
      }

      const suggestedPattern = suggestMappingPattern(description);
      return {
        type: 'payment',
        category: 'monthly_fee',
        unitId: chosen.unitId,
        creditorId: null,
        matchedOwnerId: chosen.ownerId,
        matchSource: 'owner_name',
        confidence,
        suggestedMappingPattern: suggestedPattern,
        saveMapping: confidence !== 'low' && Boolean(suggestedPattern),
      };
    }
  }

  // 5. Unmatched
  return {
    type: amount > 0 ? 'payment' : 'expense',
    category: null,
    unitId: null,
    creditorId: null,
    matchedOwnerId: null,
    matchSource: 'unmatched',
    confidence: 'none',
    suggestedMappingPattern: suggestMappingPattern(description),
    saveMapping: false,
  };
}

function cloneLedgers(
  ledgers: Record<string, UnitLedgerSnapshot>
): Record<string, UnitLedgerSnapshot> {
  const cloned: Record<string, UnitLedgerSnapshot> = {};
  for (const [id, l] of Object.entries(ledgers)) {
    cloned[id] = {
      ...l,
      feeHistory: [...l.feeHistory],
      extraCharges: [...l.extraCharges],
      owners: l.owners.map((o) => ({ ...o })),
      basePaidByMonth: { ...l.basePaidByMonth },
      extraPaidByKey: { ...l.extraPaidByKey },
    };
  }
  return cloned;
}

function isOneOffCreditorDescription(description: string): boolean {
  const descUp = description.toUpperCase();
  return (
    descUp.includes('LEV.ATM') ||
    descUp.includes('PAG.SERV') ||
    descUp.includes('COMPRA ') ||
    descUp.includes('INSPEC')
  );
}

export function simulateBatchAllocations(params: {
  items: PreviewRowItem[];
  unitLedgers: Record<string, UnitLedgerSnapshot>;
  creditors: CreditorSnapshot[];
  pendingInvoices: PendingInvoiceSnapshot[];
}): PreviewRowItem[] {
  const { items, unitLedgers, creditors, pendingInvoices } = params;
  const ledgers = cloneLedgers(unitLedgers);
  const creditorsById = new Map(creditors.map((c) => [c.id, c]));
  const sortedInvoices = [...pendingInvoices].sort((a, b) => a.date.localeCompare(b.date));
  const consumedInvoiceIds = new Set<string>();

  return items.map((item) => {
    const warnings: ImportWarning[] = [];

    if (item.status === 'duplicate') {
      if (item.existingIsUnassigned) {
        warnings.push({
          code: 'existing_unallocated',
          severity: 'info',
          message: 'Já existe na BD sem atribuição (use Auto-Atribuir se necessário).',
        });
      } else if (item.existingIsUnallocated) {
        warnings.push({
          code: 'existing_unallocated',
          severity: 'info',
          message: 'Já existe na BD sem alocação mensal.',
        });
      }
      return { ...item, warnings };
    }

    const txMonth = item.date.slice(0, 7);

    // Base entity warnings
    if (!item.unitId && !item.creditorId && item.category !== 'savings') {
      warnings.push({
        code: 'unassigned',
        severity: 'warning',
        message: 'Sem atribuição automática — selecionar fração ou credor.',
      });
    }
    if (item.matchSource === 'owner_name' && item.confidence === 'low') {
      warnings.push({
        code: 'ambiguous_owner_match',
        severity: 'warning',
        message: 'Nome corresponde a mais do que uma fração — confirmar atribuição.',
      });
    }
    if (item.unitId && item.amount < 0) {
      warnings.push({
        code: 'unusual_sign',
        severity: 'warning',
        message: 'Movimento negativo atribuído a fração — confirmar se é devolução.',
      });
    }
    if (item.creditorId && item.category !== 'savings' && item.amount > 0) {
      warnings.push({
        code: 'unusual_sign',
        severity: 'warning',
        message: 'Movimento positivo atribuído a credor — confirmar se é estorno.',
      });
    }

    if (!item.include) {
      return {
        ...item,
        allocations: item.allocationsCustomized ? item.allocations : [],
        matchedInvoice: null,
        reconcileInvoice: false,
        warnings,
      };
    }

    // Customized manual allocations
    if (item.allocationsCustomized) {
      const allocSum = round2(
        item.allocations.reduce((s, a) => s + Math.abs(a.amount), 0)
      );
      if (Math.abs(allocSum - Math.abs(item.amount)) > 0.01) {
        warnings.push({
          code: 'unallocated_remainder',
          severity: 'error',
          message: `Soma das alocações (${allocSum.toFixed(2)}€) difere do movimento (${Math.abs(item.amount).toFixed(2)}€).`,
        });
      }
      if (item.unitId && ledgers[item.unitId] && item.amount > 0) {
        const ledger = ledgers[item.unitId];
        for (const a of item.allocations) {
          if (a.month === 'PREV-DEBT') {
            ledger.prevDebtPaid = round2(ledger.prevDebtPaid + a.amount);
          } else if (a.extraChargeId) {
            const key = `${a.month}|${a.extraChargeId}`;
            ledger.extraPaidByKey[key] = round2((ledger.extraPaidByKey[key] || 0) + a.amount);
          } else {
            ledger.basePaidByMonth[a.month] = round2(
              (ledger.basePaidByMonth[a.month] || 0) + a.amount
            );
          }
        }
      }
      return { ...item, warnings };
    }

    // Savings transfer
    if (item.category === 'savings') {
      return {
        ...item,
        type: 'transfer',
        allocations: [{ month: txMonth, amount: item.amount, extraChargeId: null, label: 'Poupança' }],
        matchedInvoice: null,
        reconcileInvoice: false,
        warnings,
      };
    }

    // Unit payment
    if (item.unitId && item.amount > 0 && ledgers[item.unitId]) {
      const ledger = ledgers[item.unitId];
      const ownerByPeriod = getOwnerForMonth(ledger.owners, txMonth);
      const owner =
        (item.matchedOwnerId
          ? ledger.owners.find((o) => o.id === item.matchedOwnerId)
          : null) ||
        (ownerByPeriod ? ledger.owners.find((o) => o.id === ownerByPeriod.id) : null) ||
        ledger.owners.find((o) => !o.endMonth) ||
        ledger.owners[0] ||
        null;

      const sortedFees = [...ledger.feeHistory].sort((a, b) =>
        a.effectiveFrom.localeCompare(b.effectiveFrom)
      );
      const earliestFeeFrom = sortedFees.length > 0 ? sortedFees[0].effectiveFrom : '2024-01';
      const periodStart = owner?.startMonth || earliestFeeFrom || '2024-01';
      const periodEnd = owner?.endMonth || null;

      const ownerPrevDebtTotal = owner?.endMonth
        ? owner.previousDebt
        : ledger.owners.reduce((sum, o) => sum + (o.endMonth ? 0 : o.previousDebt), 0);
      const prevDebtRemaining = Math.max(0, round2(ownerPrevDebtTotal - ledger.prevDebtPaid));

      const allocations: ProposedAllocation[] = [];
      let remaining = round2(item.amount);

      const allocateInMonth = (m: string) => {
        if (periodEnd && m > periodEnd) return;

        const baseFee = getFeeForMonth(ledger.feeHistory, m, ledger.monthlyFee);
        const basePaid = ledger.basePaidByMonth[m] || 0;
        const baseNeed = Math.max(0, round2(baseFee - basePaid));

        if (baseNeed > 0.005 && remaining > 0.005) {
          const alloc = round2(Math.min(baseNeed, remaining));
          allocations.push({ month: m, amount: alloc, extraChargeId: null });
          ledger.basePaidByMonth[m] = round2(basePaid + alloc);
          remaining = round2(remaining - alloc);
        }

        const extras = getExtraChargesForMonth(ledger.extraCharges, m, ledger.id).sort((a, b) =>
          (a.effectiveFrom || '').localeCompare(b.effectiveFrom || '')
        );
        for (const extra of extras) {
          if (!extra.id || remaining <= 0.005) continue;
          const extraKey = `${m}|${extra.id}`;
          const extraPaid = ledger.extraPaidByKey[extraKey] || 0;
          const extraNeed = Math.max(0, round2(extra.amount - extraPaid));
          if (extraNeed > 0.005) {
            const alloc = round2(Math.min(extraNeed, remaining));
            allocations.push({
              month: m,
              amount: alloc,
              extraChargeId: extra.id,
              label: extra.description,
            });
            ledger.extraPaidByKey[extraKey] = round2(extraPaid + alloc);
            remaining = round2(remaining - alloc);
          }
        }
      };

      // Step A: Fill unpaid months chronologically from periodStart through txMonth
      let cursor = periodStart;
      let guard = 0;
      while (cursor <= txMonth && remaining > 0.005 && guard < 240) {
        allocateInMonth(cursor);
        cursor = nextMonth(cursor);
        guard++;
      }

      // Step B: Surplus pays down PREV-DEBT if any
      let prevDebtApplied = 0;
      if (remaining > 0.005 && prevDebtRemaining > 0.005) {
        prevDebtApplied = round2(Math.min(remaining, prevDebtRemaining));
        allocations.push({
          month: 'PREV-DEBT',
          amount: prevDebtApplied,
          extraChargeId: null,
          label: 'Dívida Anterior',
        });
        ledger.prevDebtPaid = round2(ledger.prevDebtPaid + prevDebtApplied);
        remaining = round2(remaining - prevDebtApplied);
        warnings.push({
          code: 'prev_debt_applied',
          severity: 'info',
          message: `Abatimento de ${prevDebtApplied.toFixed(2)}€ à Dívida Anterior.`,
        });
      }

      // Step C: Advance / lump-sum payment onto future months (> txMonth, up to 36 months)
      let futureCursor = nextMonth(txMonth);
      for (let i = 0; i < 36 && remaining > 0.005; i++) {
        if (periodEnd && futureCursor > periodEnd) break;
        allocateInMonth(futureCursor);
        futureCursor = nextMonth(futureCursor);
      }

      // Step D: Unallocated remainder warning
      if (remaining > 0.005) {
        warnings.push({
          code: 'unallocated_remainder',
          severity: 'warning',
          message: `Sobram ${remaining.toFixed(2)}€ sem mês disponível no período do proprietário.`,
        });
      }

      // Unit payment alerts
      const regularAllocs = allocations.filter((a) => a.month !== 'PREV-DEBT');
      const uniqueMonths = Array.from(new Set(regularAllocs.map((a) => a.month))).sort();
      const expectedTotal = round2(
        getTotalFeeForMonth(
          ledger.feeHistory,
          ledger.extraCharges,
          txMonth,
          ledger.monthlyFee,
          ledger.id
        ).total
      );

      if (uniqueMonths.length > 1) {
        warnings.push({
          code: 'multi_month_allocation',
          severity: 'info',
          message: `Distribuído por ${uniqueMonths.length} meses (${uniqueMonths[0]} → ${uniqueMonths[uniqueMonths.length - 1]}).`,
        });
      }

      const pastMonths = uniqueMonths.filter((m) => m < txMonth);
      if (pastMonths.length > 0) {
        warnings.push({
          code: 'allocated_to_past_month',
          severity: 'info',
          message: `Alocado a mês anterior em falta (${pastMonths.join(', ')}).`,
        });
      }

      const regularSum = round2(regularAllocs.reduce((s, a) => s + a.amount, 0));
      const isCleanPrevDebtSplit =
        prevDebtApplied > 0 && Math.abs(regularSum - expectedTotal) <= 0.01;
      const isExactMultiple =
        expectedTotal > 0 &&
        Math.abs(item.amount / expectedTotal - Math.round(item.amount / expectedTotal)) <= 0.001;

      if (
        expectedTotal > 0 &&
        Math.abs(item.amount - expectedTotal) > 0.01 &&
        !isCleanPrevDebtSplit &&
        !isExactMultiple
      ) {
        warnings.push({
          code: 'unusual_unit_amount',
          severity: 'warning',
          message: `Valor diferente da quota esperada (${item.amount.toFixed(2)}€ vs ${expectedTotal.toFixed(2)}€).`,
        });
      }

      return {
        ...item,
        allocations,
        matchedInvoice: null,
        reconcileInvoice: false,
        warnings,
      };
    }

    // Creditor expense / fee
    if (item.creditorId && item.amount < 0) {
      const absAmt = round2(Math.abs(item.amount));
      const allocations: ProposedAllocation[] = [
        { month: txMonth, amount: item.amount, extraChargeId: null },
      ];

      // Match pending SupplierInvoice within ±45 days
      const foundInv = sortedInvoices.find(
        (inv) =>
          !consumedInvoiceIds.has(inv.id) &&
          inv.creditorId === item.creditorId &&
          Math.abs(inv.amountDue - absAmt) < 0.01 &&
          diffDaysUtc(inv.date, item.date) <= 45
      );

      let matchedInvoice: MatchedInvoiceInfo | null = null;
      let reconcileInvoice = false;
      if (foundInv) {
        consumedInvoiceIds.add(foundInv.id);
        matchedInvoice = {
          id: foundInv.id,
          invoiceNumber: foundInv.invoiceNumber,
          description: foundInv.description,
          date: foundInv.date,
          amountDue: foundInv.amountDue,
        };
        reconcileInvoice =
          item.matchedInvoice?.id === foundInv.id ? item.reconcileInvoice : true;
      }

      const creditor = creditorsById.get(item.creditorId);
      if (
        creditor?.isFixed &&
        (creditor.amountDue != null || creditor.feeHistory.length > 0) &&
        !isOneOffCreditorDescription(item.description) &&
        !matchedInvoice
      ) {
        const expected = getFeeForMonth(
          creditor.feeHistory,
          txMonth,
          creditor.amountDue || 0
        );
        if (expected > 0 && Math.abs(absAmt - expected) > 0.01) {
          warnings.push({
            code: 'creditor_amount_mismatch',
            severity: 'warning',
            message: `Valor diferente do acordado (${absAmt.toFixed(2)}€ vs ${expected.toFixed(2)}€ previsto).`,
          });
        }
      }

      return {
        ...item,
        allocations,
        matchedInvoice,
        reconcileInvoice,
        warnings,
      };
    }

    // Fallback (unassigned or unusual sign without matching entity rule)
    return {
      ...item,
      allocations: [],
      matchedInvoice: null,
      reconcileInvoice: false,
      warnings,
    };
  });
}

export function computeMonthlySnapshotsFromRows(
  rows: { date: string; balance: number | null }[]
): { month: string; date: string; balance: number }[] {
  const byMonth: Record<string, { date: string; balance: number }> = {};
  for (const row of rows) {
    if (row.balance === null || !Number.isFinite(row.balance)) continue;
    const ym = row.date.slice(0, 7);
    // Rows are ordered chronologically, so later rows on the same date/month represent the final balance
    if (!byMonth[ym] || row.date >= byMonth[ym].date) {
      byMonth[ym] = { date: row.date, balance: round2(row.balance) };
    }
  }
  return Object.keys(byMonth)
    .sort()
    .map((month) => ({
      month,
      date: byMonth[month].date,
      balance: byMonth[month].balance,
    }));
}

export function computeSavingsUpdatesFromRows(
  rows: { date: string; amount: number; category: string | null }[]
): { month: string; date: string; delta: number }[] {
  const byMonth: Record<string, { date: string; delta: number }> = {};
  for (const row of rows) {
    if (row.category !== 'savings') continue;
    const ym = row.date.slice(0, 7);
    const delta = round2(-row.amount);
    if (!byMonth[ym]) {
      byMonth[ym] = { date: row.date, delta: 0 };
    }
    byMonth[ym].delta = round2(byMonth[ym].delta + delta);
    if (row.date > byMonth[ym].date) {
      byMonth[ym].date = row.date;
    }
  }
  return Object.keys(byMonth)
    .sort()
    .map((month) => ({
      month,
      date: byMonth[month].date,
      delta: byMonth[month].delta,
    }));
}

export interface SnapshotState {
  id: string;
  month: string; // YYYY-MM
  date: string; // YYYY-MM-DD
  balance: number;
}

export type SnapshotPlanAction =
  | { op: 'create'; month: string; date: string; balance: number; description: string }
  | { op: 'update'; id: string; month: string; date: string; balance: number; description?: string };

export function planCurrentAccountSnapshotActions(
  existingSnapshots: SnapshotState[],
  incoming: { month: string; date: string; balance: number }[]
): SnapshotPlanAction[] {
  const actions: SnapshotPlanAction[] = [];
  const byMonth = new Map<string, SnapshotState>();
  for (const s of existingSnapshots) {
    const prev = byMonth.get(s.month);
    if (!prev || s.date >= prev.date) {
      byMonth.set(s.month, s);
    }
  }

  for (const item of incoming) {
    const existing = byMonth.get(item.month);
    if (existing) {
      // Never regress a newer snapshot with an older date
      if (item.date >= existing.date) {
        actions.push({
          op: 'update',
          id: existing.id,
          month: item.month,
          date: item.date,
          balance: round2(item.balance),
          description: `Saldo final de ${item.month}`,
        });
      }
    } else {
      actions.push({
        op: 'create',
        month: item.month,
        date: item.date,
        balance: round2(item.balance),
        description: `Saldo final de ${item.month}`,
      });
    }
  }

  return actions;
}

export function planSavingsAccountSnapshotActions(
  existingSnapshots: SnapshotState[],
  deltas: { month: string; date: string; delta: number }[]
): SnapshotPlanAction[] {
  const working: (SnapshotState & { isNew?: boolean })[] = existingSnapshots
    .map((s) => ({ ...s }))
    .sort((a, b) => a.month.localeCompare(b.month) || a.date.localeCompare(b.date));

  const createdKeys = new Set<string>();
  const updatedIds = new Set<string>();

  for (const entry of [...deltas].sort((a, b) => a.month.localeCompare(b.month))) {
    if (Math.abs(entry.delta) < 0.005) continue;

    let existingIdx = -1;
    for (let idx = working.length - 1; idx >= 0; idx--) {
      if (working[idx].month === entry.month) {
        existingIdx = idx;
        break;
      }
    }
    if (existingIdx !== -1) {
      const target = working[existingIdx];
      target.balance = round2(target.balance + entry.delta);
      if (entry.date > target.date) target.date = entry.date;
      if (!target.isNew) updatedIds.add(target.id);
    } else {
      const prev = [...working]
        .filter((s) => s.month < entry.month)
        .sort((a, b) => a.month.localeCompare(b.month) || a.date.localeCompare(b.date))
        .pop();
      const newBal = round2((prev?.balance || 0) + entry.delta);
      const newSnap: SnapshotState & { isNew?: boolean } = {
        id: `new:${entry.month}`,
        month: entry.month,
        date: entry.date,
        balance: newBal,
        isNew: true,
      };
      working.push(newSnap);
      createdKeys.add(newSnap.id);
    }

    // Cascade delta forward to any later months' snapshots
    for (const snap of working) {
      if (snap.month > entry.month) {
        snap.balance = round2(snap.balance + entry.delta);
        if (!snap.isNew) updatedIds.add(snap.id);
      }
    }
  }

  const actions: SnapshotPlanAction[] = [];
  for (const snap of working.sort((a, b) => a.month.localeCompare(b.month))) {
    if (snap.isNew && createdKeys.has(snap.id)) {
      actions.push({
        op: 'create',
        month: snap.month,
        date: snap.date,
        balance: snap.balance,
        description: `Saldo mensal ${snap.month}`,
      });
    } else if (!snap.isNew && updatedIds.has(snap.id)) {
      actions.push({
        op: 'update',
        id: snap.id,
        month: snap.month,
        date: snap.date,
        balance: snap.balance,
      });
    }
  }

  return actions;
}
