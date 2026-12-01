'use client';

import { useMemo, useRef, useState } from 'react';
import type { UnitAttachment } from '@/lib/types';
import {
  UNIT_ATTACHMENT_CATEGORIES,
  UNIT_ATTACHMENT_CATEGORY_BADGES,
  UNIT_ATTACHMENT_CATEGORY_LABELS,
  isPreviewableAttachment,
} from '@/lib/unitAttachmentConstants';

interface UnitAttachmentsTabProps {
  unitId: string;
  unitCode: string;
  isAdmin: boolean;
  attachments: UnitAttachment[];
  loading: boolean;
  onChanged: () => Promise<void> | void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDatePt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export default function UnitAttachmentsTab({
  unitId,
  unitCode,
  isAdmin,
  attachments,
  loading,
  onChanged,
}: UnitAttachmentsTabProps) {
  const [showUpload, setShowUpload] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [formState, setFormState] = useState({
    name: '',
    category: 'payment_agreement',
    description: '',
    visibleToResident: true,
    file: null as File | null,
  });

  const presentCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const att of attachments) {
      counts.set(att.category, (counts.get(att.category) || 0) + 1);
    }
    return UNIT_ATTACHMENT_CATEGORIES.filter((c) => counts.has(c.value)).map((c) => ({
      ...c,
      count: counts.get(c.value) || 0,
    }));
  }, [attachments]);

  const filteredAttachments = useMemo(() => {
    if (categoryFilter === 'all') return attachments;
    return attachments.filter((att) => att.category === categoryFilter);
  }, [attachments, categoryFilter]);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files?.[0] ?? null;
    setErrorMessage(null);
    setFormState((prev) => {
      if (!selected) {
        return { ...prev, file: null };
      }
      const autoName = selected.name.replace(/\.[^/.]+$/, '');
      return {
        ...prev,
        file: selected,
        name: prev.name.trim() ? prev.name : autoName,
      };
    });
  }

  function resetForm() {
    setFormState({
      name: '',
      category: 'payment_agreement',
      description: '',
      visibleToResident: true,
      file: null,
    });
    setErrorMessage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!formState.file) {
      setErrorMessage('Selecione um ficheiro para carregar.');
      return;
    }

    setUploading(true);
    setErrorMessage(null);

    try {
      const formData = new FormData();
      formData.append('file', formState.file);
      formData.append('name', formState.name.trim());
      formData.append('category', formState.category);
      formData.append('visibleToResident', formState.visibleToResident ? 'true' : 'false');
      if (formState.description.trim()) {
        formData.append('description', formState.description.trim());
      }

      const res = await fetch(`/api/units/${unitId}/attachments`, {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error || 'Erro ao guardar documento.');
        return;
      }

      resetForm();
      setShowUpload(false);
      await onChanged();
    } catch {
      setErrorMessage('Erro de ligação ao carregar o documento.');
    } finally {
      setUploading(false);
    }
  }

  async function handleToggleVisibility(att: UnitAttachment) {
    setBusyId(att.id);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/units/${unitId}/attachments/${att.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visibleToResident: !att.visibleToResident }),
      });
      if (!res.ok) {
        const data = await res.json();
        setErrorMessage(data.error || 'Erro ao atualizar visibilidade.');
        return;
      }
      await onChanged();
    } catch {
      setErrorMessage('Erro de ligação ao atualizar visibilidade.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(att: UnitAttachment) {
    if (!window.confirm(`Tem a certeza que pretende apagar "${att.name}"?`)) {
      return;
    }

    setBusyId(att.id);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/units/${unitId}/attachments/${att.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json();
        setErrorMessage(data.error || 'Erro ao apagar documento.');
        return;
      }
      await onChanged();
    } catch {
      setErrorMessage('Erro de ligação ao apagar documento.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-bold text-slate-900">
                Documentos da Fração {unitCode}
              </h2>
              <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                <svg className="w-3.5 h-3.5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
                  />
                </svg>
                Acesso Privado
              </span>
            </div>
            <p className="text-sm text-slate-500 mt-1">
              Documentos exclusivos desta fração, acessíveis apenas à Administração e ao condómino.
            </p>
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setErrorMessage(null);
                setShowUpload((v) => !v);
              }}
              className="btn-primary self-start sm:self-auto"
            >
              {showUpload ? 'Fechar Formulário' : '+ Adicionar Documento'}
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMessage}
        </div>
      )}

      {isAdmin && showUpload && (
        <form onSubmit={handleUpload} className="card space-y-4">
          <h3 className="text-lg font-bold text-slate-900">Novo Anexo para a Fração {unitCode}</h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="label">Ficheiro</label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.doc,.docx,.xls,.xlsx,.txt,.csv"
                onChange={handleFileChange}
                className="input"
                required
              />
              <p className="text-xs text-slate-400 mt-1">
                PDF, imagens, Word, Excel, TXT ou CSV até 15 MB.
              </p>
            </div>

            <div>
              <label className="label">Nome do documento</label>
              <input
                type="text"
                value={formState.name}
                onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                placeholder="Ex.: Acordo de Pagamento — 18 Meses"
                className="input"
                required
              />
            </div>

            <div>
              <label className="label">Categoria</label>
              <select
                value={formState.category}
                onChange={(e) => setFormState({ ...formState, category: e.target.value })}
                className="input"
              >
                {UNIT_ATTACHMENT_CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="label">Descrição / Notas (opcional)</label>
              <textarea
                rows={2}
                value={formState.description}
                onChange={(e) => setFormState({ ...formState, description: e.target.value })}
                placeholder="Notas adicionais visíveis na lista de documentos..."
                className="input"
              />
            </div>

            <div className="md:col-span-2">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={formState.visibleToResident}
                  onChange={(e) =>
                    setFormState({ ...formState, visibleToResident: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                <span>
                  <span className="block text-sm font-medium text-slate-800">
                    Visível para o condómino desta fração
                  </span>
                  <span className="block text-xs text-slate-500">
                    Se desmarcar, o ficheiro fica guardado apenas para uso interno da Administração.
                  </span>
                </span>
              </label>
            </div>
          </div>

          <div className="flex gap-2 pt-2">
            <button type="submit" disabled={uploading} className="btn-primary">
              {uploading ? 'A carregar...' : 'Guardar Anexo'}
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => {
                resetForm();
                setShowUpload(false);
              }}
              className="btn-secondary"
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="card text-center py-10 text-sm text-slate-500">
          A carregar documentos da fração...
        </div>
      ) : (
        <div className="space-y-4">
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                  categoryFilter === 'all'
                    ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Todos ({attachments.length})
              </button>
              {presentCategories.map((cat) => (
                <button
                  key={cat.value}
                  type="button"
                  onClick={() => setCategoryFilter(cat.value)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${
                    categoryFilter === cat.value
                      ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {cat.label} ({cat.count})
                </button>
              ))}
            </div>
          )}

          <div className="card">
            {filteredAttachments.length === 0 ? (
              <div className="text-center py-10 space-y-2">
                <p className="text-slate-600 font-medium text-sm">
                  {attachments.length === 0
                    ? 'Ainda não existem documentos anexados a esta fração.'
                    : 'Sem documentos nesta categoria.'}
                </p>
                {isAdmin && attachments.length === 0 && (
                  <p className="text-xs text-slate-400">
                    Utilize o botão &ldquo;+ Adicionar Documento&rdquo; acima para anexar acordos de pagamento, avisos ou comprovativos.
                  </p>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredAttachments.map((att) => {
                  const previewable = isPreviewableAttachment(att.filename, att.mimeType);
                  const categoryLabel =
                    UNIT_ATTACHMENT_CATEGORY_LABELS[att.category] || att.category;
                  const categoryBadge =
                    UNIT_ATTACHMENT_CATEGORY_BADGES[att.category] ||
                    'bg-slate-100 text-slate-700 border-slate-200';
                  const isBusy = busyId === att.id;

                  return (
                    <div
                      key={att.id}
                      className="flex flex-col md:flex-row md:items-center justify-between gap-4 py-4 first:pt-1 last:pb-1"
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={1.8}
                              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                            />
                          </svg>
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-semibold text-slate-900 break-words">
                              {att.name}
                            </h3>
                            <span
                              className={`text-[11px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${categoryBadge}`}
                            >
                              {categoryLabel}
                            </span>
                            {isAdmin && (
                              <span
                                className={`text-[11px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                                  att.visibleToResident
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-amber-50 text-amber-800 border-amber-200'
                                }`}
                              >
                                {att.visibleToResident
                                  ? 'Visível ao condómino'
                                  : 'Só Administração'}
                              </span>
                            )}
                          </div>

                          {att.description && (
                            <p className="text-sm text-slate-600 break-words">
                              {att.description}
                            </p>
                          )}

                          <p className="text-xs text-slate-400">
                            Carregado em {formatDatePt(att.uploadedAt)} •{' '}
                            {formatFileSize(att.size)}
                            {isAdmin && att.uploadedBy ? ` • por ${att.uploadedBy}` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {previewable && (
                          <a
                            href={`/api/units/${unitId}/attachments/${att.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-secondary text-xs px-3 py-1.5"
                          >
                            Abrir
                          </a>
                        )}
                        <a
                          href={`/api/units/${unitId}/attachments/${att.id}?download=1`}
                          className="btn-primary text-xs px-3 py-1.5"
                        >
                          Descarregar
                        </a>
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleToggleVisibility(att)}
                              className="px-3 py-1.5 rounded-xl text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
                            >
                              {att.visibleToResident ? 'Ocultar' : 'Partilhar'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDelete(att)}
                              className="px-3 py-1.5 rounded-xl text-xs font-semibold border border-red-200 text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
                            >
                              Apagar
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
