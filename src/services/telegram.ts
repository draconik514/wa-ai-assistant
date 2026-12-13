import { config } from '../config/env.js';
import { TaskItem, taskStore } from '../storage/taskStore.js';
import { targetStore } from '../storage/targetStore.js';
import { linkStore } from '../storage/linkStore.js';
import { activityStore } from '../storage/activityStore.js';
import { summaryBuffer } from '../storage/summaryBuffer.js';
import { quietQueue } from '../storage/quietQueue.js';
import { financeStore } from '../storage/financeStore.js';
import { scheduleStore, DAY_NAMES_ID } from '../storage/scheduleStore.js';
import { materialStore } from '../storage/materialStore.js';
import { wakeupStore } from '../storage/wakeupStore.js';
import { geminiService, VipAnalysis } from './gemini.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import os from 'os';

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
    const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';

    // Gunakan curl dengan -4 (IPv4) agar stabil di Windows maupun Linux VPS tanpa ETIMEDOUT IPv6
    try {
      const { stdout } = await execFileAsync(curlBin, [
        '-4',
        '-s',
        '--max-time',
        '15',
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
      // Fallback ke native fetch jika curl gagal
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

  private splitMessage(text: string, maxLen = 3800): string[] {
    if (text.length <= maxLen) return [text];
    const chunks: string[] = [];
    let remaining = text;
    while (remaining.length > maxLen) {
      let splitIdx = remaining.lastIndexOf('\n', maxLen);
      if (splitIdx < Math.floor(maxLen * 0.4)) {
        splitIdx = remaining.lastIndexOf(' ', maxLen);
      }
      if (splitIdx <= 0) splitIdx = maxLen;
      chunks.push(remaining.slice(0, splitIdx).trim());
      remaining = remaining.slice(splitIdx).trim();
    }
    if (remaining.length > 0) chunks.push(remaining);
    return chunks;
  }

  public async sendMessage(text: string, parseMode: 'Markdown' | 'HTML' = 'HTML'): Promise<boolean> {
    if (!this.isConfigured()) {
      console.warn('[Telegram] TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum dikonfigurasi.');
      return false;
    }

    const chunks = this.splitMessage(text, 3800);
    let allOk = true;

    for (const chunk of chunks) {
      let data = await this.callApi<{ ok: boolean; description?: string }>('sendMessage', {
        chat_id: this.chatId,
        text: chunk,
        parse_mode: parseMode,
        disable_web_page_preview: true,
      });

      // Fallback plain text jika pemecahan chunk memotong tag HTML
      if (!data?.ok && data?.description?.toLowerCase().includes('parse entities')) {
        const plain = chunk.replace(/<[^>]+>/g, '');
        data = await this.callApi<{ ok: boolean; description?: string }>('sendMessage', {
          chat_id: this.chatId,
          text: plain,
          disable_web_page_preview: true,
        });
      }

      if (!data?.ok) {
        if (data?.description) console.error('[Telegram] API Error:', data.description);
        allOk = false;
      }
    }
    return allOk;
  }

  private async downloadTelegramFile(fileId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    try {
      const info = await this.callApi<{ ok: boolean; result?: { file_path?: string } }>('getFile', {
        file_id: fileId,
      });
      const filePath = info?.result?.file_path;
      if (!info?.ok || !filePath) return null;
      const fileUrl = `https://api.telegram.org/file/bot${this.botToken}/${filePath}`;
      const res = await fetch(fileUrl);
      if (!res.ok) return null;
      const arrBuf = await res.arrayBuffer();
      const mimeType = filePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
      return { buffer: Buffer.from(arrBuf), mimeType };
    } catch (err) {
      console.error('[Telegram] Error downloading file:', err);
      return null;
    }
  }

  private formatRp(amount: number): string {
    return 'Rp ' + Math.round(amount).toLocaleString('id-ID');
  }

  private async handleReceiptPhoto(fileId: string, caption?: string): Promise<void> {
    await this.sendMessage('🧾 <i>AI sedang menganalisis foto struk / bukti QRIS kamu...</i>', 'HTML');
    const file = await this.downloadTelegramFile(fileId);
    if (!file) {
      await this.sendMessage('❌ Gagal mengunduh foto dari Telegram. Coba kirim ulang ya.', 'HTML');
      return;
    }

    const parsed = await geminiService.analyzeReceiptImage(file.buffer, file.mimeType, caption);
    if (!parsed) {
      await this.sendMessage(
        '⚠️ AI tidak mendeteksi nominal struk/QRIS di foto ini. Kalau mau catat manual, ketik <code>/catat 25k makan siang</code> atau <code>/masuk 500k kiriman</code>.',
        'HTML'
      );
      return;
    }

    const tx = financeStore.addTransaction({
      type: parsed.type,
      amount: parsed.amount,
      category: parsed.category,
      title: parsed.title,
      merchant: parsed.merchant || null,
      paymentMethod: parsed.paymentMethod || 'QRIS/Struk',
      items: parsed.items || [],
      dateIso: parsed.dateIso || new Date().toISOString(),
      source: 'Telegram',
      notes: parsed.notes || caption || null,
    });

    const summary = financeStore.getSummary();
    const isIncome = tx.type === 'INCOME';
    const itemsBlock =
      tx.items && tx.items.length > 0
        ? `\n📦 <b>Rincian Item:</b>\n${tx.items.slice(0, 8).map((i) => `• ${this.escapeHtml(i)}`).join('\n')}`
        : '';
    const budgetWarn =
      !isIncome && summary.weeklyBudgetPct >= 80
        ? `\n\n⚠️ <b>PERINGATAN BUDGET:</b> Pengeluaran minggu ini sudah <b>${summary.weeklyBudgetPct}%</b> dari batas (${this.formatRp(summary.week.expense)} / ${this.formatRp(summary.config.weeklyBudget)})!`
        : '';

    await this.sendMessage(
      `${isIncome ? '💰 <b>PEMASUKAN TERCATAT (STRUK/BUKTI)</b>' : '💸 <b>PENGELUARAN TERCATAT (STRUK/QRIS)</b>'}

🏷️ <b>Judul:</b> ${this.escapeHtml(tx.title)}
💵 <b>Nominal:</b> <b>${this.formatRp(tx.amount)}</b>
📂 <b>Kategori:</b> <code>${this.escapeHtml(tx.category)}</code>
${tx.merchant ? `🏪 <b>Merchant:</b> ${this.escapeHtml(tx.merchant)}\n` : ''}${tx.paymentMethod ? `💳 <b>Metode:</b> ${this.escapeHtml(tx.paymentMethod)}` : ''}${itemsBlock}

📊 <i>Pengeluaran hari ini: ${this.formatRp(summary.today.expense)} | Bulan ini: ${this.formatRp(summary.month.expense)}</i>${budgetWarn}`,
      'HTML'
    );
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
    analysis: VipAnalysis | null,
    autoReplySent?: string | null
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

    const autoReplyBlock = autoReplySent
      ? `\n\n🤖 <b>Balasan Otomatis Terkirim ke WA:</b>\n<i>"${this.escapeHtml(autoReplySent)}"</i>`
      : '';

    const msg = `
🚨🚨🚨 <b>URGENT TINGKAT DEWA [VIP]</b> 🚨🚨🚨
❤️ <b>Pengirim:</b> <b>${this.escapeHtml(senderName)}</b>
🏷️ <b>Status:</b> <code>${catText}</code>

💬 <b>Isi Pesan Asli:</b>
<blockquote>${this.escapeHtml(messageText)}</blockquote>${analysisBlock}${autoReplyBlock}

⚡ <i>Untuk membalas manual dari sini: <code>/balas ${this.escapeHtml(senderName)} pesanmu</code></i>
    `.trim();

    return this.sendMessage(msg, 'HTML');
  }

  public async sendVipBatchAlert(
    senderName: string,
    summaryObj: { summary: string; action_required: string; deadline: string | null } | null,
    messageCount: number,
    rawMessagesText: string,
    autoReplySent?: string | null
  ): Promise<boolean> {
    const deadlineLine = summaryObj?.deadline
      ? `\n⏰ <b>Deadline:</b> <b>${new Date(summaryObj.deadline).toLocaleString('id-ID', {
          dateStyle: 'full',
          timeStyle: 'short',
        })}</b>`
      : '';

    const summaryBlock = summaryObj
      ? `\n🧠 <b>Rangkuman Maksudnya:</b>\n${this.escapeHtml(summaryObj.summary)}\n\n🎯 <b>Saran Tindakan:</b> <i>${this.escapeHtml(
          summaryObj.action_required
        )}</i>${deadlineLine}`
      : '';

    const autoReplyBlock = autoReplySent
      ? `\n\n🤖 <b>Balasan Otomatis Terkirim ke WA:</b>\n<i>"${this.escapeHtml(autoReplySent)}"</i>`
      : '';

    const msg = `
🚨🚨 <b>RANGKUMAN CHAT VIP (${messageCount} Pesan / 5 Menit)</b> 🚨🚨
❤️ <b>Pengirim:</b> <b>${this.escapeHtml(senderName)}</b>${summaryBlock}

💬 <b>Cuplikan Chat Asli:</b>
<blockquote>${this.escapeHtml(rawMessagesText.slice(0, 400))}${rawMessagesText.length > 400 ? '...' : ''}</blockquote>${autoReplyBlock}

⚡ <i>Balas manual: <code>/balas ${this.escapeHtml(senderName)} pesanmu</code> | Jeda notif: /pause</i>
    `.trim();

    return this.sendMessage(msg, 'HTML');
  }

  public async sendMentionAlert(
    groupName: string,
    senderName: string,
    messageText: string
  ): Promise<boolean> {
    const msg = `
🙋 <b>NAMA KAMU DISEBUT DI GRUP!</b>

🏢 <b>Grup:</b> ${this.escapeHtml(groupName)}
👤 <b>Oleh:</b> ${this.escapeHtml(senderName)}

💬 <b>Pesan:</b>
<blockquote>${this.escapeHtml(messageText.slice(0, 350))}${messageText.length > 350 ? '...' : ''}</blockquote>
    `.trim();

    return this.sendMessage(msg, 'HTML');
  }

  public async sendDeletedMessageAlert(
    groupName: string,
    senderName: string,
    originalText: string
  ): Promise<boolean> {
    const msg = `
🗑️ <b>PESAN DIHAPUS (ANTI-DELETE)</b>

🏢 <b>Asal Chat/Grup:</b> ${this.escapeHtml(groupName)}
👤 <b>Pengirim:</b> ${this.escapeHtml(senderName)}

💬 <b>Isi Pesan Sebelum Dihapus:</b>
<blockquote>${this.escapeHtml(originalText.slice(0, 600))}${originalText.length > 600 ? '...' : ''}</blockquote>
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

  public startCommandListener(
    onSummarizeNow: () => Promise<number>,
    onReplyWa?: (target: string, message: string) => Promise<{ ok: boolean; error?: string }>,
    isWaConnected?: () => boolean,
    onResetWa?: () => Promise<void>
  ) {
    if (!this.isConfigured()) return;

    this.registerMenuCommands().catch(() => {});
    console.log('[Telegram] Command listener aktif (/status, /reset_wa, /tugas, /selesai, /tanya, /balas, /pause, /resume, /rangkum, /list, /help)');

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
            if (!msg) continue;

            // Keamanan: Hanya respon perintah dari Chat ID pemilik
            if (String(msg.chat?.id) !== String(this.chatId)) continue;

            // Foto Struk Belanja / Screenshot QRIS masuk di Telegram
            if (Array.isArray(msg.photo) && msg.photo.length > 0) {
              const largest = msg.photo[msg.photo.length - 1];
              await this.handleReceiptPhoto(largest.file_id, msg.caption?.trim());
              continue;
            }

            if (!msg.text) continue;

            await this.handleCommand(
              msg.text.trim(),
              onSummarizeNow,
              onReplyWa,
              isWaConnected,
              onResetWa
            );
          }
        }
      } catch (err) {
        console.error('[Telegram] Polling error:', err);
      }
    };

    setInterval(poll, 3500);
  }

  private async registerMenuCommands() {
    await this.callApi('setMyCommands', {
      commands: [
        { command: 'kegiatan', description: 'Set aktivitas sekarang (/kegiatan 30m beli air)' },
        { command: 'kegiatan_off', description: 'Hapus status aktivitas sekarang' },
        { command: 'bangun_abah', description: 'Set pesan otomatis bangun subuh ke Abah (05:00-06:00 5x)' },
        { command: 'sudah_bangun', description: 'Stop sisa pengiriman alarm subuh ke Abah hari ini' },
        { command: 'status', description: 'Cek kesehatan VPS, RAM, Disk & koneksi WA' },
        { command: 'reset_wa', description: 'Reset sesi WhatsApp & minta QR Code baru di Dashboard' },
        { command: 'pause', description: 'Jeda notif VIP saat lagi chattan (/pause atau /pause Tiwi)' },
        { command: 'resume', description: 'Nyalakan lagi notif VIP setelah selesai (/resume)' },
        { command: 'tugas', description: 'Lihat daftar tugas & deadline aktif' },
        { command: 'add_tugas', description: 'Tambah tugas manual (/add_tugas 6 desember jam 14.00 mandarin)' },
        { command: 'jadwal', description: 'Lihat jadwal kuliah hari ini & minggu ini' },
        { command: 'materi', description: 'Cari materi & ringkasan kuliah (/materi algoritma)' },
        { command: 'catat', description: 'Catat pengeluaran cepat (/catat 25k makan siang)' },
        { command: 'masuk', description: 'Catat pemasukan cepat (/masuk 500k kiriman ortu)' },
        { command: 'keuangan', description: 'Rekap keuangan harian, bulanan & tahunan' },
        { command: 'budget', description: 'Atur batas budget (/budget 350000 1500000)' },
        { command: 'mode_grup', description: 'Set mode grup (Nama -> akademik | santai)' },
        { command: 'link', description: 'Lihat / cari link penting tersimpan (/link zoom)' },
        { command: 'selesai', description: 'Tandai tugas selesai (/selesai 1 atau /selesai all)' },
        { command: 'hapus_tugas', description: 'Hapus 1 atau semua tugas (/hapus_tugas 1 | all)' },
        { command: 'hapus_semua_tugas', description: 'Hapus seluruh daftar tugas sekaligus' },
        { command: 'tanya', description: 'Tanya AI tentang tugas atau chat terbaru' },
        { command: 'balas', description: 'Balas WA dari Telegram (/balas Nama Pesan)' },
        { command: 'rangkum', description: 'Rangkum semua obrolan grup sekarang' },
        { command: 'list', description: 'Lihat semua grup, VIP & chat yang dipantau' },
        { command: 'add_rangkum_info', description: 'Tambah grup Rangkum + Info Penting' },
        { command: 'add_rangkum_aja', description: 'Tambah grup Rangkum Harian Saja' },
        { command: 'add_info', description: 'Tambah grup Info Penting Saja' },
        { command: 'add_vip', description: 'Tambah kontak VIP Darurat' },
        { command: 'add_chat', description: 'Tambah chat pribadi terpilih' },
        { command: 'edit', description: 'Edit nama target (Nama Lama -> Nama Baru)' },
        { command: 'pindah', description: 'Pindah mode (Nama -> rangkum_info|info|vip)' },
        { command: 'hapus', description: 'Hapus grup/kontak dari daftar pantauan' },
        { command: 'help', description: 'Tampilkan panduan perintah bot' },
      ],
    });
  }

  private async handleCommand(
    text: string,
    onSummarizeNow: () => Promise<number>,
    onReplyWa?: (target: string, message: string) => Promise<{ ok: boolean; error?: string }>,
    isWaConnected?: () => boolean,
    onResetWa?: () => Promise<void>
  ) {
    const [cmdRaw, ...rest] = text.trim().split(/\s+/);
    const cmd = cmdRaw.toLowerCase().split('@')[0];
    const arg = rest.join(' ').trim();

    if (cmd === '/start' || cmd === '/help') {
      await this.sendMessage(
        `🤖 <b>PANDUAN CRUD WA AI ASSISTANT</b>

Kelola semua grup & kontak langsung dari Telegram:

📋 <b>READ (Lihat Daftar):</b>
/list — Lihat seluruh target pantauan

➕ <b>CREATE (Tambah Baru):</b>
/add_rangkum_info <i>Nama</i> — Rangkum + Info Penting
/add_rangkum_aja <i>Nama</i> — Rangkum Harian Saja
/add_info <i>Nama</i> — Info Penting Saja
/add_vip <i>Nama/No</i> — VIP Darurat Tingkat Dewa
/add_chat <i>Nama/No</i> — Chat Pribadi Biasa

✏️ <b>UPDATE (Edit Nama / Pindah Mode):</b>
/edit <i>Nama Lama -&gt; Nama Baru</i>
/pindah <i>Nama -&gt; rangkum_info | rangkum_aja | info | vip | chat</i>

🗑️ <b>DELETE (Hapus):</b>
/hapus <i>Nama Grup / Kontak</i>

📰 <b>AKSI & TUGAS:</b>
/tugas — Lihat semua deadline aktif
/add_tugas <i>teks tugas &amp; tanggal</i> — Tambah tugas manual (AI otomatis baca tanggalnya!)
/link <i>[kata kunci]</i> — Cari link Drive/Zoom/Form yang tersimpan
/selesai <i>nomor</i> — Tandai tugas selesai (misal: /selesai 1)
/hapus_tugas <i>nomor|all</i> — Hapus 1 tugas atau semua tugas (/hapus_tugas all)
/hapus_semua_tugas — Hapus seluruh tugas sekaligus (/clear_tugas)
/jadwal — Lihat jadwal kuliah hari ini & minggu ini
/materi <i>[matkul]</i> — Cari ringkasan materi kuliah tersimpan
/catat <i>nominal keterangan</i> — Catat pengeluaran (atau kirim foto struk/QRIS langsung!)
/masuk <i>nominal keterangan</i> — Catat pemasukan harian
/keuangan — Lihat rekap pemasukan/pengeluaran harian, bulanan & tahunan
/budget <i>mingguan [bulanan]</i> — Set batas budget pengeluaran
/mode_grup <i>Nama -&gt; akademik | santai</i> — Pisahkan grup kuliah vs grup hobi/santai
/tanya <i>pertanyaan</i> — Tanya AI tentang tugas atau obrolan terbaru
/balas <i>Nama Pesan</i> — Balas WA dari Telegram (misal: /balas Tiwi Iya bentar)
/kegiatan <i>[durasi/jam] [aktivitas]</i> — Set kegiatan saat lagi off (misal: /kegiatan 30m beli air di luar)
/kegiatan_off — Selesaikan / hapus status kegiatan sekarang
/bangun_abah <i>[pesan baru]</i> — Lihat / ubah pesan otomatis 5x jam 05:00-06:00 ke Abah
/bangun_abah_on | /bangun_abah_off — Nyalakan / matikan alarm subuh ke Abah
/sudah_bangun — Hentikan sisa kiriman alarm subuh hari ini karena sudah bangun
/pause <i>[Nama]</i> — Jeda notif & bot VIP saat lagi chattan langsung
/resume <i>[Nama]</i> — Nyalakan lagi notif & bot VIP (/nyala)
/status — Cek kesehatan VPS (RAM, Disk, Uptime & Status WA)
/reset_wa — Reset sesi WA lama & munculkan QR baru di Web Dashboard
/rangkum — Rangkum semua obrolan grup sekarang juga`,
        'HTML'
      );
      return;
    }

    if (cmd === '/status') {
      const waOk = isWaConnected ? isWaConnected() : false;
      const uptimeSec = Math.floor(process.uptime());
      const jam = Math.floor(uptimeSec / 3600);
      const menit = Math.floor((uptimeSec % 3600) / 60);
      const botMemMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      const totalMemGb = (os.totalmem() / 1024 / 1024 / 1024).toFixed(2);
      const freeMemGb = (os.freemem() / 1024 / 1024 / 1024).toFixed(2);

      let diskInfo = 'N/A';
      if (process.platform !== 'win32') {
        try {
          const { stdout } = await execFileAsync('df', ['-h', '/']);
          const lines = stdout.trim().split('\n');
          if (lines[1]) {
            const cols = lines[1].trim().split(/\s+/);
            diskInfo = `${cols[2]} terpakai / ${cols[1]} (Sisa ${cols[3]}, ${cols[4]})`;
          }
        } catch {
          diskInfo = 'Gagal membaca disk';
        }
      }

      const activeTasks = taskStore.getActivePending().length;
      const paused = targetStore.getConfig().paused_vips || [];
      const vipStatus = paused.length > 0 ? `⏸️ Dijeda (${paused.join(', ')})` : '▶️ Aktif 24 Jam';
      const quietStatus = quietQueue.isQuietHours() ? '🌙 Aktif (Jam Tidur)' : '☀️ Normal';

      await this.sendMessage(
        `📊 <b>STATUS KESEHATAN BOT & VPS</b>

📱 <b>WhatsApp:</b> ${waOk ? '✅ Terhubung (Mode Offline/Stealth)' : '⏳ Menghubungkan...'}
⏱️ <b>Uptime Bot:</b> ${jam} jam ${menit} menit
⚡ <b>RAM Bot:</b> ${botMemMb} MB
🧠 <b>RAM Server:</b> Sisa ${freeMemGb} GB / ${totalMemGb} GB
💾 <b>Storage VPS:</b> ${this.escapeHtml(diskInfo)}

🚨 <b>Mode VIP:</b> ${this.escapeHtml(vipStatus)}
🌙 <b>Jam Tidur:</b> ${quietStatus}
📝 <b>Tugas Aktif:</b> ${activeTasks} deadline
🤖 <b>AI Engine:</b> Gemini + Groq (Round-Robin) + Whisper Media`,
        'HTML'
      );
      return;
    }

    if (cmd === '/kegiatan') {
      if (!arg) {
        const active = activityStore.getActive();
        if (!active) {
          await this.sendMessage(
            `🏃 <b>Belum ada kegiatan yang diset saat ini.</b>\n\nContoh cara pakai:\n• <code>/kegiatan 30m beli air dulu di luar disuruh mama</code>\n• <code>/kegiatan 2j kuliah algoritma di kampus</code>\n• <code>/kegiatan 13:00-14:30 beli air di luar</code>`,
            'HTML'
          );
        } else {
          await this.sendMessage(
            `🏃 <b>KEGIATAN AKTIF SEKARANG:</b>\n📌 <b>${this.escapeHtml(active.description)}</b>\n⏰ Berlaku sampai pukul <b>${active.endTimeLabel}</b>\n\n<i>Jika Tiwi/Bunda ngechat, bot otomatis memberi tahu kegiatan ini! Ketik /kegiatan_off jika sudah selesai.</i>`,
            'HTML'
          );
        }
        return;
      }

      const res = activityStore.setFromCommand(arg);
      if (!res.ok || !res.activity) {
        await this.sendMessage(`⚠️ ${res.error}`, 'HTML');
        return;
      }
      await this.sendMessage(
        `✅ <b>Kegiatan Berhasil Disimpan!</b>\n📌 <b>Aktivitas:</b> ${this.escapeHtml(res.activity.description)}\n⏰ <b>Sampai pukul:</b> <b>${res.activity.endTimeLabel}</b>\n\n❤️ <i>Kalau Tiwi ngechat sebelum jam ${res.activity.endTimeLabel}, bot langsung membalas dengan kata-kata sayang sesuai kegiatan ini!</i>`,
        'HTML'
      );
      return;
    }

    if (cmd === '/kegiatan_off' || cmd === '/selesai_kegiatan') {
      activityStore.clear();
      await this.sendMessage('✅ Status kegiatan kamu sudah dibersihkan. Mode balasan kembali normal!', 'HTML');
      return;
    }

    if (cmd === '/bangun_abah') {
      if (!arg) {
        const w = wakeupStore.getConfig();
        await this.sendMessage(
          `⏰ <b>ALARM BANGUN SUBUH (${this.escapeHtml(w.contactName)})</b>\n\n• <b>Status:</b> ${w.enabled ? '✅ AKTIF' : '⏸️ NONAKTIF'}\n• <b>Nomor WA:</b> <code>${this.escapeHtml(w.phoneNumber)}</code>\n• <b>Jadwal (5x):</b> <code>${w.sendTimes.join(', ')}</code>\n• <b>Terkirim hari ini:</b> ${w.sentSlotsToday.length}/${w.sendTimes.length}\n• <b>Pesan saat ini:</b>\n<i>"${this.escapeHtml(w.message)}"</i>\n\n✏️ Ubah pesan: <code>/bangun_abah pa, bangun jam 5 subuh besok ada sidang</code>\n🔄 Toggle: <code>/bangun_abah_on</code> | <code>/bangun_abah_off</code> | <code>/sudah_bangun</code>`,
          'HTML'
        );
        return;
      }
      const updated = wakeupStore.updateConfig({ message: arg, enabled: true });
      await this.sendMessage(
        `✅ <b>Pesan Alarm Subuh untuk ${this.escapeHtml(updated.contactName)} Diperbarui!</b>\n\n💬 <b>Pesan Baru:</b>\n<i>"${this.escapeHtml(updated.message)}"</i>\n⏰ Akan dikirim otomatis <b>${updated.sendTimes.length}x</b> (${updated.sendTimes.join(', ')}) ke <code>${updated.phoneNumber}</code>.`,
        'HTML'
      );
      return;
    }

    if (cmd === '/bangun_abah_on') {
      const w = wakeupStore.updateConfig({ enabled: true });
      wakeupStore.resetAwakeToday();
      await this.sendMessage(`✅ Alarm Bangun Subuh untuk <b>${this.escapeHtml(w.contactName)}</b> <b>DIAKTIFKAN</b> (${w.sendTimes.join(', ')}).`, 'HTML');
      return;
    }

    if (cmd === '/bangun_abah_off') {
      const w = wakeupStore.updateConfig({ enabled: false });
      await this.sendMessage(`⏸️ Alarm Bangun Subuh untuk <b>${this.escapeHtml(w.contactName)}</b> <b>DINONAKTIFKAN</b> sementara.`, 'HTML');
      return;
    }

    if (cmd === '/sudah_bangun') {
      const w = wakeupStore.markAwakeToday();
      await this.sendMessage(`🌅 <b>Sip, selamat pagi!</b> Sisa pengiriman otomatis ke <b>${this.escapeHtml(w.contactName)}</b> untuk hari ini dihentikan. Besok subuh aktif otomatis lagi.`, 'HTML');
      return;
    }

    if (cmd === '/pause') {
      const target = arg || '*';
      targetStore.pauseVip(target);
      const label = target === '*' ? 'SEMUA kontak VIP (Tiwi & Bunda)' : target;
      await this.sendMessage(
        `⏸️ <b>Notifikasi & Auto-Reply VIP Dijeda</b> untuk: <b>${this.escapeHtml(label)}</b>.\n\nSekarang kamu bebas chattan santai tanpa spam notif Telegram. Ketik /resume (atau /nyala) kalau sudah selesai ya!`,
        'HTML'
      );
      return;
    }

    if (cmd === '/resume' || cmd === '/nyala') {
      targetStore.resumeVip(arg || '*');
      const label = !arg || arg === '*' ? 'SEMUA kontak VIP' : arg;
      await this.sendMessage(
        `▶️ <b>Mode VIP Aktif Kembali!</b>\nBot sekarang memantau & merangkum pesan dari <b>${this.escapeHtml(label)}</b> seperti biasa.`,
        'HTML'
      );
      return;
    }

    if (cmd === '/balas') {
      const targetName = rest[0];
      const replyBody = rest.slice(1).join(' ').trim();
      if (!targetName || !replyBody || !onReplyWa) {
        await this.sendMessage(
          '⚠️ Format: <code>/balas NamaKontak Isi pesan balasan</code>\nContoh: <code>/balas Tiwi Iya sayang bentar ya</code>',
          'HTML'
        );
        return;
      }
      const res = await onReplyWa(targetName, replyBody);
      if (res.ok) {
        await this.sendMessage(`✉️ Balasan terkirim ke WhatsApp <b>${this.escapeHtml(targetName)}</b>:\n<i>"${this.escapeHtml(replyBody)}"</i>`, 'HTML');
      } else {
        await this.sendMessage(`❌ Gagal membalas ke <b>${this.escapeHtml(targetName)}</b>: ${this.escapeHtml(res.error || 'Error')}`, 'HTML');
      }
      return;
    }

    if (cmd === '/link') {
      const results = linkStore.search(arg).slice(0, 15);
      if (results.length === 0) {
        await this.sendMessage(
          arg
            ? `🔍 Tidak ada link yang cocok dengan "<b>${this.escapeHtml(arg)}</b>".`
            : '🔗 <b>Link Vault masih kosong.</b> Belum ada link penting yang tersimpan.',
          'HTML'
        );
        return;
      }

      const lines = results
        .map(
          (l, i) =>
            `<b>${i + 1}.</b> [<code>${l.category}</code>] <b>${this.escapeHtml(l.label)}</b>\n   🏢 ${this.escapeHtml(l.groupName)} | 👤 ${this.escapeHtml(l.sender)}\n   🔗 ${this.escapeHtml(l.url)}`
        )
        .join('\n\n');

      await this.sendMessage(
        `🔗 <b>LINK VAULT (${results.length} Link${arg ? ` untuk "${this.escapeHtml(arg)}"` : ' Terbaru'})</b>\n\n${lines}`,
        'HTML'
      );
      return;
    }

    if (cmd === '/add_tugas') {
      if (!arg) {
        await this.sendMessage(
          '⚠️ Contoh:\n<code>/add_tugas 6 desember jam 14.00 WIB bahasa mandarin</code>\n<code>/add_tugas besok jam 10 pagi kumpul laporan di lab</code>',
          'HTML'
        );
        return;
      }

      await this.sendMessage('⏳ <i>AI sedang memproses jadwal &amp; detail tugas kamu...</i>', 'HTML');
      const extracted = await geminiService.analyzeMessage(arg, {
        groupName: 'Telegram Manual',
        senderName: 'Abi',
        timestamp: new Date(),
      });

      const newTask = taskStore.addTask({
        type: extracted?.type || 'TUGAS_KULIAH',
        title: extracted?.title || arg.slice(0, 65),
        summary: extracted?.summary || arg,
        actionRequired: extracted?.action_required || 'Kerjakan / hadiri sesuai jadwal',
        deadlineIso: extracted?.deadline || null,
        locationOrLink: extracted?.location_or_link || null,
        urgency: extracted?.urgency || 'MEDIUM',
        groupName: 'Telegram Manual',
        sender: 'Abi',
        messageSnippet: arg,
      });

      const dlText = newTask.deadlineIso
        ? new Date(newTask.deadlineIso).toLocaleString('id-ID', { dateStyle: 'full', timeStyle: 'short' })
        : '<i>Tidak terdeteksi secara spesifik</i>';

      await this.sendMessage(
        `✅ <b>Tugas Berhasil Ditambahkan!</b>\n\n📋 <b>Judul:</b> <b>${this.escapeHtml(newTask.title)}</b>\n⏰ <b>Deadline:</b> ${dlText}\n🏷️ <b>Urgensi:</b> <code>${newTask.urgency}</code>\n\n💡 <i>Ketik /tugas untuk melihat semua daftar tugas.</i>`,
        'HTML'
      );
      return;
    }

    if (cmd === '/tugas') {
      const active = taskStore.getActivePending();
      if (active.length === 0) {
        await this.sendMessage('🎉 <b>Tidak ada tugas atau deadline aktif saat ini!</b> Semua beres.', 'HTML');
        return;
      }

      let body = '';
      active.forEach((t, i) => {
        const dl = t.deadlineIso
          ? new Date(t.deadlineIso).toLocaleString('id-ID', {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })
          : 'Tanpa deadline';
        const badge = t.urgency === 'CRITICAL' || t.urgency === 'HIGH' ? '🔥' : '📌';
        body += `\n<b>${i + 1}.</b> ${badge} <b>${this.escapeHtml(t.title)}</b>\n   ⏰ ${dl} | 🏢 ${this.escapeHtml(t.groupName)}\n   🎯 <i>${this.escapeHtml(t.actionRequired)}</i>\n`;
      });

      await this.sendMessage(
        `📝 <b>DAFTAR TUGAS & DEADLINE AKTIF (${active.length})</b>\n${body}\n💡 <i>Ketik <code>/selesai 1</code> untuk menandai selesai, <code>/hapus_tugas 1</code> untuk hapus 1 tugas, atau <code>/hapus_semua_tugas</code> untuk hapus semua tugas.</i>`,
        'HTML'
      );
      return;
    }

    const normalizedArg = arg.toLowerCase();
    const isClearAllTaskCmd =
      cmd === '/hapus_semua_tugas' ||
      cmd === '/hapus_semua' ||
      cmd === '/hapus_all' ||
      cmd === '/hapus_all_task' ||
      cmd === '/hapus_all_tasks' ||
      cmd === '/clear_tugas' ||
      cmd === '/clear_tasks' ||
      cmd === '/del_all' ||
      cmd === '/delete_all' ||
      cmd === '/delete_all_task' ||
      cmd === '/delete_all_tasks' ||
      (cmd === '/hapus_tugas' && (normalizedArg === 'all' || normalizedArg === 'semua'));

    if (isClearAllTaskCmd) {
      const deletedCount = taskStore.clearAll();
      if (deletedCount === 0) {
        await this.sendMessage('ℹ️ <b>Daftar tugas sudah kosong</b> (tidak ada tugas untuk dihapus).', 'HTML');
      } else {
        await this.sendMessage(
          `🗑️ <b>Semua tugas berhasil dihapus!</b>\nTotal <b>${deletedCount} tugas</b> telah dibersihkan dari daftar.`,
          'HTML'
        );
      }
      return;
    }

    if (cmd === '/hapus_tugas') {
      if (!normalizedArg) {
        await this.sendMessage(
          '⚠️ Contoh:\n• <code>/hapus_tugas 1</code> (hapus tugas nomor 1)\n• <code>/hapus_tugas all</code> (hapus semua tugas)\n• <code>/hapus_semua_tugas</code>',
          'HTML'
        );
        return;
      }

      const idx = parseInt(arg, 10);
      if (isNaN(idx) || idx < 1) {
        await this.sendMessage(
          '⚠️ Format tidak valid. Gunakan <code>/hapus_tugas 1</code> atau <code>/hapus_tugas all</code>.',
          'HTML'
        );
        return;
      }

      const deletedTask = taskStore.deleteByIndex(idx);
      if (deletedTask) {
        await this.sendMessage(
          `🗑️ Tugas #${idx} (<b>${this.escapeHtml(deletedTask.title)}</b>) berhasil dihapus dari daftar.`,
          'HTML'
        );
      } else {
        await this.sendMessage(`❌ Tugas nomor ${idx} tidak ditemukan. Ketik /tugas untuk melihat daftarnya.`, 'HTML');
      }
      return;
    }

    if (cmd === '/selesai') {
      if (normalizedArg === 'all' || normalizedArg === 'semua') {
        const doneCount = taskStore.markAllDone();
        if (doneCount === 0) {
          await this.sendMessage('ℹ️ Tidak ada tugas aktif yang perlu ditandai selesai.', 'HTML');
        } else {
          await this.sendMessage(
            `✅ <b>${doneCount} tugas aktif</b> telah ditandai <b>SELESAI</b> semua!`,
            'HTML'
          );
        }
        return;
      }
      const idx = parseInt(arg, 10);
      if (isNaN(idx) || idx < 1) {
        await this.sendMessage('⚠️ Contoh: <code>/selesai 1</code> atau <code>/selesai all</code> (cek nomornya lewat /tugas)', 'HTML');
        return;
      }
      const doneTask = taskStore.markDoneByIndex(idx);
      if (doneTask) {
        await this.sendMessage(
          `✅ Tugas #${idx} (<b>${this.escapeHtml(doneTask.title)}</b>) ditandai <b>SELESAI</b>! Tidak akan diingatkan lagi.`,
          'HTML'
        );
      } else {
        await this.sendMessage(`❌ Tugas nomor ${idx} tidak ditemukan. Ketik /tugas untuk melihat daftarnya.`, 'HTML');
      }
      return;
    }

    if (cmd === '/catat' || cmd === '/masuk') {
      const defaultType = cmd === '/masuk' ? 'INCOME' : 'EXPENSE';
      if (!arg) {
        await this.sendMessage(
          cmd === '/masuk'
            ? '⚠️ Contoh: <code>/masuk 500k kiriman orang tua</code>'
            : '⚠️ Contoh: <code>/catat 25k kopi + makan siang</code>\n💡 <i>Kamu juga bisa langsung kirim FOTO struk belanja atau screenshot QRIS ke chat ini!</i>',
          'HTML'
        );
        return;
      }

      const parsed = await geminiService.parseFinanceText(arg, defaultType);
      if (!parsed || parsed.amount <= 0) {
        await this.sendMessage('⚠️ Nominal tidak terdeteksi. Contoh: <code>/catat 25000 makan siang</code> atau <code>/catat 25k kopi</code>.', 'HTML');
        return;
      }

      const tx = financeStore.addTransaction({
        type: parsed.type,
        amount: parsed.amount,
        category: parsed.category,
        title: parsed.title,
        paymentMethod: parsed.paymentMethod || null,
        source: 'Telegram',
      });

      const sum = financeStore.getSummary();
      const warn =
        tx.type === 'EXPENSE' && sum.weeklyBudgetPct >= 80
          ? `\n\n⚠️ <b>Budget Mingguan sudah ${sum.weeklyBudgetPct}%!</b> (${this.formatRp(sum.week.expense)} / ${this.formatRp(sum.config.weeklyBudget)})`
          : '';

      await this.sendMessage(
        `${tx.type === 'INCOME' ? '💰 <b>Pemasukan Tercatat!</b>' : '💸 <b>Pengeluaran Tercatat!</b>'}\n📌 <b>${this.escapeHtml(tx.title)}</b>\n💵 <b>${this.formatRp(tx.amount)}</b> [<code>${this.escapeHtml(tx.category)}</code>]\n📊 <i>Hari ini: ${this.formatRp(sum.today.expense)} | Bulan ini: ${this.formatRp(sum.month.expense)}</i>${warn}`,
        'HTML'
      );
      return;
    }

    if (cmd === '/budget') {
      const nums = arg.split(/\s+/).map((x) => parseInt(x.replace(/[^0-9]/g, ''), 10)).filter((n) => !isNaN(n) && n > 0);
      if (nums.length === 0) {
        const cfg = financeStore.getConfig();
        await this.sendMessage(
          `💳 <b>BATAS BUDGET SAAT INI</b>\n• Mingguan: <b>${this.formatRp(cfg.weeklyBudget)}</b>\n• Bulanan: <b>${this.formatRp(cfg.monthlyBudget)}</b>\n\nUbah dengan: <code>/budget 350000 1500000</code>`,
          'HTML'
        );
        return;
      }
      const updated = financeStore.setBudget(nums[0], nums[1]);
      await this.sendMessage(
        `✅ <b>Budget Diperbarui!</b>\n• Mingguan: <b>${this.formatRp(updated.weeklyBudget)}</b>\n• Bulanan: <b>${this.formatRp(updated.monthlyBudget)}</b>`,
        'HTML'
      );
      return;
    }

    if (cmd === '/keuangan') {
      const s = financeStore.getSummary();
      const catLines = Object.entries(s.categoryExpensesMonth)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([k, v]) => `• ${this.escapeHtml(k)}: <b>${this.formatRp(v)}</b>`)
        .join('\n');

      await this.sendMessage(
        `📊 <b>RINGKASAN KEUANGAN KAMU</b>

📅 <b>Hari Ini:</b>
• Masuk: ${this.formatRp(s.today.income)} | Keluar: <b>${this.formatRp(s.today.expense)}</b>

🗓️ <b>Minggu Ini:</b>
• Keluar: <b>${this.formatRp(s.week.expense)}</b> / ${this.formatRp(s.config.weeklyBudget)} (<b>${s.weeklyBudgetPct}%</b>)
• Sisa Budget Mingguan: <b>${this.formatRp(s.weeklyBudgetRemaining)}</b>

📆 <b>Bulan Ini:</b>
• Masuk: ${this.formatRp(s.month.income)} | Keluar: <b>${this.formatRp(s.month.expense)}</b>
• Saldo Bersih Bulan Ini: <b>${this.formatRp(s.month.net)}</b>

📈 <b>Tahun Ini:</b>
• Total Masuk: ${this.formatRp(s.year.income)}
• Total Keluar: <b>${this.formatRp(s.year.expense)}</b>
• Net Tahun Ini: <b>${this.formatRp(s.year.net)}</b>

🏷️ <b>Kategori Pengeluaran Bulan Ini:</b>
${catLines || '<i>Belum ada transaksi bulan ini.</i>'}`,
        'HTML'
      );
      return;
    }

    if (cmd === '/jadwal') {
      const todayItems = scheduleStore.getToday();
      const allItems = scheduleStore.getAll();
      const todayStr = scheduleStore.getTodayDateStr();
      const todayLabel = DAY_NAMES_ID[new Date().getDay()];

      if (allItems.length === 0) {
        await this.sendMessage(
          '🎓 <b>Jadwal kuliah masih kosong.</b>\nTambahkan jadwal kuliah mingguan kamu di <b>Web Dashboard → Tab Akademik</b> ya!',
          'HTML'
        );
        return;
      }

      const fmtToday =
        todayItems.length > 0
          ? todayItems
              .map((s, i) => {
                const ov =
                  s.overrideDate === todayStr && s.overrideStatus && s.overrideStatus !== 'NORMAL'
                    ? ` ⚠️ [${s.overrideStatus}: ${this.escapeHtml(s.overrideNote || '')}]`
                    : '';
                return `${i + 1}. <b>${s.startTime}-${s.endTime}</b> — <b>${this.escapeHtml(s.course)}</b>\n   📍 ${this.escapeHtml(s.room || '-')} | 👨‍🏫 ${this.escapeHtml(s.lecturer || '-')}${ov}`;
              })
              .join('\n')
          : '<i>Tidak ada jadwal kelas hari ini.</i>';

      const weeklyLines = allItems
        .map((s) => `• <b>${DAY_NAMES_ID[s.dayOfWeek]} ${s.startTime}</b> — ${this.escapeHtml(s.course)} (${this.escapeHtml(s.room || '-')})`)
        .join('\n');

      await this.sendMessage(
        `🎓 <b>JADWAL KULIAH HARI INI (${todayLabel})</b>\n${fmtToday}\n\n📅 <b>Semua Jadwal Mingguan (${allItems.length}):</b>\n${weeklyLines}`,
        'HTML'
      );
      return;
    }

    if (cmd === '/materi') {
      const items = materialStore.search(arg).slice(0, 12);
      if (items.length === 0) {
        await this.sendMessage(
          arg
            ? `📚 Tidak ada materi kuliah yang cocok dengan "<b>${this.escapeHtml(arg)}</b>".`
            : '📚 <b>Second Brain Materi masih kosong.</b> Materi PDF/PPT/foto papan tulis dari grup kuliah akan otomatis tersimpan dan dirangkum di sini.',
          'HTML'
        );
        return;
      }
      const lines = items
        .map((m, i) => {
          const pts = m.summaryPoints.slice(0, 3).map((p) => `   - ${this.escapeHtml(p)}`).join('\n');
          return `<b>${i + 1}.</b> [<code>${this.escapeHtml(m.course)}</code>] <b>${this.escapeHtml(m.title)}</b> (${m.fileType})\n${pts || '   <i>(Tanpa ringkasan)</i>'}`;
        })
        .join('\n\n');
      await this.sendMessage(
        `📚 <b>SECOND BRAIN MATERI KULIAH (${items.length})</b>\n\n${lines}\n\n💡 <i>Download file aslinya kapan saja lewat Web Dashboard → Tab Materi Kuliah.</i>`,
        'HTML'
      );
      return;
    }

    if (cmd === '/mode_grup') {
      const parts = arg.split('->').map((s) => s.trim());
      const style = (parts[1] || '').toLowerCase();
      if (parts.length !== 2 || !parts[0] || !['akademik', 'santai'].includes(style)) {
        const casualList = targetStore.getConfig().casual_summary_groups || [];
        await this.sendMessage(
          `⚠️ Format: <code>/mode_grup Nama Grup -&gt; akademik | santai</code>\n\n• <b>akademik</b>: Hanya rangkum info pasti dosen, mata kuliah &amp; tugas (abaikan nongkrong).\n• <b>santai</b>: Rangkum info tambahan/hobi/project menarik.\n\nGrup mode santai saat ini: <code>${this.escapeHtml(casualList.join(', ') || '(kosong)')}</code>`,
          'HTML'
        );
        return;
      }
      targetStore.setGroupStyle(parts[0], style === 'santai' ? 'casual' : 'academic');
      await this.sendMessage(
        `✅ Mode rangkuman grup <b>${this.escapeHtml(parts[0])}</b> diubah ke <b>${style.toUpperCase()}</b>.`,
        'HTML'
      );
      return;
    }

    if (cmd === '/tanya') {
      if (!arg) {
        await this.sendMessage(
          '⚠️ Contoh: <code>/tanya minggu ini ada deadline atau jadwal rapat apa aja?</code>',
          'HTML'
        );
        return;
      }
      await this.sendMessage('🧠 <i>AI sedang mencari jawaban dari tugas & obrolan terbaru...</i>', 'HTML');
      const answer = await geminiService.answerUserQuestion(
        arg,
        taskStore.getActivePending(),
        summaryBuffer.getRecentHistory()
      );
      if (answer) {
        await this.sendMessage(`🤖 <b>Jawaban AI:</b>\n\n${this.escapeHtml(answer)}`, 'HTML');
      } else {
        await this.sendMessage('❌ Maaf, AI sedang sibuk/limit. Coba lagi sebentar ya.', 'HTML');
      }
      return;
    }

    if (cmd === '/list') {
      const cfg = targetStore.getConfig();
      const fmt = (arr: string[]) => (arr.length ? arr.map((x) => `• <code>${this.escapeHtml(x)}</code>`).join('\n') : '<i>(kosong)</i>');
      await this.sendMessage(
        `📋 <b>DAFTAR TARGET PANTAUAN WA</b>

🚨 <b>VIP Darurat Tingkat Dewa:</b>
${fmt(cfg.vip_emergency)}
${(cfg.paused_vips || []).length > 0 ? `⏸️ <i>Sedang dijeda: <code>${this.escapeHtml((cfg.paused_vips || []).join(', '))}</code> (ketik /resume untuk nyalakan)</i>\n` : ''}
📰 <b>Grup Rangkum + Info Penting:</b>
${fmt(cfg.summary_groups)}

📝 <b>Grup Rangkum Harian Saja:</b>
${fmt(cfg.summary_only_groups)}

📌 <b>Grup Info Penting Saja:</b>
${fmt(cfg.alert_only_groups)}

💬 <b>Chat Pribadi Terpilih:</b>
${fmt(cfg.personal_chats)}

🔒 <i>Semua chat lain di luar daftar ini 100% diabaikan.</i>`,
        'HTML'
      );
      return;
    }

    if (cmd === '/add_rangkum' || cmd === '/add_rangkum_info') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_rangkum_info SMARTIC TI A</code>', 'HTML');
        return;
      }
      targetStore.addSummaryGroup(arg);
      await this.sendMessage(`✅ Grup <b>${this.escapeHtml(arg)}</b> ditambahkan ke mode <b>Rangkum + Info Penting</b>.`, 'HTML');
      return;
    }

    if (cmd === '/add_rangkum_aja') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_rangkum_aja BagiProject</code>', 'HTML');
        return;
      }
      targetStore.addSummaryOnlyGroup(arg);
      await this.sendMessage(`✅ Grup <b>${this.escapeHtml(arg)}</b> ditambahkan ke mode <b>Rangkum Harian Saja</b>.`, 'HTML');
      return;
    }

    if (cmd === '/add_info') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_info Pariwisata cuyu</code>', 'HTML');
        return;
      }
      targetStore.addAlertGroup(arg);
      await this.sendMessage(`✅ Grup <b>${this.escapeHtml(arg)}</b> ditambahkan ke mode <b>Info Penting Saja</b>.`, 'HTML');
      return;
    }

    if (cmd === '/add_vip') {
      if (!arg) {
        await this.sendMessage('⚠️ Contoh: <code>/add_vip Bunda</code>', 'HTML');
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

    if (cmd === '/edit') {
      const parts = arg.split('->').map((s) => s.trim());
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        await this.sendMessage('⚠️ Format: <code>/edit Nama Lama -&gt; Nama Baru</code>', 'HTML');
        return;
      }
      const ok = targetStore.editTarget(parts[0], parts[1]);
      if (ok) {
        await this.sendMessage(`✏️ Berhasil mengubah <b>${this.escapeHtml(parts[0])}</b> menjadi <b>${this.escapeHtml(parts[1])}</b>.`, 'HTML');
      } else {
        await this.sendMessage(`❌ <b>${this.escapeHtml(parts[0])}</b> tidak ditemukan. Ketik /list untuk cek nama persisnya.`, 'HTML');
      }
      return;
    }

    if (cmd === '/pindah') {
      const parts = arg.split('->').map((s) => s.trim());
      const validTypes = ['rangkum_info', 'rangkum_aja', 'info', 'vip', 'chat'];
      if (parts.length !== 2 || !parts[0] || !validTypes.includes(parts[1].toLowerCase())) {
        await this.sendMessage(
          '⚠️ Format: <code>/pindah Nama -&gt; rangkum_info | rangkum_aja | info | vip | chat</code>\nContoh: <code>/pindah BagiProject -&gt; rangkum_info</code>',
          'HTML'
        );
        return;
      }
      const targetType = parts[1].toLowerCase() as 'rangkum_info' | 'rangkum_aja' | 'info' | 'vip' | 'chat';
      targetStore.moveTarget(parts[0], targetType);
      await this.sendMessage(`🔄 <b>${this.escapeHtml(parts[0])}</b> dipindahkan ke mode <b>${targetType}</b>.`, 'HTML');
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

    if (cmd === '/reset_wa') {
      if (!onResetWa) {
        await this.sendMessage('⚠️ Fitur reset WA belum tersedia.', 'HTML');
        return;
      }
      await this.sendMessage(
        '🔄 <b>Mereset sesi WhatsApp lama...</b>\nSesi <code>auth_info_baileys</code> sedang dibersihkan. Silakan buka <b>Web Dashboard</b> dalam 3 detik untuk langsung scan QR Code baru!',
        'HTML'
      );
      await onResetWa();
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
