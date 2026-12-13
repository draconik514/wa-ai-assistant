import cron from 'node-cron';
import { config } from '../config/env.js';
import { taskStore } from '../storage/taskStore.js';
import { scheduleStore, DAY_NAMES_ID } from '../storage/scheduleStore.js';
import { financeStore } from '../storage/financeStore.js';
import { wakeupStore } from '../storage/wakeupStore.js';
import { telegramService } from '../services/telegram.js';
import { mailerService } from '../services/mailer.js';

async function fetchTodayWeatherSummary(): Promise<string> {
  const lat = process.env.WEATHER_LAT || '-0.8917';
  const lon = process.env.WEATHER_LON || '119.8707';
  const city = process.env.WEATHER_CITY || 'Lokasi Kampus';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return 'Tidak tersedia';
    const data = (await res.json()) as any;
    const tMin = data?.daily?.temperature_2m_min?.[0];
    const tMax = data?.daily?.temperature_2m_max?.[0];
    const rain = data?.daily?.precipitation_probability_max?.[0];
    if (typeof tMin === 'number' && typeof tMax === 'number') {
      const rainText = typeof rain === 'number' ? `, peluang hujan ${rain}%` : '';
      return `${city}: ${Math.round(tMin)}°C–${Math.round(tMax)}°C${rainText}`;
    }
  } catch {}
  return 'Tidak tersedia';
}

export async function runDailyReminder() {
  console.log('[Scheduler] Running Morning Executive Briefing...');
  const now = new Date();
  const activeTasks = taskStore.getActivePending();
  const todayClasses = scheduleStore.getToday(now);
  const todayStr = scheduleStore.getTodayDateStr(now);
  const fin = financeStore.getSummary(now);
  const weather = await fetchTodayWeatherSummary();

  const todayLabel = now.toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const classLines =
    todayClasses.length > 0
      ? todayClasses
          .map((c, i) => {
            const ov =
              c.overrideDate === todayStr && c.overrideStatus && c.overrideStatus !== 'NORMAL'
                ? ` ⚠️ [${c.overrideStatus}: ${c.overrideNote || ''}]`
                : '';
            return `${i + 1}. <b>${c.startTime}-${c.endTime}</b> — <b>${c.course}</b> (${c.room || '-'})${ov}`;
          })
          .join('\n')
      : '<i>Tidak ada kelas terjadwal hari ini.</i>';

  const taskLines =
    activeTasks.length > 0
      ? activeTasks
          .slice(0, 8)
          .map((t, i) => {
            const dl = t.deadlineIso
              ? new Date(t.deadlineIso).toLocaleString('id-ID', {
                  weekday: 'short',
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : 'Tanpa deadline';
            return `${i + 1}. <b>${t.title}</b> — ⏰ ${dl}`;
          })
          .join('\n')
      : '<i>Tidak ada tugas aktif!</i>';

  const fmtRp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID');

  const briefing = `
☀️ <b>MORNING EXECUTIVE BRIEFING</b>
📅 ${todayLabel}
🌤️ <b>Cuaca:</b> ${weather}

🎓 <b>JADWAL KULIAH HARI INI (${todayClasses.length}):</b>
${classLines}

📝 <b>TUGAS & DEADLINE AKTIF (${activeTasks.length}):</b>
${taskLines}

💸 <b>KEUANGAN MINGGU INI:</b>
• Pengeluaran: <b>${fmtRp(fin.week.expense)}</b> / ${fmtRp(fin.config.weeklyBudget)} (<b>${fin.weeklyBudgetPct}%</b>)
• Sisa Budget Mingguan: <b>${fmtRp(fin.weeklyBudgetRemaining)}</b>

💪 <i>Semangat menjalani hari ini!</i>
  `.trim();

  telegramService.sendMessage(briefing, 'HTML').catch((err) => {
    console.error('[Scheduler] Telegram morning briefing error:', err);
  });

  mailerService.sendDailyEmail(activeTasks).catch((err) => {
    console.error('[Scheduler] Email daily digest error:', err);
  });
}

/**
 * Pengingat H-30 menit sebelum jadwal kuliah dimulai
 */
export async function checkUpcomingClassesH30() {
  const now = new Date();
  const todayStr = scheduleStore.getTodayDateStr(now);
  const todayClasses = scheduleStore.getToday(now);
  const nowMins = now.getHours() * 60 + now.getMinutes();

  for (const cls of todayClasses) {
    if (cls.lastRemindedDate === todayStr) continue;
    if (cls.overrideDate === todayStr && cls.overrideStatus === 'CANCELED') continue;
    const [hh, mm] = cls.startTime.split(':').map((n) => parseInt(n, 10));
    if (isNaN(hh) || isNaN(mm)) continue;
    const classMins = hh * 60 + mm;
    const diff = classMins - nowMins;

    if (diff > 0 && diff <= 35) {
      const ovLine =
        cls.overrideDate === todayStr && cls.overrideNote
          ? `\n⚠️ <b>Info Perubahan:</b> ${cls.overrideNote}`
          : '';
      const msg = `
🎓⏰ <b>PENGINGAT KULIAH ${diff} MENIT LAGI!</b>

📚 <b>Mata Kuliah:</b> <b>${cls.course}</b>
🕐 <b>Jam:</b> ${cls.startTime} - ${cls.endTime} (${DAY_NAMES_ID[cls.dayOfWeek]})
📍 <b>Ruang:</b> ${cls.room || '-'}
👨‍🏫 <b>Dosen:</b> ${cls.lecturer || '-'}${ovLine}

⚡ <i>Yuk bersiap-siap sebelum kelas dimulai!</i>
      `.trim();

      const sent = await telegramService.sendMessage(msg, 'HTML');
      if (sent) {
        scheduleStore.updateItem(cls.id, { lastRemindedDate: todayStr });
        console.log(`[Scheduler] H-30m class reminder sent for: ${cls.course}`);
      }
    }
  }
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

export async function checkWakeupAbahJob(
  sendWaMessage?: (target: string, text: string) => Promise<{ ok: boolean; error?: string }>
) {
  if (!sendWaMessage) return;
  const now = new Date();
  const due = wakeupStore.getDueSlot(now);
  if (!due) return;

  const cfg = wakeupStore.getConfig();
  const body =
    due.index === 1
      ? cfg.message
      : `${cfg.message} (${due.index}/${due.total})`;

  console.log(`⏰ [Wakeup Subuh] Mengirim pesan ke ${cfg.contactName} (${cfg.phoneNumber}) [${due.index}/${due.total}] jam ${due.slot}...`);
  const res = await sendWaMessage(cfg.phoneNumber, body);
  wakeupStore.recordSent(due.slot, res.ok, res.error || null, now);

  if (res.ok) {
    await telegramService.sendMessage(
      `⏰ <b>ALARM SUBUH TERKIRIM KE ${cfg.contactName.toUpperCase()} (${due.index}/${due.total})</b>\n\n📱 <b>Tujuan:</b> <code>${cfg.phoneNumber}</code> (${due.slot})\n💬 <b>Pesan:</b> <i>"${body}"</i>\n\n✅ <i>Ketik <code>/sudah_bangun</code> jika kamu sudah bangun agar sisa pengiriman hari ini dihentikan.</i>`,
      'HTML'
    );
  } else {
    await telegramService.sendMessage(
      `⚠️ <b>Gagal kirim Alarm Subuh (${due.index}/${due.total}) ke ${cfg.contactName}:</b> ${res.error || 'Error'}`,
      'HTML'
    );
  }
}

export function initDailyReminderJob(
  sendWaMessage?: (target: string, text: string) => Promise<{ ok: boolean; error?: string }>
) {
  const cronExpr = config.cron.dailyReminder;
  const tzOpt = { timezone: config.cron.timezone };
  console.log(`[Scheduler] Daily: "${cronExpr}", Weekly: Sunday 20:00 (${config.cron.timezone}), H-1h: every 10m, Class H-30m: every 5m, Wakeup Subuh: 05:00-06:00 (5x)`);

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

  // Cek pengingat kuliah H-30 menit setiap 5 menit
  cron.schedule('*/5 * * * *', () => {
    checkUpcomingClassesH30().catch((err) => console.error('[Scheduler] H-30m class reminder error:', err));
  }, tzOpt);

  // Cek Alarm Bangun Subuh untuk Abah setiap 1 menit (mengirim 5x jam 05:00-06:00)
  cron.schedule('* * * * *', () => {
    checkWakeupAbahJob(sendWaMessage).catch((err) => console.error('[Scheduler] Wakeup Abah error:', err));
  }, tzOpt);
}
