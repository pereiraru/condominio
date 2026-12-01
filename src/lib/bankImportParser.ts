import * as XLSX from 'xlsx';
import iconv from 'iconv-lite';
import type {
  BalanceChainCheck,
  BalanceChainMismatch,
  BankExtractFormat,
  DateOrder,
  ParseBankExtractResult,
  ParsedBankRow,
} from '@/lib/bankImportTypes';

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function cleanDescription(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/SOLU[¸∏][¶∂]O E\.CONDOM[¿ø]NIO/g, 'SOLUÇÃO E.CONDOMÍNIO')
    .replace(/EMISS[¶]O EXTR\. CONTA/g, 'EMISSÃO EXTR. CONTA')
    .replace(/LU[¿]S ANT[ø]NIO/g, 'LUÍS ANTÓNIO')
    .replace(/CONCEI[¸∏][¶∂]O/g, 'CONCEIÇÃO');
}

export function decodeBankText(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return iconv.decode(buffer, 'win1252');
  }
}

export function parseCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

export function parseAmount(val: string | number | null | undefined): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? round2(val) : NaN;
  }
  if (!val) return NaN;

  let cleaned = val
    .toString()
    .replace(/[\u00A0\s]/g, '')
    .replace(/"/g, '')
    .replace(/EUR/gi, '')
    .replace(/€/g, '')
    .trim();

  if (!cleaned) return NaN;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    cleaned = cleaned.replace(',', '.');
  } else if (lastDot !== -1) {
    const dotCount = (cleaned.match(/\./g) || []).length;
    if (dotCount > 1) {
      const idx = cleaned.lastIndexOf('.');
      cleaned = cleaned.slice(0, idx).replace(/\./g, '') + cleaned.slice(idx);
    }
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? round2(parsed) : NaN;
}

export function detectDateOrder(rawDates: string[], defaultOrder: 'mdy' | 'dmy'): DateOrder {
  let isoCount = 0;
  let hasAOver12 = false;
  let hasBOver12 = false;
  let slashCount = 0;

  for (const raw of rawDates) {
    const s = raw.trim();
    if (!s) continue;
    if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(s)) {
      isoCount++;
      continue;
    }
    const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
    if (m) {
      slashCount++;
      const a = parseInt(m[1], 10);
      const b = parseInt(m[2], 10);
      if (a > 12) hasAOver12 = true;
      if (b > 12) hasBOver12 = true;
    }
  }

  if (isoCount > 0 && slashCount === 0) return 'iso';
  if (hasAOver12 && !hasBOver12) return 'dmy';
  if (hasBOver12 && !hasAOver12) return 'mdy';
  if (isoCount > slashCount) return 'iso';
  return defaultOrder;
}

export function parseDateString(raw: string, order: DateOrder): string | null {
  const s = raw.trim();
  if (!s) return null;

  let y: number;
  let m: number;
  let d: number;

  const isoMatch = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (isoMatch) {
    y = parseInt(isoMatch[1], 10);
    m = parseInt(isoMatch[2], 10);
    d = parseInt(isoMatch[3], 10);
  } else {
    const partsMatch = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
    if (!partsMatch) return null;
    const a = parseInt(partsMatch[1], 10);
    const b = parseInt(partsMatch[2], 10);
    y = parseInt(partsMatch[3], 10);
    if (y < 100) y += 2000;

    if (order === 'dmy') {
      d = a;
      m = b;
    } else if (order === 'mdy') {
      m = a;
      d = b;
    } else if (a > 12 && b <= 12) {
      d = a;
      m = b;
    } else {
      m = a;
      d = b;
    }
  }

  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }

  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

interface RawRowStrings {
  dateMov: string;
  valueDate: string;
  description: string;
  importance: string;
  balanceStr: string;
}

function normalizeHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function findHeaderIndices(headers: string[]) {
  const norm = headers.map(normalizeHeader);
  const findIdx = (candidates: string[], fallback: number): number => {
    for (const c of candidates) {
      const idx = norm.findIndex((h) => h === c || h.startsWith(c));
      if (idx !== -1) return idx;
    }
    return fallback;
  };

  const hasHeader = norm.some(
    (h) =>
      h.includes('DATA') ||
      h.includes('DESCRICAO') ||
      h.includes('IMPORTANCIA') ||
      h.includes('SALDO')
  );

  if (!hasHeader) {
    return {
      hasHeader: false,
      dateMov: 0,
      valueDate: 1,
      description: 2,
      importance: 3,
      balance: 5,
    };
  }

  return {
    hasHeader: true,
    dateMov: findIdx(['DATA MOVIMENTO', 'DATA MOV.', 'DATA MOV', 'DATA OPERACAO', 'DATA'], 0),
    valueDate: findIdx(['DATA VALOR'], 1),
    description: findIdx(['DESCRICAO'], 2),
    importance: findIdx(['IMPORTANCIA', 'VALOR'], 3),
    balance: findIdx(['SALDO CONTABILISTICO', 'SALDO CONT.', 'SALDO CONT', 'SALDO'], 5),
  };
}

function extractDelimitedRows(lines: string[], delimiter: string, isCsv: boolean): RawRowStrings[] {
  if (lines.length === 0) return [];
  const firstParts = isCsv ? parseCsvLine(lines[0], delimiter) : lines[0].split(delimiter);
  const cols = findHeaderIndices(firstParts);
  const startIdx = cols.hasHeader ? 1 : 0;

  const result: RawRowStrings[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const parts = isCsv ? parseCsvLine(lines[i], delimiter) : lines[i].split(delimiter);
    result.push({
      dateMov: (parts[cols.dateMov] || '').trim(),
      valueDate: (parts[cols.valueDate] || '').trim(),
      description: parts[cols.description] || '',
      importance: (parts[cols.importance] || '').trim(),
      balanceStr: (parts[cols.balance] || '').trim(),
    });
  }
  return result;
}

function pickSheetField(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  row: Record<string, any> | undefined,
  normalizedCandidates: string[]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
  if (!row) return undefined;
  const entries = Object.entries(row);
  for (const cand of normalizedCandidates) {
    const found = entries.find(([k]) => {
      const nk = normalizeHeader(k);
      return nk === cand || nk.startsWith(cand);
    });
    if (found && found[1] !== undefined && found[1] !== null && found[1] !== '') {
      return found[1];
    }
  }
  return undefined;
}

function formatExcelDateUtc(val: Date): string {
  const shifted = new Date(val.getTime() + 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth() + 1;
  const d = shifted.getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function scoreBalanceChain(rows: ParsedBankRow[]): { checked: number; valid: number } {
  let checked = 0;
  let valid = 0;
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const curr = rows[i];
    if (prev.balance === null || curr.balance === null) continue;
    checked++;
    const expected = round2(prev.balance + curr.amount);
    if (Math.abs(expected - curr.balance) <= 0.02) {
      valid++;
    }
  }
  return { checked, valid };
}

function verifyBalanceChain(rows: ParsedBankRow[]): BalanceChainCheck {
  let checkedLinks = 0;
  const mismatches: BalanceChainMismatch[] = [];

  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1];
    const curr = rows[i];
    if (prev.balance === null || curr.balance === null) continue;
    checkedLinks++;
    const expectedBalance = round2(prev.balance + curr.amount);
    const diff = round2(curr.balance - expectedBalance);
    if (Math.abs(diff) > 0.02) {
      mismatches.push({
        rowIndex: curr.rowIndex,
        date: curr.date,
        description: curr.description,
        expectedBalance,
        actualBalance: curr.balance,
        diff,
      });
    }
  }

  return {
    verified: mismatches.length === 0,
    checkedLinks,
    mismatches,
  };
}

function detectTextDelimiter(firstLine: string, format: 'csv' | 'tsv' | 'txt'): string {
  if (firstLine.includes('\t')) return '\t';
  if (firstLine.includes(';') && !firstLine.includes('","')) return ';';
  if (firstLine.includes(',')) return ',';
  return format === 'csv' ? ',' : '\t';
}

export function parseBankExtractFile(buffer: Buffer, fileName: string): ParseBankExtractResult {
  const lowerName = fileName.toLowerCase();
  let format: BankExtractFormat;
  if (lowerName.endsWith('.csv')) format = 'csv';
  else if (lowerName.endsWith('.tsv')) format = 'tsv';
  else if (lowerName.endsWith('.txt')) format = 'txt';
  else if (lowerName.endsWith('.xls')) format = 'xls';
  else if (lowerName.endsWith('.xlsx')) format = 'xlsx';
  else {
    throw new Error('Formato não suportado. Use ficheiros .csv, .tsv, .txt, .xls ou .xlsx.');
  }

  let rawRows: RawRowStrings[] = [];
  let defaultOrder: 'mdy' | 'dmy' = 'mdy';

  if (format === 'txt' || format === 'csv' || format === 'tsv') {
    const content = decodeBankText(buffer);
    const lines = content.split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length === 0) {
      throw new Error('O ficheiro está vazio.');
    }
    const delimiter = detectTextDelimiter(lines[0], format);
    rawRows = extractDelimitedRows(lines, delimiter, delimiter !== '\t');
    defaultOrder = format === 'csv' ? 'dmy' : 'mdy';
  } else {
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      throw new Error('O ficheiro Excel não contém folhas.');
    }
    const firstSheet = workbook.Sheets[firstSheetName];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dataWithDates = XLSX.utils.sheet_to_json<Record<string, any>>(firstSheet);
    const dataFormatted = XLSX.utils.sheet_to_json<Record<string, string>>(firstSheet, {
      raw: false,
    });

    const dateCandidates = ['DATA MOVIMENTO', 'DATA MOV.', 'DATA MOV', 'DATA OPERACAO', 'DATA'];
    const valueDateCandidates = ['DATA VALOR'];
    const descCandidates = ['DESCRICAO'];
    const amountCandidates = ['IMPORTANCIA', 'VALOR'];
    const balanceCandidates = ['SALDO CONTABILISTICO', 'SALDO CONT.', 'SALDO CONT', 'SALDO'];

    rawRows = dataFormatted.map((r, idx) => {
      const dateRow = dataWithDates[idx];
      const rawDateVal = pickSheetField(dateRow, dateCandidates);
      const rawValueDateVal = pickSheetField(dateRow, valueDateCandidates);

      const dateMov =
        rawDateVal instanceof Date
          ? formatExcelDateUtc(rawDateVal)
          : (pickSheetField(r, dateCandidates) ?? '').toString();

      const valueDate =
        rawValueDateVal instanceof Date
          ? formatExcelDateUtc(rawValueDateVal)
          : (pickSheetField(r, valueDateCandidates) ?? '').toString();

      return {
        dateMov: dateMov.trim(),
        valueDate: valueDate.trim(),
        description: (pickSheetField(r, descCandidates) ?? '').toString(),
        importance: (pickSheetField(r, amountCandidates) ?? '').toString().trim(),
        balanceStr: (pickSheetField(r, balanceCandidates) ?? '').toString().trim(),
      };
    });
    defaultOrder = 'mdy';
  }

  const dateOrder = detectDateOrder(
    rawRows.map((r) => r.dateMov),
    defaultOrder
  );

  const parseErrors: string[] = [];
  const parsedRows: ParsedBankRow[] = [];

  rawRows.forEach((raw, idx) => {
    const lineNo = idx + 1;
    const rawDescription = raw.description || '';
    const description = cleanDescription(rawDescription);

    if (!raw.dateMov && !raw.importance && !description) {
      return;
    }

    if (!raw.dateMov || !raw.importance) {
      if (description || raw.dateMov || raw.importance) {
        parseErrors.push(`Linha ${lineNo}: data ou valor em falta (${description || 'sem descrição'}).`);
      }
      return;
    }

    const parsedDate = parseDateString(raw.dateMov, dateOrder);
    if (!parsedDate) {
      parseErrors.push(`Linha ${lineNo}: data inválida "${raw.dateMov}".`);
      return;
    }

    const parsedValueDate = raw.valueDate ? parseDateString(raw.valueDate, dateOrder) : null;
    const amount = parseAmount(raw.importance);
    if (isNaN(amount)) {
      parseErrors.push(`Linha ${lineNo}: valor inválido "${raw.importance}".`);
      return;
    }
    if (amount === 0) {
      return;
    }

    const parsedBalance = raw.balanceStr ? parseAmount(raw.balanceStr) : NaN;
    const balance = isNaN(parsedBalance) ? null : parsedBalance;

    parsedRows.push({
      rowIndex: parsedRows.length + 1,
      date: parsedDate,
      valueDate: parsedValueDate,
      description,
      rawDescription,
      amount,
      balance,
    });
  });

  if (parsedRows.length === 0) {
    throw new Error('Nenhum movimento válido encontrado no ficheiro.');
  }

  let wasReversed = false;
  if (parsedRows.length >= 2) {
    const forwardScore = scoreBalanceChain(parsedRows);
    const reversedCopy = [...parsedRows].reverse();
    const reverseScore = scoreBalanceChain(reversedCopy);
    const firstDate = parsedRows[0].date;
    const lastDate = parsedRows[parsedRows.length - 1].date;

    if (
      reverseScore.valid > forwardScore.valid ||
      (reverseScore.valid === forwardScore.valid && firstDate > lastDate)
    ) {
      parsedRows.reverse();
      wasReversed = true;
    }
  }

  parsedRows.forEach((r, idx) => {
    r.rowIndex = idx + 1;
  });

  const balanceChainCheck = verifyBalanceChain(parsedRows);

  return {
    format,
    rows: parsedRows,
    parseErrors,
    wasReversed,
    dateOrder,
    balanceChainCheck,
  };
}
