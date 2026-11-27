import cron from 'node-cron';
import { config } from '../config/env.js';
import { taskStore } from '../storage/taskStore.js';
import { telegramService } from '../services/telegram.js';
import { mailerService } from '../services/mailer.js';

export function runDailyReminder() {
  console.log('[Scheduler] Running daily reminder job...');
  const activeTasks = taskStore.getActivePending();

  // 1. Send to Telegram
  telegramService.sendDailyDigest(activeTasks).catch((err) => {
    console.error('[Scheduler] Telegram daily digest error:', err);
  });

  // 2. Send via Email if configured
  mailerService.sendDailyEmail(activeTasks).catch((err) => {
    console.error('[Scheduler] Email daily digest error:', err);
  });
}

export function initDailyReminderJob() {
  const cronExpr = config.cron.dailyReminder;
  console.log(`[Scheduler] Daily reminder scheduled with expression: "${cronExpr}"`);

  cron.schedule(cronExpr, () => {
    runDailyReminder();
  });
}
