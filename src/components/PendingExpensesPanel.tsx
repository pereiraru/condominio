'use client';

import { useMemo, useState } from 'react';
import { EXPENSE_CATEGORIES } from '@/lib/transactionHelpers';
import type { SupplierInvoice, Transaction } from '@/lib/types';

interface PendingExpensesPanelProps {
  pendingInvoices: SupplierInvoice[];
  bankExpenses: Transaction[];
  onReconciled: (message?: string) => Promise<void> | void;
  onClose?: () => void;
}

const categoryLabelMap: Record<string, string> = Object.fromEntries(
  EXPENSE_CATEGORIES.map((c) => [c.value, c.label])
);

function formatEur(value: number) {
  return value.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
}

export default function PendingExpensesPanel({
  pendingInvoices,
  bankExpenses,
  onReconciled,
  onClose,
}: PendingExpensesPanelProps) {
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [selectedTxId, setSelectedTxId] = useState<string>('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const unlinkedBankExpenses = useMemo(() => {
    return bankExpenses.filter(
      (tx) =>
        tx.type === 'expense' &&
        tx.paymentMethod !== 'cash' &&
        (!tx.supplierInvoices || tx.supplierInvoices.length === 0)
    );
  }, [bankExpenses]);

  const totalPending = useMemo(() => {
    return pendingInvoices.reduce((sum, inv) => sum + Math.max(0, inv.amountDue || 0), 0);
  }, [pendingInvoices]);

  function getCandidateTransactions(inv: SupplierInvoice): Transaction[] {
    return [...unlinkedBankExpenses].sort((a, b) => {
      const aAmtDiff = Math.abs(Math.abs(a.amount) - inv.amountDue);
      const bAmtDiff = Math.abs(Math.abs(b.amount) - inv.amountDue);
      const aExactAmt = aAmtDiff < 0.05 ? 0 : 1;
      const bExactAmt = bAmtDiff < 0.05 ? 0 : 1;

      const aCred = a.creditorId === inv.creditorId ? 0 : !a.creditorId ? 1 : 2;
      const bCred = b.creditorId === inv.creditorId ? 0 : !b.creditorId ? 1 : 2;

      const aScore = aExactAmt * 10 + aCred;
      const bScore = bExactAmt * 10 + bCred;
      if (aScore !== bScore) return aScore - bScore;
      return Math.abs(aAmtDiff - bAmtDiff) > 0.01
        ? aAmtDiff - bAmtDiff
        : new Date(b.date).getTime() - new Date(a.date).getTime();
    });
  }

  function handleOpenLink(inv: SupplierInvoice) {
    setErrorMsg(null);
    if (linkingId === inv.id) {
      setLinkingId(null);
      setSelectedTxId('');
      return;
    }
    const candidates = getCandidateTransactions(inv);
    setLinkingId(inv.id);
    setSelectedTxId(candidates[0]?.id || '');
  }

  async function handleConfirmLink(inv: SupplierInvoice) {
    if (!selectedTxId) {
      setErrorMsg('Selecione uma transação bancária para associar.');
      return;
    }
    setBusyId(inv.id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/supplier-invoices/${inv.id}/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'link_transaction',
          transactionId: selectedTxId,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setErrorMsg(data.error || 'Erro ao associar despesa à transação.');
        return;
      }
      setLinkingId(null);
      setSelectedTxId('');
      await onReconciled(
        `Despesa "${inv.description}" (${formatEur(inv.amountDue)}) associada ao movimento bancário.`
      );
    } catch {
      setErrorMsg('Erro de ligação ao servidor.');
    } finally {
      setBusyId(null);
    }
  }

  async function handlePayCash(inv: SupplierInvoice) {
    if (
      !confirm(
        `Liquidar "${inv.description}" (${formatEur(inv.amountDue)}) em Numerário? O valor será abatido automaticamente ao saldo de Caixa.`
      )
    ) {
      return;
    }

    setBusyId(inv.id);
    setErrorMsg(null);
    try {
      const todayIso = new Date().toISOString().slice(0, 10);
      const res = await fetch(`/api/supplier-invoices/${inv.id}/reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'pay_cash',
          date: todayIso,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Erro ao liquidar despesa em numerário.');
        return;
      }
      const cashInfo = data.cashAccountUpdate;
      const balanceSuffix =
        cashInfo?.updated &&
        typeof cashInfo.previousBalance === 'number' &&
        typeof cashInfo.newBalance === 'number'
          ? ` Saldo ${cashInfo.accountName || 'Caixa'}: ${formatEur(cashInfo.previousBalance)} → ${formatEur(cashInfo.newBalance)}.`
          : '';
      await onReconciled(
        `Despesa "${inv.description}" liquidada em numerário (${formatEur(inv.amountDue)}).${balanceSuffix}`
      );
    } catch {
      setErrorMsg('Erro de ligação ao servidor.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeletePending(inv: SupplierInvoice) {
    if (!confirm(`Remover a despesa pendente "${inv.description}"?`)) return;
    setBusyId(inv.id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/supplier-invoices/${inv.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setErrorMsg(data.error || 'Erro ao eliminar despesa pendente.');
        return;
      }
      await onReconciled(`Despesa pendente "${inv.description}" removida.`);
    } catch {
      setErrorMsg('Erro de ligação ao servidor.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50/40 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-gray-900">
              Despesas Pendentes (para Alocar / Reconciliar)
            </h2>
            <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
              {pendingInvoices.length} • {formatEur(totalPending)}
            </span>
          </div>
          <p className="text-xs text-gray-600 mt-1">
            Despesas por cobrar no banco — reconciliam automaticamente ao importar o extrato bancário, ou podem ser associadas a uma transação existente ou liquidadas em numerário abaixo.
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-semibold text-gray-500 hover:text-gray-800 px-2 py-1 rounded-lg hover:bg-white/80"
          >
            Ocultar
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="mb-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
          {errorMsg}
        </div>
      )}

      {pendingInvoices.length === 0 ? (
        <div className="p-4 rounded-xl bg-white border border-amber-100 text-sm text-gray-500 text-center">
          Não existem despesas pendentes por alocar ou reconciliar.
        </div>
      ) : (
        <div className="space-y-2.5">
          {pendingInvoices.map((inv) => {
            const candidates = linkingId === inv.id ? getCandidateTransactions(inv) : [];
            const isBusy = busyId === inv.id;

            return (
              <div
                key={inv.id}
                className="bg-white rounded-xl border border-amber-200/80 p-3.5 shadow-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-gray-500">
                        {new Date(inv.date).toLocaleDateString('pt-PT')}
                      </span>
                      <span className="text-sm font-bold text-gray-900">
                        {inv.creditor?.name || 'Credor'}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-700">
                        {categoryLabelMap[inv.category] || inv.category}
                      </span>
                      {inv.invoiceNumber && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          Doc: {inv.invoiceNumber}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-gray-700 mt-0.5 truncate">{inv.description}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-amber-800 mr-1">
                      {formatEur(inv.amountDue)}
                    </span>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleOpenLink(inv)}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 disabled:opacity-50"
                    >
                      {linkingId === inv.id ? 'Fechar' : 'Associar a Transação'}
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handlePayCash(inv)}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-teal-50 text-teal-700 hover:bg-teal-100 border border-teal-200 disabled:opacity-50"
                    >
                      Pagar em Numerário
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDeletePending(inv)}
                      className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-50"
                      title="Eliminar despesa pendente"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                </div>

                {linkingId === inv.id && (
                  <div className="mt-3 pt-3 border-t border-gray-100 flex flex-wrap items-center gap-2">
                    {candidates.length === 0 ? (
                      <p className="text-xs text-gray-500">
                        Não existem despesas bancárias sem fatura associada disponíveis para ligar. Importe o extrato bancário primeiro ou liquide em numerário.
                      </p>
                    ) : (
                      <>
                        <select
                          className="input text-xs flex-1 min-w-[240px]"
                          value={selectedTxId}
                          onChange={(e) => setSelectedTxId(e.target.value)}
                        >
                          <option value="">-- Selecionar movimento bancário --</option>
                          {candidates.map((tx) => (
                            <option key={tx.id} value={tx.id}>
                              {new Date(tx.date).toLocaleDateString('pt-PT')} | {formatEur(Math.abs(tx.amount))} | {tx.creditor?.name ? `${tx.creditor.name} — ` : ''}{tx.description}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={isBusy || !selectedTxId}
                          onClick={() => handleConfirmLink(inv)}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {isBusy ? 'A associar...' : 'Confirmar Associação'}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
