import { config } from '../config/env.js';
import { TaskItem } from '../storage/taskStore.js';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export class TelegramService {
  private botToken: string;
  private chatId: string;

  constructor() {
    this.botToken = config.telegram.botToken;
    this.chatId = config.telegram.chatId;
  }

  public async sendMessage(text: string, parseMode: 'Markdown' | 'HTML' = 'HTML'): Promise<boolean> {
    if (
      !this.botToken ||
      !this.chatId ||
      this.botToken.startsWith('your_') ||
      this.chatId.startsWith('your_')
    ) {
      console.warn('[Telegram] TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum dikonfigurasi.');
      return false;
    }

    const payload = JSON.stringify({
      chat_id: this.chatId,
      text,
      parse_mode: parseMode,
      disable_web_page_preview: true,
    });

    // 1. Coba kirim via curl.exe (sangat stabil di Windows tanpa problem TLS/IPv6)
    try {
      const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
      const { stdout } = await execFileAsync('curl.exe', [
        '-s',
        '-X',
        'POST',
        url,
        '-H',
        'Content-Type: application/json',
        '-d',
        payload,
      ]);

      const data = JSON.parse(stdout) as { ok: boolean; description?: string };
      if (data.ok) return true;
      console.error('[Telegram] API Error:', data.description);
      return false;
    } catch {
      // Fallback ke native fetch jika curl gagal
      try {
        const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });

        const data = (await response.json()) as { ok: boolean; description?: string };
        if (!data.ok) {
          console.error('[Telegram] Failed to send message:', data.description);
          return false;
        }
        return true;
      } catch (err) {
        console.error('[Telegram] Network error sending message:', err);
        return false;
      }
    }
  }

  public async sendTaskAlert(task: TaskItem, googleCalendarLink?: string): Promise<boolean> {
    const urgencyEmoji = {
      CRITICAL: '🚨🚨',
      HIGH: '⚠️',
      MEDIUM: '📌',
      LOW: 'ℹ️',
    }[task.urgency] || '📌';

    const headerTitles: Record<string, string> = {
      AJAKAN_MEETING: '💻 AJAKAN MEETING / RAPAT',
      AJAKAN_KETEMU: '🤝 AJAKAN KETEMU / JANJI TEMU',
      JADWAL_MENDADAK: '⚡ JADWAL MENDADAK / RESCHEDULE',
      DEADLINE_AKREDITASI: '🚨 DEADLINE AKREDITASI',
      TUGAS_KULIAH: '📝 TUGAS KULIAH / FORMULIR',
      PENGUMPULAN_BERKAS: '📁 PENGUMPULAN BERKAS / DATA',
      EVENT_ACARA: '🎉 JADWAL EVENT / ACARA',
    };

    const headerText = headerTitles[task.type] || '📌 DEADLINE / AGENDA TERDETEKSI';

    const deadlineFormatted = task.deadlineIso
      ? new Date(task.deadlineIso).toLocaleString('id-ID', {
          dateStyle: 'full',
          timeStyle: 'short',
        })
      : '<i>Tidak ditentukan secara spesifik</i>';

    const calInfo = googleCalendarLink
      ? `\n📅 <b>Google Calendar:</b> <a href="${googleCalendarLink}">Lihat Event di Kalender</a>`
      : '';

    const locationInfo = task.locationOrLink
      ? `\n📍 <b>Lokasi / Platform:</b> <code>${this.escapeHtml(task.locationOrLink)}</code>`
      : '';

    const message = `
${urgencyEmoji} <b>${headerText}</b>

🏢 <b>Asal Chat/Grup:</b> ${this.escapeHtml(task.groupName)}
👤 <b>Pengirim:</b> ${this.escapeHtml(task.sender)}
🏷️ <b>Kategori:</b> <code>${task.type}</code> [${task.urgency}]

📋 <b>Judul:</b> <b>${this.escapeHtml(task.title)}</b>
📝 <b>Ringkasan:</b> ${this.escapeHtml(task.summary)}
🎯 <b>Tindakan / Respon:</b>
👉 <i>${this.escapeHtml(task.actionRequired)}</i>

⏰ <b>Waktu / Tenggat:</b> <b>${deadlineFormatted}</b>${locationInfo}${calInfo}

💬 <b>Kutipan Pesan:</b>
<blockquote>${this.escapeHtml(task.messageSnippet.slice(0, 250))}${task.messageSnippet.length > 250 ? '...' : ''}</blockquote>
    `.trim();

    return this.sendMessage(message, 'HTML');
  }

  public async sendDailyDigest(tasks: TaskItem[]): Promise<boolean> {
    const today = new Date().toLocaleDateString('id-ID', { dateStyle: 'full' });

    if (tasks.length === 0) {
      const msg = `
🌅 <b>DAILY DIGEST - ${today}</b>

🎉 <b>Tidak ada deadline atau tugas mendesak hari ini!</b>
Semua tugas aman atau sudah selesai.
      `.trim();
      return this.sendMessage(msg, 'HTML');
    }

    let taskListStr = '';
    tasks.forEach((t, i) => {
      const deadline = t.deadlineIso
        ? new Date(t.deadlineIso).toLocaleString('id-ID', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          })
        : 'Tanpa deadline';

      const badge = t.urgency === 'CRITICAL' || t.urgency === 'HIGH' ? '🔥' : '⏳';

      taskListStr += `\n${i + 1}. ${badge} <b>${this.escapeHtml(t.title)}</b>\n   ⏰ Deadline: <b>${deadline}</b>\n   🏢 Dari: ${this.escapeHtml(t.groupName)}\n   🎯 Aksi: <i>${this.escapeHtml(t.actionRequired)}</i>\n`;
    });

    const msg = `
🌅 <b>DAILY REMINDER: DEADLINE AKTIF</b>
📅 ${today}

Ditemukan <b>${tasks.length}</b> tugas/deadline yang sedang berjalan:
${taskListStr}
💪 <i>Semangat menyelesaikan tugas hari ini!</i>
    `.trim();

    return this.sendMessage(msg, 'HTML');
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

export const telegramService = new TelegramService();
