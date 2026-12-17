import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export interface CurrentActivity {
  description: string;
  startIso: string;
  endIso: string;
  endTimeLabel: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const ACTIVITY_FILE = path.join(DATA_DIR, 'activity.json');

export class ActivityStore {
  private current: CurrentActivity | null = null;

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(ACTIVITY_FILE)) {
        const raw = fs.readFileSync(ACTIVITY_FILE, 'utf-8');
        this.current = JSON.parse(raw);
      }
    } catch {
      this.current = null;
    }
  }

  private save() {
    try {
      fs.writeFileSync(ACTIVITY_FILE, JSON.stringify(this.current, null, 2), 'utf-8');
    } catch (err) {
      console.error('[ActivityStore] Error saving activity:', err);
    }
  }

  public getActive(): CurrentActivity | null {
    if (!this.current) return null;
    const now = Date.now();
    const end = new Date(this.current.endIso).getTime();
    if (isNaN(end) || now > end) {
      this.current = null;
      this.save();
      return null;
    }
    return this.current;
  }

  public isActive(): boolean {
    return this.getActive() !== null;
  }

  public clear() {
    this.current = null;
    this.save();
  }

  /**
   * Parse format:
   * - "30m beli air dulu di luar"
   * - "2j kuliah algoritma"
   * - "13:00-14:30 beli air disuruh mama" atau "13.00-14.30 ..."
   */
  public setFromCommand(input: string): { ok: boolean; activity?: CurrentActivity; error?: string } {
    const trimmed = input.trim();
    if (!trimmed) return { ok: false, error: 'Input kosong' };

    const now = new Date();

    // 1. Cek format durasi: 30m, 45menit, 2j, 1jam
    const durMatch = trimmed.match(/^(\d+)\s*(m|menit|j|jam)\s+(.+)$/i);
    if (durMatch) {
      const amount = parseInt(durMatch[1], 10);
      const unit = durMatch[2].toLowerCase();
      const desc = durMatch[3].trim();
      const ms = unit.startsWith('j') ? amount * 60 * 60 * 1000 : amount * 60 * 1000;
      const end = new Date(now.getTime() + ms);
      const endTimeLabel = end.toLocaleTimeString('id-ID', {
        timeZone: config.cron.timezone,
        hour: '2-digit',
        minute: '2-digit',
      });

      this.current = {
        description: desc,
        startIso: now.toISOString(),
        endIso: end.toISOString(),
        endTimeLabel,
      };
      this.save();
      return { ok: true, activity: this.current };
    }

    // 2. Cek format rentang jam: 13:00-14:30 atau 13.00-14.30
    const rangeMatch = trimmed.match(/^(\d{1,2})[:.](\d{2})\s*[-–]\s*(\d{1,2})[:.](\d{2})\s+(.+)$/);
    if (rangeMatch) {
      const sh = parseInt(rangeMatch[1], 10);
      const sm = parseInt(rangeMatch[2], 10);
      const eh = parseInt(rangeMatch[3], 10);
      const em = parseInt(rangeMatch[4], 10);
      const desc = rangeMatch[5].trim();

      if (sh > 23 || eh > 23 || sm > 59 || em > 59) {
        return { ok: false, error: 'Format jam tidak valid (00:00 - 23:59).' };
      }

      // Hitung waktu berdasarkan tanggal hari ini di timezone user
      const todayDate = now.toLocaleDateString('en-CA', { timeZone: config.cron.timezone }); // YYYY-MM-DD
      const offset = config.cron.timezone === 'Asia/Jakarta' ? '+07:00' : '+08:00';
      const pad = (n: number) => String(n).padStart(2, '0');

      const start = new Date(`${todayDate}T${pad(sh)}:${pad(sm)}:00${offset}`);
      let end = new Date(`${todayDate}T${pad(eh)}:${pad(em)}:00${offset}`);
      if (end.getTime() <= start.getTime()) {
        // Jika melewati tengah malam (misal 23:00-01:00)
        end = new Date(end.getTime() + 24 * 60 * 60 * 1000);
      }

      this.current = {
        description: desc,
        startIso: start.toISOString(),
        endIso: end.toISOString(),
        endTimeLabel: `${pad(eh)}:${pad(em)}`,
      };
      this.save();
      return { ok: true, activity: this.current };
    }

    return {
      ok: false,
      error: 'Format belum sesuai. Gunakan:\n• <code>/kegiatan 30m beli air di luar</code>\n• <code>/kegiatan 13:00-14:30 kuliah di kampus</code>',
    };
  }
}

export const activityStore = new ActivityStore();
