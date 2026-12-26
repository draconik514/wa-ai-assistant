import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export type TransactionType = 'EXPENSE' | 'INCOME';

export interface FinanceTransaction {
  id: string;
  type: TransactionType;
  amount: number;
  category: string;
  title: string;
  merchant?: string | null;
  paymentMethod?: string | null;
  items?: string[];
  dateIso: string;
  source: 'Telegram' | 'Web' | 'WhatsApp';
  notes?: string | null;
}

export interface FinanceConfig {
  weeklyBudget: number;
  monthlyBudget: number;
}

interface FinanceFileData {
  config: FinanceConfig;
  transactions: FinanceTransaction[];
}

const DATA_DIR = config.instance.dataDir;
const FINANCE_FILE = path.join(DATA_DIR, 'finance.json');

export class FinanceStore {
  private data: FinanceFileData = {
    config: {
      weeklyBudget: 350000,
      monthlyBudget: 1500000,
    },
    transactions: [],
  };

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (fs.existsSync(FINANCE_FILE)) {
        const raw = fs.readFileSync(FINANCE_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.data = {
          config: { ...this.data.config, ...(parsed?.config || {}) },
          transactions: Array.isArray(parsed?.transactions) ? parsed.transactions : [],
        };
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[FinanceStore] Error loading finance:', err);
    }
  }

  private save() {
    try {
      fs.writeFileSync(FINANCE_FILE, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (err) {
      console.error('[FinanceStore] Error saving finance:', err);
    }
  }

  public getConfig(): FinanceConfig {
    return this.data.config;
  }

  public setBudget(weeklyBudget?: number, monthlyBudget?: number): FinanceConfig {
    if (typeof weeklyBudget === 'number' && !isNaN(weeklyBudget) && weeklyBudget >= 0) {
      this.data.config.weeklyBudget = Math.round(weeklyBudget);
    }
    if (typeof monthlyBudget === 'number' && !isNaN(monthlyBudget) && monthlyBudget >= 0) {
      this.data.config.monthlyBudget = Math.round(monthlyBudget);
    }
    this.save();
    return this.data.config;
  }

  public getAll(): FinanceTransaction[] {
    return [...this.data.transactions].sort(
      (a, b) => new Date(b.dateIso).getTime() - new Date(a.dateIso).getTime()
    );
  }

  public count(): number {
    return this.data.transactions.length;
  }

  public addTransaction(tx: Omit<FinanceTransaction, 'id' | 'dateIso'> & { dateIso?: string }): FinanceTransaction {
    const item: FinanceTransaction = {
      ...tx,
      id: 'fin_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      amount: Math.max(0, Math.round(Number(tx.amount) || 0)),
      dateIso: tx.dateIso || new Date().toISOString(),
      category: (tx.category || 'Lainnya').trim(),
      title: (tx.title || 'Transaksi').trim(),
    };
    this.data.transactions.push(item);
    this.save();
    return item;
  }

  public deleteTransaction(id: string): boolean {
    const before = this.data.transactions.length;
    this.data.transactions = this.data.transactions.filter((t) => t.id !== id);
    if (this.data.transactions.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  public clearAll(): number {
    const count = this.data.transactions.length;
    if (count === 0) return 0;
    this.data.transactions = [];
    this.save();
    return count;
  }

  public toCsv(): string {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Tanggal', 'Tipe', 'Nominal', 'Kategori', 'Judul', 'Merchant', 'Metode', 'Sumber', 'Catatan'];
    const rows = this.getAll().map((t) => [
      t.dateIso,
      t.type,
      t.amount,
      t.category,
      t.title,
      t.merchant || '',
      t.paymentMethod || '',
      t.source,
      t.notes || '',
    ]);
    return [header.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n');
  }

  public getSummary(now: Date = new Date()) {
    const y = now.getFullYear();
    const m = now.getMonth();
    const d = now.getDate();

    const startOfToday = new Date(y, m, d).getTime();
    const dayOfWeek = (now.getDay() + 6) % 7; // Senin = 0
    const startOfWeek = new Date(y, m, d - dayOfWeek).getTime();
    const startOfMonth = new Date(y, m, 1).getTime();
    const startOfYear = new Date(y, 0, 1).getTime();

    const makeBucket = () => ({ income: 0, expense: 0, net: 0, count: 0 });
    const today = makeBucket();
    const week = makeBucket();
    const month = makeBucket();
    const year = makeBucket();

    const categoryExpensesMonth: Record<string, number> = {};
    const monthlySeries = Array.from({ length: 12 }, (_, idx) => ({
      monthIndex: idx,
      label: new Date(y, idx, 1).toLocaleString('id-ID', { month: 'short' }),
      income: 0,
      expense: 0,
    }));

    const dailyMap: Record<string, { date: string; income: number; expense: number }> = {};
    for (let i = 13; i >= 0; i--) {
      const dt = new Date(y, m, d - i);
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      dailyMap[key] = { date: key, income: 0, expense: 0 };
    }

    for (const tx of this.data.transactions) {
      const dt = new Date(tx.dateIso);
      const ts = dt.getTime();
      if (isNaN(ts)) continue;
      const isExp = tx.type === 'EXPENSE';

      const apply = (b: { income: number; expense: number; net: number; count: number }) => {
        if (isExp) b.expense += tx.amount;
        else b.income += tx.amount;
        b.net = b.income - b.expense;
        b.count++;
      };

      if (ts >= startOfToday) apply(today);
      if (ts >= startOfWeek) apply(week);
      if (ts >= startOfMonth) {
        apply(month);
        if (isExp) {
          categoryExpensesMonth[tx.category] = (categoryExpensesMonth[tx.category] || 0) + tx.amount;
        }
      }
      if (ts >= startOfYear) {
        apply(year);
        if (dt.getFullYear() === y) {
          if (isExp) monthlySeries[dt.getMonth()].expense += tx.amount;
          else monthlySeries[dt.getMonth()].income += tx.amount;
        }
      }

      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      if (dailyMap[key]) {
        if (isExp) dailyMap[key].expense += tx.amount;
        else dailyMap[key].income += tx.amount;
      }
    }

    const weeklyBudget = this.data.config.weeklyBudget || 0;
    const monthlyBudget = this.data.config.monthlyBudget || 0;
    const weeklyPct = weeklyBudget > 0 ? Math.round((week.expense / weeklyBudget) * 100) : 0;
    const monthlyPct = monthlyBudget > 0 ? Math.round((month.expense / monthlyBudget) * 100) : 0;

    return {
      today,
      week,
      month,
      year,
      config: this.data.config,
      weeklyBudgetRemaining: Math.max(0, weeklyBudget - week.expense),
      monthlyBudgetRemaining: Math.max(0, monthlyBudget - month.expense),
      weeklyBudgetPct: weeklyPct,
      monthlyBudgetPct: monthlyPct,
      categoryExpensesMonth,
      monthlySeries,
      dailySeries: Object.values(dailyMap),
    };
  }
}

export const financeStore = new FinanceStore();
