'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Unit, Creditor } from '@/lib/types';
import { simulateBatchAllocations, round2 } from '@/lib/bankImportEngine';
import type {
  BankImportCommitResponse,
  BankImportPreviewResponse,
  ImportWarning,
  PreviewRowItem,
  ProposedAllocation,
} from '@/lib/bankImportTypes';

interface BankImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: () => void;
  units: Unit[];
  creditors: Creditor[];
}

type ModalStep = 'upload' | 'review' | 'done';
type ReviewTab = 'review' | 'new' | 'duplicates' | 'all' | 'errors';

const fmtEur = (n: number) =>
  n.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

const fmtSignedEur = (n: number) =>
  (n > 0 ? '+' : '') +
  n.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
  ' €';

function formatPtDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function warningBadgeClass(w: ImportWarning): string {
  if (w.severity === 'error') return 'bg-red-100 text-red-800 border-red-200';
  if (w.severity === 'warning') return 'bg-amber-100 text-amber-800 border-amber-200';
  return 'bg-blue-50 text-blue-700 border-blue-200';
}

export default function BankImportModal({
  isOpen,
  onClose,
  onImported,
  units,
  creditors,
}: BankImportModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadBtnRef = useRef<HTMLButtonElement>(null);
  const continueBtnRef = useRef<HTMLButtonElement>(null);

  const titleId = useId();
  const tableCaptionId = useId();
  const discardHintId = useId();

  const [step, setStep] = useState<ModalStep>('upload');
  const [dragActive, setDragActive] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [preview, setPreview] = useState<BankImportPreviewResponse | null>(null);
  const [items, setItems] = useState<PreviewRowItem[]>([]);
  const [activeTab, setActiveTab] = useState<ReviewTab>('review');
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [commitResult, setCommitResult] = useState<BankImportCommitResponse | null>(null);

  // Sync native <dialog> top-layer modal open/close state
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        setStep('upload');
        setErrorMessage(null);
        setPreview(null);
        setItems([]);
        setExpandedRowId(null);
        setShowDiscardConfirm(false);
        setCommitResult(null);
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  // Intercept Esc / cancel event when in review step with unsaved changes
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      if (step === 'review' && !committing) {
        e.preventDefault();
        setShowDiscardConfirm(true);
        requestAnimationFrame(() => continueBtnRef.current?.focus());
      }
    };

    const handleClose = () => {
      if (isOpen) {
        onClose();
      }
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
    };
  }, [step, committing, isOpen, onClose]);

  const resimulate = (nextItems: PreviewRowItem[], currentPreview: BankImportPreviewResponse) => {
    return simulateBatchAllocations({
      items: nextItems,
      unitLedgers: currentPreview.unitLedgers,
      creditors: currentPreview.creditors,
      pendingInvoices: currentPreview.pendingInvoices,
    });
  };

  async function processFile(file: File) {
    setAnalyzing(true);
    setErrorMessage(null);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch('/api/import/bank-extract/preview', {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMessage(data.error || 'Erro ao analisar o ficheiro.');
        return;
      }

      const typed = data as BankImportPreviewResponse;
      setPreview(typed);
      setItems(typed.items);
      setExpandedRowId(null);
      setShowDiscardConfirm(false);
      setActiveTab(
        typed.summary.needsReviewCount > 0
          ? 'review'
          : typed.summary.newCount > 0
            ? 'new'
            : 'duplicates'
      );
      setStep('review');
    } catch {
      setErrorMessage('Erro de ligação ao servidor durante a análise.');
    } finally {
      setAnalyzing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) processFile(file);
  }

  // Live computed counters derived from current edited items
  const liveStats = useMemo(() => {
    const newItems = items.filter((i) => i.status === 'new');
    const dupItems = items.filter((i) => i.status === 'duplicate');
    const includedNew = newItems.filter((i) => i.include);
    const needsReviewItems = newItems.filter((i) =>
      i.warnings.some((w) => w.severity === 'warning' || w.severity === 'error')
    );
    const errorItems = includedNew.filter((i) =>
      i.warnings.some((w) => w.severity === 'error')
    );
    const unassignedNew = includedNew.filter(
      (i) => !i.unitId && !i.creditorId && i.category !== 'savings'
    );
    const readyCount = newItems.length - needsReviewItems.length;
    const backfillCount = dupItems.filter((i) => i.willUpdateBalance).length;
    const matchedInvoicesCount = includedNew.filter(
      (i) => Boolean(i.matchedInvoice) && i.reconcileInvoice
    ).length;

    let income = 0;
    let expenses = 0;
    let savingsDelta = 0;
    for (const i of includedNew) {
      if (i.category === 'savings') {
        savingsDelta = round2(savingsDelta + round2(-i.amount));
      } else if (i.amount > 0) {
        income = round2(income + i.amount);
      } else {
        expenses = round2(expenses + i.amount);
      }
    }

    const currSav = preview?.summary.currentSavingsBalance ?? null;
    const projectedSavings = currSav !== null ? round2(currSav + savingsDelta) : null;

    return {
      newCount: newItems.length,
      dupCount: dupItems.length,
      includedCount: includedNew.length,
      needsReviewCount: needsReviewItems.length,
      readyCount,
      errorCount: errorItems.length,
      unassignedCount: unassignedNew.length,
      backfillCount,
      matchedInvoicesCount,
      income,
      expenses,
      savingsDelta,
      projectedSavings,
    };
  }, [items, preview]);

  const visibleItems = useMemo(() => {
    switch (activeTab) {
      case 'review':
        return items.filter(
          (i) =>
            i.status === 'new' &&
            i.warnings.some((w) => w.severity === 'warning' || w.severity === 'error')
        );
      case 'new':
        return items.filter((i) => i.status === 'new');
      case 'duplicates':
        return items.filter((i) => i.status === 'duplicate');
      case 'errors':
        return [];
      default:
        return items;
    }
  }, [items, activeTab]);

  const visibleNewItems = useMemo(
    () => visibleItems.filter((i) => i.status === 'new'),
    [visibleItems]
  );
  const allVisibleNewSelected =
    visibleNewItems.length > 0 && visibleNewItems.every((i) => i.include);

  function toggleAllVisibleNew() {
    if (!preview) return;
    const targetIds = new Set(visibleNewItems.map((i) => i.tempId));
    const nextVal = !allVisibleNewSelected;
    const next = items.map((i) => (targetIds.has(i.tempId) ? { ...i, include: nextVal } : i));
    setItems(resimulate(next, preview));
  }

  function handleToggleInclude(tempId: string) {
    if (!preview) return;
    const next = items.map((i) =>
      i.tempId === tempId ? { ...i, include: !i.include } : i
    );
    setItems(resimulate(next, preview));
  }

  function handleEntityChange(tempId: string, selectVal: string) {
    if (!preview) return;
    const next = items.map((item) => {
      if (item.tempId !== tempId) return item;

      if (!selectVal) {
        return {
          ...item,
          unitId: null,
          creditorId: null,
          category: null,
          type: (item.amount > 0 ? 'payment' : 'expense') as PreviewRowItem['type'],
          matchedOwnerId: null,
          matchSource: 'unmatched' as const,
          confidence: 'none' as const,
          allocationsCustomized: false,
          saveMapping: false,
        };
      }

      if (selectVal === 'savings') {
        const savCred = preview.creditors.find((c) => c.category === 'savings');
        return {
          ...item,
          unitId: null,
          creditorId: savCred?.id || null,
          category: 'savings',
          type: 'transfer' as const,
          matchedOwnerId: null,
          matchSource: 'manual' as const,
          confidence: 'high' as const,
          allocationsCustomized: false,
          saveMapping: false,
        };
      }

      if (selectVal.startsWith('unit:')) {
        const unitId = selectVal.replace('unit:', '');
        return {
          ...item,
          unitId,
          creditorId: null,
          category: 'monthly_fee',
          type: (item.amount < 0 ? 'expense' : 'payment') as PreviewRowItem['type'],
          matchedOwnerId: null,
          matchSource: 'manual' as const,
          confidence: 'high' as const,
          allocationsCustomized: false,
          saveMapping: Boolean(item.suggestedMappingPattern),
        };
      }

      if (selectVal.startsWith('creditor:')) {
        const creditorId = selectVal.replace('creditor:', '');
        const cred = preview.creditors.find((c) => c.id === creditorId);
        const cat = cred?.category || null;
        const kind: PreviewRowItem['type'] =
          cat === 'bank_fee' ? 'fee' : cat === 'savings' ? 'transfer' : 'expense';
        return {
          ...item,
          unitId: null,
          creditorId,
          category: cat,
          type: kind,
          matchedOwnerId: null,
          matchSource: 'manual' as const,
          confidence: 'high' as const,
          allocationsCustomized: false,
          saveMapping: Boolean(item.suggestedMappingPattern),
        };
      }

      return item;
    });

    setItems(resimulate(next, preview));
  }

  function handleMappingFieldChange(
    tempId: string,
    patch: { saveMapping?: boolean; suggestedMappingPattern?: string }
  ) {
    setItems((prev) =>
      prev.map((i) => (i.tempId === tempId ? { ...i, ...patch } : i))
    );
  }

  function handleToggleReconcileInvoice(tempId: string) {
    setItems((prev) =>
      prev.map((i) =>
        i.tempId === tempId ? { ...i, reconcileInvoice: !i.reconcileInvoice } : i
      )
    );
  }

  function updateCustomAllocations(tempId: string, nextAllocs: ProposedAllocation[]) {
    if (!preview) return;
    const next = items.map((i) =>
      i.tempId === tempId
        ? { ...i, allocations: nextAllocs, allocationsCustomized: true }
        : i
    );
    setItems(resimulate(next, preview));
  }

  function resetRowAutoAllocations(tempId: string) {
    if (!preview) return;
    const next = items.map((i) =>
      i.tempId === tempId ? { ...i, allocationsCustomized: false } : i
    );
    setItems(resimulate(next, preview));
  }

  async function handleCommit() {
    if (!preview) return;
    setCommitting(true);
    setErrorMessage(null);

    try {
      const includedNew = items.filter((i) => i.status === 'new' && i.include);
      const balanceUpdates = items
        .filter(
          (i) =>
            i.status === 'duplicate' &&
            i.willUpdateBalance &&
            i.existingTransactionId &&
            i.balance !== null
        )
        .map((i) => ({
          transactionId: i.existingTransactionId!,
          balance: i.balance!,
        }));

      // Compute monthly snapshots from all rows in the file with non-null balances
      const byMonth: Record<string, { date: string; balance: number }> = {};
      for (const row of items) {
        if (row.balance === null) continue;
        const ym = row.date.slice(0, 7);
        if (!byMonth[ym] || row.date >= byMonth[ym].date) {
          byMonth[ym] = { date: row.date, balance: round2(row.balance) };
        }
      }
      const monthlySnapshots = Object.keys(byMonth)
        .sort()
        .map((month) => ({
          month,
          date: byMonth[month].date,
          balance: byMonth[month].balance,
        }));

      const res = await fetch('/api/import/bank-extract/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: preview?.fileName,
          format: preview?.format ?? null,
          totalRows: preview?.summary.totalRows ?? items.length,
          duplicateCount: preview?.summary.duplicateCount ?? 0,
          fileWarnings: (preview?.fileWarnings || []).map((w) => w.message),
          items: includedNew.map((i) => ({
            tempId: i.tempId,
            rowIndex: i.rowIndex,
            date: i.date,
            valueDate: i.valueDate,
            description: i.description,
            amount: i.amount,
            balance: i.balance,
            type: i.type,
            category: i.category,
            unitId: i.unitId,
            creditorId: i.creditorId,
            allocations: i.allocations,
            matchedInvoiceId: i.matchedInvoice?.id || null,
            reconcileInvoice: i.reconcileInvoice,
            suggestedMappingPattern: i.suggestedMappingPattern,
            saveMapping: i.saveMapping,
          })),
          balanceUpdates,
          monthlySnapshots,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMessage(data.error || 'Erro ao gravar importação na base de dados.');
        return;
      }

      setCommitResult(data as BankImportCommitResponse);
      setStep('done');
      onImported();
    } catch {
      setErrorMessage('Erro de ligação ao servidor ao gravar a importação.');
    } finally {
      setCommitting(false);
    }
  }

  function requestClose() {
    if (step === 'review' && !committing) {
      setShowDiscardConfirm(true);
      requestAnimationFrame(() => continueBtnRef.current?.focus());
      return;
    }
    onClose();
  }

  function confirmDiscard() {
    setShowDiscardConfirm(false);
    onClose();
  }

  const closedByProp = { closedby: step === 'review' ? 'none' : 'closerequest' } as Record<
    string,
    string
  >;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="import-dialog"
      {...closedByProp}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/80 rounded-t-3xl shrink-0">
        <div>
          <h2 id={titleId} className="text-lg font-bold text-slate-900">
            {step === 'upload' && 'Importar Extrato Bancário'}
            {step === 'review' && `Pré-Análise do Extrato — ${preview?.fileName || ''}`}
            {step === 'done' && 'Importação Concluída'}
          </h2>
          {step === 'review' && preview && (
            <p className="text-xs text-slate-500 mt-0.5">
              Formato {preview.format.toUpperCase()}
              {preview.dateRange.from && preview.dateRange.to
                ? ` · ${formatPtDate(preview.dateRange.from)} a ${formatPtDate(preview.dateRange.to)}`
                : ''}
              {' · '}Revê e ajusta antes de gravar na base de dados
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={requestClose}
          disabled={committing}
          aria-label="Fechar janela de importação"
          className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Body */}
      <div className="p-6 overflow-y-auto flex-1 space-y-5">
        {errorMessage && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-start gap-2.5">
            <svg className="w-5 h-5 text-red-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>{errorMessage}</span>
          </div>
        )}

        {/* STEP 1: UPLOAD */}
        {step === 'upload' && (
          <div className="space-y-5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,.txt,.xls,.xlsx"
              onChange={handleFileChange}
              className="hidden"
            />
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={`border-2 border-dashed rounded-2xl p-10 text-center transition-all ${
                dragActive
                  ? 'border-slate-900 bg-slate-100/80'
                  : 'border-slate-300 bg-slate-50/50 hover:border-slate-400'
              }`}
            >
              <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-slate-900 text-white flex items-center justify-center shadow-sm">
                {analyzing ? (
                  <svg className="w-7 h-7 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                  </svg>
                ) : (
                  <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                  </svg>
                )}
              </div>
              <h3 className="text-base font-semibold text-slate-900 mb-1">
                {analyzing ? 'A analisar extrato e simular alocações...' : 'Arraste o extrato bancário para aqui'}
              </h3>
              <p className="text-sm text-slate-500 mb-5">
                Suporta ficheiros Montepio <strong>.CSV</strong>, <strong>.TXT</strong>, <strong>.XLS</strong> e <strong>.XLSX</strong>
              </p>
              <button
                ref={uploadBtnRef}
                type="button"
                autoFocus
                disabled={analyzing}
                onClick={() => fileInputRef.current?.click()}
                className="btn-primary"
              >
                {analyzing ? 'A processar...' : 'Selecionar Ficheiro'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-600">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="font-semibold text-slate-800 mb-1">1. Deteção Inteligente</p>
                <p>Identifica duplicados 1-a-1 pelo saldo e descrição, frações, credores e faturas pendentes.</p>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="font-semibold text-slate-800 mb-1">2. Alocação Completa</p>
                <p>Simula quotas mensais, quotas extra, dívida anterior (PREV-DEBT) e alertas de valores.</p>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="font-semibold text-slate-800 mb-1">3. Gravação Atómica</p>
                <p>Nada é gravado até confirmares. A revisão atualiza tudo numa única transação segura.</p>
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: REVIEW */}
        {step === 'review' && preview && (
          <div className="space-y-4">
            {/* 4 KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Novas Transações
                </p>
                <p className="text-2xl font-bold text-slate-900 mt-0.5">
                  {liveStats.includedCount}
                  <span className="text-xs font-medium text-slate-400 ml-1.5">
                    / {liveStats.newCount}
                  </span>
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  <span className="text-emerald-700 font-medium">{fmtSignedEur(liveStats.income)}</span>
                  {' · '}
                  <span className="text-red-600 font-medium">{fmtEur(liveStats.expenses)}</span>
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Duplicadas
                </p>
                <p className="text-2xl font-bold text-slate-700 mt-0.5">
                  {liveStats.dupCount}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  {liveStats.backfillCount > 0
                    ? `${liveStats.backfillCount} saldo(s) a completar`
                    : preview.summary.existingNeedsAttentionCount > 0
                      ? `${preview.summary.existingNeedsAttentionCount} na BD sem alocação`
                      : 'Ignoradas automaticamente'}
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Estado da Análise
                </p>
                <div className="flex items-baseline gap-3 mt-0.5">
                  <span className="text-2xl font-bold text-emerald-700">{liveStats.readyCount}</span>
                  <span className="text-xs text-slate-500">prontas</span>
                  <span
                    className={`text-2xl font-bold ${
                      liveStats.needsReviewCount > 0 ? 'text-amber-600' : 'text-slate-400'
                    }`}
                  >
                    {liveStats.needsReviewCount}
                  </span>
                  <span className="text-xs text-slate-500">a rever</span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {liveStats.matchedInvoicesCount > 0
                    ? `${liveStats.matchedInvoicesCount} fatura(s) a reconciliar`
                    : `${liveStats.unassignedCount} sem atribuição`}
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-slate-900 text-white">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Saldo Previsto ({preview.summary.currentAccountName})
                </p>
                <p className="text-2xl font-bold mt-0.5">
                  {preview.summary.projectedCurrentBalance !== null
                    ? fmtEur(preview.summary.projectedCurrentBalance)
                    : '—'}
                </p>
                <p className="text-xs text-slate-300 mt-1">
                  {preview.summary.currentDbBalance !== null && (
                    <>Atual: {fmtEur(preview.summary.currentDbBalance)}</>
                  )}
                  {liveStats.savingsDelta !== 0 && liveStats.projectedSavings !== null && (
                    <span className="ml-2 text-emerald-300">
                      · Poupança: {fmtEur(liveStats.projectedSavings)}
                    </span>
                  )}
                </p>
              </div>
            </div>

            {/* Integrity & File Warnings */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border font-medium ${
                  preview.balanceChainCheck.verified
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {preview.balanceChainCheck.verified ? '✓' : '⚠'} Cadeia de saldos:{' '}
                {preview.balanceChainCheck.verified
                  ? `verificada (${preview.balanceChainCheck.checkedLinks} movimentos)`
                  : `${preview.balanceChainCheck.mismatches.length} quebra(s)`}
              </span>

              {preview.openingBalanceCheck.checked && (
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border font-medium ${
                    preview.openingBalanceCheck.matches
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {preview.openingBalanceCheck.matches ? '✓' : '⚠'} Continuidade com último saldo (
                  {preview.openingBalanceCheck.dbLastDate
                    ? formatPtDate(preview.openingBalanceCheck.dbLastDate)
                    : ''}
                  )
                </span>
              )}
            </div>

            {preview.fileWarnings.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
                {preview.fileWarnings.map((fw, idx) => (
                  <p key={idx}>• {fw.message}</p>
                ))}
              </div>
            )}

            {/* Filter Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'review', label: `A rever (${liveStats.needsReviewCount})` },
                    { id: 'new', label: `Novas (${liveStats.newCount})` },
                    { id: 'duplicates', label: `Duplicadas (${liveStats.dupCount})` },
                    { id: 'all', label: `Todas (${items.length})` },
                    ...(preview.parseErrors.length > 0
                      ? [{ id: 'errors' as const, label: `Erros (${preview.parseErrors.length})` }]
                      : []),
                  ] as { id: ReviewTab; label: string }[]
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      activeTab === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Parse Errors View */}
            {activeTab === 'errors' ? (
              <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 space-y-1 max-h-72 overflow-y-auto">
                {preview.parseErrors.map((err, idx) => (
                  <p key={idx}>• {err}</p>
                ))}
              </div>
            ) : (
              /* Semantic Responsive Table */
              <div
                tabIndex={0}
                role="region"
                aria-labelledby={tableCaptionId}
                className="import-table-wrapper"
              >
                <table>
                  <caption id={tableCaptionId} className="sr-only">
                    Movimentos analisados do extrato bancário
                  </caption>
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200">
                      <th className="p-3 w-10">
                        {visibleNewItems.length > 0 && (
                          <input
                            type="checkbox"
                            aria-label="Selecionar ou desselecionar todas as novas transações visíveis"
                            checked={allVisibleNewSelected}
                            onChange={toggleAllVisibleNew}
                            className="w-4 h-4 rounded border-slate-300"
                          />
                        )}
                      </th>
                      <th className="p-3">Data / Movimento</th>
                      <th className="p-3 text-right whitespace-nowrap">Valor</th>
                      <th className="p-3 min-w-[210px]">Fração / Credor</th>
                      <th className="p-3 min-w-[230px]">Alocação & Reconciliação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {visibleItems.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-8 text-center text-slate-400">
                          Nenhum movimento nesta vista.
                        </td>
                      </tr>
                    ) : (
                      visibleItems.map((item) => {
                        const isNew = item.status === 'new';
                        const isExpanded = expandedRowId === item.tempId;
                        const entitySelectVal =
                          item.category === 'savings'
                            ? 'savings'
                            : item.unitId
                              ? `unit:${item.unitId}`
                              : item.creditorId
                                ? `creditor:${item.creditorId}`
                                : '';
                        const unitLedger = item.unitId ? preview.unitLedgers[item.unitId] : null;
                        const unitExtras = unitLedger?.extraCharges || [];
                        const unitHasPrevDebt =
                          unitLedger?.owners.some((o) => o.previousDebt > 0) ?? false;

                        return (
                          <tr
                            key={item.tempId}
                            className={`${
                              !isNew
                                ? 'bg-slate-50/50 text-slate-500'
                                : !item.include
                                  ? 'opacity-50'
                                  : 'hover:bg-slate-50/80'
                            }`}
                          >
                            <td className="p-3 align-top" data-label="Incluir">
                              {isNew ? (
                                <input
                                  type="checkbox"
                                  aria-label={`Incluir ${item.description}`}
                                  checked={item.include}
                                  onChange={() => handleToggleInclude(item.tempId)}
                                  className="w-4 h-4 rounded border-slate-300 mt-0.5"
                                />
                              ) : (
                                <span className="text-xs text-slate-400">—</span>
                              )}
                            </td>

                            <th scope="row" className="p-3 align-top">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-semibold text-slate-600 tabular-nums">
                                  {formatPtDate(item.date)}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                    isNew
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-slate-200 text-slate-600'
                                  }`}
                                >
                                  {isNew ? 'Nova' : 'Duplicada'}
                                </span>
                                {item.willUpdateBalance && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700">
                                    Completa saldo
                                  </span>
                                )}
                              </div>
                              <div className="text-slate-900 font-medium text-xs sm:text-sm mt-0.5 break-words">
                                {item.description}
                              </div>
                              {item.warnings.length > 0 && (
                                <div className="flex flex-wrap gap-1 mt-1.5">
                                  {item.warnings.map((w, wi) => (
                                    <span
                                      key={wi}
                                      className={`inline-block px-2 py-0.5 rounded-md border text-[11px] leading-tight ${warningBadgeClass(w)}`}
                                    >
                                      {w.message}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </th>

                            <td
                              className="p-3 align-top text-right whitespace-nowrap tabular-nums"
                              data-label="Valor"
                            >
                              <div
                                className={`font-semibold ${
                                  item.amount >= 0 ? 'text-emerald-600' : 'text-red-600'
                                }`}
                              >
                                {fmtSignedEur(item.amount)}
                              </div>
                              {item.balance !== null && (
                                <div className="text-[11px] text-slate-400 mt-0.5">
                                  Saldo: {fmtEur(item.balance)}
                                </div>
                              )}
                            </td>

                            <td className="p-3 align-top" data-label="Fração / Credor">
                              {isNew ? (
                                <div className="space-y-1.5">
                                  <select
                                    aria-label={`Entidade para ${item.description}`}
                                    value={entitySelectVal}
                                    onChange={(e) => handleEntityChange(item.tempId, e.target.value)}
                                    disabled={!item.include}
                                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-slate-900 outline-none"
                                  >
                                    <option value="">-- Sem atribuição --</option>
                                    <option value="savings">Poupança (Transferência)</option>
                                    <optgroup label="Frações">
                                      {units.map((u) => (
                                        <option key={u.id} value={`unit:${u.id}`}>
                                          {u.code}
                                          {u.owners && u.owners.length > 0
                                            ? ` (${u.owners[u.owners.length - 1].name})`
                                            : ''}
                                        </option>
                                      ))}
                                    </optgroup>
                                    <optgroup label="Credores">
                                      {creditors.map((c) => (
                                        <option key={c.id} value={`creditor:${c.id}`}>
                                          {c.name}
                                        </option>
                                      ))}
                                    </optgroup>
                                  </select>

                                  {item.include &&
                                    (item.unitId || item.creditorId) &&
                                    item.category !== 'savings' &&
                                    item.matchSource !== 'mapping' &&
                                    item.suggestedMappingPattern && (
                                      <div className="flex flex-col gap-1 pt-0.5">
                                        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={item.saveMapping}
                                            onChange={(e) =>
                                              handleMappingFieldChange(item.tempId, {
                                                saveMapping: e.target.checked,
                                              })
                                            }
                                            className="w-3.5 h-3.5 rounded border-slate-300"
                                          />
                                          Guardar regra para futuras importações
                                        </label>
                                        {item.saveMapping && (
                                          <input
                                            type="text"
                                            aria-label="Padrão de mapeamento"
                                            value={item.suggestedMappingPattern}
                                            onChange={(e) =>
                                              handleMappingFieldChange(item.tempId, {
                                                suggestedMappingPattern: e.target.value,
                                              })
                                            }
                                            className="px-2 py-1 text-[11px] bg-slate-50 border border-slate-200 rounded text-slate-700"
                                          />
                                        )}
                                      </div>
                                    )}
                                </div>
                              ) : (
                                <span className="text-xs text-slate-500">
                                  {item.unitId
                                    ? units.find((u) => u.id === item.unitId)?.code || 'Fração'
                                    : item.creditorId
                                      ? creditors.find((c) => c.id === item.creditorId)?.name || 'Credor'
                                      : item.category === 'savings'
                                        ? 'Poupança'
                                        : '—'}
                                </span>
                              )}
                            </td>

                            <td className="p-3 align-top" data-label="Alocação">
                              {isNew && item.include ? (
                                <div className="space-y-1.5">
                                  {item.allocations.length > 0 ? (
                                    <div className="flex flex-wrap gap-1">
                                      {item.allocations.map((a, ai) => (
                                        <span
                                          key={ai}
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium ${
                                            a.month === 'PREV-DEBT'
                                              ? 'bg-orange-100 text-orange-800'
                                              : a.extraChargeId
                                                ? 'bg-purple-100 text-purple-800'
                                                : 'bg-slate-100 text-slate-700'
                                          }`}
                                        >
                                          <span>
                                            {a.month === 'PREV-DEBT'
                                              ? 'Dív. Ant.'
                                              : a.extraChargeId
                                                ? `${a.month} (${a.label || 'Extra'})`
                                                : a.month}
                                          </span>
                                          <span className="tabular-nums font-semibold">
                                            {fmtEur(Math.abs(a.amount))}
                                          </span>
                                        </span>
                                      ))}
                                    </div>
                                  ) : (
                                    <span className="text-xs text-slate-400">Sem alocação</span>
                                  )}

                                  {item.matchedInvoice && (
                                    <label className="flex items-start gap-1.5 text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2 py-1 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={item.reconcileInvoice}
                                        onChange={() => handleToggleReconcileInvoice(item.tempId)}
                                        className="w-3.5 h-3.5 rounded border-emerald-400 mt-0.5"
                                      />
                                      <span>
                                        Reconciliar fatura{' '}
                                        <strong>
                                          {item.matchedInvoice.invoiceNumber ||
                                            item.matchedInvoice.description}
                                        </strong>{' '}
                                        ({fmtEur(item.matchedInvoice.amountDue)})
                                      </span>
                                    </label>
                                  )}

                                  {(item.unitId || item.creditorId) && item.category !== 'savings' && (
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedRowId(isExpanded ? null : item.tempId)
                                        }
                                        className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 underline"
                                      >
                                        {isExpanded ? 'Fechar edição' : 'Editar alocações'}
                                      </button>
                                      {item.allocationsCustomized && (
                                        <button
                                          type="button"
                                          onClick={() => resetRowAutoAllocations(item.tempId)}
                                          className="text-[11px] text-blue-600 hover:underline"
                                        >
                                          Repor auto
                                        </button>
                                      )}
                                    </div>
                                  )}

                                  {isExpanded && (
                                    <div className="mt-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                                      {item.allocations.map((alloc, idx) => {
                                        const kindVal =
                                          alloc.month === 'PREV-DEBT'
                                            ? 'PREV-DEBT'
                                            : alloc.extraChargeId
                                              ? `extra:${alloc.extraChargeId}`
                                              : 'base';
                                        const sign = item.amount < 0 ? -1 : 1;

                                        return (
                                          <div
                                            key={idx}
                                            className="flex flex-wrap items-center gap-1.5 text-xs"
                                          >
                                            <select
                                              aria-label="Tipo de alocação"
                                              value={kindVal}
                                              onChange={(e) => {
                                                const v = e.target.value;
                                                const nextAllocs = item.allocations.map((a, i) => {
                                                  if (i !== idx) return a;
                                                  if (v === 'PREV-DEBT') {
                                                    return {
                                                      ...a,
                                                      month: 'PREV-DEBT',
                                                      extraChargeId: null,
                                                      label: 'Dívida Anterior',
                                                    };
                                                  }
                                                  const fallbackMonth =
                                                    a.month === 'PREV-DEBT'
                                                      ? item.date.slice(0, 7)
                                                      : a.month;
                                                  if (v.startsWith('extra:')) {
                                                    const eid = v.replace('extra:', '');
                                                    const ex = unitExtras.find((x) => x.id === eid);
                                                    return {
                                                      ...a,
                                                      month: fallbackMonth,
                                                      extraChargeId: eid,
                                                      label: ex?.description || 'Extra',
                                                    };
                                                  }
                                                  return {
                                                    month: fallbackMonth,
                                                    amount: a.amount,
                                                    extraChargeId: null,
                                                  };
                                                });
                                                updateCustomAllocations(item.tempId, nextAllocs);
                                              }}
                                              className="px-1.5 py-1 bg-white border border-slate-200 rounded text-[11px]"
                                            >
                                              <option value="base">Mensalidade</option>
                                              {item.unitId && unitHasPrevDebt && (
                                                <option value="PREV-DEBT">Dívida Anterior</option>
                                              )}
                                              {unitExtras.map((ex) => (
                                                <option key={ex.id} value={`extra:${ex.id}`}>
                                                  Extra: {ex.description}
                                                </option>
                                              ))}
                                            </select>

                                            {alloc.month !== 'PREV-DEBT' && (
                                              <input
                                                type="month"
                                                aria-label="Mês de referência"
                                                value={alloc.month}
                                                onChange={(e) => {
                                                  const nextAllocs = item.allocations.map((a, i) =>
                                                    i === idx ? { ...a, month: e.target.value } : a
                                                  );
                                                  updateCustomAllocations(item.tempId, nextAllocs);
                                                }}
                                                className="px-1.5 py-1 bg-white border border-slate-200 rounded text-[11px]"
                                              />
                                            )}

                                            <input
                                              type="number"
                                              step="0.01"
                                              min="0.01"
                                              aria-label="Valor alocado"
                                              value={Math.abs(alloc.amount)}
                                              onChange={(e) => {
                                                const v = parseFloat(e.target.value);
                                                const safe = Number.isFinite(v) ? round2(v) * sign : 0;
                                                const nextAllocs = item.allocations.map((a, i) =>
                                                  i === idx ? { ...a, amount: safe } : a
                                                );
                                                updateCustomAllocations(item.tempId, nextAllocs);
                                              }}
                                              className="w-20 px-1.5 py-1 bg-white border border-slate-200 rounded text-[11px] text-right"
                                            />

                                            <button
                                              type="button"
                                              aria-label="Remover alocação"
                                              onClick={() => {
                                                const nextAllocs = item.allocations.filter(
                                                  (_, i) => i !== idx
                                                );
                                                updateCustomAllocations(item.tempId, nextAllocs);
                                              }}
                                              className="text-red-500 hover:text-red-700 px-1 font-bold"
                                            >
                                              ×
                                            </button>
                                          </div>
                                        );
                                      })}

                                      <button
                                        type="button"
                                        onClick={() => {
                                          const currentAbsSum = round2(
                                            item.allocations.reduce(
                                              (s, a) => s + Math.abs(a.amount),
                                              0
                                            )
                                          );
                                          const rem = Math.max(
                                            0.01,
                                            round2(Math.abs(item.amount) - currentAbsSum)
                                          );
                                          const sign = item.amount < 0 ? -1 : 1;
                                          updateCustomAllocations(item.tempId, [
                                            ...item.allocations,
                                            {
                                              month: item.date.slice(0, 7),
                                              amount: round2(rem * sign),
                                              extraChargeId: null,
                                            },
                                          ]);
                                        }}
                                        className="text-[11px] font-medium text-slate-700 hover:text-slate-900"
                                      >
                                        + Adicionar mês / linha
                                      </button>
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="text-xs text-slate-400">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* STEP 3: DONE */}
        {step === 'done' && commitResult && (
          <div className="space-y-6">
            <div className="p-6 rounded-2xl bg-emerald-600 text-white text-center">
              <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-white/20 flex items-center justify-center">
                <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <h3 className="text-lg font-bold">Resumo da Importação</h3>
              <p className="text-sm text-emerald-100 mt-1">{commitResult.message}</p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold text-slate-400 uppercase">Novas Transações</p>
                <p className="text-2xl font-bold text-slate-900 mt-0.5">{commitResult.importedCount}</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold text-slate-400 uppercase">Alocações Criadas</p>
                <p className="text-2xl font-bold text-emerald-700 mt-0.5">{commitResult.allocatedCount}</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold text-slate-400 uppercase">Faturas Reconciliadas</p>
                <p className="text-2xl font-bold text-blue-700 mt-0.5">{commitResult.reconciledInvoicesCount}</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold text-slate-400 uppercase">Regras Guardadas</p>
                <p className="text-2xl font-bold text-purple-700 mt-0.5">{commitResult.mappingsSavedCount}</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold text-slate-400 uppercase">Duplicadas Ignoradas</p>
                <p className="text-2xl font-bold text-slate-500 mt-0.5">{commitResult.duplicateCount}</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-[11px] font-bold text-slate-400 uppercase">Saldos Atualizados</p>
                <p className="text-2xl font-bold text-blue-600 mt-0.5">{commitResult.updatedCount}</p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-slate-900 text-white flex flex-wrap justify-between items-center gap-3">
              <div>
                <p className="text-[11px] font-bold text-slate-400 uppercase">Novo Saldo Corrente</p>
                <p className="text-xl font-bold">{fmtEur(commitResult.latestBalance)}</p>
              </div>
              {commitResult.savingsBalance !== null && (
                <div className="text-right">
                  <p className="text-[11px] font-bold text-slate-400 uppercase">Saldo Poupança</p>
                  <p className="text-xl font-bold text-emerald-300">
                    {fmtEur(commitResult.savingsBalance)}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/80 rounded-b-3xl shrink-0 space-y-2">
        {/* Reserved message slot for unsaved-changes confirmation (visibility prevents layout shift) */}
        <p
          id={discardHintId}
          aria-live="polite"
          className={`text-xs font-medium text-amber-800 ${
            showDiscardConfirm ? 'visible' : 'invisible'
          }`}
        >
          Tem uma pré-análise por gravar. Deseja descartar sem importar?
        </p>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            {step === 'review' && (
              <>
                A importar <strong>{liveStats.includedCount}</strong> nova(s)
                {liveStats.backfillCount > 0 && (
                  <> e atualizar <strong>{liveStats.backfillCount}</strong> saldo(s)</>
                )}
                {liveStats.errorCount > 0 && (
                  <span className="text-red-600 font-semibold ml-2">
                    · Corrija {liveStats.errorCount} erro(s) antes de confirmar
                  </span>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {step === 'review' && showDiscardConfirm && (
              <button
                type="button"
                aria-describedby={discardHintId}
                onClick={confirmDiscard}
                className="px-4 py-2 rounded-xl text-sm font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors"
              >
                Descartar
              </button>
            )}

            {step === 'upload' && (
              <button type="button" onClick={requestClose} className="btn-secondary">
                Cancelar
              </button>
            )}

            {step === 'review' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setShowDiscardConfirm(false);
                    setStep('upload');
                  }}
                  disabled={committing}
                  className="btn-secondary"
                >
                  Outro Ficheiro
                </button>
                <button
                  ref={continueBtnRef}
                  type="button"
                  onClick={() => {
                    if (showDiscardConfirm) {
                      setShowDiscardConfirm(false);
                    } else {
                      requestClose();
                    }
                  }}
                  disabled={committing}
                  className="btn-secondary"
                >
                  {showDiscardConfirm ? 'Continuar a rever' : 'Cancelar'}
                </button>
                <button
                  type="button"
                  onClick={handleCommit}
                  disabled={
                    committing ||
                    liveStats.errorCount > 0 ||
                    (liveStats.includedCount === 0 && liveStats.backfillCount === 0)
                  }
                  className="btn-primary"
                >
                  {committing
                    ? 'A gravar...'
                    : `Confirmar e Importar (${liveStats.includedCount})`}
                </button>
              </>
            )}

            {step === 'done' && (
              <button
                type="button"
                autoFocus
                onClick={onClose}
                className="btn-primary"
              >
                Fechar
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
