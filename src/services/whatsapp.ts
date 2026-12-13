import makeWASocket, {
  Browsers,
  DisconnectReason,
  extractMessageContent,
  GroupMetadata,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  proto,
  useMultiFileAuthState,
  fetchLatestWaWebVersion,
  downloadMediaMessage,
  WAMessage,
  WASocket,
} from '@whiskeysockets/baileys';
import qrcodeTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import { Boom } from '@hapi/boom';
import { config } from '../config/env.js';
import { MatchMode, targetStore } from '../storage/targetStore.js';
import { geminiService } from './gemini.js';

export interface IncomingAttachment {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  fileType: 'PDF' | 'PPT' | 'DOC' | 'IMAGE';
}

export type OnMessageHandler = (data: {
  messageText: string;
  senderName: string;
  senderJid: string;
  combinedJid: string;
  matchedReason?: string;
  groupName: string;
  isGroup: boolean;
  isMentioned: boolean;
  mode: MatchMode;
  timestamp: Date;
  attachment?: IncomingAttachment | null;
}) => Promise<void>;

export type OnSelfChatHandler = (data: {
  messageText: string;
  timestamp: Date;
  hasImage: boolean;
}) => Promise<void>;

export type OnDeletedHandler = (data: {
  originalText: string;
  senderName: string;
  groupName: string;
  isGroup: boolean;
  mode: MatchMode;
}) => Promise<void>;

interface PersistedContactsData {
  names: Record<string, string>;
  lidToPn: Record<string, string>;
}

const CONTACTS_MAP_FILE = path.resolve(process.cwd(), 'data', 'contacts-map.json');

export class WhatsAppService {
  private sock: WASocket | null = null;
  private groupNameCache = new Map<string, string>();
  private groupMetadataCache = new Map<string, GroupMetadata>();
  private sentMessageProtoCache = new Map<string, proto.IMessage>();
  private contactJidCache = new Map<string, string>();
  private savedContactNames = new Map<string, string>();
  private lidToPnMap = new Map<string, string>();
  private saveContactsTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private warmupTimer: NodeJS.Timeout | null = null;

  private cachedWaVersion: [number, number, number] = [2, 3000, 1056616254];
  private cachedWaVersionAt = 0;
  private reconnectAttempts = 0;
  private isShuttingDown = false;

  private messageCache = new Map<
    string,
    { text: string; senderName: string; groupName: string; isGroup: boolean; mode: MatchMode }
  >();
  private onMessageCallback: OnMessageHandler | null = null;
  private onDeletedCallback: OnDeletedHandler | null = null;
  private onSelfChatCallback: OnSelfChatHandler | null = null;

  public setSelfChatHandler(handler: OnSelfChatHandler) {
    this.onSelfChatCallback = handler;
  }
  private isConnecting = false;
  private connected = false;
  private currentQrDataUrl: string | null = null;
  private currentQrUpdatedAt: string | null = null;
  private lastDisconnectReason: string | null = null;

  constructor() {
    this.loadPersistedContacts();
  }

  private loadPersistedContacts() {
    try {
      if (!fs.existsSync(CONTACTS_MAP_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(CONTACTS_MAP_FILE, 'utf-8')) as PersistedContactsData;
      if (raw?.names) {
        for (const [jid, name] of Object.entries(raw.names)) {
          if (!jid || !name) continue;
          if (jid.endsWith('@g.us')) {
            this.groupNameCache.set(jid, name);
            continue;
          }
          this.savedContactNames.set(jid, name);
          this.contactJidCache.set(name.toLowerCase(), jid);
        }
      }
      if (raw?.lidToPn) {
        for (const [lid, pn] of Object.entries(raw.lidToPn)) {
          if (lid && pn) {
            this.lidToPnMap.set(lid, pn);
          }
        }
      }
    } catch (err) {
      console.warn('[WhatsApp] Gagal memuat cache kontak tersimpan:', err);
    }
  }

  private schedulePersistContacts() {
    if (this.saveContactsTimer) return;
    this.saveContactsTimer = setTimeout(() => {
      this.saveContactsTimer = null;
      try {
        const dir = path.dirname(CONTACTS_MAP_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const payload: PersistedContactsData = {
          names: Object.fromEntries(this.savedContactNames.entries()),
          lidToPn: Object.fromEntries(this.lidToPnMap.entries()),
        };
        fs.writeFileSync(CONTACTS_MAP_FILE, JSON.stringify(payload, null, 2), 'utf-8');
      } catch (err) {
        console.warn('[WhatsApp] Gagal menyimpan cache kontak:', err);
      }
    }, 1500);
  }

  private recordLidPnPair(jidA?: string | null, jidB?: string | null) {
    if (!jidA || !jidB) return;
    const aIsLid = jidA.endsWith('@lid');
    const bIsLid = jidB.endsWith('@lid');
    const aIsPn = jidA.endsWith('@s.whatsapp.net');
    const bIsPn = jidB.endsWith('@s.whatsapp.net');

    if (aIsLid && bIsPn) {
      if (this.lidToPnMap.get(jidA) !== jidB) {
        this.lidToPnMap.set(jidA, jidB);
        this.schedulePersistContacts();
      }
    } else if (bIsLid && aIsPn) {
      if (this.lidToPnMap.get(jidB) !== jidA) {
        this.lidToPnMap.set(jidB, jidA);
        this.schedulePersistContacts();
      }
    }
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getWaStatus() {
    return {
      connected: this.connected,
      isConnecting: this.isConnecting,
      qrDataUrl: this.currentQrDataUrl,
      qrUpdatedAt: this.currentQrUpdatedAt,
      lastDisconnectReason: this.lastDisconnectReason,
    };
  }

  public setMessageHandler(handler: OnMessageHandler) {
    this.onMessageCallback = handler;
  }

  public setDeletedHandler(handler: OnDeletedHandler) {
    this.onDeletedCallback = handler;
  }

  private cleanupSocket() {
    if (this.warmupTimer) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
    if (!this.sock) return;
    const oldSock = this.sock;
    this.sock = null;
    try {
      oldSock.ev.removeAllListeners('connection.update');
      oldSock.ev.removeAllListeners('creds.update');
      oldSock.ev.removeAllListeners('messages.upsert');
      oldSock.ev.removeAllListeners('messages.update');
      oldSock.ev.removeAllListeners('contacts.upsert');
      oldSock.ev.removeAllListeners('contacts.update');
      oldSock.ev.removeAllListeners('messaging-history.set');
      oldSock.ev.removeAllListeners('groups.upsert');
      oldSock.ev.removeAllListeners('groups.update');
    } catch {}
    try {
      oldSock.ws?.close();
    } catch {}
    try {
      oldSock.end(undefined);
    } catch {}
  }

  public shutdown() {
    this.isShuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.saveContactsTimer) {
      clearTimeout(this.saveContactsTimer);
      this.saveContactsTimer = null;
      try {
        const dir = path.dirname(CONTACTS_MAP_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const payload: PersistedContactsData = {
          names: Object.fromEntries(this.savedContactNames.entries()),
          lidToPn: Object.fromEntries(this.lidToPnMap.entries()),
        };
        fs.writeFileSync(CONTACTS_MAP_FILE, JSON.stringify(payload, null, 2), 'utf-8');
      } catch {}
    }
    this.cleanupSocket();
  }

  private async resolveWaVersion(): Promise<{ version: [number, number, number]; isLatest: boolean }> {
    const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
    if (this.cachedWaVersionAt > 0 && Date.now() - this.cachedWaVersionAt < SIX_HOURS_MS) {
      return { version: this.cachedWaVersion, isLatest: true };
    }

    try {
      const waWeb = await Promise.race([
        fetchLatestWaWebVersion({}),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('fetchLatestWaWebVersion timeout')), 6000)
        ),
      ]);
      if (waWeb.version && waWeb.version[2] > 1050000000) {
        this.cachedWaVersion = waWeb.version;
        this.cachedWaVersionAt = Date.now();
        return { version: waWeb.version, isLatest: waWeb.isLatest };
      }
    } catch {}

    // Gunakan versi stabil terakhir yang tersimpan (jangan pernah turun ke versi 1043857760 yang usang)
    return { version: this.cachedWaVersion, isLatest: false };
  }

  private scheduleReconnect(delayMs = 3000) {
    if (this.isShuttingDown) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.start().catch((err) => console.error('[WhatsApp] Reconnect error:', err));
    }, delayMs);
  }

  public async resetSessionAndReconnect(): Promise<void> {
    console.log('🔄 [WhatsApp] Mereset sesi auth_info_baileys dan meminta QR Code baru...');
    this.isShuttingDown = false;
    this.reconnectAttempts = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
    this.connected = false;
    this.isConnecting = false;
    this.currentQrDataUrl = null;
    this.currentQrUpdatedAt = null;
    this.lastDisconnectReason = 'Sesi direset, sedang menyiapkan QR Code baru...';

    const authFolder = path.resolve(process.cwd(), 'auth_info_baileys');
    try {
      fs.rmSync(authFolder, { recursive: true, force: true });
    } catch (err) {
      console.warn('[WhatsApp] Gagal menghapus folder auth_info_baileys:', err);
    }

    await this.start();
  }

  public async start(): Promise<void> {
    if (this.isConnecting || this.isShuttingDown) return;
    this.isConnecting = true;

    try {
      this.cleanupSocket();

      const authFolder = path.resolve(process.cwd(), 'auth_info_baileys');
      const { state, saveCreds } = await useMultiFileAuthState(authFolder);
      const { version, isLatest } = await this.resolveWaVersion();

      console.log(`[WhatsApp] Using WA Web version ${version.join('.')} (isLatest: ${isLatest})`);

      const logger = pino({ level: 'silent' });
      const sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, logger),
        },
        browser: Browsers.ubuntu('Chrome'),
        printQRInTerminal: false,
        markOnlineOnConnect: false, // Penting: jangan tampilkan status "Online" terus-menerus
        syncFullHistory: false, // Matikan sync histori penuh agar RAM irit & sesi awet berbulan-bulan
        keepAliveIntervalMs: 25_000, // Jaga koneksi WebSocket stabil melewati firewall/NAT VPS
        connectTimeoutMs: 60_000,
        defaultQueryTimeoutMs: 60_000,
        retryRequestDelayMs: 500,
        cachedGroupMetadata: async (jid) => this.groupMetadataCache.get(jid),
        getMessage: async (key) => (key.id ? this.sentMessageProtoCache.get(key.id) : undefined),
        logger,
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('groups.upsert', (groups) => {
        for (const g of groups) {
          if (g.id) {
            this.groupMetadataCache.set(g.id, g);
            if (g.subject) this.groupNameCache.set(g.id, g.subject);
          }
        }
      });

      sock.ev.on('groups.update', (updates) => {
        for (const u of updates) {
          if (!u.id) continue;
          if (u.subject) this.groupNameCache.set(u.id, u.subject);
          const prev = this.groupMetadataCache.get(u.id);
          if (prev) {
            this.groupMetadataCache.set(u.id, { ...prev, ...u });
          }
        }
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.lastDisconnectReason = 'Menunggu scan QR Code dari HP';
          try {
            this.currentQrDataUrl = await QRCode.toDataURL(qr, {
              width: 320,
              margin: 2,
              color: { dark: '#090a0d', light: '#ffffff' },
            });
            this.currentQrUpdatedAt = new Date().toISOString();
          } catch (err) {
            console.error('[WhatsApp] Gagal membuat gambar QR:', err);
          }

          console.log('\n======================================================');
          console.log('  📱 SCAN QR CODE DI BAWAH INI ATAU LEWAT WEB DASHBOARD:');
          console.log('  (Buka WhatsApp di HP > Perangkat Tertaut > Tautkan)');
          console.log('======================================================\n');
          qrcodeTerminal.generate(qr, { small: true });
        }

        if (connection === 'close') {
          if (this.isShuttingDown) return;
          this.isConnecting = false;
          this.connected = false;
          const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
          const errMsg = lastDisconnect?.error?.message || String(lastDisconnect?.error || 'Terputus');
          this.lastDisconnectReason = statusCode ? `Terputus (${statusCode}): ${errMsg}` : errMsg;

          console.log(
            `[WhatsApp] Connection closed (code=${statusCode}): ${lastDisconnect?.error}`
          );

          // PENTING: Hanya hapus sesi auth_info_baileys jika BENAR-BENAR 401 (loggedOut dari HP)!
          // Jangan pernah hapus sesi pada kode 500 (stream reset WA rutin tiap 1-3 jam), 408, 428, 440, 503, atau 515!
          if (statusCode === DisconnectReason.loggedOut) {
            console.log(
              '🔄 [WhatsApp] Perangkat dilepas dari HP (401 Logged Out). Menghapus sesi lama & membuat QR baru otomatis...'
            );
            this.reconnectAttempts = 0;
            this.currentQrDataUrl = null;
            this.currentQrUpdatedAt = null;
            try {
              fs.rmSync(authFolder, { recursive: true, force: true });
            } catch (rmErr) {
              console.warn('[WhatsApp] Gagal hapus auth_info_baileys otomatis:', rmErr);
            }
            this.scheduleReconnect(2500);
            return;
          }

          if (statusCode === 405) {
            // Segarkan versi WA Web tanpa menghapus kredensial sesi
            this.cachedWaVersionAt = 0;
          }

          this.reconnectAttempts += 1;
          let delayMs = 3000;
          if (statusCode === DisconnectReason.restartRequired) {
            delayMs = 1500;
          } else if (statusCode === DisconnectReason.connectionReplaced) {
            delayMs = 8000;
          } else {
            delayMs = Math.min(30_000, Math.round(2500 * Math.pow(1.6, Math.min(this.reconnectAttempts, 6))));
          }

          console.log(
            `🔁 [WhatsApp] Menyambung ulang otomatis dalam ${Math.round(delayMs / 1000)} detik (percobaan #${this.reconnectAttempts}, sesi tetap tersimpan)...`
          );
          this.scheduleReconnect(delayMs);
        } else if (connection === 'open') {
          this.reconnectAttempts = 0;
          this.isConnecting = false;
          this.connected = true;
          this.currentQrDataUrl = null;
          this.currentQrUpdatedAt = null;
          this.lastDisconnectReason = null;
          await sock.sendPresenceUpdate('unavailable').catch(() => {});
          console.log('\n✅ [WhatsApp] BOT BERHASIL TERHUBUNG KE WHATSAPP (Mode Offline/Stealth)!\n');

          if (this.warmupTimer) clearTimeout(this.warmupTimer);
          this.warmupTimer = setTimeout(() => {
            this.warmupTimer = null;
            this.warmupTargetLidMappings(sock).catch(() => {});
          }, 15_000);
        }
      });

      const ingestContacts = (contacts: any[]) => {
        if (!Array.isArray(contacts)) return;
        let changed = false;
        for (const c of contacts) {
          const id: string | undefined = c.id;
          const lid: string | undefined = c.lid;
          const pn: string | undefined =
            c.phoneNumber
              ? c.phoneNumber.includes('@')
                ? c.phoneNumber
                : `${c.phoneNumber.replace(/[^0-9]/g, '')}@s.whatsapp.net`
              : id?.endsWith('@s.whatsapp.net')
                ? id
                : undefined;

          if (lid && pn) {
            this.lidToPnMap.set(lid, pn);
            changed = true;
          } else if (id?.endsWith('@lid') && pn) {
            this.lidToPnMap.set(id, pn);
            changed = true;
          }

          const explicitSavedName: string | undefined = c.name || c.verifiedName;
          const notifyName: string | undefined = c.notify;
          const displayName = explicitSavedName || notifyName;
          if (!displayName) continue;

          // Jangan masukkan JID grup (@g.us) ke daftar nama pengirim kontak pribadi!
          if (id?.endsWith('@g.us')) {
            this.groupNameCache.set(id, displayName);
            this.contactJidCache.set(displayName.toLowerCase(), id);
            continue;
          }

          const setContactNameSafe = (jidKey: string, targetJidForReply: string) => {
            // Jangan timpa nama kontak HP (c.name) yang sudah tersimpan dengan notify/pushName parsial
            if (!explicitSavedName && this.savedContactNames.has(jidKey)) return;
            if (this.savedContactNames.get(jidKey) !== displayName) {
              this.savedContactNames.set(jidKey, displayName);
              this.contactJidCache.set(displayName.toLowerCase(), targetJidForReply);
              changed = true;
            }
          };

          if (id) setContactNameSafe(id, pn || id);
          if (lid) setContactNameSafe(lid, pn || lid);
          if (pn) setContactNameSafe(pn, pn);
        }
        if (changed) this.schedulePersistContacts();
      };

      sock.ev.on('contacts.upsert', ingestContacts);
      sock.ev.on('contacts.update', ingestContacts);
      sock.ev.on('messaging-history.set', ({ contacts }) => {
        if (contacts?.length) ingestContacts(contacts);
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const msg of messages) {
          const unwrapped = this.unwrapMessage(msg);
          const proto = msg.message?.protocolMessage || unwrapped?.protocolMessage;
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
    } catch (err: any) {
      this.isConnecting = false;
      this.connected = false;
      this.lastDisconnectReason = `Gagal inisialisasi: ${err?.message || String(err)}`;
      console.error('[WhatsApp] Error in start():', err);
      this.scheduleReconnect(5000);
    }
  }

  /**
   * Memastikan nomor HP VIP / Chat Pribadi punya pemetaan @lid <-> @s.whatsapp.net
   */
  private async warmupTargetLidMappings(sock: WASocket) {
    if (!this.connected) return;
    const lidStore = (sock.signalRepository as any)?.lidMapping;
    if (!lidStore || typeof lidStore.getLIDForPN !== 'function') return;

    const knownPns = new Set(this.lidToPnMap.values());
    const cfg = targetStore.getConfig();
    const candidates = [...(cfg.vip_emergency || []), ...(cfg.personal_chats || [])];
    for (const entry of candidates) {
      const digits = entry.replace(/[^0-9]/g, '');
      if (digits.length < 9) continue;
      const normalizedDigits = digits.startsWith('08') ? `62${digits.slice(1)}` : digits;
      const pnJid = `${normalizedDigits}@s.whatsapp.net`;
      if (knownPns.has(pnJid)) continue;
      try {
        const lid = await lidStore.getLIDForPN(pnJid);
        if (lid) {
          this.lidToPnMap.set(lid, pnJid);
          this.schedulePersistContacts();
        }
      } catch {}
    }
  }

  private async resolvePhoneJidForLid(lidJid: string): Promise<string> {
    if (!lidJid || !lidJid.endsWith('@lid')) return '';
    const cached = this.lidToPnMap.get(lidJid);
    if (cached) return cached;

    const lidStore = (this.sock?.signalRepository as any)?.lidMapping;
    if (lidStore && typeof lidStore.getPNForLID === 'function') {
      try {
        const pn = await lidStore.getPNForLID(lidJid);
        if (pn) {
          const cleanPn = pn.includes(':') ? `${pn.split(':')[0]}@s.whatsapp.net` : pn;
          this.lidToPnMap.set(lidJid, cleanPn);
          this.schedulePersistContacts();
          return cleanPn;
        }
      } catch {}
    }
    return '';
  }

  private unwrapMessage(msg: WAMessage) {
    if (!msg.message) return undefined;
    return (
      extractMessageContent(msg.message) ||
      normalizeMessageContent(msg.message) ||
      msg.message
    );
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
    const remoteJid = msg.key.remoteJid;
    if (!remoteJid || remoteJid === 'status@broadcast' || !msg.message) return;

    const isGroup = remoteJid.endsWith('@g.us');

    // Khusus Self-Chat ("Kirim pesan ke diri sendiri") untuk Backup Sandi & Rahasia otomatis
    if (msg.key.fromMe) {
      if (isGroup || !this.onSelfChatCallback) return;
      const keyAny = msg.key as any;
      const altJid: string = keyAny.remoteJidAlt || keyAny.senderPn || '';
      const selfNum = targetStore.getSelfVaultNumber();
      const myPhone = (this.sock?.user?.id || '').split(':')[0].split('@')[0];
      const myLid = ((this.sock?.user as any)?.lid || '').split(':')[0].split('@')[0];
      const resolvedSelf = remoteJid.endsWith('@lid')
        ? altJid || (await this.resolvePhoneJidForLid(remoteJid))
        : remoteJid;
      const hay = `${remoteJid},${altJid},${resolvedSelf}`;
      const isSelfChat =
        (selfNum.length >= 8 && hay.includes(selfNum)) ||
        (myPhone.length >= 8 && hay.includes(myPhone)) ||
        (myLid.length >= 6 && hay.includes(myLid));

      if (!isSelfChat) return;

      const m = this.unwrapMessage(msg);
      const hasImage = Boolean(m?.imageMessage);
      let selfText = this.extractText(msg).trim();
      const mediaRes = await this.extractMediaText(msg);
      if (mediaRes.text) {
        selfText = selfText ? `${selfText}\n\n${mediaRes.text}` : mediaRes.text;
      }
      if (!selfText || selfText.trim().length < 4) return;

      const ts = msg.messageTimestamp ? new Date(Number(msg.messageTimestamp) * 1000) : new Date();
      try {
        await this.onSelfChatCallback({ messageText: selfText, timestamp: ts, hasImage });
      } catch (err) {
        console.error('[WhatsApp] Error in self-chat vault handler:', err);
      }
      return;
    }
    let groupName = 'Chat Pribadi';

    if (isGroup) {
      groupName = await this.getGroupName(remoteJid);
    }

    const keyAny = msg.key as any;
    const participantJid: string = msg.key.participant || '';
    const senderPrimaryJid: string = isGroup ? participantJid : remoteJid;
    const senderAltJid: string = isGroup
      ? keyAny.participantAlt || keyAny.senderPn || ''
      : keyAny.remoteJidAlt || keyAny.senderPn || '';

    if (senderPrimaryJid && senderAltJid) {
      this.recordLidPnPair(senderPrimaryJid, senderAltJid);
    }

    let resolvedPnJid = '';
    if (senderPrimaryJid.endsWith('@lid')) {
      resolvedPnJid = senderAltJid.endsWith('@s.whatsapp.net')
        ? senderAltJid
        : await this.resolvePhoneJidForLid(senderPrimaryJid);
    } else if (senderPrimaryJid.endsWith('@s.whatsapp.net')) {
      resolvedPnJid = senderPrimaryJid;
    }

    const jidParts = Array.from(
      new Set([senderPrimaryJid, senderAltJid, resolvedPnJid].filter(Boolean))
    );
    const combinedJid = jidParts.join(',') || remoteJid;

    // Untuk pesan grup, hanya cari nama milik pengirim (participant), BUKAN remoteJid grup!
    const savedName =
      (senderPrimaryJid ? this.savedContactNames.get(senderPrimaryJid) : undefined) ||
      (resolvedPnJid ? this.savedContactNames.get(resolvedPnJid) : undefined) ||
      (senderAltJid ? this.savedContactNames.get(senderAltJid) : undefined);

    let senderName =
      savedName ||
      msg.pushName?.trim() ||
      (resolvedPnJid || senderAltJid || senderPrimaryJid || remoteJid).split('@')[0];

    // Normalisasi nama ramah untuk VIP yang pushName-nya pendek (misal "t" -> "Tiwi")
    if (combinedJid.includes('82293845447') && (!savedName || savedName.length <= 2)) {
      senderName = 'Tiwi';
    } else if (combinedJid.includes('81342589049') && (!savedName || savedName.length <= 2)) {
      senderName = 'Bunda';
    } else if (
      msg.pushName?.trim() &&
      senderPrimaryJid &&
      !senderPrimaryJid.endsWith('@g.us') &&
      !this.savedContactNames.has(senderPrimaryJid)
    ) {
      this.savedContactNames.set(senderPrimaryJid, msg.pushName.trim());
      this.schedulePersistContacts();
    }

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
    const mediaRes = await this.extractMediaText(msg);
    if (mediaRes.text) {
      text = text ? `${text}\n\n${mediaRes.text}` : mediaRes.text;
    }

    if ((!text || text.trim().length === 0) && !mediaRes.attachment) return;

    // Pilih JID balasan terbaik (utamakan nomor @s.whatsapp.net untuk chat pribadi jika tersedia)
    const preferredReplyJid = !isGroup && resolvedPnJid ? resolvedPnJid : remoteJid;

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
      this.contactJidCache.set(senderName.toLowerCase(), preferredReplyJid);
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
          senderJid: preferredReplyJid,
          combinedJid,
          matchedReason: filterCheck.matchedReason,
          groupName,
          isGroup,
          isMentioned: mentioned,
          mode: filterCheck.mode,
          timestamp,
          attachment: mediaRes.attachment || null,
        });
      } catch (err) {
        console.error('[WhatsApp] Error in message handler callback:', err);
      }
    }
  }

  private checkIsMentioned(msg: WAMessage, text: string): boolean {
    const m = this.unwrapMessage(msg);
    const contextInfo =
      m?.extendedTextMessage?.contextInfo ||
      m?.imageMessage?.contextInfo ||
      m?.videoMessage?.contextInfo ||
      m?.documentMessage?.contextInfo;

    const mentionedJids = contextInfo?.mentionedJid || [];
    // Abaikan tag massal seperti @all (biasanya > 5 orang sekaligus)
    if (mentionedJids.length > 0 && mentionedJids.length <= 5 && this.sock?.user?.id) {
      const myNumber = this.sock.user.id.split(':')[0].split('@')[0];
      const myLid = (this.sock.user as any)?.lid?.split(':')[0]?.split('@')[0];
      if (
        mentionedJids.some(
          (jid) => jid.includes(myNumber) || (myLid && jid.includes(myLid))
        )
      ) {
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
    if (!this.sock || !this.connected) {
      return { ok: false, error: 'Bot WhatsApp belum terhubung.' };
    }

    let targetJid = '';
    const clean = targetNameOrJid.trim().toLowerCase();

    if (clean.includes('@')) {
      targetJid = targetNameOrJid.trim();
    } else if (/^\d{8,15}$/.test(clean.replace(/[^0-9]/g, ''))) {
      const digits = clean.replace(/[^0-9]/g, '');
      const normalized = digits.startsWith('08') ? `62${digits.slice(1)}` : digits;
      targetJid = `${normalized}@s.whatsapp.net`;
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
      await this.sock.sendPresenceUpdate('composing', targetJid).catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
      const sentMsg = await this.sock.sendMessage(targetJid, { text });
      if (sentMsg?.key?.id && sentMsg.message) {
        this.sentMessageProtoCache.set(sentMsg.key.id, sentMsg.message);
        if (this.sentMessageProtoCache.size > 200) {
          const oldest = this.sentMessageProtoCache.keys().next().value;
          if (oldest) this.sentMessageProtoCache.delete(oldest);
        }
      }
      await this.sock.sendPresenceUpdate('paused', targetJid).catch(() => {});
      await this.sock.sendPresenceUpdate('unavailable').catch(() => {});
      return { ok: true };
    } catch (err: any) {
      console.error('[WhatsApp] Gagal kirim pesan WA:', err);
      return { ok: false, error: err?.message || 'Gagal mengirim pesan' };
    }
  }

  private async extractMediaText(
    msg: WAMessage
  ): Promise<{ text: string | null; attachment?: IncomingAttachment | null }> {
    const m = this.unwrapMessage(msg);
    if (!m) return { text: null };

    const audioMsg = m.audioMessage;
    const imageMsg = m.imageMessage;
    const docMsg = m.documentMessage || m.documentWithCaptionMessage?.message?.documentMessage;

    const docMime = (docMsg?.mimetype || '').toLowerCase();
    const docName = (docMsg?.fileName || '').toLowerCase();
    const isPdf = docMime === 'application/pdf' || docName.endsWith('.pdf');
    const isPpt =
      docMime.includes('presentation') ||
      docMime.includes('powerpoint') ||
      docName.endsWith('.ppt') ||
      docName.endsWith('.pptx');
    const isDoc =
      docMime.includes('wordprocessingml') ||
      docMime.includes('msword') ||
      docName.endsWith('.doc') ||
      docName.endsWith('.docx');

    if (!audioMsg && !imageMsg && !isPdf && !isPpt && !isDoc) return { text: null };

    try {
      const normalizedMsg = { ...msg, message: m } as WAMessage;
      const buffer = (await downloadMediaMessage(
        normalizedMsg,
        'buffer',
        {},
        this.sock
          ? {
              logger: pino({ level: 'silent' }),
              reuploadRequest: this.sock.updateMediaMessage,
            }
          : undefined
      )) as Buffer;
      if (!buffer || buffer.length === 0) return { text: null };

      if (audioMsg) {
        console.log('🎙️ [Media] Mendeteksi Voice Note, mentranskrip dengan Groq Whisper...');
        const transcript = await geminiService.transcribeAudioWithGroqMedia(
          buffer,
          audioMsg.mimetype || 'audio/ogg'
        );
        return { text: transcript ? `[Voice Note]: ${transcript}` : null };
      }

      if (imageMsg) {
        console.log('🖼️ [Media] Mendeteksi Gambar, membaca isi teks/pengumuman dengan Gemini Vision...');
        const mime = imageMsg.mimetype || 'image/jpeg';
        const info = await geminiService.extractTextFromImageOrPdf(buffer, mime);
        return {
          text: info ? `[Isi Gambar]: ${info}` : null,
          attachment: {
            buffer,
            fileName: `gambar_${Date.now()}.${mime.includes('png') ? 'png' : 'jpg'}`,
            mimeType: mime,
            fileType: 'IMAGE',
          },
        };
      }

      if (isPdf && docMsg) {
        console.log('📄 [Media] Mendeteksi Dokumen PDF, membaca isi dengan Gemini...');
        const fileName = docMsg.fileName || `materi_${Date.now()}.pdf`;
        const info = await geminiService.extractTextFromImageOrPdf(buffer, 'application/pdf');
        return {
          text: info ? `[Isi Dokumen PDF "${fileName}"]: ${info}` : `[Dokumen PDF "${fileName}"]`,
          attachment: {
            buffer,
            fileName,
            mimeType: 'application/pdf',
            fileType: 'PDF',
          },
        };
      }

      if ((isPpt || isDoc) && docMsg) {
        const fileName = docMsg.fileName || `dokumen_${Date.now()}.${isPpt ? 'pptx' : 'docx'}`;
        return {
          text: `[Dokumen ${isPpt ? 'PPT' : 'DOC'} "${fileName}"]`,
          attachment: {
            buffer,
            fileName,
            mimeType: docMsg.mimetype || 'application/octet-stream',
            fileType: isPpt ? 'PPT' : 'DOC',
          },
        };
      }
    } catch (err) {
      console.error('[Media] Gagal memproses media WA:', err);
    }
    return { text: null };
  }

  private async getGroupName(groupJid: string): Promise<string> {
    if (this.groupNameCache.has(groupJid)) {
      return this.groupNameCache.get(groupJid)!;
    }

    if (!this.sock) return 'Grup WhatsApp';

    try {
      const meta = await this.sock.groupMetadata(groupJid);
      this.groupMetadataCache.set(groupJid, meta);
      const name = meta.subject || 'Grup WhatsApp';
      this.groupNameCache.set(groupJid, name);
      return name;
    } catch {
      return 'Grup WhatsApp';
    }
  }

  private extractText(msg: WAMessage): string {
    const m = this.unwrapMessage(msg);
    if (!m) return '';

    return (
      m.conversation ||
      m.extendedTextMessage?.text ||
      m.imageMessage?.caption ||
      m.videoMessage?.caption ||
      m.documentMessage?.caption ||
      (m as any).pollCreationMessage?.name ||
      (m as any).pollCreationMessageV3?.name ||
      ''
    );
  }
}

export const whatsAppService = new WhatsAppService();
