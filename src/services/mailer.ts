import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../config/env.js';
import { TaskItem } from '../storage/taskStore.js';

export class MailerService {
  private transporter: Transporter | null = null;
  private isConfigured = false;

  constructor() {
    this.init();
  }

  private init() {
    if (
      !config.email.user ||
      !config.email.pass ||
      config.email.user.startsWith('your_') ||
      config.email.pass.startsWith('your_')
    ) {
      console.warn('[Mailer] SMTP_USER atau SMTP_PASS belum dikonfigurasi. Email reminders dinonaktifkan.');
      return;
    }

    try {
      this.transporter = nodemailer.createTransport({
        host: config.email.host,
        port: config.email.port,
        secure: config.email.port === 465,
        auth: {
          user: config.email.user,
          pass: config.email.pass,
        },
      });
      this.isConfigured = true;
      console.log('[Mailer] Nodemailer transporter initialized successfully.');
    } catch (err) {
      console.error('[Mailer] Failed to initialize mailer transporter:', err);
    }
  }

  public isReady(): boolean {
    return this.isConfigured && this.transporter !== null;
  }

  public async sendDailyEmail(tasks: TaskItem[]): Promise<boolean> {
    if (!this.isConfigured || !this.transporter) {
      return false;
    }

    const today = new Date().toLocaleDateString('id-ID', { dateStyle: 'full' });

    let rowsHtml = '';
    tasks.forEach((t, i) => {
      const deadline = t.deadlineIso
        ? new Date(t.deadlineIso).toLocaleString('id-ID', {
            dateStyle: 'medium',
            timeStyle: 'short',
          })
        : '-';

      const color =
        t.urgency === 'CRITICAL' ? '#d9534f' : t.urgency === 'HIGH' ? '#f0ad4e' : '#5bc0de';

      rowsHtml += `
        <tr style="border-bottom: 1px solid #eee;">
          <td style="padding: 10px; font-weight: bold;">${i + 1}</td>
          <td style="padding: 10px;">
            <span style="background-color: ${color}; color: #fff; padding: 2px 6px; border-radius: 4px; font-size: 11px;">${t.urgency}</span>
            <div style="font-weight: bold; margin-top: 4px;">${t.title}</div>
            <div style="font-size: 12px; color: #555;">${t.summary}</div>
          </td>
          <td style="padding: 10px; font-size: 13px; color: #333;">${t.actionRequired}</td>
          <td style="padding: 10px; font-size: 13px; color: #333;">${t.groupName}</td>
          <td style="padding: 10px; font-weight: bold; font-size: 13px; color: #c9302c;">${deadline}</td>
        </tr>
      `;
    });

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 650px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
        <h2 style="color: #1a73e8; margin-top: 0;">📅 Daily Deadline Digest</h2>
        <p style="color: #666; font-size: 14px;">Pengingat harian otomatis dari WhatsApp AI Assistant • <b>${today}</b></p>
        
        ${
          tasks.length === 0
            ? '<p style="color: #28a745; font-size: 15px;">🎉 <b>Tidak ada deadline aktif hari ini!</b> Semua tugas sudah beres.</p>'
            : `
            <table style="width: 100%; border-collapse: collapse; margin-top: 15px;">
              <thead>
                <tr style="background-color: #f8f9fa; text-align: left; font-size: 12px; color: #555;">
                  <th style="padding: 8px;">#</th>
                  <th style="padding: 8px;">Tugas & Ringkasan</th>
                  <th style="padding: 8px;">Aksi</th>
                  <th style="padding: 8px;">Grup</th>
                  <th style="padding: 8px;">Deadline</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
          `
        }

        <hr style="margin-top: 25px; border: none; border-top: 1px solid #eee;" />
        <p style="font-size: 11px; color: #999; text-align: center;">
          Dikirim otomatis oleh WA AI Executive Assistant.
        </p>
      </div>
    `;

    try {
      await this.transporter.sendMail({
        from: `"WA AI Assistant" <${config.email.user}>`,
        to: config.email.recipient,
        subject: `[Daily Digest] ${tasks.length} Deadline & Tugas Aktif (${today})`,
        html: htmlContent,
      });

      console.log(`[Mailer] Daily digest email sent to ${config.email.recipient}`);
      return true;
    } catch (err) {
      console.error('[Mailer] Error sending daily email:', err);
      return false;
    }
  }
}

export const mailerService = new MailerService();
