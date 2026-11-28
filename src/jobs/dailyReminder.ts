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
  console.log(`[Scheduler] Daily reminder scheduled: "${cronExpr}" & H-1 Hour check every 10 mins`);

  cron.schedule(cronExpr, () => {
    runDailyReminder();
  });

  // Cek pengingat H-1 jam setiap 10 menit
  cron.schedule('*/10 * * * *', () => {
    checkUpcomingH1Hour().catch((err) => console.error('[Scheduler] H-1 Hour check error:', err));
  });
}
