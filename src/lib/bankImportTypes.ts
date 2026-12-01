import type { FeeHistoryRecord, ExtraChargeRecord } from '@/lib/feeHistory';

export type BankExtractFormat = 'csv' | 'tsv' | 'txt' | 'xls' | 'xlsx';
export type DateOrder = 'iso' | 'mdy' | 'dmy';

export interface ParsedBankRow {
  rowIndex: number;
  date: string; // YYYY-MM-DD
  valueDate: string | null; // YYYY-MM-DD
  description: string;
  rawDescription: string;
  amount: number;
  balance: number | null;
}

export interface BalanceChainMismatch {
  rowIndex: number;
  date: string;
  description: string;
  expectedBalance: number;
  actualBalance: number;
  diff: number;
}

export interface BalanceChainCheck {
  verified: boolean;
  checkedLinks: number;
  mismatches: BalanceChainMismatch[];
}

export interface ParseBankExtractResult {
  format: BankExtractFormat;
  rows: ParsedBankRow[];
  parseErrors: string[];
  wasReversed: boolean;
  dateOrder: DateOrder;
  balanceChainCheck: BalanceChainCheck;
}

export type ImportWarningCode =
  | 'unassigned'
  | 'ambiguous_owner_match'
  | 'creditor_amount_mismatch'
  | 'unusual_unit_amount'
  | 'allocated_to_past_month'
  | 'prev_debt_applied'
  | 'multi_month_allocation'
  | 'unallocated_remainder'
  | 'unusual_sign'
  | 'balance_chain_warning'
  | 'opening_balance_mismatch'
  | 'existing_unallocated';

export type ImportWarningSeverity = 'info' | 'warning' | 'error';

export interface ImportWarning {
  code: ImportWarningCode;
  severity: ImportWarningSeverity;
  message: string;
}

export interface ProposedAllocation {
  month: string; // "YYYY-MM" or "PREV-DEBT"
  amount: number;
  extraChargeId?: string | null;
  label?: string;
}

export interface MatchedInvoiceInfo {
  id: string;
  invoiceNumber: string | null;
  description: string;
  date: string; // YYYY-MM-DD
  amountDue: number;
}

export type TransactionKind = 'payment' | 'expense' | 'fee' | 'transfer';
export type MatchSource = 'mapping' | 'built_in' | 'owner_name' | 'manual' | 'unmatched';
export type MatchConfidence = 'high' | 'medium' | 'low' | 'none';

export interface PreviewRowItem {
  tempId: string;
  rowIndex: number;
  status: 'new' | 'duplicate';
  date: string; // YYYY-MM-DD
  valueDate: string | null; // YYYY-MM-DD
  description: string;
  amount: number;
  balance: number | null;
  existingTransactionId?: string;
  willUpdateBalance?: boolean;
  existingIsUnassigned?: boolean;
  existingIsUnallocated?: boolean;
  include: boolean;
  type: TransactionKind;
  category: string | null;
  unitId: string | null;
  creditorId: string | null;
  matchedOwnerId: string | null;
  matchSource: MatchSource;
  confidence: MatchConfidence;
  allocations: ProposedAllocation[];
  allocationsCustomized?: boolean;
  matchedInvoice: MatchedInvoiceInfo | null;
  reconcileInvoice: boolean;
  suggestedMappingPattern: string | null;
  saveMapping: boolean;
  warnings: ImportWarning[];
}

export interface OwnerSnapshot {
  id: string;
  name: string;
  startMonth: string | null;
  endMonth: string | null;
  previousDebt: number;
}

export interface UnitLedgerSnapshot {
  id: string;
  code: string;
  monthlyFee: number;
  feeHistory: FeeHistoryRecord[];
  extraCharges: ExtraChargeRecord[];
  owners: OwnerSnapshot[];
  basePaidByMonth: Record<string, number>;
  extraPaidByKey: Record<string, number>; // "YYYY-MM|extraChargeId"
  prevDebtPaid: number;
}

export interface CreditorSnapshot {
  id: string;
  name: string;
  category: string;
  isFixed: boolean;
  amountDue: number | null;
  feeHistory: FeeHistoryRecord[];
}

export interface PendingInvoiceSnapshot {
  id: string;
  creditorId: string;
  invoiceNumber: string | null;
  description: string;
  date: string; // YYYY-MM-DD
  amountDue: number;
}

export interface DescriptionMappingSnapshot {
  id: string;
  pattern: string;
  unitId: string | null;
  creditorId: string | null;
}

export interface ExistingTxRecord {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  description: string;
  balance: number | null;
  unitId: string | null;
  creditorId: string | null;
  category: string | null;
  hasAllocations: boolean;
}

export interface OpeningBalanceCheck {
  checked: boolean;
  matches: boolean;
  dbLastDate: string | null;
  dbLastBalance: number | null;
  expectedOpeningBalance: number | null;
  diff: number | null;
}

export interface BankImportPreviewSummary {
  totalRows: number;
  newCount: number;
  duplicateCount: number;
  balanceBackfillCount: number;
  readyCount: number;
  needsReviewCount: number;
  unassignedCount: number;
  matchedInvoicesCount: number;
  errorCount: number;
  existingNeedsAttentionCount: number;
  totalNewIncome: number;
  totalNewExpenses: number;
  totalNewSavings: number;
  netChange: number;
  currentAccountName: string;
  currentDbBalance: number | null;
  projectedCurrentBalance: number | null;
  savingsAccountName: string;
  currentSavingsBalance: number | null;
  projectedSavingsBalance: number | null;
}

export interface BankImportPreviewResponse {
  success: true;
  fileName: string;
  format: BankExtractFormat;
  dateRange: { from: string | null; to: string | null };
  balanceChainCheck: BalanceChainCheck;
  openingBalanceCheck: OpeningBalanceCheck;
  summary: BankImportPreviewSummary;
  fileWarnings: ImportWarning[];
  parseErrors: string[];
  items: PreviewRowItem[];
  unitLedgers: Record<string, UnitLedgerSnapshot>;
  creditors: CreditorSnapshot[];
  pendingInvoices: PendingInvoiceSnapshot[];
}

export interface BankImportCommitItem {
  tempId: string;
  rowIndex: number;
  date: string;
  valueDate: string | null;
  description: string;
  amount: number;
  balance: number | null;
  type: TransactionKind;
  category: string | null;
  unitId: string | null;
  creditorId: string | null;
  allocations: ProposedAllocation[];
  matchedInvoiceId?: string | null;
  reconcileInvoice?: boolean;
  suggestedMappingPattern?: string | null;
  saveMapping?: boolean;
}

export interface BankImportBalanceUpdate {
  transactionId: string;
  balance: number;
}

export interface BankImportMonthlySnapshotInput {
  month: string; // YYYY-MM
  date: string; // YYYY-MM-DD
  balance: number;
}

export interface BankImportCommitRequest {
  items: BankImportCommitItem[];
  balanceUpdates: BankImportBalanceUpdate[];
  monthlySnapshots: BankImportMonthlySnapshotInput[];
}

export interface BankImportCommitResponse {
  success: boolean;
  message: string;
  importedCount: number;
  duplicateCount: number;
  updatedCount: number;
  autoAssignedCount: number;
  allocatedCount: number;
  reconciledInvoicesCount: number;
  mappingsSavedCount: number;
  latestBalance: number;
  savingsBalance: number | null;
  errors: string[];
}
