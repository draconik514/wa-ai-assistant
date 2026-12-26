import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export type ScheduleOverrideStatus = 'NORMAL' | 'MOVED' | 'ONLINE' | 'CANCELED';

export interface ScheduleItem {
  id: string;
  dayOfWeek: number; // 0 = Minggu, 1 = Senin, ..., 6 = Sabtu
  startTime: string; // "HH:MM"
  endTime: string;   // "HH:MM"
  course: string;
  room: string;
  lecturer: string;
  notes?: string;
  overrideDate?: string | null; // "YYYY-MM-DD"
  overrideStatus?: ScheduleOverrideStatus;
  overrideNote?: string | null;
  lastRemindedDate?: string | null;
}

const DATA_DIR = config.instance.dataDir;
const SCHEDULE_FILE = path.join(DATA_DIR, 'schedule.json');

export const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

export class ScheduleStore {
  private items: ScheduleItem[] = [];

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (fs.existsSync(SCHEDULE_FILE)) {
        const raw = fs.readFileSync(SCHEDULE_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.items = Array.isArray(parsed) ? parsed : [];
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[ScheduleStore] Error loading schedule:', err);
      this.items = [];
    }
  }

  private save() {
    try {
      fs.writeFileSync(SCHEDULE_FILE, JSON.stringify(this.items, null, 2), 'utf-8');
    } catch (err) {
      console.error('[ScheduleStore] Error saving schedule:', err);
    }
  }

  public getAll(): ScheduleItem[] {
    return [...this.items].sort((a, b) => {
      if (a.dayOfWeek !== b.dayOfWeek) return a.dayOfWeek - b.dayOfWeek;
      return a.startTime.localeCompare(b.startTime);
    });
  }

  public count(): number {
    return this.items.length;
  }

  public getTodayDateStr(now: Date = new Date()): string {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  public getForDay(dayOfWeek: number): ScheduleItem[] {
    return this.getAll().filter((item) => item.dayOfWeek === dayOfWeek);
  }

  public getToday(now: Date = new Date()): ScheduleItem[] {
    return this.getForDay(now.getDay());
  }

  public addItem(
    input: Omit<ScheduleItem, 'id' | 'overrideDate' | 'overrideStatus' | 'overrideNote' | 'lastRemindedDate'>
  ): ScheduleItem {
    const item: ScheduleItem = {
      ...input,
      id: 'sched_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      overrideDate: null,
      overrideStatus: 'NORMAL',
      overrideNote: null,
      lastRemindedDate: null,
    };
    this.items.push(item);
    this.save();
    return item;
  }

  public updateItem(id: string, updates: Partial<ScheduleItem>): ScheduleItem | null {
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx === -1) return null;
    this.items[idx] = { ...this.items[idx], ...updates };
    this.save();
    return this.items[idx];
  }

  public deleteItem(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  public findByCourse(query: string): ScheduleItem | null {
    const q = query.toLowerCase().trim();
    if (!q) return null;
    const tokens = q.split(/\s+/).filter((t) => t.length >= 3);

    // Prefer exact or substring match
    const direct = this.items.find(
      (i) => i.course.toLowerCase().includes(q) || q.includes(i.course.toLowerCase())
    );
    if (direct) return direct;

    // Fallback token overlap
    let best: ScheduleItem | null = null;
    let bestScore = 0;
    for (const item of this.items) {
      const courseLow = item.course.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (courseLow.includes(tok)) score++;
      }
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    return bestScore >= 1 ? best : null;
  }

  public applyTodayOverride(
    courseQuery: string,
    status: ScheduleOverrideStatus,
    note: string,
    now: Date = new Date()
  ): ScheduleItem | null {
    const match = this.findByCourse(courseQuery);
    if (!match) return null;
    const todayStr = this.getTodayDateStr(now);
    return this.updateItem(match.id, {
      overrideDate: todayStr,
      overrideStatus: status,
      overrideNote: note,
    });
  }
}

export const scheduleStore = new ScheduleStore();
