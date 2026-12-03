'use client';

import { useEffect, useState } from 'react';
import { EXPENSE_CATEGORIES } from '@/lib/transactionHelpers';

interface AdHocExpenseModalProps {
  isOpen: boolean;
  onClose: () => void;
  creditor: {
    id: string;
    name: string;
    category: string;
  };
  onCreated: () => Promise<void> | void;
}

export default function AdHocExpenseModal({
  isOpen,
  onClose,
  creditor,
  onCreated,
}: AdHocExpenseModalProps) {
  const [status, setStatus] = useState<'paid' | 'pending'>('paid');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState(creditor.category || 'other');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setStatus('paid');
      setDate(new Date().toISOString().slice(0, 10));
      setAmount('');
      setDescription('');
      setCategory(creditor.category || 'other');
      setInvoiceNumber('');
      setErrorMessage(null);
    }
  }, [isOpen, creditor.category]);

  if (!isOpen) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsedAmount = parseFloat(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setErrorMessage('Indique um valor válido superior a 0.');
      return;
    }
    if (!description.trim()) {
      setErrorMessage('Indique uma descrição para a despesa.');
      return;
    }

    setSaving(true);
    setErrorMessage(null);

    try {
      if (status === 'pending') {
        const res = await fetch('/api/supplier-invoices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            creditorId: creditor.id,
            category: category || creditor.category || 'other',
            description: description.trim(),
            amountDue: parsedAmount,
            date,
            invoiceNumber: invoiceNumber.trim() || null,
            isPaid: false,
            amountPaid: 0,
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setErrorMessage(data.error || 'Erro ao registar fatura pendente.');
          return;
        }
      } else {
        const res = await fetch('/api/transactions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'expense',
            isAdHoc: true,
            date,
            description: description.trim(),
            amount: -Math.abs(parsedAmount),
            category: category || creditor.category || 'other',
            creditorId: creditor.id,
            invoiceNumber: invoiceNumber.trim() || null,
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setErrorMessage(data.error || 'Erro ao registar despesa.');
          return;
        }
      }

      await onCreated();
      onClose();
    } catch {
      setErrorMessage('Erro de ligação ao servidor.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-900">
              Nova Despesa Ad-hoc — {creditor.name}
            </h2>
            <p className="text-xs text-gray-500 mt-1">
              Despesa pontual (avaria, reparação, extra). Não altera o calendário nem o valor base das mensalidades fixas.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 p-1 rounded-lg"
            aria-label="Fechar"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="label text-xs">Estado da Despesa *</label>
            <div className="grid grid-cols-2 gap-2 p-1 bg-gray-100 rounded-xl">
              <button
                type="button"
                onClick={() => setStatus('paid')}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                  status === 'paid'
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                Já Paga (Registar Saída)
              </button>
              <button
                type="button"
                onClick={() => setStatus('pending')}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                  status === 'pending'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                Por Pagar (Fatura Pendente)
              </button>
            </div>
            <p className="text-[11px] text-gray-500 mt-1.5">
              {status === 'paid'
                ? 'Regista imediatamente o movimento pago associado a este credor.'
                : 'Fica em Faturas Pendentes para reconciliar automaticamente quando entrar no extrato bancário.'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label text-xs">Data *</label>
              <input
                type="date"
                className="input"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </div>
            <div>
              <label className="label text-xs">Valor (EUR) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                className="input"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>
          </div>

          <div>
            <label className="label text-xs">Descrição *</label>
            <input
              type="text"
              className="input"
              placeholder="Ex.: Substituição botão de cabina piso -2"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label text-xs">Categoria *</label>
              <select
                className="input"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label text-xs">N.º Fatura / Ref. (opcional)</label>
              <input
                type="text"
                className="input"
                placeholder="Ex.: FT 2026/123"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
              />
            </div>
          </div>

          {errorMessage && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
              {errorMessage}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="btn-secondary"
            >
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="btn-primary">
              {saving
                ? 'A guardar...'
                : status === 'pending'
                  ? 'Guardar Fatura Pendente'
                  : 'Registar Despesa'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
