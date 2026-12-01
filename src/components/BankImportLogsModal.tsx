'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  formatBankImportLogText,
  type BankImportLogEntry,
} from '@/lib/bankImportLogHelpers';

interface BankImportLogsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type LogFilter = 'all' | 'issues' | 'success';

function formatDateTimePt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatEur(val: number | null): string {
  if (val === null || Number.isNaN(val)) return '—';
  return (
    val.toLocaleString('pt-PT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + ' €'
  );
}

function getStatusBadge(status: string): { label: string; className: string } {
  if (status === 'error') {
    return {
      label: 'Erro',
      className: 'bg-red-50 text-red-700 border-red-200',
    };
  }
  if (status === 'partial') {
    return {
      label: 'Parcial / Avisos',
      className: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  return {
    label: 'Sucesso',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  };
}

export default function BankImportLogsModal({
  isOpen,
  onClose,
}: BankImportLogsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [logs, setLogs] = useState<BankImportLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function fetchLogs() {
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/import/bank-extract/logs');
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setErrorMessage(data.error || 'Erro ao carregar histórico de importações.');
        return;
      }
      const data = (await res.json()) as BankImportLogEntry[];
      setLogs(data);
      if (data.length > 0 && !expandedId) {
        const firstIssue = data.find(
          (l) => l.status === 'error' || l.status === 'partial' || l.errors.length > 0
        );
        setExpandedId((firstIssue || data[0]).id);
      }
    } catch {
      setErrorMessage('Erro de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
      fetchLogs();
    } else if (dialog.open) {
      dialog.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      if (isOpen) onClose();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [isOpen, onClose]);

  const filteredLogs = useMemo(() => {
    if (filter === 'issues') {
      return logs.filter(
        (l) =>
          l.status === 'error' ||
          l.status === 'partial' ||
          l.errors.length > 0 ||
          l.warnings.length > 0
      );
    }
    if (filter === 'success') {
      return logs.filter(
        (l) => l.status === 'success' && l.errors.length === 0 && l.warnings.length === 0
      );
    }
    return logs;
  }, [logs, filter]);

  async function handleCopyLog(entry: BankImportLogEntry) {
    try {
      await navigator.clipboard.writeText(formatBankImportLogText(entry));
      setCopiedId(entry.id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === entry.id ? null : prev));
      }, 2000);
    } catch {
      setErrorMessage('Não foi possível copiar para a área de transferência.');
    }
  }

  function handleDownloadLog(entry: BankImportLogEntry) {
    const text = formatBankImportLogText(entry);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `import-log-${entry.createdAt.slice(0, 10)}-${entry.id.slice(-6)}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="import-dialog"
    >
      {/* Header */}
      <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
        <div>
          <h2 id={titleId} className="text-lg sm:text-xl font-bold text-slate-900">
            Logs de Importação de Extratos
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Histórico das últimas 50 importações, avisos e erros de leitura/gravação.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchLogs}
            disabled={loading}
            className="btn-secondary text-xs px-3 py-1.5"
          >
            {loading ? 'A atualizar...' : 'Atualizar'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar logs"
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="px-6 py-3 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center gap-2 shrink-0">
        {[
          { key: 'all' as const, label: `Todos (${logs.length})` },
          {
            key: 'issues' as const,
            label: `Erros / Avisos (${
              logs.filter(
                (l) =>
                  l.status === 'error' ||
                  l.status === 'partial' ||
                  l.errors.length > 0 ||
                  l.warnings.length > 0
              ).length
            })`,
          },
          {
            key: 'success' as const,
            label: `Sucesso (${
              logs.filter(
                (l) =>
                  l.status === 'success' &&
                  l.errors.length === 0 &&
                  l.warnings.length === 0
              ).length
            })`,
          },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilter(tab.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
              filter === tab.key
                ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="p-6 overflow-y-auto flex-1 space-y-4">
        {errorMessage && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {errorMessage}
          </div>
        )}

        {loading && logs.length === 0 ? (
          <p className="text-center py-12 text-sm text-slate-500">
            A carregar logs de importação...
          </p>
        ) : filteredLogs.length === 0 ? (
          <div className="text-center py-12 space-y-1">
            <p className="text-sm font-medium text-slate-600">
              {logs.length === 0
                ? 'Ainda não existem registos de importação.'
                : 'Nenhum registo encontrado neste filtro.'}
            </p>
            <p className="text-xs text-slate-400">
              Cada upload com erro ou importação confirmada fica registado aqui automaticamente.
            </p>
          </div>
        ) : (
          filteredLogs.map((entry) => {
            const badge = getStatusBadge(entry.status);
            const isExpanded = expandedId === entry.id;

            return (
              <div
                key={entry.id}
                className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm"
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                  className="w-full text-left px-4 py-3.5 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border shrink-0 ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
                        {entry.phase === 'commit' ? 'Importação' : 'Upload / Pré-análise'}
                      </span>
                      <span className="font-semibold text-sm text-slate-900 truncate">
                        {entry.fileName}
                      </span>
                      {entry.format && (
                        <span className="text-[11px] font-mono text-slate-500 uppercase">
                          {entry.format}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 shrink-0 flex items-center gap-2">
                      <span>{formatDateTimePt(entry.createdAt)}</span>
                      {entry.actorName && <span>• {entry.actorName}</span>}
                      <svg
                        className={`w-4 h-4 text-slate-400 transition-transform ${
                          isExpanded ? 'rotate-180' : ''
                        }`}
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 mt-1.5">{entry.summaryMessage}</p>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[11px] text-slate-500">
                    <span>
                      Novas: <strong className="text-slate-800">{entry.importedCount}</strong>
                    </span>
                    <span>
                      Alocações: <strong className="text-emerald-700">{entry.allocatedCount}</strong>
                    </span>
                    <span>
                      Duplicadas: <strong className="text-slate-700">{entry.duplicateCount}</strong>
                    </span>
                    <span>
                      Faturas: <strong className="text-blue-700">{entry.reconciledInvoicesCount}</strong>
                    </span>
                    <span>
                      Erros:{' '}
                      <strong className={entry.errorCount > 0 ? 'text-red-600' : 'text-slate-700'}>
                        {entry.errorCount}
                      </strong>
                    </span>
                    {entry.latestBalance !== null && (
                      <span>
                        Saldo Final: <strong className="text-slate-800">{formatEur(entry.latestBalance)}</strong>
                      </span>
                    )}
                  </div>
                </button>

                {isExpanded && (
                  <div className="px-4 pb-4 pt-3 border-t border-slate-100 bg-slate-50/40 space-y-3">
                    {entry.errors.length > 0 && (
                      <div className="rounded-xl border border-red-200 bg-red-50 p-3 space-y-1">
                        <p className="text-xs font-bold text-red-800 uppercase">
                          Erros ({entry.errors.length})
                        </p>
                        <ul className="list-disc pl-4 space-y-0.5 text-xs text-red-700">
                          {entry.errors.map((err, i) => (
                            <li key={i} className="break-words">
                              {err}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {entry.warnings.length > 0 && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1">
                        <p className="text-xs font-bold text-amber-800 uppercase">
                          Avisos ({entry.warnings.length})
                        </p>
                        <ul className="list-disc pl-4 space-y-0.5 text-xs text-amber-800">
                          {entry.warnings.map((w, i) => (
                            <li key={i} className="break-words">
                              {w}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {entry.details.length > 0 && (
                      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                        <table className="w-full text-xs">
                          <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                            <tr>
                              <th className="text-left px-3 py-2 font-semibold">Data</th>
                              <th className="text-left px-3 py-2 font-semibold">Descrição</th>
                              <th className="text-right px-3 py-2 font-semibold">Valor</th>
                              <th className="text-left px-3 py-2 font-semibold">Entidade</th>
                              <th className="text-left px-3 py-2 font-semibold">Alocações / Fatura</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {entry.details.map((row, idx) => (
                              <tr key={idx}>
                                <td className="px-3 py-2 whitespace-nowrap font-mono text-slate-600">
                                  {row.date}
                                </td>
                                <td className="px-3 py-2 text-slate-800">{row.description}</td>
                                <td
                                  className={`px-3 py-2 text-right whitespace-nowrap font-semibold ${
                                    row.amount > 0 ? 'text-emerald-700' : 'text-rose-700'
                                  }`}
                                >
                                  {row.amount > 0 ? '+' : ''}
                                  {formatEur(row.amount)}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap text-slate-700">
                                  {row.entity || '—'}
                                </td>
                                <td className="px-3 py-2 text-slate-600">
                                  {row.allocations.length > 0 ? row.allocations.join(', ') : '—'}
                                  {row.invoiceNumber ? ` · Fatura ${row.invoiceNumber}` : ''}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => handleCopyLog(entry)}
                        className="btn-secondary text-xs px-3 py-1.5"
                      >
                        {copiedId === entry.id ? 'Copiado!' : 'Copiar Log'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadLog(entry)}
                        className="btn-secondary text-xs px-3 py-1.5"
                      >
                        Descarregar .txt
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer */}
      <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50/80 rounded-b-3xl flex justify-end shrink-0">
        <button type="button" onClick={onClose} className="btn-primary">
          Fechar
        </button>
      </div>
    </dialog>
  );
}
