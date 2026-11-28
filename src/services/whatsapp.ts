import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  WAMessage,
  WASocket,
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import path from 'path';
import { Boom } from '@hapi/boom';
import { config } from '../config/env.js';
import { MatchMode, targetStore } from '../storage/targetStore.js';
import { geminiService } from './gemini.js';

export type OnMessageHandler = (data: {
  messageText: string;
  senderName: string;
  senderJid: string;
  groupName: string;
  isGroup: boolean;
  isMentioned: boolean;
  mode: MatchMode;
  timestamp: Date;
}) => Promise<void>;

export type OnDeletedHandler = (data: {
  originalText: string;
  senderName: string;
  groupName: string;
  isGroup: boolean;
  mode: MatchMode;
}) => Promise<void>;

export class WhatsAppService {
  private sock: WASocket | null = null;
  private groupNameCache = new Map<string, string>();
  private contactJidCache = new Map<string, string>();
  private savedContactNames = new Map<string, string>();
  private messageCache = new Map<
    string,
    { text: string; senderName: string; groupName: string; isGroup: boolean; mode: MatchMode }
  >();
  private onMessageCallback: OnMessageHandler | null = null;
  private onDeletedCallback: OnDeletedHandler | null = null;
  private isConnecting = false;
  private connected = false;

  public isConnected(): boolean {
    return this.connected;
  }

  public setMessageHandler(handler: OnMessageHandler) {
    this.onMessageCallback = handler;
  }

  public setDeletedHandler(handler: OnDeletedHandler) {
    this.onDeletedCallback = handler;
  }

  public async start(): Promise<void> {
    if (this.isConnecting) return;
    this.isConnecting = true;

    const authFolder = path.resolve(process.cwd(), 'auth_info_baileys');
    const { state, saveCreds } = await useMultiFileAuthState(authFolder);
    const { version, isLatest } = await fetchLatestBaileysVersion();

    console.log(`[WhatsApp] Using Baileys version ${version.join('.')} (isLatest: ${isLatest})`);

    const sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      markOnlineOnConnect: false, // Penting: jangan tampilkan status "Online" terus-menerus
      logger: pino({ level: 'silent' }),
    });

    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        console.log('\n======================================================');
        console.log('  📱 SCAN QR CODE DI BAWAH INI DENGAN WHATSAPP ANDA:');
        console.log('  (Buka WhatsApp di HP > Perangkat Tertaut > Tautkan)');
        console.log('======================================================\n');
        qrcode.generate(qr, { small: true });
      }

      if (connection === 'close') {
        this.isConnecting = false;
        this.connected = false;
        const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

        console.log(
          `[WhatsApp] Connection closed due to: ${lastDisconnect?.error}, reconnecting: ${shouldReconnect}`
        );

        if (shouldReconnect) {
          setTimeout(() => this.start(), 3000);
        } else {
          console.log('[WhatsApp] Connection logged out. Hapus folder auth_info_baileys dan scan ulang.');
        }
      } else if (connection === 'open') {
        this.isConnecting = false;
        this.connected = true;
        await sock.sendPresenceUpdate('unavailable').catch(() => {});
        console.log('\n✅ [WhatsApp] BOT BERHASIL TERHUBUNG KE WHATSAPP (Mode Offline/Stealth)!\n');
      }
    });

    const saveContacts = (contacts: any[]) => {
      for (const c of contacts) {
        const displayName = c.name || c.verifiedName || c.notify;
        if (!displayName) continue;
        if (c.id) {
          this.savedContactNames.set(c.id, displayName);
          this.contactJidCache.set(displayName.toLowerCase(), c.id);
        }
        if (c.lid) {
          this.savedContactNames.set(c.lid, displayName);
        }
        if (c.phoneNumber) {
          this.savedContactNames.set(c.phoneNumber, displayName);
        }
      }
    };

    sock.ev.on('contacts.upsert', saveContacts);
    sock.ev.on('contacts.update', saveContacts);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        const proto = msg.message?.protocolMessage;
        if (proto && (proto.type === 0 || proto.type === 14) && proto.key?.id) {
          await this.handleRevokedMessage(proto.key.id);
          continue;
        }
        await this.processIncomingMessage(msg);
      }
    });

    sock.ev.on('messages.update', async (updates) => {
      for (const u of updates) {
        const stub = (u.update as any)?.messageStubType;
        if ((stub === 1 || (u.update as any)?.message === null) && u.key?.id) {
          await this.handleRevokedMessage(u.key.id);
        }
      }
    });
  }

  private async handleRevokedMessage(msgId: string) {
    const cached = this.messageCache.get(msgId);
    if (!cached) return;
    this.messageCache.delete(msgId);

    console.log(`🗑️ [Anti-Delete] Pesan dihapus di [${cached.groupName}] oleh ${cached.senderName}`);
    if (this.onDeletedCallback) {
      await this.onDeletedCallback({
        originalText: cached.text,
        senderName: cached.senderName,
        groupName: cached.groupName,
        isGroup: cached.isGroup,
        mode: cached.mode,
      }).catch((err) => console.error('[Anti-Delete] Callback error:', err));
    }
  }

  private async processIncomingMessage(msg: WAMessage): Promise<void> {
    if (msg.key.fromMe) return;
    const remoteJid = msg.key.remoteJid;
    if (!remoteJid || remoteJid === 'status@broadcast' || !msg.message) return;

    const isGroup = remoteJid.endsWith('@g.us');
    let groupName = 'Chat Pribadi';

    if (isGroup) {
      groupName = await this.getGroupName(remoteJid);
    }

    const altJid: string = (msg.key as any).remoteJidAlt || '';
    const participantJid: string = msg.key.participant || '';
    const savedName =
      this.savedContactNames.get(remoteJid) ||
      (altJid ? this.savedContactNames.get(altJid) : undefined) ||
      (participantJid ? this.savedContactNames.get(participantJid) : undefined);

    const senderName =
      savedName ||
      msg.pushName ||
      (participantJid || altJid || remoteJid).split('@')[0];

    const combinedJid = altJid ? `${remoteJid},${altJid}` : remoteJid;
    const timestamp = msg.messageTimestamp
      ? new Date(Number(msg.messageTimestamp) * 1000)
      : new Date();

    // Validasi filter target terlebih dahulu agar tidak mendownload media dari chat tak dikenal
    const filterCheck = targetStore.isAllowed({
      groupName,
      senderName,
      senderJid: combinedJid,
      isGroup,
    });

    if (!filterCheck.allowed) {
      if (!isGroup) {
        console.log(`⏭️ [Skip DM] "${senderName}" (${combinedJid}) tidak ada di daftar VIP/Chat.`);
      }
      return;
    }

    let text = this.extractText(msg).trim();
    const mediaText = await this.extractMediaText(msg);
    if (mediaText) {
      text = text ? `${text}\n\n${mediaText}` : mediaText;
    }

    if (!text || text.trim().length === 0) return;

    // Cache isi pesan di RAM untuk fitur Anti-Hapus Pesan (maksimal 500 pesan terbaru)
    if (msg.key.id) {
      this.messageCache.set(msg.key.id, {
        text,
        senderName,
        groupName,
        isGroup,
        mode: filterCheck.mode,
      });
      if (this.messageCache.size > 500) {
        const oldestKey = this.messageCache.keys().next().value;
        if (oldestKey) this.messageCache.delete(oldestKey);
      }
    }

    // Simpan mapping nama -> JID agar perintah /balas atau auto-reply VIP selalu punya JID tujuan
    if (!isGroup) {
      this.contactJidCache.set(senderName.toLowerCase(), remoteJid);
    } else {
      this.contactJidCache.set(groupName.toLowerCase(), remoteJid);
    }

    const mentioned = isGroup ? this.checkIsMentioned(msg, text) : false;
    console.log(`\n🎯 [Target Diterima: ${filterCheck.matchedReason}]`);

    if (this.onMessageCallback) {
      try {
        await this.onMessageCallback({
          messageText: text,
          senderName,
          senderJid: remoteJid,
          groupName,
          isGroup,
          isMentioned: mentioned,
          mode: filterCheck.mode,
          timestamp,
        });
      } catch (err) {
        console.error('[WhatsApp] Error in message handler callback:', err);
      }
    }
  }

  private checkIsMentioned(msg: WAMessage, text: string): boolean {
    const contextInfo =
      msg.message?.extendedTextMessage?.contextInfo ||
      msg.message?.imageMessage?.contextInfo ||
      msg.message?.videoMessage?.contextInfo;

    const mentionedJids = contextInfo?.mentionedJid || [];
    // Abaikan tag massal seperti @all (biasanya > 5 orang sekaligus)
    if (mentionedJids.length > 0 && mentionedJids.length <= 5 && this.sock?.user?.id) {
      const myNumber = this.sock.user.id.split(':')[0].split('@')[0];
      if (mentionedJids.some((jid) => jid.includes(myNumber))) {
        return true;
      }
    }

    // Cek panggilan nama spesifik user (Abi, Draconik, Bi)
    const lowerText = text.toLowerCase();
    return config.preferences.nicknames.some((nick) => {
      const escaped = nick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(lowerText);
    });
  }

  public async sendReply(targetNameOrJid: string, text: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.sock) {
      return { ok: false, error: 'Bot WhatsApp belum terhubung.' };
    }

    let targetJid = '';
    const clean = targetNameOrJid.trim().toLowerCase();

    if (clean.includes('@')) {
      targetJid = targetNameOrJid.trim();
    } else if (/^\d{8,15}$/.test(clean.replace(/[^0-9]/g, ''))) {
      targetJid = `${clean.replace(/[^0-9]/g, '')}@s.whatsapp.net`;
    } else {
      for (const [cachedName, jid] of this.contactJidCache.entries()) {
        if (cachedName.includes(clean)) {
          targetJid = jid;
          break;
        }
      }
    }

    if (!targetJid) {
      return {
        ok: false,
        error: `JID untuk "${targetNameOrJid}" belum dikenal (tunggu dia chat sekali atau gunakan nomor 628...).`,
      };
    }

    try {
      // Simulasikan mengetik alami agar tidak terdeteksi sebagai bot instan
      await this.sock.sendPresenceUpdate('composing', targetJid);
      await new Promise((r) => setTimeout(r, 2000));
      await this.sock.sendMessage(targetJid, { text });
      await this.sock.sendPresenceUpdate('unavailable', targetJid);
      return { ok: true };
    } catch (err: any) {
      console.error('[WhatsApp] Gagal kirim pesan WA:', err);
      return { ok: false, error: err?.message || 'Gagal mengirim pesan' };
    }
  }

  private async extractMediaText(msg: WAMessage): Promise<string | null> {
    const m = msg.message;
    if (!m) return null;

    const audioMsg = m.audioMessage;
    const imageMsg = m.imageMessage;
    const docMsg = m.documentMessage || m.documentWithCaptionMessage?.message?.documentMessage;

    const isPdf = docMsg?.mimetype === 'application/pdf';
    if (!audioMsg && !imageMsg && !isPdf) return null;

    try {
      const buffer = (await downloadMediaMessage(msg, 'buffer', {})) as Buffer;
      if (!buffer || buffer.length === 0) return null;

      if (audioMsg) {
        console.log('🎙️ [Media] Mendeteksi Voice Note, mentranskrip dengan Groq Whisper...');
        const transcript = await geminiService.transcribeAudioWithGroqMedia(
          buffer,
          audioMsg.mimetype || 'audio/ogg'
        );
        return transcript ? `[Voice Note]: ${transcript}` : null;
      }

      if (imageMsg) {
        console.log('🖼️ [Media] Mendeteksi Gambar, membaca isi teks/pengumuman dengan Gemini Vision...');
        const info = await geminiService.extractTextFromImageOrPdf(
          buffer,
          imageMsg.mimetype || 'image/jpeg'
        );
        return info ? `[Isi Gambar]: ${info}` : null;
      }

      if (isPdf && docMsg) {
        console.log('📄 [Media] Mendeteksi Dokumen PDF, membaca isi dengan Gemini...');
        const info = await geminiService.extractTextFromImageOrPdf(buffer, 'application/pdf');
        return info ? `[Isi Dokumen PDF "${docMsg.fileName || 'file.pdf'}"]: ${info}` : null;
      }
    } catch (err) {
      console.error('[Media] Gagal memproses media WA:', err);
    }
    return null;
  }

  private async getGroupName(groupJid: string): Promise<string> {
    if (this.groupNameCache.has(groupJid)) {
      return this.groupNameCache.get(groupJid)!;
    }

    if (!this.sock) return 'Grup WhatsApp';

    try {
      const meta = await this.sock.groupMetadata(groupJid);
      const name = meta.subject || 'Grup WhatsApp';
      this.groupNameCache.set(groupJid, name);
      return name;
    } catch {
      return 'Grup WhatsApp';
    }
  }

  private extractText(msg: WAMessage): string {
    const m = msg.message;
    if (!m) return '';

    return (
      m.conversation ||
      m.extendedTextMessage?.text ||
      m.imageMessage?.caption ||
      m.videoMessage?.caption ||
      m.documentMessage?.caption ||
      ''
    );
  }
}

export const whatsAppService = new WhatsAppService();
