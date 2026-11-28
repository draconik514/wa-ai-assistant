import cron from 'node-cron';
import { config } from '../config/env.js';
import { taskStore } from '../storage/taskStore.js';
import { telegramService } from '../services/telegram.js';
import { mailerService } from '../services/mailer.js';

export function runDailyReminder() {
  console.log('[Scheduler] Running daily reminder job...');
  const activeTasks = taskStore.getActivePending();

  telegramService.sendDailyDigest(activeTasks).catch((err) => {
    console.error('[Scheduler] Telegram daily digest error:', err);
  });

  mailerService.sendDailyEmail(activeTasks).catch((err) => {
    console.error('[Scheduler] Email daily digest error:', err);
  });
}

/**
 * Laporan Mingguan (Weekly Digest) setiap hari Minggu pukul 20:00
 */
export async function runWeeklyDigest() {
  console.log('[Scheduler] Running weekly digest job...');
  const allTasks = taskStore.getAll();
  const oneWeekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

  const doneThisWeek = allTasks.filter(
    (t) => t.status === 'DONE' && new Date(t.detectedAt).getTime() >= oneWeekAgo
  );
  const upcomingNextWeek = taskStore.getUpcomingDeadlines(7);
  const activeNoDeadline = taskStore.getActivePending().filter((t) => !t.deadlineIso);

  const upcomingLines =
    upcomingNextWeek.length > 0
      ? upcomingNextWeek
          .map((t, i) => {
            const dl = new Date(t.deadlineIso!).toLocaleString('id-ID', {
              weekday: 'short',
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            });
            return `${i + 1}. <b>${t.title}</b> (${dl}) — <i>${t.groupName}</i>`;
          })
          .join('\n')
      : '<i>Tidak ada deadline terjadwal minggu depan.</i>';

  const msg = `
📊 <b>WEEKLY DIGEST — REKAP MINGGUAN</b>

✅ <b>Tugas Selesai Minggu Ini:</b> <b>${doneThisWeek.length}</b> tugas
📌 <b>Tugas Aktif Tanpa Deadline:</b> <b>${activeNoDeadline.length}</b> tugas
📅 <b>Jadwal & Deadline Minggu Depan (${upcomingNextWeek.length}):</b>
${upcomingLines}

💪 <i>Siapkan energi untuk minggu baru besok pagi!</i>
  `.trim();

  await telegramService.sendMessage(msg, 'HTML');
}

/**
 * Fitur 5: Cek setiap 10 menit apakah ada jadwal meeting / ketemu / deadline dalam 1 jam ke depan
 */
export async function checkUpcomingH1Hour() {
  const now = Date.now();
  const oneHourMs = 65 * 60 * 1000;
  const active = taskStore.getActivePending();

  for (const task of active) {
    if (!task.deadlineIso || task.remindedH1Hour) continue;
    const targetTime = new Date(task.deadlineIso).getTime();
    if (isNaN(targetTime)) continue;

    const diffMs = targetTime - now;
    if (diffMs > 0 && diffMs <= oneHourMs) {
      const minsLeft = Math.max(1, Math.round(diffMs / 60000));
      const locLine = task.locationOrLink ? `\n📍 <b>Lokasi / Link:</b> <code>${task.locationOrLink}</code>` : '';
      const msg = `
⏰🚨 <b>PENGINGAT ${minsLeft} MENIT LAGI!</b>

📋 <b>Agenda:</b> <b>${task.title}</b>
🏢 <b>Asal:</b> ${task.groupName}
🎯 <b>Tindakan:</b> <i>${task.actionRequired}</i>${locLine}

⚡ <i>Segera bersiap-siap sekarang!</i>
      `.trim();

      const sent = await telegramService.sendMessage(msg, 'HTML');
      if (sent) {
        taskStore.updateTask(task.id, { remindedH1Hour: true });
        console.log(`[Scheduler] H-1 Hour reminder sent for task: ${task.title}`);
      }
    }
  }
}

export function initDailyReminderJob() {
  const cronExpr = config.cron.dailyReminder;
  const tzOpt = { timezone: config.cron.timezone };
  console.log(`[Scheduler] Daily: "${cronExpr}", Weekly: Sunday 20:00 (${config.cron.timezone}), H-1h: every 10m`);

  cron.schedule(cronExpr, () => {
    runDailyReminder();
  }, tzOpt);

  // Laporan mingguan setiap Minggu jam 20:00
  cron.schedule('0 20 * * 0', () => {
    runWeeklyDigest().catch((err) => console.error('[Scheduler] Weekly digest error:', err));
  }, tzOpt);

  // Cek pengingat H-1 jam setiap 10 menit
  cron.schedule('*/10 * * * *', () => {
    checkUpcomingH1Hour().catch((err) => console.error('[Scheduler] H-1 Hour check error:', err));
  });
}
