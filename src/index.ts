import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

import cron from 'node-cron';
import { config, validateRequiredEnv } from './config/env.js';
import { geminiService } from './services/gemini.js';
import { telegramService } from './services/telegram.js';
import { calendarService } from './services/calendar.js';
import { whatsAppService } from './services/whatsapp.js';
import { dashboardService } from './services/dashboard.js';
import { taskStore } from './storage/taskStore.js';
import { targetStore } from './storage/targetStore.js';
import { linkStore } from './storage/linkStore.js';
import { AUTO_SUMMARIZE_THRESHOLD, BufferedMessage, summaryBuffer } from './storage/summaryBuffer.js';
import { quietQueue } from './storage/quietQueue.js';
import { activityStore } from './storage/activityStore.js';
import { scheduleStore } from './storage/scheduleStore.js';
import { materialStore } from './storage/materialStore.js';
import { vaultStore } from './storage/vaultStore.js';
import { cargoStore } from './storage/cargoStore.js';
import { cargoAiService } from './services/cargoAi.js';
import { initDailyReminderJob, runDailyReminder } from './jobs/dailyReminder.js';

interface VipBatchState {
  senderName: string;
  messages: BufferedMessage[];
  autoReplySent: string | null;
  timer: NodeJS.Timeout;
}

interface TiwiDebounceState {
  senderName: string;
  senderJid: string;
  combinedJid: string;
  texts: string[];
  timer: NodeJS.Timeout;
}

const vipReplyCooldown = new Map<string, number>();
const vipBatches = new Map<string, VipBatchState>();
let tiwiDebounce: TiwiDebounceState | null = null;
let tiwiInformedKey: string | null = null;
const tiwiChatHistory: { role: string; text: string }[] = [];
let guestDebounce: TiwiDebounceState | null = null;
const guestChatHistory: { role: string; text: string }[] = [];

async function handleGuestDelayedReply() {
  const state = guestDebounce;
  guestDebounce = null;
  if (!state) return;

  if (targetStore.isVipPaused(state.senderName, state.combinedJid || state.senderJid)) {
    console.log('⏸️ [VIP Paused] Balasan ke Guest dibatalkan karena mode /pause aktif.');
    return;
  }

  const combinedText = state.texts.join('\n');
  try {
    const reply = await geminiService.generateVipAutoReply(state.senderName, combinedText, {
      isGuest: true,
      allowBusyOrActivityMention: false,
      recentTurns: guestChatHistory.slice(-8),
    });

    if (reply) {
      const sent = await whatsAppService.sendReply(state.senderJid, reply);
      if (sent.ok) {
        guestChatHistory.push({ role: state.senderName, text: combinedText });
        guestChatHistory.push({ role: 'Abi (Bot)', text: reply });
        while (guestChatHistory.length > 10) guestChatHistory.shift();

        const batch = vipBatches.get(state.senderJid);
        if (batch && !batch.autoReplySent) {
          batch.autoReplySent = reply;
        }
        console.log(`   🤖 Balasan Guest Test terkirim ke ${state.senderName}: "${reply}"`);
      } else {
        console.error(`   ❌ Gagal mengirim balasan Guest (${state.senderJid}): ${sent.error}`);
      }
    }
  } catch (err) {
    console.error('[Guest AutoReply] Error:', err);
  }
}

async function handleTiwiDelayedReply() {
  const state = tiwiDebounce;
  tiwiDebounce = null;
  if (!state) return;

  if (targetStore.isVipPaused(state.senderName, state.combinedJid || state.senderJid)) {
    console.log('⏸️ [VIP Paused] Balasan ke Tiwi dibatalkan karena mode /pause aktif.');
    return;
  }

  const combinedText = state.texts.join('\n');
  const activeActivity = activityStore.getActive();
  const currentKey = activeActivity ? activeActivity.startIso : 'default_busy';
  const allowBusyOrActivityMention = tiwiInformedKey !== currentKey;

  try {
    const reply = await geminiService.generateVipAutoReply(state.senderName, combinedText, {
      isBunda: false,
      allowBusyOrActivityMention,
      recentTurns: tiwiChatHistory.slice(-8),
    });

    if (reply) {
      const sent = await whatsAppService.sendReply(state.senderJid, reply);
      if (sent.ok) {
        tiwiInformedKey = currentKey;
        tiwiChatHistory.push({ role: 'Tiwi', text: combinedText });
        tiwiChatHistory.push({ role: 'Abi (Bot)', text: reply });
        while (tiwiChatHistory.length > 10) tiwiChatHistory.shift();

        // Update autoReplySent di batch Telegram jika masih menunggu
        const batch = vipBatches.get(state.senderJid);
        if (batch && !batch.autoReplySent) {
          batch.autoReplySent = reply;
        }
        console.log(`   ❤️ Balasan penuh sayang terkirim ke Tiwi (mentionBusy=${allowBusyOrActivityMention}): "${reply}"`);
      } else {
        console.error(`   ❌ Gagal mengirim balasan ke Tiwi (${state.senderJid}): ${sent.error}`);
      }
    }
  } catch (err) {
    console.error('[Tiwi AutoReply] Error:', err);
  }
}

async function flushVipBatch(senderJid: string) {
  const batch = vipBatches.get(senderJid);
  if (!batch) return;
  vipBatches.delete(senderJid);

  if (targetStore.isVipPaused(batch.senderName, senderJid)) {
    console.log(`⏸️ [VIP Paused] Rangkuman batch untuk ${batch.senderName} dibatalkan karena sedang /pause.`);
    return;
  }

  console.log(`📰 [VIP Batch] Merangkum ${batch.messages.length} pesan dari ${batch.senderName}...`);
  const summaryObj = await geminiService.summarizeVipBatch(batch.senderName, batch.messages);
  const rawJoined = batch.messages.map((m) => `• ${m.text}`).join('\n');

  const teleOk = await telegramService.sendVipBatchAlert(
    batch.senderName,
    summaryObj,
    batch.messages.length,
    rawJoined,
    batch.autoReplySent
  );

  if (summaryObj?.deadline) {
    const newTask = taskStore.addTask({
      type: 'TUGAS_KULIAH',
      title: `[VIP ${batch.senderName}] ${summaryObj.summary.slice(0, 45)}`,
      summary: summaryObj.summary,
      actionRequired: summaryObj.action_required,
      deadlineIso: summaryObj.deadline,
      locationOrLink: null,
      urgency: 'CRITICAL',
      groupName: `VIP: ${batch.senderName}`,
      sender: batch.senderName,
      messageSnippet: rawJoined.slice(0, 300),
    });
    await calendarService.createDeadlineEvent(newTask);
  }

  console.log(
    teleOk
      ? `   ✅ Rangkuman VIP (${batch.senderName}) terkirim ke Telegram!`
      : `   ❌ GAGAL mengirim rangkuman VIP (${batch.senderName}) ke Telegram!`
  );
}

async function flushQuietNotifications() {
  const items = quietQueue.getAndClear();
  if (items.length === 0) return;

  const lines = items
    .map((it, idx) => `${idx + 1}. <b>${it.title}</b>\n   ${it.body}`)
    .join('\n\n');

  await telegramService.sendMessage(
    `☀️ <b>SELAMAT PAGI! REKAP NOTIFIKASI JAM TIDUR</b>\n\nAda ${items.length} notifikasi grup yang ditahan semalam:\n\n${lines}`,
    'HTML'
  );
}

async function triggerMeetingWakeUpAlarm(
  groupName: string,
  senderName: string,
  url: string,
  label: string
) {
  console.log(`🔔 [Wake-Up Alarm] Link Meeting terdeteksi di "${groupName}"! Mengirim 5x ping alarm ke Telegram...`);
  await telegramService.sendMessage(
    `🔔🚨 <b>ALARM BANGUN TIDUR: LINK MEETING MASUK!</b>\n\n🏢 <b>Grup:</b> ${groupName}\n👤 <b>Pengirim:</b> ${senderName}\n📋 <b>Agenda:</b> ${label}\n🔗 <b>Link:</b> ${url}\n\n⚡ <i>Segera bangun dan klik link di atas sekarang!</i>`,
    'HTML'
  );

  for (let i = 2; i <= 5; i++) {
    setTimeout(() => {
      telegramService
        .sendMessage(`🔔🔔 <b>BANGUN! KELAS / MEETING DIMULAI (${i}/5)</b>\n🔗 ${url}`, 'HTML')
        .catch(() => {});
    }, (i - 1) * 4000);
  }
}

async function extractAndSaveLinks(messageText: string, groupName: string, senderName: string) {
  const urlMatches = messageText.match(/https?:\/\/[^\s<>"{}|\\^`\[\]]+/gi);
  if (!urlMatches || urlMatches.length === 0) return;

  for (const rawUrl of urlMatches.slice(0, 3)) {
    const cleanUrl = rawUrl.replace(/[.,);!?]+$/, '');
    if (linkStore.hasUrl(cleanUrl)) continue;
    try {
      const { label, category } = await geminiService.labelLink(cleanUrl, messageText, groupName);
      linkStore.addLink({
        url: cleanUrl,
        label,
        category,
        groupName,
        sender: senderName,
      });
      console.log(`🔗 [Link Vault] Tersimpan: [${category}] ${label} -> ${cleanUrl}`);

      // Jika link Zoom / Google Meet baru masuk di grup, bunyikan Alarm Bangun Tidur (5x ping)!
      const isMeetingUrl = /zoom\.us|meet\.google\.com/i.test(cleanUrl);
      if (category === 'MEETING' || isMeetingUrl) {
        triggerMeetingWakeUpAlarm(groupName, senderName, cleanUrl, label).catch(() => {});
      }
    } catch (err) {
      console.error('[Link Vault] Error saving link:', err);
    }
  }
}

async function summarizeGroupAndSend(groupName: string): Promise<boolean> {
  const msgs = summaryBuffer.getAndClear(groupName);
  if (msgs.length === 0) return false;

  const style = targetStore.isCasualGroup(groupName) ? 'casual' : 'academic';
  console.log(`📰 [Summary] Merangkum ${msgs.length} pesan dari grup "${groupName}" (mode: ${style})...`);
  const summary = await geminiService.summarizeGroupChat(groupName, msgs, style);
  if (!summary) {
    console.log(`   ⏭️ [Summary] Tidak ada info penting/kuliah di "${groupName}", rangkuman dilewati agar tidak spam.`);
    return false;
  }

  const sent = await telegramService.sendGroupSummary(groupName, summary, msgs.length);
  console.log(
    sent
      ? `✅ [Summary] Rangkuman grup "${groupName}" terkirim ke Telegram!`
      : `❌ [Summary] GAGAL mengirim rangkuman grup "${groupName}" ke Telegram!`
  );
  return sent;
}

async function flushAllSummaries(): Promise<number> {
  const groups = summaryBuffer.getGroupsWithPendingMessages();
  let count = 0;
  for (const g of groups) {
    const ok = await summarizeGroupAndSend(g);
    if (ok) count++;
  }
  return count;
}

// Simpan snapshot list terbaru per grup cargo agar jika ada anggota lain yang lebih cepat
// menyalin & mengisi nomor 1..5, bot otomatis lanjut mengisi nomor 6..8 (tidak menimpa!).
const latestCargoListByGroup = new Map<string, { text: string; updatedAt: number; filledCount: number }>();
// Jendela aktif saat admin baru membuka list (maks 15 menit). Begitu bot berhasil kirim,
// jendela ini langsung ditutup agar bot tidak pernah mengisi list dua kali.
const activeAdminListWindowByGroup = new Map<string, { openedAt: number; shiftLabel: string; adminName: string }>();
// Kunci in-flight per grup agar 2 pesan yang masuk bersamaan tidak pernah mengirim list dobel!
const inFlightCargoSendByGroup = new Set<string>();
// Kunci per msgId sejak awal async pipeline agar event duplikat Baileys tidak pernah lolos bersamaan!
const processingCargoMsgIds = new Set<string>();

function trackLatestCargoList(groupJid: string, messageText: string) {
  const struct = cargoAiService.parseListStructure(messageText);
  if (!struct.hasListKeywords && struct.totalNumberedLines < 2) return;
  if (struct.filledLines === 0 && struct.emptyLines === 0) return;

  const existing = latestCargoListByGroup.get(groupJid);
  const isFresh = existing && Date.now() - existing.updatedAt < 15 * 60 * 1000;
  // Ganti snapshot jika belum ada, sudah basi, atau list baru punya lebih banyak nama terisi
  if (!isFresh || struct.filledLines >= existing.filledCount) {
    latestCargoListByGroup.set(groupJid, {
      text: messageText,
      updatedAt: Date.now(),
      filledCount: struct.filledLines,
    });
  }
}

async function handleCargoGroupMessage(data: {
  messageText: string;
  senderName: string;
  senderJid: string;
  combinedJid: string;
  groupName: string;
  groupJid?: string;
  msgId?: string;
  rawMsg?: any;
  timestamp: Date;
}) {
  const { messageText, senderName, combinedJid, groupName, groupJid, msgId, rawMsg, timestamp } = data;
  const cfg = cargoStore.getConfig();

  if (!groupJid) return;

  // Abaikan pesan lama (> 2 menit) agar saat bot baru connect / WA replay tidak balas list lama!
  if (Date.now() - timestamp.getTime() > 2 * 60 * 1000) {
    cargoStore.addActivity('info', 'Pesan Lama Dilewati', `Pesan dari ${senderName} lebih dari 2 menit lalu.`, senderName);
    return;
  }

  // Deduplication: jangan balas dua kali pesan yang sama (termasuk saat sedang diproses async!)
  if (cargoStore.hasRepliedMessage(msgId)) return;
  if (msgId && processingCargoMsgIds.has(msgId)) return;
  if (msgId) processingCargoMsgIds.add(msgId);
  try {
    await handleCargoGroupMessageInner(data);
  } finally {
    if (msgId) processingCargoMsgIds.delete(msgId);
  }
}

async function handleCargoGroupMessageInner(data: {
  messageText: string;
  senderName: string;
  senderJid: string;
  combinedJid: string;
  groupName: string;
  groupJid?: string;
  msgId?: string;
  rawMsg?: any;
  timestamp: Date;
}) {
  const { messageText, senderName, combinedJid, groupName, groupJid, msgId, rawMsg, timestamp } = data;
  if (!groupJid) return;
  const cfg = cargoStore.getConfig();

  // Cek status kunci grup (announce-only) & apakah pengirim adalah ADMIN
  const inspection = await whatsAppService.inspectCargoGroupMessage({
    groupJid,
    combinedJid,
    senderName,
  });

  const channel = cargoStore.detectChannel(inspection.groupSubject || groupName) || 'CARGO';
  const channelEnabled = channel === 'EXPRESS' ? Boolean(cfg.expressEnabled) : Boolean(cfg.enabled);
  const channelLabel = channel === 'EXPRESS' ? 'EXPRESS' : 'CARGO';
  const instanceTag = config.instance.name && config.instance.name.toLowerCase() !== 'utama'
    ? `[${config.instance.name}] `
    : '';

  // Catat snapshot list terbaru bila pesan berisi daftar bernomor (termasuk dari anggota lain yang lebih cepat)
  trackLatestCargoList(groupJid, messageText);

  const isAdminEffective = cfg.adminOnlyStrict ? inspection.isAdmin : true;

  // Analisis pesan dengan Cargo AI (2x Gemini + 2x Grok pool)
  const analysis = await cargoAiService.analyzeMessage(messageText, {
    isAdmin: isAdminEffective,
    senderName,
    groupName: inspection.groupSubject || groupName,
  });

  // 1. Jika ada anggota yang curiga / bertanya "kok cepat banget / bot ya?" -> balas Bahasa Palu + Kaili tipis-tipis
  if (analysis.intent === 'SUSPICION_QUESTION') {
    if (!channelEnabled || !cfg.antiSuspicionEnabled) {
      cargoStore.addActivity('info', `Deteksi Curiga [${channelLabel}] (Nonaktif)`, `Pertanyaan dari ${senderName} dideteksi tapi fitur balasan Palu-Kaili / Auto-List sedang OFF.`, senderName);
      return;
    }
    if (cfg.respectAnnounceLock && inspection.announceLocked) {
      cargoStore.addActivity('warn', 'Grup Terkunci (Skip Anti-Curiga)', `Tidak membalas pertanyaan ${senderName} karena grup hanya admin.`, senderName);
      return;
    }
    if (!cargoStore.canSendAntiSuspicionReply()) {
      cargoStore.addActivity('info', 'Cooldown Anti-Curiga', `Melewati balasan ke ${senderName} karena masih dalam cooldown.`, senderName);
      return;
    }

    const antiReply = await cargoAiService.generateAntiSuspicionReply(senderName, messageText);
    const sendRes = await whatsAppService.sendCargoGroupReply(groupJid, antiReply.text, {
      quotedMsg: rawMsg,
      typingMinSec: Math.max(2, cfg.typingDelayMinSec),
      typingMaxSec: Math.max(4, cfg.typingDelayMaxSec),
      respectAnnounceLock: cfg.respectAnnounceLock,
      resolveTextBeforeSend: (currentText) => {
        const latest = cargoStore.getConfig();
        const stillOn = channel === 'EXPRESS' ? latest.expressEnabled : latest.enabled;
        if (!stillOn || !latest.antiSuspicionEnabled) return null;
        return currentText;
      },
    });

    if (sendRes.ok) {
      cargoStore.recordAntiSuspicionSent();
      cargoStore.markRepliedMessage(msgId);
      cargoStore.addActivity(
        'success',
        'Balasan Palu-Kaili Terkirim',
        `Menjawab ${senderName} via ${antiReply.providerLabel}: "${antiReply.text}"`,
        senderName
      );
      await telegramService.sendMessage(
        `🛡️ <b>${instanceTag}[Cargo Anti-Curiga]</b>\n👤 <b>Dari:</b> ${senderName}\n💬 <b>Pesan:</b> ${messageText.slice(0, 140)}\n🤖 <b>Balasan Palu-Kaili:</b> ${antiReply.text}`,
        'HTML'
      );
    } else {
      cargoStore.addActivity(
        sendRes.locked ? 'warn' : 'error',
        sendRes.locked ? 'Dibatalkan (Grup Terkunci)' : 'Gagal Balas Anti-Curiga',
        sendRes.error || 'Unknown error',
        senderName
      );
    }
    return;
  }

  // 2. Jika bukan admin: cek apakah dia sedang melanjutkan list dari admin yang MASIH terbuka
  //    (misal ada yang lebih cepat menyalin & mengisi nomor 1 duluan sebelum bot kita sempat kirim).
  const activeWin = activeAdminListWindowByGroup.get(groupJid);
  const isWindowOpen = Boolean(activeWin && Date.now() - activeWin.openedAt < 15 * 60 * 1000);
  const msgStruct = cargoAiService.parseListStructure(messageText);
  const isNonAdminListContinuation =
    !isAdminEffective &&
    isWindowOpen &&
    msgStruct.filledLines >= 1 &&
    (msgStruct.neededCount !== null || msgStruct.emptyLines >= 1) &&
    (msgStruct.remainingSlots === null || msgStruct.remainingSlots > 0) &&
    (msgStruct.hasListKeywords || msgStruct.totalNumberedLines >= 2);

  if (!isNonAdminListContinuation) {
    if (analysis.intent === 'FILLED_LIST') {
      cargoStore.addActivity(
        'info',
        'List Sudah Penuh (Skip)',
        `${analysis.reason} — oleh ${senderName}.`,
        senderName
      );
      return;
    }

    if (analysis.intent !== 'OPEN_LIST' || !analysis.shouldReply) {
      if (inspection.isAdmin) {
        cargoStore.addActivity(
          'info',
          'Pesan Admin Non-List',
          `Dilewati: ${analysis.reason}`,
          senderName
        );
      }
      return;
    }

    // Admin (atau pengirim sah saat Strict Admin-Only OFF) membuka list terbuka baru -> simpan jendela aktif
    if (isAdminEffective) {
      activeAdminListWindowByGroup.set(groupJid, {
        openedAt: Date.now(),
        shiftLabel: analysis.shiftLabel,
        adminName: senderName,
      });
    }
  } else {
    cargoStore.addActivity(
      'info',
      'Lanjut List Anggota Lain',
      `${senderName} lebih cepat mengisi (${msgStruct.filledLines} terisi). Bot menyesuaikan & lanjut nomor berikutnya.`,
      senderName
    );
  }

  const effectiveShiftLabel = isNonAdminListContinuation && activeWin ? activeWin.shiftLabel : analysis.shiftLabel;

  // Re-baca config terbaru setelah await agar perubahan ON/OFF atau shift yang baru saja terkirim langsung berlaku
  const latestCfgBeforeSend = cargoStore.getConfig();
  const latestChannelEnabled =
    channel === 'EXPRESS' ? Boolean(latestCfgBeforeSend.expressEnabled) : Boolean(latestCfgBeforeSend.enabled);

  // 3. Terdeteksi LIST KOSONG / TERBUKA (dari ADMIN atau lanjutan anggota saat jendela admin masih terbuka)!
  if (!latestChannelEnabled) {
    if (!isNonAdminListContinuation) {
      cargoStore.addActivity(
        'warn',
        `List ${channelLabel} Terbuka (Bot OFF)`,
        `${analysis.reason} — aktifkan toggle Auto-List ${channelLabel} di halaman Bisnis Cargo jika ingin otomatis balas.`,
        senderName
      );
      await telegramService.sendMessage(
        `📦 <b>${instanceTag}[JNT ${channelLabel}] LIST TERBUKA TERDETEKSI!</b>\n⚠️ Status Auto-List ${channelLabel} sedang <b>OFF</b> (nunggu kamu aktifkan untuk shift ini).\n\n👤 <b>Admin:</b> ${senderName}\n🏷️ <b>Shift:</b> ${effectiveShiftLabel}\n📝 <b>Cuplikan:</b>\n${messageText.slice(0, 350)}`,
        'HTML'
      );
    }
    return;
  }

  if (cfg.respectAnnounceLock && inspection.announceLocked) {
    cargoStore.addActivity(
      'warn',
      `Grup ${channelLabel} Terkunci`,
      `List terdeteksi dari ${senderName}, tapi grup sedang dikunci admin sehingga bot tidak mengirim pesan.`,
      senderName
    );
    cargoStore.addShiftLog({
      channel,
      groupName: inspection.groupSubject || groupName,
      shiftLabel: effectiveShiftLabel,
      rosterGroup: (() => {
        const g = cargoStore.resolveActiveGroupForToday();
        return g === 'ALL' ? 'CUSTOM' : g;
      })(),
      names: [],
      pricePerPerson: cfg.pricePerPerson,
      totalAmount: 0,
      status: 'TERKUNCI_ADMIN',
      triggerText: messageText.slice(0, 400),
      replyText: '',
      aiProvider: analysis.aiProvider,
      notes: 'Grup terkunci (announce-only) saat admin mengirim list.',
      triggerMsgId: msgId,
    });
    return;
  }

  const canReply = cargoStore.canReplyNow(channel);
  if (!canReply.ok) {
    cargoStore.addActivity('warn', `Batas Shift / Cooldown [${channelLabel}]`, `${canReply.reason} (list dari ${senderName}).`, senderName);
    return;
  }

  const target = cargoStore.getTargetNamesForToday(channel);
  if (target.members.length === 0) {
    cargoStore.addActivity('warn', `Roster ${channelLabel} Kosong`, `Belum ada nama aktif untuk ${channelLabel} di dashboard. Bot tidak mengirim apapun.`, senderName);
    return;
  }

  const allNames = target.members.map((m) => m.name);

  // Gunakan snapshot list terbaru HANYA jika berasal dari jendela admin aktif yang sama
  // dan konteksnya cocok (jangan pernah tarik list lama yang sudah terkirim!).
  const snap = latestCargoListByGroup.get(groupJid);
  const currentWin = activeAdminListWindowByGroup.get(groupJid);
  const isSnapSameWindow = Boolean(
    snap &&
      currentWin &&
      snap.updatedAt >= currentWin.openedAt &&
      Date.now() - snap.updatedAt < 15 * 60 * 1000 &&
      snap.filledCount > 0 &&
      cargoAiService.isSameListContext(messageText, snap.text)
  );
  const sourceListText = isSnapSameWindow && snap ? snap.text : messageText;

  // Anti-duplikat konten list: kalau list yg sama persis sudah dibalas dalam 6 jam terakhir -> SKIP!
  if (cargoStore.hasRepliedListContent(sourceListText, 6)) {
    cargoStore.addActivity(
      'info',
      'List Duplikat Dilewati',
      `List yang sama sudah pernah dibalas sebelumnya (mencegah kirim ulang).`,
      senderName
    );
    return;
  }

  // Kunci in-flight per grup supaya tidak ada 2 pengiriman paralel!
  if (inFlightCargoSendByGroup.has(groupJid)) {
    cargoStore.addActivity('info', 'Kirim Sedang Berjalan', `Melewati pesan dari ${senderName} karena bot masih memproses pengiriman lain.`, senderName);
    return;
  }

  let selection = cargoAiService.selectNamesForList(sourceListText, allNames, {
    maxNamesPerReply: cfg.maxNamesPerReply,
    neverTakeAllSlots: cfg.neverTakeAllSlots,
  });

  if (selection.selectedNames.length === 0) {
    cargoStore.addActivity('info', 'Slot List Penuh / Sudah Terlist', selection.cappedReason, senderName);
    return;
  }

  const initialReplyText = cargoAiService.composeFilledListReply(sourceListText, selection.selectedNames, {
    format: cfg.replyFormat,
    prefix: cfg.replyPrefix,
  });

  console.log(
    `📦 [Cargo] Menyiapkan balasan list (${effectiveShiftLabel}, Kelompok ${target.rosterGroup}, ${selection.selectedNames.length} org — ${selection.cappedReason})...`
  );
  inFlightCargoSendByGroup.add(groupJid);
  let sendRes: { ok: boolean; locked?: boolean; cancelled?: boolean; finalText?: string; error?: string; delayMs?: number };
  try {
    sendRes = await whatsAppService.sendCargoGroupReply(groupJid, initialReplyText, {
      quotedMsg: rawMsg,
      typingMinSec: cfg.typingDelayMinSec,
      typingMaxSec: cfg.typingDelayMaxSec,
      respectAnnounceLock: cfg.respectAnnounceLock,
      resolveTextBeforeSend: (currentText) => {
        // Pastikan bot belum dimatikan, shift belum terisi/terbatas, & tidak ada pengiriman lain yang baru selesai selama mengetik
        const latestCfg = cargoStore.getConfig();
        const stillOn = channel === 'EXPRESS' ? latestCfg.expressEnabled : latestCfg.enabled;
        if (!stillOn) return null;
        if (cargoStore.hasRepliedMessage(msgId)) return null;
        if (!cargoStore.canReplyNow(channel).ok) return null;
        const freshSnap = latestCargoListByGroup.get(groupJid);
        const freshWin = activeAdminListWindowByGroup.get(groupJid);
        if (!freshWin) return null;
        const latestText =
          freshSnap &&
          freshSnap.updatedAt >= freshWin.openedAt &&
          Date.now() - freshSnap.updatedAt < 15 * 60 * 1000 &&
          freshSnap.filledCount > 0 &&
          cargoAiService.isSameListContext(messageText, freshSnap.text)
            ? freshSnap.text
            : sourceListText;
        if (cargoStore.hasRepliedListContent(latestText, 6)) return null;
        const reselected = cargoAiService.selectNamesForList(latestText, allNames, {
          maxNamesPerReply: cfg.maxNamesPerReply,
          neverTakeAllSlots: cfg.neverTakeAllSlots,
        });
        if (reselected.selectedNames.length === 0) return null;
        selection = reselected;
        return (
          cargoAiService.composeFilledListReply(latestText, reselected.selectedNames, {
            format: cfg.replyFormat,
            prefix: cfg.replyPrefix,
          }) || currentText
        );
      },
    });
  } finally {
    inFlightCargoSendByGroup.delete(groupJid);
  }

  if (sendRes.ok) {
    const sentReplyText = sendRes.finalText || initialReplyText;
    const names = selection.selectedNames;
    const pricing = cargoStore.calculateShiftPricing(names);
    const totalAmount = pricing.totalAmount;
    cargoStore.markRepliedMessage(msgId);
    cargoStore.markRepliedListContent(sourceListText);
    cargoStore.markRepliedListContent(sentReplyText);
    // Tutup jendela aktif & HAPUS snapshot lama agar tidak pernah terpakai ulang!
    activeAdminListWindowByGroup.delete(groupJid);
    latestCargoListByGroup.delete(groupJid);
    cargoStore.addShiftLog({
      channel,
      groupName: inspection.groupSubject || groupName,
      shiftLabel: effectiveShiftLabel,
      rosterGroup: target.rosterGroup === 'ALL' ? 'CUSTOM' : target.rosterGroup,
      names,
      personAmounts: pricing.personAmounts,
      pricePerPerson: cfg.pricePerPerson,
      totalAmount,
      status: 'TERKIRIM',
      triggerText: sourceListText.slice(0, 400),
      replyText: sentReplyText,
      aiProvider: analysis.aiProvider,
      notes: `${selection.cappedReason} • Ketik ${((sendRes.delayMs || 0) / 1000).toFixed(1)}s • ${inspection.adminReason}`,
      triggerMsgId: msgId,
    });

    // AUTO-OFF setelah berhasil kirim 1 shift agar bot BERHENTI bekerja sampai diaktifkan lagi untuk shift berikutnya
    let autoPausedNote = '';
    if (cfg.autoDisableAfterSend) {
      if (channel === 'EXPRESS') cargoStore.updateConfig({ expressEnabled: false });
      else cargoStore.updateConfig({ enabled: false });
      autoPausedNote = `\n⏸️ <i>Auto-List ${channelLabel} otomatis dimatikan agar tidak mengisi dua kali. Aktifkan lagi di dashboard jika mau isi shift berikutnya.</i>`;
      cargoStore.addActivity(
        'info',
        `Auto-List ${channelLabel} Dimatikan Otomatis`,
        'Berhenti bekerja setelah berhasil mengirim shift ini. Aktifkan kembali di dashboard untuk shift berikutnya.',
        senderName
      );
    }

    cargoStore.addActivity(
      'success',
      `List ${channelLabel} Terkirim (${names.length} org)`,
      `Kelompok ${target.rosterGroup} • Shift ${effectiveShiftLabel} • Potensi Rp ${totalAmount.toLocaleString('id-ID')} • ${analysis.aiProvider}`,
      senderName
    );
    await telegramService.sendMessage(
      `✅ <b>${instanceTag}[Bisnis ${channelLabel}] LIST BERHASIL DIKIRIM!</b>\n\n🏢 <b>Grup:</b> ${inspection.groupSubject || groupName}\n👤 <b>Admin/Sumber:</b> ${senderName}\n🏷️ <b>Shift:</b> ${effectiveShiftLabel} (Kelompok ${target.rosterGroup})\n💰 <b>Potensi Cuan:</b> Rp ${totalAmount.toLocaleString('id-ID')} (${names.length} org × Rp ${cfg.pricePerPerson.toLocaleString('id-ID')})\n⏱️ <b>Simulasi Ketik:</b> ${((sendRes.delayMs || 0) / 1000).toFixed(1)} detik\n🤖 <b>AI:</b> ${analysis.aiProvider}\n\n<b>Balasan Terkirim:</b>\n${sentReplyText}${autoPausedNote}`,
      'HTML'
    );
  } else if (sendRes.cancelled) {
    cargoStore.addActivity(
      'info',
      `Kirim ${channelLabel} Dibatalkan`,
      sendRes.error || 'List sudah penuh saat bot mengetik.',
      senderName
    );
  } else {
    const names = selection.selectedNames;
    cargoStore.addShiftLog({
      channel,
      groupName: inspection.groupSubject || groupName,
      shiftLabel: effectiveShiftLabel,
      rosterGroup: target.rosterGroup === 'ALL' ? 'CUSTOM' : target.rosterGroup,
      names,
      pricePerPerson: cfg.pricePerPerson,
      totalAmount: 0,
      status: sendRes.locked ? 'TERKUNCI_ADMIN' : 'GAGAL',
      triggerText: sourceListText.slice(0, 400),
      replyText: initialReplyText,
      aiProvider: analysis.aiProvider,
      notes: sendRes.error || 'Gagal mengirim balasan',
      triggerMsgId: msgId,
    });
    cargoStore.addActivity(
      sendRes.locked ? 'warn' : 'error',
      sendRes.locked ? 'Batal (Grup Terkunci)' : 'Gagal Kirim List',
      sendRes.error || 'Unknown error',
      senderName
    );
  }
}

async function main() {
  console.log('====================================================');
  console.log(
    config.instance.cargoOnlyMode
      ? `📦 WA CARGO WORKER [${config.instance.name}] (Port ${config.dashboard.port})`
      : `🤖 WA AI ASSISTANT [${config.instance.name}] (Executive Deadline & Task Bot)`
  );
  console.log(`📁 Data: ${config.instance.dataDir} | Auth: ${config.instance.authDir}`);
  console.log('====================================================');

  const { valid, missing } = validateRequiredEnv();
  if (!valid) {
    console.warn(`\n⚠️  PERINGATAN: Konfigurasi .env belum lengkap!`);
    console.warn(`Variabel yang belum diisi: ${missing.join(', ')}`);
    console.warn(`Silakan salin .env.example menjadi .env dan isi API Key Anda.\n`);
  }

  // Check if simulation argument passed: tsx src/index.ts --simulate
  const args = process.argv.slice(2);
  if (args.includes('--simulate')) {
    await runSimulation();
    process.exit(0);
  }

  if (args.includes('--daily-digest')) {
    console.log('Running daily digest manually...');
    runDailyReminder();
    setTimeout(() => process.exit(0), 1000);
    return;
  }

  // 1. Initialize Web Dashboard (selalu aktif di tiap port instance)
  dashboardService.start(
    whatsAppService.getWaStatus.bind(whatsAppService),
    flushAllSummaries,
    whatsAppService.resetSessionAndReconnect.bind(whatsAppService),
    whatsAppService.refreshCargoGroupStatus.bind(whatsAppService),
    whatsAppService.requestPhonePairingCode.bind(whatsAppService)
  );

  // Hanya instance utama yang menjalankan Telegram polling (/command) & cron harian/akademik
  // agar tidak bentrok 409 Conflict di Telegram API.
  if (!config.instance.disableTelegramPolling) {
    telegramService.startCommandListener(
      flushAllSummaries,
      whatsAppService.sendReply.bind(whatsAppService),
      whatsAppService.isConnected.bind(whatsAppService),
      whatsAppService.resetSessionAndReconnect.bind(whatsAppService)
    );
  } else {
    console.log(`🔇 [Telegram] Polling command dimatikan pada worker "${config.instance.name}" (hanya kirim alert Cargo).`);
  }

  if (!config.instance.cargoOnlyMode) {
    initDailyReminderJob();

    // Jadwalkan rangkuman harian otomatis jam 21:00 malam untuk grup rangkuman (misal BagiProject)
    cron.schedule(
      '0 21 * * *',
      () => {
        console.log('[Scheduler] Menjalankan rangkuman harian otomatis jam 21:00...');
        flushAllSummaries().catch((err) => console.error('[Scheduler] Summary flush error:', err));
      },
      { timezone: config.cron.timezone }
    );

    // Jadwalkan kirim notifikasi yang tertahan saat Jam Tidur tepat pukul 06:00 pagi
    cron.schedule(
      '0 6 * * *',
      () => {
        console.log('[Scheduler] Mengirim rekap notifikasi jam tidur pukul 06:00...');
        flushQuietNotifications().catch((err) => console.error('[Scheduler] Quiet flush error:', err));
      },
      { timezone: config.cron.timezone }
    );
  }

  // 2. Set Up WhatsApp Listener
  whatsAppService.setMessageHandler(async (data) => {
    const {
      messageText,
      senderName,
      senderJid,
      combinedJid,
      matchedReason,
      groupName,
      groupJid,
      msgId,
      rawMsg,
      isMentioned,
      mode,
      timestamp,
      attachment,
    } = data;

    console.log(`\n📩 [WA Ingest] [${mode}] dari [${groupName}] ${senderName}:`);
    console.log(`   "${messageText.replace(/\n/g, ' ').slice(0, 100)}..."`);

    // MODE CARGO: Khusus grup freelance JNT CARGO FL GUDANG LAYANA (jangan campur ke tugas kuliah!)
    if (mode === 'CARGO_GROUP') {
      await handleCargoGroupMessage({
        messageText,
        senderName,
        senderJid,
        combinedJid,
        groupName,
        groupJid,
        msgId,
        rawMsg,
        timestamp,
      });
      return;
    }

    // Simpan riwayat singkat di RAM untuk fitur /tanya
    summaryBuffer.recordHistory(groupName, senderName, messageText, timestamp);

    // Simpan otomatis tautan (Drive, Zoom, GMeet, Form) ke Link Vault
    extractAndSaveLinks(messageText, groupName, senderName).catch(() => {});

    // MODE A: VIP DARURAT (Tiwi & Bunda) — Rangkum Telegram per 5 menit + Pauseable
    if (mode === 'VIP_EMERGENCY') {
      const pauseCheckJid = combinedJid || senderJid;
      if (targetStore.isVipPaused(senderName, pauseCheckJid)) {
        console.log(`⏸️ [VIP Paused] Pesan dari ${senderName} dilewati (sedang mode /pause).`);
        return;
      }

      const isBunda =
        senderName.toLowerCase().includes('bunda') ||
        (matchedReason || '').toLowerCase().includes('bunda') ||
        pauseCheckJid.includes('81342589049');

      const isGuestTest = pauseCheckJid.includes('6285245498100') || (matchedReason || '').includes('6285245498100');

      const displayVipName = isBunda
        ? 'Bunda'
        : isGuestTest
          ? senderName.trim() || 'Tamu Tes'
          : senderName.trim().length <= 2
            ? 'Tiwi'
            : senderName;

      const isRecentForAutoReply = Date.now() - timestamp.getTime() <= 20 * 60 * 1000;

      if (isGuestTest && isRecentForAutoReply) {
        if (guestDebounce) {
          clearTimeout(guestDebounce.timer);
          guestDebounce.texts.push(messageText);
          guestDebounce.senderName = displayVipName;
          guestDebounce.senderJid = senderJid;
          guestDebounce.combinedJid = pauseCheckJid;
          guestDebounce.timer = setTimeout(() => {
            handleGuestDelayedReply().catch((err) => console.error('[Guest Reply] Error:', err));
          }, 3000);
        } else {
          const timer = setTimeout(() => {
            handleGuestDelayedReply().catch((err) => console.error('[Guest Reply] Error:', err));
          }, 3000);
          guestDebounce = {
            senderName: displayVipName,
            senderJid,
            combinedJid: pauseCheckJid,
            texts: [messageText],
            timer,
          };
        }
      } else if (!isBunda && !isGuestTest && isRecentForAutoReply) {
        // KHUSUS TIWI: Tanpa jeda 5 menit! Micro-debounce 4 detik untuk gabung bubble beruntun, lalu balas penuh kasih sayang
        if (tiwiDebounce) {
          clearTimeout(tiwiDebounce.timer);
          tiwiDebounce.texts.push(messageText);
          tiwiDebounce.senderName = displayVipName;
          tiwiDebounce.senderJid = senderJid;
          tiwiDebounce.combinedJid = pauseCheckJid;
          tiwiDebounce.timer = setTimeout(() => {
            handleTiwiDelayedReply().catch((err) => console.error('[Tiwi Reply] Error:', err));
          }, 4000);
        } else {
          const timer = setTimeout(() => {
            handleTiwiDelayedReply().catch((err) => console.error('[Tiwi Reply] Error:', err));
          }, 4000);
          tiwiDebounce = {
            senderName: displayVipName,
            senderJid,
            combinedJid: pauseCheckJid,
            texts: [messageText],
            timer,
          };
        }
      }

      const existing = vipBatches.get(senderJid);
      if (existing) {
        existing.messages.push({ sender: displayVipName, text: messageText, timestamp });
        existing.senderName = displayVipName;
        console.log(`⏳ [VIP Batch] Tambahan pesan dari ${displayVipName} (${existing.messages.length} pesan dalam antrean 5m).`);
        return;
      }

      // Pesan pertama di jendela 5 menit (untuk Bunda tetap pakai cooldown 5m)
      let autoReplyText: string | null = null;
      if (isBunda && isRecentForAutoReply) {
        const now = Date.now();
        const cooldownMs = config.preferences.vipCooldownMinutes * 60 * 1000;
        const lastReplyAt = vipReplyCooldown.get(senderJid) || 0;

        if (now - lastReplyAt >= cooldownMs) {
          try {
            const generatedReply = await geminiService.generateVipAutoReply(
              displayVipName,
              messageText,
              { isBunda: true }
            );
            if (generatedReply) {
              const sent = await whatsAppService.sendReply(senderJid, generatedReply);
              if (sent.ok) {
                autoReplyText = generatedReply;
                vipReplyCooldown.set(senderJid, now);
                console.log(`   ✉️ Auto-reply Bunda terkirim (cooldown ${config.preferences.vipCooldownMinutes}m).`);
              }
            }
          } catch (err) {
            console.error('[Bunda AutoReply] Error:', err);
          }
        } else {
          console.log(`   ⏳ Auto-reply Bunda masih dalam cooldown ${config.preferences.vipCooldownMinutes}m.`);
        }
      }

      const batchMs = config.preferences.vipBatchMinutes * 60 * 1000;
      const timer = setTimeout(() => {
        flushVipBatch(senderJid).catch((err) => console.error('[VIP Batch] Flush error:', err));
      }, batchMs);

      vipBatches.set(senderJid, {
        senderName: displayVipName,
        messages: [{ sender: displayVipName, text: messageText, timestamp }],
        autoReplySent: autoReplyText,
        timer,
      });

      console.log(`⏳ [VIP Batch] Pesan pertama dari ${displayVipName} ditampung. Rangkuman akan dikirim ke Telegram dalam ${config.preferences.vipBatchMinutes} menit.`);
      return;
    }

    // Cek Deteksi @Mention / Nama Panggilan Khusus di Grup
    if (isMentioned) {
      if (quietQueue.isQuietHours()) {
        quietQueue.enqueue(`🙋 Mention di [${groupName}]`, `Oleh ${senderName}: "${messageText.slice(0, 120)}"`);
      } else {
        await telegramService.sendMentionAlert(groupName, senderName, messageText);
      }
    }

    // SECOND BRAIN: Simpan & rangkum otomatis materi kuliah (PDF/PPT/DOC atau gambar materi di grup akademik)
    if (attachment) {
      const isDocFile = attachment.fileType === 'PDF' || attachment.fileType === 'PPT' || attachment.fileType === 'DOC';
      const isAcademicImg = attachment.fileType === 'IMAGE' && !targetStore.isCasualGroup(groupName) && messageText.length >= 25;
      if (isDocFile || isAcademicImg) {
        (async () => {
          try {
            const knownCourses = Array.from(
              new Set([...scheduleStore.getAll().map((s) => s.course), ...materialStore.getCourses()])
            );
            const classified = await geminiService.summarizeAcademicMaterial({
              fileName: attachment.fileName,
              textContent: messageText || attachment.fileName,
              groupName,
              knownCourses,
            });
            const course = classified?.course || groupName;
            const title = classified?.title || attachment.fileName;
            const summaryPoints = classified?.summaryPoints || [];
            const storedRelPath = materialStore.saveFileBuffer(course, attachment.fileName, attachment.buffer);
            materialStore.addMaterial({
              course,
              title,
              summaryPoints,
              fileType: attachment.fileType,
              fileName: attachment.fileName,
              storedRelPath,
              groupName,
              sender: senderName,
            });
            console.log(`📚 [Second Brain] Materi tersimpan: [${course}] ${title}`);
          } catch (err) {
            console.error('[Second Brain] Gagal menyimpan materi:', err);
          }
        })();
      }
    }

    // MODE B & C: GRUP RANGKUMAN (Rangkum+Info atau Rangkum Saja)
    if (mode === 'SUMMARY_GROUP' || mode === 'SUMMARY_ONLY_GROUP') {
      const count = summaryBuffer.addMessage(groupName, senderName, messageText, timestamp);
      console.log(`   📝 Ditampung ke buffer rangkuman (${count}/${AUTO_SUMMARIZE_THRESHOLD} pesan)`);
      if (count >= AUTO_SUMMARIZE_THRESHOLD) {
        if (quietQueue.isQuietHours()) {
          const msgs = summaryBuffer.getAndClear(groupName);
          const style = targetStore.isCasualGroup(groupName) ? 'casual' : 'academic';
          const summary = await geminiService.summarizeGroupChat(groupName, msgs, style);
          if (summary) quietQueue.enqueue(`📰 Rangkuman [${groupName}]`, summary);
        } else {
          await summarizeGroupAndSend(groupName);
        }
      }
      if (mode === 'SUMMARY_ONLY_GROUP') {
        return;
      }
    }

    // MODE B & C & D: Analisa Info Penting / Tugas / Perubahan Deadline / Perubahan Jadwal Kelas
    try {
      const knownCourses = scheduleStore.getAll().map((s) => s.course);
      const extracted = await geminiService.analyzeMessage(messageText, {
        groupName,
        senderName,
        timestamp,
        isCasualGroup: targetStore.isCasualGroup(groupName),
        knownCourses,
      });

      if (!extracted) return;

      // 1. Cek Perubahan Jadwal Kelas Hari Ini (Pindah ruang / Online / Libur)
      if (extracted.schedule_change?.is_schedule_change && extracted.schedule_change.course) {
        const sc = extracted.schedule_change;
        const updatedSched = scheduleStore.applyTodayOverride(sc.course, sc.status, sc.note, timestamp);
        const statusLabel =
          sc.status === 'CANCELED' ? 'LIBUR / DIBATALKAN' : sc.status === 'ONLINE' ? 'PINDAH ONLINE' : 'PINDAH RUANG / JAM';
        await telegramService.sendMessage(
          `🎓🚨 <b>PERUBAHAN JADWAL KELAS TERDETEKSI!</b>\n\n📚 <b>Mata Kuliah:</b> <b>${sc.course}</b>\n🏷️ <b>Status:</b> <code>${statusLabel}</code>\n📝 <b>Keterangan:</b> ${sc.note}\n🏢 <b>Sumber:</b> ${groupName} (${senderName})\n${updatedSched ? '\n✅ <i>Jadwal hari ini di Web Dashboard sudah diperbarui otomatis!</i>' : ''}`,
          'HTML'
        );
      }

      if (!extracted.is_actionable) {
        return;
      }

      console.log('\n🎯 [AI Detected Actionable Task!]');
      console.log(`   Tipe: ${extracted.type}`);
      console.log(`   Judul: ${extracted.title}`);
      console.log(`   Deadline: ${extracted.deadline || 'Tanpa deadline'}`);
      console.log(`   Urgensi: ${extracted.urgency}`);

      // 2. Auto-Update Deadline jika tugas/matkul yang sama sudah ada & deadlinenya berubah!
      const matchQuery = extracted.course_or_subject || extracted.title || '';
      const existingTask = taskStore.findMatchingPendingTask(matchQuery, groupName);
      if (existingTask && extracted.deadline && existingTask.deadlineIso !== extracted.deadline) {
        const oldDl = existingTask.deadlineIso
          ? new Date(existingTask.deadlineIso).toLocaleString('id-ID', { dateStyle: 'full', timeStyle: 'short' })
          : 'Tanpa deadline';
        const newDl = new Date(extracted.deadline).toLocaleString('id-ID', { dateStyle: 'full', timeStyle: 'short' });

        const updatedTask = taskStore.updateTask(existingTask.id, {
          deadlineIso: extracted.deadline,
          remindedH1Hour: false,
          locationOrLink: extracted.location_or_link || existingTask.locationOrLink,
          summary: `${existingTask.summary} [Update: ${extracted.summary || 'Deadline diperbarui'}]`,
        });

        console.log(`   🔄 [Auto-Update Deadline] "${existingTask.title}": ${oldDl} -> ${newDl}`);
        if (updatedTask) {
          await telegramService.sendMessage(
            `🔄📅 <b>DEADLINE TUGAS DIPERBARUI OTOMATIS!</b>\n\n📋 <b>Tugas:</b> <b>${updatedTask.title}</b>\n🏢 <b>Grup:</b> ${groupName} (${senderName})\n❌ <b>Deadline Lama:</b> <s>${oldDl}</s>\n✅ <b>Deadline Baru:</b> <b>${newDl}</b>\n\n📝 <i>${extracted.summary || 'Perubahan deadline terdeteksi dari chat grup.'}</i>`,
            'HTML'
          );
        }
        return;
      }

      // Check duplicate
      const isDup = taskStore.isDuplicate(
        extracted.summary || extracted.title || '',
        extracted.deadline || null
      );

      if (isDup) {
        console.log('   ⏭️ Tugas serupa sudah pernah dicatat sebelumnya. Menghindari duplikasi.');
        return;
      }

      // Save task to storage
      const newTask = taskStore.addTask({
        type: extracted.type || 'LAINNYA',
        title: extracted.title || 'Tugas Baru',
        summary: extracted.summary || messageText.slice(0, 100),
        actionRequired: extracted.action_required || 'Periksa pesan terkait',
        deadlineIso: extracted.deadline || null,
        locationOrLink: extracted.location_or_link || null,
        urgency: extracted.urgency || 'MEDIUM',
        groupName,
        sender: senderName,
        messageSnippet: messageText,
      });

      // Schedule into Google Calendar if deadline exists
      let calendarLink: string | undefined;
      if (newTask.deadlineIso) {
        const calResult = await calendarService.createDeadlineEvent(newTask);
        if (calResult) {
          calendarLink = calResult.htmlLink;
          taskStore.updateTask(newTask.id, { calendarEventId: calResult.eventId });
        }
      }

      // Send Alert to Telegram (tahan jika sedang Jam Tidur 23:00-06:00)
      if (quietQueue.isQuietHours()) {
        console.log('   🌙 Sedang Jam Tidur, notifikasi ditahan sampai jam 06:00 pagi.');
        quietQueue.enqueue(
          `[${newTask.groupName}] ${newTask.title}`,
          `${newTask.summary} (Aksi: ${newTask.actionRequired})`
        );
      } else {
        console.log('   🚀 Mengirim notifikasi ke Telegram...');
        const teleOk = await telegramService.sendTaskAlert(newTask, calendarLink);
        console.log(
          teleOk
            ? '   ✅ Berhasil dikirim ke Telegram!\n'
            : '   ❌ GAGAL mengirim notifikasi ke Telegram!\n'
        );
      }
    } catch (err) {
      console.error('[Pipeline] Error processing message:', err);
    }
  });

  // 3. Set Up Anti-Delete Tracker (tangkap pesan yang dihapus pengirim)
  whatsAppService.setDeletedHandler(async ({ originalText, senderName, groupName, mode }) => {
    if (mode !== 'VIP_EMERGENCY' && quietQueue.isQuietHours()) {
      quietQueue.enqueue(`🗑️ Pesan Dihapus [${groupName}]`, `Oleh ${senderName}: "${originalText.slice(0, 120)}"`);
      return;
    }
    await telegramService.sendDeletedMessageAlert(groupName, senderName, originalText);
  });

  // 3B. Encrypted Self-Chat Password & Secret Backup Vault (membaca pesan ke nomor sendiri)
  whatsAppService.setSelfChatHandler(async ({ messageText, hasImage }) => {
    console.log(`🔐 [Self-Chat Vault] Menganalisis pesan/screenshot ke nomor sendiri...`);
    const secrets = await geminiService.extractSecretsFromSelfChat(messageText);
    if (secrets.length === 0) {
      console.log('   ⏭️ [Self-Chat Vault] Bukan sandi/rahasia, dilewati.');
      return;
    }

    const savedLabels: string[] = [];
    for (const s of secrets) {
      const res = vaultStore.upsertEntry({
        service: s.service,
        username: s.username,
        secret: s.secret,
        category: s.category,
        notes: s.notes || (hasImage ? 'Diekstrak dari screenshot WA Self-Chat' : 'Diekstrak dari teks WA Self-Chat'),
        source: 'WA Self-Chat',
      });
      savedLabels.push(`• <b>${res.entry.service}</b> (${res.entry.username || '-'}) — ${res.updated ? 'Diperbarui' : 'Baru'}`);
    }

    console.log(`   ✅ [Self-Chat Vault] ${secrets.length} sandi berhasil dibackup terenkripsi!`);
    await telegramService.sendMessage(
      `🔐 <b>BACKUP SANDI OTOMATIS (TERENKRIPSI AES-256)</b>\n\nBerhasil menyimpan <b>${secrets.length} data</b> dari chat WA nomor sendiri:\n${savedLabels.join('\n')}\n\n🛡️ <i>Password disembunyikan di Telegram demi keamanan. Lihat/salin kapan saja di Web Dashboard → Tab Backup Sandi.</i>`,
      'HTML'
    );
  });

  // 4. Graceful Shutdown agar sesi WA tidak bentrok (440) atau korup saat PM2 restart
  const handleShutdown = (sig: string) => {
    console.log(`\n🛑 [System] Menerima sinyal ${sig}, menutup koneksi WhatsApp dengan aman...`);
    whatsAppService.shutdown();
    setTimeout(() => process.exit(0), 400);
  };
  process.once('SIGINT', () => handleShutdown('SIGINT'));
  process.once('SIGTERM', () => handleShutdown('SIGTERM'));

  // 5. Start WhatsApp Client
  console.log('[System] Menghubungkan ke WhatsApp Service...');
  await whatsAppService.start();
}

/**
 * Simulasi pesan untuk testing tanpa perlu scan QR WhatsApp terlebih dahulu
 */
async function runSimulation() {
  console.log('\n🧪 MODE SIMULASI DIMULAI...');
  console.log('Mensimulasikan chat masuk dari Admin Prodi Teknik di grup kampus:\n');

  const simulatedText = `
Yth. Seluruh Dosen dan Tim Akreditasi Prodi Teknik Informatika,
Sehubungan dengan pengunggahan dokumen Akreditasi LAM-INFOKOM, dimohon agar seluruh koordinator kriteria segera mengirimkan data borang standar 4 dan bukti fisik publikasi ilmiah ke folder Google Drive prodi paling lambat hari Jumat, 20 November 2026 pukul 17:00 WIB.

Data ini sangat mendesak (Urgent) karena borang akan di-submit ke sistem pusat minggu depan.
Terima kasih atas kerja samanya.
- Admin Jurusan Teknik
  `;

  console.log('Pesan Contoh:');
  console.log(simulatedText.trim());
  console.log('\n🤖 Mengirim ke Gemini AI untuk ekstraksi...');

  const extracted = await geminiService.analyzeMessage(simulatedText, {
    groupName: 'Grup Dosen & Akreditasi Prodi TI',
    senderName: 'Pak Budi (Admin Jurusan)',
    timestamp: new Date(),
  });

  console.log('\n📊 Hasil Ekstraksi Gemini AI:');
  console.log(JSON.stringify(extracted, null, 2));

  if (extracted && extracted.is_actionable) {
    const newTask = taskStore.addTask({
      type: extracted.type || 'DEADLINE_AKREDITASI',
      title: extracted.title || 'Pengumpulan Borang Akreditasi',
      summary: extracted.summary || '',
      actionRequired: extracted.action_required || '',
      deadlineIso: extracted.deadline || null,
      locationOrLink: extracted.location_or_link || null,
      urgency: extracted.urgency || 'HIGH',
      groupName: 'Grup Dosen & Akreditasi Prodi TI',
      sender: 'Pak Budi (Admin Jurusan)',
      messageSnippet: simulatedText,
    });

    console.log('\n💾 Menyimpan ke TaskStore: ID =', newTask.id);

    // Try Google Calendar
    if (newTask.deadlineIso) {
      console.log('📅 Mencoba sync ke Google Calendar...');
      const cal = await calendarService.createDeadlineEvent(newTask);
      if (cal) console.log('   Link Event:', cal.htmlLink);
    }

    // Try Telegram
    console.log('📱 Mengirim notifikasi ke Telegram...');
    const teleSent = await telegramService.sendTaskAlert(newTask);
    console.log('   Status kirim Telegram:', teleSent ? 'SUKSES' : 'GAGAL / BELUM DIKONFIGURASI');
  }

  console.log('\n✨ Simulasi selesai!');
}

main().catch((err) => {
  console.error('[Fatal Error]', err);
});
