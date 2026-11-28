import { config } from '../config/env.js';
import { TaskItem } from '../storage/taskStore.js';
import { targetStore } from '../storage/targetStore.js';
import { VipAnalysis } from './gemini.js';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export class TelegramService {
  private botToken: string;
  private chatId: string;
  private lastUpdateId = 0;

  constructor() {
    this.botToken = config.telegram.botToken;
    this.chatId = config.telegram.chatId;
  }

  private isConfigured(): boolean {
    return Boolean(
      this.botToken &&
        this.chatId &&
        !this.botToken.startsWith('your_') &&
        !this.chatId.startsWith('your_')
    );
  }

  private async callApi<T = any>(method: string, bodyObj: Record<string, any>): Promise<T | null> {
    if (!this.isConfigured()) return null;

    const url = `https://api.telegram.org/bot${this.botToken}/${method}`;
    const payload = JSON.stringify(bodyObj);

    if (process.platform === 'win32') {
      try {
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
        return JSON.parse(stdout) as T;
      } catch {
        // Fallback ke fetch jika curl.exe tidak tersedia
      }
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      return (await response.json()) as T;
    } catch (err) {
      console.error(`[Telegram] Network error calling ${method}:`, err);
      return null;
    }
  }

  public async sendMessage(text: string, parseMode: 'Markdown' | 'HTML' = 'HTML'): Promise<boolean> {
    if (!this.isConfigured()) {
      console.warn('[Telegram] TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum dikonfigurasi.');
      return false;
    }

    const data = await this.callApi<{ ok: boolean; description?: string }>('sendMessage', {
      chat_id: this.chatId,
      text,
      parse_mode: parseMode,
      disable_web_page_preview: true,
    });

    if (!data?.ok) {
      if (data?.description) console.error('[Telegram] API Error:', data.description);
      return false;
    }
    return true;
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

  public async sendVipEmergencyAlert(
    senderName: string,
    messageText: string,
    analysis: VipAnalysis | null
  ): Promise<boolean> {
    const categoryLabel: Record<string, string> = {
      DARURAT_MINTA_TOLONG: '🆘 DARURAT / MINTA TOLONG',
      KHAWATIR_PANGGILAN: '❗ PANGGILAN KHAWATIR / CARI KAMU',
      TUGAS_KULIAH: '📚 MINTA BANTUAN TUGAS KULIAH',
      CHAT_BIASA: '💬 PESAN BARU DARI VIP',
    };

    const catText = analysis ? categoryLabel[analysis.category] || '🚨 PESAN VIP' : '🚨 PESAN VIP';
    const deadlineText =
      analysis?.deadline
        ? `\n⏰ <b>Deadline:</b> <b>${new Date(analysis.deadline).toLocaleString('id-ID', {
            dateStyle: 'full',
            timeStyle: 'short',
          })}</b>`
        : '';

    const analysisBlock = analysis
      ? `\n🧠 <b>Analisa AI:</b> ${this.escapeHtml(analysis.summary)}\n🎯 <b>Saran Tindakan:</b> <i>${this.escapeHtml(
          analysis.action_required
        )}</i>${deadlineText}`
      : '';

    const msg = `
🚨🚨🚨 <b>URGENT TINGKAT DEWA [VIP]</b> 🚨🚨🚨
❤️ <b>Pengirim:</b> <b>${this.escapeHtml(senderName)}</b>
🏷️ <b>Status:</b> <code>${catText}</code>

💬 <b>Isi Pesan Asli:</b>
<blockquote>${this.escapeHtml(messageText)}</blockquote>${analysisBlock}

⚡ <i>Segera cek & balas WhatsApp kamu sekarang!</i>
    `.trim();

    return this.sendMessage(msg, 'HTML');
  }

  public async sendGroupSummary(
    groupName: string,
    summaryText: string,
    messageCount: number
  ): Promise<boolean> {
    const msg = `
📰 <b>RANGKUMAN OBROLAN GRUP</b>
🏢 <b>Grup:</b> ${this.escapeHtml(groupName)}
💬 <b>Total Pesan Dirangkum:</b> ${messageCount} pesan

${this.escapeHtml(summaryText)}
    `.trim();

    return this.sendMessage(msg, 'HTML');
  }

  public startCommandListener(onSummarizeNow: () => Promise<number>) {
    if (!this.isConfigured()) return;

    console.log('[Telegram] Command listener aktif (/list, /add_rangkum, /add_info, /add_vip, /add_chat, /hapus, /rangkum, /help)');

    const poll = async () => {
      try {
        const res = await this.callApi<{ ok: boolean; result?: any[] }>('getUpdates', {
          offset: this.lastUpdateId + 1,
          timeout: 0,
        });

        if (res?.ok && Array.isArray(res.result)) {
          for (const update of res.result) {
            this.lastUpdateId = Math.max(this.lastUpdateId, update.update_id);
            const msg = update.message;
            if (!msg || !msg.text) continue;

            // Keamanan: Hanya respon perintah dari Chat ID pemilik
            if (String(msg.chat?.id) !== String(this.chatId)) continue;

            await this.handleCommand(msg.text.trim(), onSummarizeNow);
          }
        }
      } catch (err) {
        console.error('[Telegram] Polling error:', err);
      }
    };

    setInterval(poll, 3500);
  }

  private async handleCommand(text: string, onSummarizeNow: () => Promise<number>) {
    const [cmdRaw, ...rest] = text.split(' ');
    const cmd = cmdRaw.toLowerCase().split('@')[0];
    const arg = rest.join(' ').trim();

    if (cmd === '/start' || cmd === '/help') {
      await this.sendMessage(
        `🤖 <b>PANDUAN KONTROL WA AI ASSISTANT</b>

Kelola grup & kontak yang dipantau langsung dari sini:

📋 <b>Lihat Daftar Target:</b>
/list — Lihat semua grup, VIP & chat pribadi

➕ <b>Tambah Target Manual:</b>
/add_rangkum <i>Nama Grup</i> — Grup yang dirangkum + alert info penting
/add_info <i>Nama Grup</i> — Grup info penting saja (tanpa rangkum obrolan biasa)
/add_vip <i>Nama / Nomor</i> — Mode Darurat Tingkat Dewa
/add_chat <i>Nama / Nomor</i> — Chat pribadi biasa

🗑️ <b>Hapus Target:</b>
/hapus <i>Nama Grup / Kontak</i>

📰 <b>Rangkum Sekarang:</b>
/rangkum — Langsung rangkum chat grup yang terkumpul sekarang`,
        'HTML'
      );
      return;
    }

    if (cmd === '/list') {
      const cfg = targetStore.getConfig();
      const fmt = (arr: string[]) => (arr.length ? arr.map((x) => `• <code>${this.escapeHtml(x)}</code>`).join('\n') : '<i>(kosong)</i>');
      await this.sendMessage(
        `📋 <b>DAFTAR TARGET PANTAUAN WA</b>

🚨 <b>VIP Darurat Tingkat Dewa:</b>
${fmt(cfg.vip_emergency)}

📰 <b>Grup Mode Rangkuman + Info Penting:</b>
${fmt(cfg.summary_groups)}

📌 <b>Grup Mode Info Penting Saja:</b>
${fmt(cfg.alert_only_groups)}

💬 <b>Chat Pribadi Terpilih:</b>
${fmt(cfg.personal_chats)}

🔒 <i>Semua chat lain di luar daftar di atas 100% diabaikan.</i>`,
        'HTML'
      );
      return;
    }

    if (cmd === '/add_rangkum') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_rangkum BagiProject</code>', 'HTML');
        return;
      }
      targetStore.addSummaryGroup(arg);
      await this.sendMessage(`✅ Grup <b>${this.escapeHtml(arg)}</b> ditambahkan ke mode <b>Rangkuman + Info Penting</b>.`, 'HTML');
      return;
    }

    if (cmd === '/add_info') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_info Alo & Family</code>', 'HTML');
        return;
      }
      targetStore.addAlertGroup(arg);
      await this.sendMessage(`✅ Grup <b>${this.escapeHtml(arg)}</b> ditambahkan ke mode <b>Info Penting Saja</b>.`, 'HTML');
      return;
    }

    if (cmd === '/add_vip') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_vip Tiwi</code>', 'HTML');
        return;
      }
      targetStore.addVip(arg);
      await this.sendMessage(`🚨 Kontak <b>${this.escapeHtml(arg)}</b> ditambahkan ke <b>VIP Darurat Tingkat Dewa</b>.`, 'HTML');
      return;
    }

    if (cmd === '/add_chat') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_chat ayu ratih</code>', 'HTML');
        return;
      }
      targetStore.addPersonalChat(arg);
      await this.sendMessage(`✅ Kontak <b>${this.escapeHtml(arg)}</b> ditambahkan ke <b>Chat Pribadi Terpilih</b>.`, 'HTML');
      return;
    }

    if (cmd === '/hapus') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/hapus NamaGrup</code>', 'HTML');
        return;
      }
      const ok = targetStore.removeTarget(arg);
      if (ok) {
        await this.sendMessage(`🗑️ <b>${this.escapeHtml(arg)}</b> berhasil dihapus dari daftar pantauan.`, 'HTML');
      } else {
        await this.sendMessage(`❌ <b>${this.escapeHtml(arg)}</b> tidak ditemukan. Ketik /list untuk cek nama persisnya.`, 'HTML');
      }
      return;
    }

    if (cmd === '/rangkum') {
      await this.sendMessage('⏳ Sedang merangkum pesan grup yang terkumpul...', 'HTML');
      const count = await onSummarizeNow();
      if (count === 0) {
        await this.sendMessage('ℹ️ Belum ada pesan baru di grup rangkuman sejak rangkuman terakhir.', 'HTML');
      }
      return;
    }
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
