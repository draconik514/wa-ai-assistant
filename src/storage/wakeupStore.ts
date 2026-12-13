import fs from 'fs';
import path from 'path';

export interface WakeupConfig {
  enabled: boolean;
  contactName: string;
  phoneNumber: string;
  message: string;
  sendTimes: string[]; // default 5x antara 05:00 - 06:00
  sentTodayDate: string | null;
  sentSlotsToday: string[];
  acknowledgedDate: string | null;
  lastSentAt: string | null;
  lastError: string | null;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const WAKEUP_FILE = path.join(DATA_DIR, 'wakeup.json');

export class WakeupStore {
  private config: WakeupConfig = {
    enabled: true,
    contactName: 'Abah',
    phoneNumber: '6282351750319',
    message: 'pa , kasih bangun sya jam 5 subuh , sya ada keperluan besok jadi harus bangun pagi',
    sendTimes: ['05:00', '05:15', '05:30', '05:45', '06:00'],
    sentTodayDate: null,
    sentSlotsToday: [],
    acknowledgedDate: null,
    lastSentAt: null,
    lastError: null,
  };

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (fs.existsSync(WAKEUP_FILE)) {
        const raw = fs.readFileSync(WAKEUP_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.config = { ...this.config, ...parsed };
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[WakeupStore] Error loading wakeup config:', err);
    }
  }

  private save() {
    try {
      fs.writeFileSync(WAKEUP_FILE, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch (err) {
      console.error('[WakeupStore] Error saving wakeup config:', err);
    }
  }

  public getTodayStr(now: Date = new Date()): string {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  public getConfig(): WakeupConfig {
    const today = this.getTodayStr();
    if (this.config.sentTodayDate && this.config.sentTodayDate !== today) {
      this.config.sentTodayDate = today;
      this.config.sentSlotsToday = [];
      this.save();
    }
    return this.config;
  }

  public updateConfig(updates: {
    enabled?: boolean;
    contactName?: string;
    phoneNumber?: string;
    message?: string;
    sendTimes?: string[];
  }): WakeupConfig {
    if (typeof updates.enabled === 'boolean') this.config.enabled = updates.enabled;
    if (updates.contactName && updates.contactName.trim()) {
      this.config.contactName = updates.contactName.trim();
    }
    if (updates.phoneNumber && updates.phoneNumber.trim()) {
      const digits = updates.phoneNumber.replace(/[^0-9]/g, '');
      this.config.phoneNumber = digits.startsWith('0') ? '62' + digits.slice(1) : digits;
    }
    if (updates.message && updates.message.trim()) {
      this.config.message = updates.message.trim();
    }
    if (Array.isArray(updates.sendTimes) && updates.sendTimes.length > 0) {
      const valid = updates.sendTimes
        .map((t) => t.trim())
        .filter((t) => /^\d{2}:\d{2}$/.test(t));
      if (valid.length > 0) this.config.sendTimes = Array.from(new Set(valid)).sort();
    }
    this.save();
    return this.config;
  }

  public markAwakeToday(now: Date = new Date()): WakeupConfig {
    this.config.acknowledgedDate = this.getTodayStr(now);
    this.save();
    return this.config;
  }

  public resetAwakeToday(): WakeupConfig {
    this.config.acknowledgedDate = null;
    this.save();
    return this.config;
  }

  public getDueSlot(now: Date = new Date()): { slot: string; index: number; total: number } | null {
    const cfg = this.getConfig();
    if (!cfg.enabled) return null;
    const today = this.getTodayStr(now);
    if (cfg.acknowledgedDate === today) return null;

    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const idx = cfg.sendTimes.indexOf(hhmm);
    if (idx === -1) return null;
    if (cfg.sentTodayDate === today && cfg.sentSlotsToday.includes(hhmm)) return null;

    return { slot: hhmm, index: idx + 1, total: cfg.sendTimes.length };
  }

  public recordSent(slot: string, ok: boolean, error?: string | null, now: Date = new Date()) {
    const today = this.getTodayStr(now);
    if (this.config.sentTodayDate !== today) {
      this.config.sentTodayDate = today;
      this.config.sentSlotsToday = [];
    }
    if (ok && !this.config.sentSlotsToday.includes(slot)) {
      this.config.sentSlotsToday.push(slot);
      this.config.lastSentAt = now.toISOString();
      this.config.lastError = null;
    } else if (!ok) {
      this.config.lastError = error || 'Gagal mengirim pesan';
    }
    this.save();
  }
}

export const wakeupStore = new WakeupStore();
