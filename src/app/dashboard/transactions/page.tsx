'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Sidebar from '@/components/Sidebar';
import TransactionList from '@/components/TransactionList';
import TransactionEditPanel from '@/components/TransactionEditPanel';
import MonthCalendar from '@/components/MonthCalendar';
import BankImportModal from '@/components/BankImportModal';
import BankImportLogsModal from '@/components/BankImportLogsModal';
import PendingExpensesPanel from '@/components/PendingExpensesPanel';
import { AdHocPaymentOption, EXPENSE_CATEGORIES } from '@/lib/transactionHelpers';
import { Transaction, Unit, Creditor, MonthPaymentStatus, SupplierInvoice } from '@/lib/types';

interface DescriptionMapping {
  id: string;
  pattern: string;
  unitId: string | null;
  creditorId: string | null;
  unit?: { code: string } | null;
  creditor?: { name: string } | null;
}

const PAGE_SIZE = 50;

function TransactionsContent() {

  const searchParams = useSearchParams();

  const [transactions, setTransactions] = useState<Transaction[]>([]);

  const [totalTransactions, setTotalTransactions] = useState(0);

  const [currentPage, setCurrentPage] = useState(1);

  const [units, setUnits] = useState<Unit[]>([]);

  const [creditors, setCreditors] = useState<Creditor[]>([]);

  const [mappings, setMappings] = useState<DescriptionMapping[]>([]);

  const [loading, setLoading] = useState(true);

  const [showModal, setShowModal] = useState(false);

  const [saving, setSaving] = useState(false);

  const [showImportModal, setShowImportModal] = useState(false);
  const [showImportLogsModal, setShowImportLogsModal] = useState(false);

  const [autoAssigning, setAutoAssigning] = useState(false);
  const [autoAssignResult, setAutoAssignResult] = useState<{
    success: boolean;
    assigned: number;
    allocated: number;
    totalUnassigned: number;
    needsManualAllocation?: number;
    reconciledInvoices?: number;
    details?: { description: string; assignedTo: string; month: string; status: string }[];
  } | null>(null);
  const [showAutoAssignDetails, setShowAutoAssignDetails] = useState(false);
  const [unassignedCount, setUnassignedCount] = useState<number>(0);

  // Pending invoices / expenses panel
  const [pendingInvoices, setPendingInvoices] = useState<SupplierInvoice[]>([]);
  const [bankExpensesForMatching, setBankExpensesForMatching] = useState<Transaction[]>([]);
  const [showPendingPanel, setShowPendingPanel] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);



  const [filter, setFilter] = useState({

    type: '',

    startDate: '',

    endDate: '',

    entityFilter: searchParams.get('unitId') ? `unit:${searchParams.get('unitId')}` : '', 

  });



  // Mappings panel state

  const [showMappingsPanel, setShowMappingsPanel] = useState(false);

  const [editingMapping, setEditingMapping] = useState<DescriptionMapping | null>(null);

  const [mappingForm, setMappingForm] = useState({ pattern: '', type: 'unit' as 'unit' | 'creditor', targetId: '' });



  // Side panel state

  const [selectedTx, setSelectedTx] = useState<Transaction | null>(null);



  // Form state

  const [formData, setFormData] = useState({

    date: new Date().toISOString().split('T')[0],

    description: '',

    amount: '',

    type: 'payment',

    expenseMode: 'contract' as 'contract' | 'adhoc',

    adHocPaymentOption: 'bank_pending' as AdHocPaymentOption,

    category: 'maintenance',

    invoiceNumber: '',

    unitId: searchParams.get('unitId') || '',

    creditorId: '',

    prevDebtEnabled: false,

    prevDebtAmount: '',

  });

  const [showNewCreditor, setShowNewCreditor] = useState(false);
  const [creatingCreditor, setCreatingCreditor] = useState(false);
  const [newCreditorForm, setNewCreditorForm] = useState({
    name: '',
    category: 'maintenance',
    isFixed: false,
  });

  const [calendarYear, setCalendarYear] = useState(new Date().getFullYear());

  const [selectedMonths, setSelectedMonths] = useState<string[]>([]);

  const [monthStatus, setMonthStatus] = useState<MonthPaymentStatus[]>([]);

  const [expectedAmount, setExpectedAmount] = useState(0);

  const [ownerRemainingPrevDebt, setOwnerRemainingPrevDebt] = useState(0);



  useEffect(() => {

    fetchUnits();

    fetchCreditors();

    fetchMappings();

    fetchUnassignedCount();

    fetchPendingExpenses();

  }, []);



  useEffect(() => {

    fetchTransactions();

  }, [currentPage, filter.entityFilter, filter.type, filter.startDate, filter.endDate]);



  // Fetch monthly status and debt info when unit/contract creditor changes

  useEffect(() => {

    const isAdHocExpense = formData.type === 'expense' && formData.expenseMode === 'adhoc';

    if (isAdHocExpense) {
      setMonthStatus([]);
      setExpectedAmount(0);
      setOwnerRemainingPrevDebt(0);
      return;
    }

    const targetId = formData.type === 'payment' ? formData.unitId : formData.creditorId;

    if (targetId) {

      fetchMonthlyStatus(targetId, formData.type === 'payment' ? 'unitId' : 'creditorId');

      

      if (formData.type === 'payment') {

        fetch(`/api/units/${targetId}/debt`)

          .then(res => res.ok ? res.json() : null)

          .then(data => {

            if (data) setOwnerRemainingPrevDebt(data.previousDebtRemaining || 0);

          })

          .catch(() => setOwnerRemainingPrevDebt(0));

      }

    } else {

      setMonthStatus([]);

      setExpectedAmount(0);

      setOwnerRemainingPrevDebt(0);

    }

  }, [formData.unitId, formData.creditorId, formData.type, formData.expenseMode, calendarYear]);



  // Auto-suggest months when amount changes

  useEffect(() => {

    if (formData.type === 'expense' && formData.expenseMode === 'adhoc') return;

    if (!formData.amount || !expectedAmount || selectedMonths.length > 0 || formData.prevDebtEnabled) return;



    const amount = parseFloat(formData.amount);

    if (amount <= 0 || expectedAmount <= 0) return;



    const numMonths = Math.round(amount / expectedAmount);

    if (numMonths <= 0) return;



    const unpaidMonths = monthStatus

      .filter((s) => !s.isPaid)

      .sort((a, b) => a.month.localeCompare(b.month))

      .slice(0, numMonths)

      .map((s) => s.month);



    if (unpaidMonths.length > 0) {

      setSelectedMonths(unpaidMonths);

    }

  }, [formData.amount, monthStatus, expectedAmount, formData.prevDebtEnabled]);



  const fetchTransactions = async () => {

    setLoading(true);

    try {

      const params = new URLSearchParams();

      params.set('limit', PAGE_SIZE.toString());

      params.set('offset', ((currentPage - 1) * PAGE_SIZE).toString());

      if (filter.type) params.set('type', filter.type);

      if (filter.startDate) params.set('startDate', filter.startDate);

      if (filter.endDate) params.set('endDate', filter.endDate);



      if (filter.entityFilter === 'unassigned') {

        params.set('unassigned', 'true');

      } else if (filter.entityFilter === 'unallocated') {

        params.set('unallocated', 'true');

      } else if (filter.entityFilter.startsWith('unit:')) {

        params.set('unitId', filter.entityFilter.replace('unit:', ''));

      } else if (filter.entityFilter.startsWith('creditor:')) {

        params.set('creditorId', filter.entityFilter.replace('creditor:', ''));

      }



      const res = await fetch(`/api/transactions?${params}`);

      if (res.ok) {

        const data = await res.json();

        setTransactions(data.transactions || []);

        setTotalTransactions(data.total || 0);

      }

    } catch (error) {

      console.error('Error fetching transactions:', error);

    } finally {

      setLoading(false);

    }

  };



  const fetchUnits = async () => {

    try {

      const res = await fetch('/api/units');

      if (res.ok) setUnits(await res.json());

    } catch (error) {

      console.error('Error fetching units:', error);

    }

  };



  const fetchCreditors = async () => {

    try {

      const res = await fetch('/api/creditors');

      if (res.ok) setCreditors(await res.json());

    } catch (error) {

      console.error('Error fetching creditors:', error);

    }

  };



  const fetchMappings = async () => {

    try {

      const res = await fetch('/api/mappings');

      if (res.ok) setMappings(await res.json());

    } catch (error) {

      console.error('Error fetching mappings:', error);

    }

  };

  const fetchUnassignedCount = async () => {
    try {
      const res = await fetch('/api/transactions?unassigned=true&limit=1&offset=0');
      if (res.ok) {
        const data = await res.json();
        setUnassignedCount(data.total || 0);
      }
    } catch (error) {
      console.error('Error fetching unassigned count:', error);
    }
  };

  const fetchPendingExpenses = async () => {
    try {
      const [invRes, expRes] = await Promise.all([
        fetch('/api/supplier-invoices?isPaid=false'),
        fetch('/api/transactions?type=expense&limit=100&offset=0'),
      ]);
      if (invRes.ok) {
        setPendingInvoices(await invRes.json());
      }
      if (expRes.ok) {
        const expData = await expRes.json();
        setBankExpensesForMatching(expData.transactions || []);
      }
    } catch (error) {
      console.error('Error fetching pending expenses:', error);
    }
  };



  const fetchMonthlyStatus = async (id: string, paramName: string) => {

    try {

      const res = await fetch(`/api/monthly-status?${paramName}=${id}&year=${calendarYear}`);

      if (res.ok) {

        const data = await res.json();

        setMonthStatus(data.months);

        setExpectedAmount(data.expectedAmount);

      }

    } catch (error) {

      console.error('Error fetching monthly status:', error);

    }

  };



  const handleFilter = (e: React.FormEvent) => {

    e.preventDefault();

    setCurrentPage(1);

    fetchTransactions();

  };



  const totalPages = Math.ceil(totalTransactions / PAGE_SIZE);



  const handleEditMapping = (mapping: DescriptionMapping) => {

    setEditingMapping(mapping);

    setMappingForm({

      pattern: mapping.pattern,

      type: mapping.unitId ? 'unit' : 'creditor',

      targetId: mapping.unitId || mapping.creditorId || '',

    });

  };



  const handleDeleteMapping = async (id: string) => {

    if (!confirm('Tem certeza que deseja eliminar este mapeamento?')) return;

    try {

      const res = await fetch(`/api/mappings/${id}`, { method: 'DELETE' });

      if (res.ok) fetchMappings();

    } catch (error) { console.error(error); }

  };



  const handleSaveMapping = async () => {

    if (!mappingForm.pattern || !mappingForm.targetId) return;

    try {

      const body = {

        pattern: mappingForm.pattern,

        unitId: mappingForm.type === 'unit' ? mappingForm.targetId : null,

        creditorId: mappingForm.type === 'creditor' ? mappingForm.targetId : null,

      };



      if (editingMapping) {

        const res = await fetch(`/api/mappings/${editingMapping.id}`, {

          method: 'PATCH',

          headers: { 'Content-Type': 'application/json' },

          body: JSON.stringify(body),

        });

        if (res.ok) {

          setEditingMapping(null);

          setMappingForm({ pattern: '', type: 'unit', targetId: '' });

          fetchMappings();

        }

      } else {

        const res = await fetch('/api/mappings', {

          method: 'POST',

          headers: { 'Content-Type': 'application/json' },

          body: JSON.stringify(body),

        });

        if (res.ok) {

          setMappingForm({ pattern: '', type: 'unit', targetId: '' });

          fetchMappings();

          fetchTransactions();

        }

      }

    } catch (error) { console.error(error); }

  };



  async function openPanel(tx: Transaction) {

    try {

      const res = await fetch(`/api/transactions/${tx.id}`);

      if (res.ok) setSelectedTx(await res.json());

      else setSelectedTx(tx);

    } catch { setSelectedTx(tx); }

  }



  function closePanel() { setSelectedTx(null); }



  function resetForm() {

    setFormData({

      date: new Date().toISOString().split('T')[0],

      description: '',

      amount: '',

      type: 'payment',

      expenseMode: 'contract',

      adHocPaymentOption: 'bank_pending',

      category: 'maintenance',

      invoiceNumber: '',

      unitId: '',

      creditorId: '',

      prevDebtEnabled: false,

      prevDebtAmount: '',

    });

    setShowNewCreditor(false);
    setNewCreditorForm({ name: '', category: 'maintenance', isFixed: false });

    setSelectedMonths([]);

    setMonthStatus([]);

    setExpectedAmount(0);

    setCalendarYear(new Date().getFullYear());

  }

  async function handleCreateInlineCreditor() {
    const trimmedName = newCreditorForm.name.trim();
    if (!trimmedName) {
      alert('Indique o nome do novo credor.');
      return;
    }

    setCreatingCreditor(true);
    try {
      const res = await fetch('/api/creditors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          category: newCreditorForm.category,
          isFixed: newCreditorForm.isFixed,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(`Erro ao criar credor: ${data.error || 'Falha no servidor'}`);
        return;
      }
      const created: Creditor = await res.json();
      await fetchCreditors();
      setFormData((prev) => ({
        ...prev,
        creditorId: created.id,
        category: created.category || prev.category,
      }));
      setNewCreditorForm({ name: '', category: 'maintenance', isFixed: false });
      setShowNewCreditor(false);
    } catch {
      alert('Erro ao criar credor');
    } finally {
      setCreatingCreditor(false);
    }
  }



  function handleToggleMonth(month: string) {

    setSelectedMonths((prev) =>

      prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month].sort()

    );

  }



  async function handleSubmit(e: React.FormEvent) {

    e.preventDefault();

    setSaving(true);

    try {

      const amount = parseFloat(formData.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        alert('Indique um valor válido superior a 0.');
        return;
      }

      const isAdHocExpense = formData.type === 'expense' && formData.expenseMode === 'adhoc';

      if (isAdHocExpense && formData.adHocPaymentOption === 'bank_pending') {
        if (!formData.creditorId) {
          alert('Selecione ou crie um credor para registar uma despesa pendente.');
          return;
        }
        const res = await fetch('/api/supplier-invoices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            creditorId: formData.creditorId,
            category: formData.category || 'other',
            description: formData.description.trim(),
            amountDue: Math.abs(amount),
            date: formData.date,
            invoiceNumber: formData.invoiceNumber.trim() || null,
            isPaid: false,
            amountPaid: 0,
            paymentMethod: 'bank_transfer',
          }),
        });
        if (res.ok) {
          setShowModal(false);
          resetForm();
          fetchCreditors();
          await fetchPendingExpenses();
          setShowPendingPanel(true);
          setActionFeedback(
            `Despesa pendente "${formData.description.trim()}" (${Math.abs(amount).toFixed(2)} €) adicionada à lista de reconciliação.`
          );
        } else {
          const data = await res.json().catch(() => ({}));
          alert(`Erro: ${data.error || 'Falha ao registar despesa pendente'}`);
        }
        return;
      }

      const finalAmount = formData.type === 'expense' ? -Math.abs(amount) : Math.abs(amount);
      const paymentMethod =
        isAdHocExpense && formData.adHocPaymentOption === 'cash' ? 'cash' : 'bank_transfer';

      const allocs: { month: string; amount: number }[] = [];

      let remaining = Math.abs(amount);



      if (!isAdHocExpense && formData.prevDebtEnabled && parseFloat(formData.prevDebtAmount) > 0) {

        const pdAmt = parseFloat(formData.prevDebtAmount);

        allocs.push({ month: 'PREV-DEBT', amount: pdAmt });

        remaining -= pdAmt;

      }



      if (!isAdHocExpense && selectedMonths.length > 0) {

        const perMonth = remaining / selectedMonths.length;

        selectedMonths.forEach(m => allocs.push({ month: m, amount: perMonth }));

      }



      const res = await fetch('/api/transactions', {

        method: 'POST',

        headers: { 'Content-Type': 'application/json' },

        body: JSON.stringify({

          date: formData.date,

          description: formData.description.trim(),

          amount: finalAmount,

          type: formData.type,

          isAdHoc: isAdHocExpense,

          paymentMethod,

          category: formData.type === 'payment' ? 'monthly_fee' : (formData.category || null),

          invoiceNumber: isAdHocExpense && formData.invoiceNumber.trim() ? formData.invoiceNumber.trim() : null,

          unitId: formData.type === 'payment' ? formData.unitId || null : null,

          creditorId: formData.type === 'expense' ? formData.creditorId || null : null,

          monthAllocations: !isAdHocExpense && allocs.length > 0 ? allocs : undefined,

          months: !isAdHocExpense && selectedMonths.length > 0 && allocs.length === 0 ? selectedMonths : undefined,

        }),

      });



      if (res.ok) {

        const createdData = await res.json().catch(() => null);

        if (createdData?.cashAccountUpdate?.updated) {
          const cu = createdData.cashAccountUpdate;
          setActionFeedback(
            `Despesa em numerário registada — saldo ${cu.accountName || 'Caixa'}: ${Number(cu.previousBalance).toFixed(2)} € → ${Number(cu.newBalance).toFixed(2)} €.`
          );
        }

        setShowModal(false);

        resetForm();

        fetchTransactions();

        fetchUnassignedCount();

        fetchPendingExpenses();

      } else {

        const data = await res.json();

        alert(`Erro: ${data.error}`);

      }

    } catch { alert('Erro ao criar transação'); }

    finally { setSaving(false); }

  }



  async function handleAutoAssign() {
    setAutoAssigning(true);
    setAutoAssignResult(null);
    setShowAutoAssignDetails(false);
    try {
      const res = await fetch('/api/transactions/auto-assign', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        setAutoAssignResult(data);
        fetchUnassignedCount();
        fetchPendingExpenses();
        // Auto-switch to show remaining unassigned transactions
        if (data.assigned > 0) {
          setFilter(f => ({ ...f, entityFilter: 'unassigned' }));
          setCurrentPage(1);
        }
        fetchTransactions();
      }
    } catch (error) {
      console.error('Error auto-assigning:', error);
    } finally {
      setAutoAssigning(false);
    }
  }



  return (

    <div className="app-shell">

      <Sidebar />



      {/* Mappings Panel */}

      {showMappingsPanel && (

        <div className="fixed inset-y-0 left-0 z-40 w-80 max-w-[85vw] bg-white border-r border-slate-200 p-4 overflow-y-auto shadow-2xl lg:static lg:z-auto lg:shadow-none">

          <div className="flex justify-between items-center mb-4">

            <h2 className="text-lg font-semibold text-gray-900">Mapeamentos</h2>

            <button

              className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-all"

              onClick={() => setShowMappingsPanel(false)}

            >

              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">

                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />

              </svg>

            </button>

          </div>



          <div className="mb-4 p-3 bg-gray-50 rounded-lg">

            <h3 className="text-sm font-medium text-gray-700 mb-2">

              {editingMapping ? 'Editar Mapeamento' : 'Novo Mapeamento'}

            </h3>

            <div className="space-y-2">

              <input

                type="text"

                className="input text-sm"

                placeholder="Padrao (ex: DD-OTIS)"

                value={mappingForm.pattern}

                onChange={(e) => setMappingForm({ ...mappingForm, pattern: e.target.value })}

              />

              <select

                className="input text-sm"

                value={mappingForm.type}

                onChange={(e) => setMappingForm({ ...mappingForm, type: e.target.value as 'unit' | 'creditor', targetId: '' })}

              >

                <option value="unit">Fração</option>

                <option value="creditor">Credor</option>

              </select>

              <select

                className="input text-sm"

                value={mappingForm.targetId}

                onChange={(e) => setMappingForm({ ...mappingForm, targetId: e.target.value })}

              >

                <option value="">-- Selecionar --</option>

                {mappingForm.type === 'unit'

                  ? units.map((u) => (

                      <option key={u.id} value={u.id}>{u.code}</option>

                    ))

                  : creditors.map((c) => (

                      <option key={c.id} value={c.id}>{c.name}</option>

                    ))}

              </select>

              <div className="flex gap-2">

                <button

                  className="btn-primary text-sm flex-1"

                  onClick={handleSaveMapping}

                  disabled={!mappingForm.pattern || !mappingForm.targetId}

                >

                  {editingMapping ? 'Guardar' : 'Adicionar'}

                </button>

                {editingMapping && (

                  <button

                    className="btn-secondary text-sm"

                    onClick={() => {

                      setEditingMapping(null);

                      setMappingForm({ pattern: '', type: 'unit', targetId: '' });

                    }}

                  >

                    Cancelar

                  </button>

                )}

              </div>

            </div>

          </div>



          <div className="space-y-2">

            {mappings.map((m) => (

              <div key={m.id} className="p-2 bg-white border border-gray-200 rounded-lg text-sm">

                <div className="font-medium text-gray-900 truncate" title={m.pattern}>{m.pattern}</div>

                <div className="text-gray-500 text-xs">→ {m.unit?.code || m.creditor?.name || 'N/A'}</div>

                <div className="flex gap-2 mt-1">

                  <button className="text-xs text-primary-600 hover:underline" onClick={() => handleEditMapping(m)}>Editar</button>

                  <button className="text-xs text-red-600 hover:underline" onClick={() => handleDeleteMapping(m.id)}>Eliminar</button>

                </div>

              </div>

            ))}

            {mappings.length === 0 && <p className="text-sm text-gray-500 text-center py-4">Sem mapeamentos</p>}

          </div>

        </div>

      )}



      <main className="app-main">
        <div className="app-container">

        <div className="flex justify-between items-center mb-6">

          <div className="flex items-center gap-3">

            <h1 className="text-2xl font-semibold text-gray-900">Transações</h1>

            <button

              className={`text-sm px-3 py-1.5 rounded-lg transition-all ${showMappingsPanel ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}

              onClick={() => setShowMappingsPanel(!showMappingsPanel)}

            >

              Mapeamentos

            </button>

            <button
              type="button"
              className="text-sm px-3 py-1.5 rounded-lg transition-all bg-gray-100 text-gray-600 hover:bg-gray-200"
              onClick={() => setShowImportLogsModal(true)}
            >
              Logs de Importação
            </button>

            <button
              type="button"
              onClick={() => setShowPendingPanel((v) => !v)}
              className={`text-sm px-3 py-1.5 rounded-lg transition-all font-medium flex items-center gap-1.5 ${
                showPendingPanel
                  ? 'bg-amber-600 text-white'
                  : pendingInvoices.length > 0
                  ? 'bg-amber-100 text-amber-800 hover:bg-amber-200 border border-amber-300'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              <span>Despesas Pendentes</span>
              {pendingInvoices.length > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-xs font-bold ${
                    showPendingPanel ? 'bg-white/20 text-white' : 'bg-amber-600 text-white'
                  }`}
                >
                  {pendingInvoices.length}
                </span>
              )}
            </button>

          </div>

          <div className="flex gap-2">
            <button
              type="button"
              className="btn-secondary flex items-center gap-2"
              onClick={() => setShowImportModal(true)}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
              </svg>
              Importar Extrato
            </button>

            <button
              className="btn-secondary flex items-center gap-2"
              onClick={handleAutoAssign}
              disabled={autoAssigning}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              {autoAssigning ? 'A atribuir...' : 'Auto-Atribuir'}
            </button>

            <button className="btn-primary" onClick={() => setShowModal(true)}>+ Nova Transação</button>

          </div>

        </div>



        {actionFeedback && (
          <div className="mb-6 p-4 rounded-xl bg-emerald-50 text-emerald-900 border border-emerald-200 flex items-center justify-between gap-3">
            <span className="text-sm font-medium">{actionFeedback}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="text-emerald-700 hover:text-emerald-950 p-1"
              aria-label="Fechar aviso"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {showPendingPanel && (
          <PendingExpensesPanel
            pendingInvoices={pendingInvoices}
            bankExpenses={bankExpensesForMatching}
            onReconciled={async (msg) => {
              if (msg) setActionFeedback(msg);
              await Promise.all([
                fetchPendingExpenses(),
                fetchTransactions(),
                fetchUnassignedCount(),
                fetchCreditors(),
              ]);
            }}
            onClose={() => setShowPendingPanel(false)}
          />
        )}

        {autoAssignResult && (
          <div className="mb-6 p-4 rounded-xl bg-blue-50 text-blue-800 border border-blue-100 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">
                Auto-atribuição concluída: {autoAssignResult.assigned} transações atribuídas, {autoAssignResult.allocated} alocações criadas
                {autoAssignResult.reconciledInvoices && autoAssignResult.reconciledInvoices > 0 ? `, ${autoAssignResult.reconciledInvoices} faturas reconciliadas` : ''}
                {autoAssignResult.needsManualAllocation && autoAssignResult.needsManualAllocation > 0 && (
                  <span className="text-amber-700"> — {autoAssignResult.needsManualAllocation} precisam de alocação manual</span>
                )}
              </span>
              <div className="flex items-center gap-3 shrink-0">
                {autoAssignResult.details && autoAssignResult.details.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAutoAssignDetails(!showAutoAssignDetails)}
                    className="text-xs font-semibold underline hover:opacity-80"
                  >
                    {showAutoAssignDetails ? 'Ocultar detalhes' : `Ver detalhes (${autoAssignResult.details.length})`}
                  </button>
                )}
                <button onClick={() => setAutoAssignResult(null)} className="text-current opacity-50 hover:opacity-100">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
            </div>
            {showAutoAssignDetails && autoAssignResult.details && autoAssignResult.details.length > 0 && (
              <div className="mt-2 pt-2 border-t border-blue-200/70 max-h-48 overflow-y-auto text-xs space-y-1">
                {autoAssignResult.details.map((d, i) => (
                  <div key={i} className="flex flex-wrap justify-between gap-2">
                    <span className="font-medium truncate">{d.description} → {d.assignedTo}</span>
                    <span className="text-blue-700">{d.month} ({d.status})</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}



        <form onSubmit={handleFilter} className="card mb-6">
          <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
            <div>
              <label className="label">Tipo</label>
              <select value={filter.type} onChange={(e) => setFilter({ ...filter, type: e.target.value })} className="input">
                <option value="">Todos</option>
                <option value="payment">Pagamento</option>
                <option value="expense">Despesa</option>
                <option value="fee">Taxa</option>
                <option value="transfer">Transferencia</option>
              </select>
            </div>
            <div>
              <label className="label">Fração/Credor</label>
              <select value={filter.entityFilter} onChange={(e) => setFilter({ ...filter, entityFilter: e.target.value })} className="input">
                <option value="">Todos</option>
                <option value="unassigned">Sem atribuição{unassignedCount > 0 ? ` (${unassignedCount})` : ''}</option>
                <option value="unallocated">Sem alocação</option>
                <optgroup label="Frações">
                  {units.map((u) => <option key={u.id} value={`unit:${u.id}`}>{u.code}</option>)}
                </optgroup>
                <optgroup label="Credores">
                  {creditors.map((c) => <option key={c.id} value={`creditor:${c.id}`}>{c.name}</option>)}
                </optgroup>
              </select>
            </div>
            <div>
              <label className="label">Data Início</label>
              <input type="date" value={filter.startDate} onChange={(e) => setFilter({ ...filter, startDate: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">Data Fim</label>
              <input type="date" value={filter.endDate} onChange={(e) => setFilter({ ...filter, endDate: e.target.value })} className="input" />
            </div>
            <div>
              <label className="label">&nbsp;</label>
              <button type="submit" className="btn-secondary w-full">Filtrar</button>
            </div>
          </div>
        </form>

        <div className={`${selectedTx ? 'flex gap-6' : ''}`}>
          <div className={`card ${selectedTx ? 'flex-1' : ''}`}>
            {loading ? <p className="text-gray-500">A carregar...</p> : (
              <>
                <TransactionList transactions={transactions} onRowClick={openPanel} selectedId={selectedTx?.id} />
                {totalPages > 1 && (
                  <div className="flex items-center justify-between mt-4 pt-4 border-t border-gray-200">
                    <p className="text-sm text-gray-500">A mostrar {(currentPage - 1) * PAGE_SIZE + 1} a {Math.min(currentPage * PAGE_SIZE, totalTransactions)} de {totalTransactions}</p>
                    <div className="flex gap-2">
                      <button className="px-3 py-1 text-sm border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed" onClick={() => setCurrentPage(currentPage - 1)} disabled={currentPage === 1}>Anterior</button>
                      <span className="px-3 py-1 text-sm">{currentPage} / {totalPages}</span>
                      <button className="px-3 py-1 text-sm border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed" onClick={() => setCurrentPage(currentPage + 1)} disabled={currentPage === totalPages}>Seguinte</button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          {selectedTx && (
            <TransactionEditPanel
              transaction={selectedTx}
              units={units}
              creditors={creditors}
              onSave={() => { closePanel(); fetchTransactions(); fetchUnassignedCount(); fetchPendingExpenses(); }}
              onDelete={() => { closePanel(); fetchTransactions(); fetchUnassignedCount(); fetchPendingExpenses(); }}
              onClose={closePanel}
            />
          )}
        </div>

        {showModal && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
              <h2 className="text-xl font-bold mb-4">Nova Transação</h2>
              <form onSubmit={handleSubmit}>
                <div className="grid grid-cols-2 gap-4 mb-4">
                  <div>
                    <label className="label">Tipo *</label>
                    <select className="input" value={formData.type} onChange={(e) => { setFormData({ ...formData, type: e.target.value, expenseMode: 'contract', adHocPaymentOption: 'bank_pending', invoiceNumber: '', unitId: '', creditorId: '' }); setShowNewCreditor(false); setSelectedMonths([]); setMonthStatus([]); }} required>
                      <option value="payment">Pagamento (entrada)</option>
                      <option value="expense">Despesa (saida)</option>
                    </select>
                  </div>
                  <div>
                    <label className="label">Data *</label>
                    <input type="date" className="input" value={formData.date} onChange={(e) => setFormData({ ...formData, date: e.target.value })} required />
                  </div>
                </div>

                {formData.type === 'payment' && (
                  <div className="mb-4">
                    <label className="label">Fração *</label>
                    <select className="input" value={formData.unitId} onChange={(e) => { setFormData({ ...formData, unitId: e.target.value }); setSelectedMonths([]); }} required>
                      <option value="">-- Selecionar fração --</option>
                      {units.map((unit) => <option key={unit.id} value={unit.id}>{unit.code} {unit.owners && unit.owners.length > 0 ? `(${unit.owners[0].name})` : ''} - {unit.monthlyFee} EUR/mes</option>)}
                    </select>
                  </div>
                )}

                {formData.type === 'expense' && (
                  <div className="space-y-4 mb-4">
                    <div>
                      <label className="label text-xs">Natureza da Despesa *</label>
                      <div className="grid grid-cols-2 gap-2 p-1 bg-gray-100 rounded-xl">
                        <button
                          type="button"
                          onClick={() => {
                            setFormData((prev) => ({ ...prev, expenseMode: 'contract', adHocPaymentOption: 'bank_pending' }));
                            setSelectedMonths([]);
                          }}
                          className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                            formData.expenseMode === 'contract'
                              ? 'bg-white text-gray-900 shadow-sm'
                              : 'text-gray-500 hover:text-gray-700'
                          }`}
                        >
                          Mensalidade / Contrato
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFormData((prev) => ({ ...prev, expenseMode: 'adhoc' }));
                            setSelectedMonths([]);
                          }}
                          className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                            formData.expenseMode === 'adhoc'
                              ? 'bg-amber-600 text-white shadow-sm'
                              : 'text-gray-500 hover:text-gray-700'
                          }`}
                        >
                          Despesa Ad-hoc (Pontual)
                        </button>
                      </div>
                    </div>

                    {formData.expenseMode === 'adhoc' && (
                      <div>
                        <label className="label text-xs">Forma de Pagamento *</label>
                        <div className="space-y-1.5">
                          <button
                            type="button"
                            onClick={() => setFormData((prev) => ({ ...prev, adHocPaymentOption: 'bank_pending' }))}
                            className={`w-full text-left p-2.5 rounded-xl border transition-all ${
                              formData.adHocPaymentOption === 'bank_pending'
                                ? 'bg-amber-50 border-amber-400 ring-1 ring-amber-300'
                                : 'bg-white border-gray-200 hover:bg-gray-50'
                            }`}
                          >
                            <div className="text-xs font-bold text-gray-900">
                              Transferência / Débito — A cobrar no banco
                            </div>
                            <p className="text-[11px] text-gray-600 mt-0.5">
                              Guarda em Despesas Pendentes para associar ou reconciliar ao importar o extrato (evita duplicados).
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => setFormData((prev) => ({ ...prev, adHocPaymentOption: 'cash' }))}
                            className={`w-full text-left p-2.5 rounded-xl border transition-all ${
                              formData.adHocPaymentOption === 'cash'
                                ? 'bg-teal-50 border-teal-400 ring-1 ring-teal-300'
                                : 'bg-white border-gray-200 hover:bg-gray-50'
                            }`}
                          >
                            <div className="text-xs font-bold text-gray-900">
                              Numerário (Caixa)
                            </div>
                            <p className="text-[11px] text-gray-600 mt-0.5">
                              Regista saída imediata em numerário e abate automaticamente ao saldo de Caixa.
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => setFormData((prev) => ({ ...prev, adHocPaymentOption: 'bank_paid' }))}
                            className={`w-full text-left p-2.5 rounded-xl border transition-all ${
                              formData.adHocPaymentOption === 'bank_paid'
                                ? 'bg-blue-50 border-blue-400 ring-1 ring-blue-300'
                                : 'bg-white border-gray-200 hover:bg-gray-50'
                            }`}
                          >
                            <div className="text-xs font-bold text-gray-900">
                              Transferência / Débito — Já pago no banco
                            </div>
                            <p className="text-[11px] text-gray-600 mt-0.5">
                              Regista saída bancária manual imediata. Usar apenas se não for importar este movimento no extrato.
                            </p>
                          </button>
                        </div>
                      </div>
                    )}

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="label !mb-0">
                          Credor {formData.expenseMode === 'adhoc' && formData.adHocPaymentOption !== 'bank_pending' ? '(opcional)' : '*'}
                        </label>
                        <button
                          type="button"
                          onClick={() => setShowNewCreditor((v) => !v)}
                          className="text-xs font-semibold text-primary-600 hover:underline"
                        >
                          {showNewCreditor ? 'Fechar novo credor' : '+ Novo Credor'}
                        </button>
                      </div>
                      <select
                        className="input"
                        value={formData.creditorId}
                        onChange={(e) => {
                          const cid = e.target.value;
                          const matched = creditors.find((c) => c.id === cid);
                          setFormData((prev) => ({
                            ...prev,
                            creditorId: cid,
                            category: matched?.category || prev.category,
                          }));
                          setSelectedMonths([]);
                        }}
                        required={formData.expenseMode === 'contract' || formData.adHocPaymentOption === 'bank_pending'}
                      >
                        <option value="">
                          {formData.expenseMode === 'adhoc' && formData.adHocPaymentOption !== 'bank_pending'
                            ? '-- Sem credor (despesa avulsa) --'
                            : '-- Selecionar credor --'}
                        </option>
                        {creditors.map((creditor) => (
                          <option key={creditor.id} value={creditor.id}>
                            {creditor.name}
                            {formData.expenseMode === 'contract' && creditor.amountDue ? ` - ${creditor.amountDue} EUR` : ''}
                          </option>
                        ))}
                      </select>

                      {showNewCreditor && (
                        <div className="mt-3 p-3 rounded-xl border border-blue-200 bg-blue-50/50 space-y-3">
                          <p className="text-xs font-bold text-gray-800">Criar e Selecionar Novo Credor</p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              className="input text-sm bg-white"
                              placeholder="Nome do credor *"
                              value={newCreditorForm.name}
                              onChange={(e) =>
                                setNewCreditorForm((prev) => ({ ...prev, name: e.target.value }))
                              }
                            />
                            <select
                              className="input text-sm bg-white"
                              value={newCreditorForm.category}
                              onChange={(e) =>
                                setNewCreditorForm((prev) => ({ ...prev, category: e.target.value }))
                              }
                            >
                              {EXPENSE_CATEGORIES.map((cat) => (
                                <option key={cat.value} value={cat.value}>
                                  {cat.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex items-center gap-2 text-xs text-gray-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={newCreditorForm.isFixed}
                                onChange={(e) =>
                                  setNewCreditorForm((prev) => ({ ...prev, isFixed: e.target.checked }))
                                }
                                className="rounded border-gray-300"
                              />
                              Despesa fixa mensal
                            </label>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setShowNewCreditor(false)}
                                className="px-3 py-1.5 text-xs rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-50"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                disabled={creatingCreditor}
                                onClick={handleCreateInlineCreditor}
                                className="px-3 py-1.5 text-xs rounded-lg bg-primary-600 text-white font-semibold hover:bg-primary-700 disabled:opacity-50"
                              >
                                {creatingCreditor ? 'A criar...' : 'Criar e Selecionar'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {formData.expenseMode === 'adhoc' && (
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="label text-xs">Categoria *</label>
                          <select
                            className="input"
                            value={formData.category}
                            onChange={(e) => setFormData((prev) => ({ ...prev, category: e.target.value }))}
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
                            value={formData.invoiceNumber}
                            onChange={(e) => setFormData((prev) => ({ ...prev, invoiceNumber: e.target.value }))}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-4 mb-4">
                  <div>
                    <label className="label">Valor (EUR) *</label>
                    <input type="number" step="0.01" min="0.01" className="input" value={formData.amount} onChange={(e) => { setFormData({ ...formData, amount: e.target.value }); setSelectedMonths([]); }} placeholder="0.00" required />
                  </div>
                  <div>
                    <label className="label">Descrição *</label>
                    <input type="text" className="input" value={formData.description} onChange={(e) => setFormData({ ...formData, description: e.target.value })} placeholder="Descrição" required />
                  </div>
                </div>

                {((formData.type === 'payment' && formData.unitId) || (formData.type === 'expense' && formData.expenseMode === 'contract' && formData.creditorId)) && (
                  <div className="mb-4 p-4 bg-gray-50 rounded-lg">
                    <label className="label mb-2">Meses de referencia</label>
                    <MonthCalendar year={calendarYear} onYearChange={setCalendarYear} monthStatus={monthStatus} selectedMonths={selectedMonths} onToggleMonth={handleToggleMonth} minYear={2024} />
                    {formData.type === 'payment' && ownerRemainingPrevDebt > 0 && (
                      <div className="mt-3">
                        <button type="button" className={`w-full text-sm px-3 py-2 rounded-lg font-medium transition-all ${formData.prevDebtEnabled ? 'bg-orange-100 text-orange-700 border border-orange-300' : 'bg-white text-gray-600 hover:bg-gray-50 border border-gray-200'}`} onClick={() => { const next = !formData.prevDebtEnabled; setFormData({ ...formData, prevDebtEnabled: next, prevDebtAmount: next ? (Math.min(parseFloat(formData.amount) || 0, ownerRemainingPrevDebt)).toFixed(2) : '' }); }}>Dívida Anterior ({ownerRemainingPrevDebt.toFixed(2)}€ restante)</button>
                        {formData.prevDebtEnabled && (
                          <div className="mt-2 flex items-center gap-2">
                            <input type="number" step="0.01" className="input text-sm py-1 flex-1" value={formData.prevDebtAmount} onChange={(e) => setFormData({ ...formData, prevDebtAmount: e.target.value })} />
                            <span className="text-xs text-gray-400">EUR</span>
                          </div>
                        )}
                      </div>
                    )}
                    {selectedMonths.length > 0 && formData.amount && (
                      <div className="mt-3 p-2 bg-blue-50 rounded text-sm text-blue-700">{selectedMonths.length} mes(es) selecionado(s) &mdash; {((parseFloat(formData.amount) - (parseFloat(formData.prevDebtAmount) || 0)) / selectedMonths.length).toFixed(2)} EUR/mes</div>
                    )}
                  </div>
                )}

                <div className="flex gap-2 justify-end">
                  <button type="button" className="btn-secondary" onClick={() => { setShowModal(false); resetForm(); }}>Cancelar</button>
                  <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'A guardar...' : 'Guardar'}</button>
                </div>
              </form>
            </div>
          </div>
        )}

        <BankImportModal
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          onImported={() => {
            fetchTransactions();
            fetchMappings();
            fetchUnassignedCount();
            fetchPendingExpenses();
            fetchUnits();
          }}
          units={units}
          creditors={creditors}
        />

        <BankImportLogsModal
          isOpen={showImportLogsModal}
          onClose={() => setShowImportLogsModal(false)}
        />
        </div>
      </main>
    </div>
  );
}

export default function TransactionsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-gray-500 text-center">A carregar transações...</div>}>
      <TransactionsContent />
    </Suspense>
  );
}