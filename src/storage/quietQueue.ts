import { config } from '../config/env.js';

export interface QueuedNotification {
  title: string;
  body: string;
  timestamp: Date;
}

export class QuietQueue {
  private queue: QueuedNotification[] = [];

  public isQuietHours(): boolean {
    const nowStr = new Date().toLocaleString('en-US', {
      timeZone: config.cron.timezone,
      hour12: false,
      hour: '2-digit',
    });
    const hour = parseInt(nowStr, 10) % 24;
    const start = config.preferences.quietStart; // misal 23
    const end = config.preferences.quietEnd;     // misal 6

    if (start > end) {
      // Rentang melewati tengah malam (misal 23:00 - 06:00)
      return hour >= start || hour < end;
    }
    return hour >= start && hour < end;
  }

  public enqueue(title: string, body: string) {
    this.queue.push({ title, body, timestamp: new Date() });
    if (this.queue.length > 50) {
      this.queue.shift();
    }
  }

  /** Jumlah notifikasi yang sedang ditahan selama Jam Tidur */
  public pendingCount(): number {
    return this.queue.length;
  }

  public getAndClear(): QueuedNotification[] {
    const items = [...this.queue];
    this.queue = [];
    return items;
  }
}

export const quietQueue = new QuietQueue();
