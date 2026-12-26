import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export interface TaskItem {
  id: string;
  type: string;
  title: string;
  summary: string;
  actionRequired: string;
  deadlineIso: string | null;
  locationOrLink?: string | null;
  urgency: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  groupName: string;
  sender: string;
  messageSnippet: string;
  detectedAt: string;
  status: 'PENDING' | 'DONE' | 'EXPIRED';
  calendarEventId?: string;
  remindedH1Hour?: boolean;
}

const DATA_DIR = config.instance.dataDir;
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');

export class TaskStore {
  private tasks: TaskItem[] = [];

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(TASKS_FILE)) {
        const raw = fs.readFileSync(TASKS_FILE, 'utf-8');
        this.tasks = JSON.parse(raw);
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[TaskStore] Error initializing task store:', err);
      this.tasks = [];
    }
  }

  private save() {
    try {
      fs.writeFileSync(TASKS_FILE, JSON.stringify(this.tasks, null, 2), 'utf-8');
    } catch (err) {
      console.error('[TaskStore] Error saving tasks file:', err);
    }
  }

  public getAll(): TaskItem[] {
    return this.tasks;
  }

  public getActivePending(): TaskItem[] {
    const now = new Date();
    return this.tasks
      .filter((t) => {
        if (t.status !== 'PENDING') return false;
        if (!t.deadlineIso) return true;
        const d = new Date(t.deadlineIso);
        return !isNaN(d.getTime()) && d >= now;
      })
      .sort((a, b) => {
        if (!a.deadlineIso && !b.deadlineIso) return 0;
        if (!a.deadlineIso) return 1;
        if (!b.deadlineIso) return -1;
        return new Date(a.deadlineIso).getTime() - new Date(b.deadlineIso).getTime();
      });
  }

  public markDoneByIndex(index1Based: number): TaskItem | null {
    const active = this.getActivePending();
    if (index1Based < 1 || index1Based > active.length) return null;
    const target = active[index1Based - 1];
    return this.updateTask(target.id, { status: 'DONE' });
  }

  public deleteByIndex(index1Based: number): TaskItem | null {
    const active = this.getActivePending();
    if (index1Based < 1 || index1Based > active.length) return null;
    const target = active[index1Based - 1];
    this.deleteTask(target.id);
    return target;
  }

  public markAllDone(): number {
    let count = 0;
    for (const t of this.tasks) {
      if (t.status === 'PENDING') {
        t.status = 'DONE';
        count++;
      }
    }
    if (count > 0) this.save();
    return count;
  }

  public clearAll(): number {
    const count = this.tasks.length;
    if (count === 0) return 0;
    this.tasks = [];
    this.save();
    return count;
  }

  public getUpcomingDeadlines(daysAhead: number = 7): TaskItem[] {
    const now = new Date();
    const future = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);

    return this.tasks.filter((t) => {
      if (t.status !== 'PENDING' || !t.deadlineIso) return false;
      const d = new Date(t.deadlineIso);
      return !isNaN(d.getTime()) && d >= now && d <= future;
    }).sort((a, b) => {
      const da = new Date(a.deadlineIso!).getTime();
      const db = new Date(b.deadlineIso!).getTime();
      return da - db;
    });
  }

  public addTask(task: Omit<TaskItem, 'id' | 'detectedAt' | 'status'>): TaskItem {
    const newTask: TaskItem = {
      ...task,
      id: 'task_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
      detectedAt: new Date().toISOString(),
      status: 'PENDING',
    };
    this.tasks.push(newTask);
    this.save();
    return newTask;
  }

  public updateTask(id: string, updates: Partial<TaskItem>): TaskItem | null {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return null;
    this.tasks[idx] = { ...this.tasks[idx], ...updates };
    this.save();
    return this.tasks[idx];
  }

  public deleteTask(id: string): boolean {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((t) => t.id !== id);
    if (this.tasks.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  public findMatchingPendingTask(query: string, groupName?: string): TaskItem | null {
    const q = query.toLowerCase().trim();
    if (!q) return null;
    const stopWords = new Set(['tugas', 'task', 'deadline', 'kuliah', 'mata', 'diubah', 'undur', 'diundur', 'jadi', 'tanggal', 'bulan', 'jam', 'untuk', 'yang', 'dari', 'dan', 'atau']);
    const tokens = q
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !stopWords.has(t));

    if (tokens.length === 0) return null;

    const pending = this.tasks.filter((t) => t.status === 'PENDING');
    let best: TaskItem | null = null;
    let bestScore = 0;

    for (const task of pending) {
      const hay = `${task.title} ${task.summary} ${task.groupName}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 2;
      }
      if (groupName && task.groupName.toLowerCase() === groupName.toLowerCase()) {
        score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = task;
      }
    }

    return bestScore >= 2 ? best : null;
  }

  public isDuplicate(summary: string, deadlineIso: string | null): boolean {
    return this.tasks.some((t) => {
      const sameSummary = t.summary.toLowerCase() === summary.toLowerCase();
      const sameDeadline = t.deadlineIso === deadlineIso;
      return sameSummary || (sameDeadline && deadlineIso !== null && t.summary.slice(0, 30) === summary.slice(0, 30));
    });
  }
}

export const taskStore = new TaskStore();
