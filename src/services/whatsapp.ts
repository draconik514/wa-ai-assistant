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
import { MatchMode, targetStore } from '../storage/targetStore.js';
import { geminiService } from './gemini.js';

export type OnMessageHandler = (data: {
  messageText: string;
  senderName: string;
  senderJid: string;
  groupName: string;
  isGroup: boolean;
  mode: MatchMode;
  timestamp: Date;
}) => Promise<void>;

export class WhatsAppService {
  private sock: WASocket | null = null;
  private groupNameCache = new Map<string, string>();
  private onMessageCallback: OnMessageHandler | null = null;
  private isConnecting = false;

  public setMessageHandler(handler: OnMessageHandler) {
    this.onMessageCallback = handler;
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
        console.log('\n✅ [WhatsApp] BOT BERHASIL TERHUBUNG KE WHATSAPP!\n');
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        await this.processIncomingMessage(msg);
      }
    });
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

    const senderName = msg.pushName || (msg.key.participant || remoteJid).split('@')[0];
    const timestamp = msg.messageTimestamp
      ? new Date(Number(msg.messageTimestamp) * 1000)
      : new Date();

    // Validasi filter target terlebih dahulu agar tidak mendownload media dari chat tak dikenal
    const filterCheck = targetStore.isAllowed({
      groupName,
      senderName,
      senderJid: remoteJid,
      isGroup,
    });

    if (!filterCheck.allowed) {
      return;
    }

    let text = this.extractText(msg).trim();
    const mediaText = await this.extractMediaText(msg);
    if (mediaText) {
      text = text ? `${text}\n\n${mediaText}` : mediaText;
    }

    if (!text || text.trim().length === 0) return;

    console.log(`\n🎯 [Target Diterima: ${filterCheck.matchedReason}]`);

    if (this.onMessageCallback) {
      try {
        await this.onMessageCallback({
          messageText: text,
          senderName,
          senderJid: remoteJid,
          groupName,
          isGroup,
          mode: filterCheck.mode,
          timestamp,
        });
      } catch (err) {
        console.error('[WhatsApp] Error in message handler callback:', err);
      }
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
