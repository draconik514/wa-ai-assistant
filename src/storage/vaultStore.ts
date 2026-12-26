import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export type VaultCategory = 'AKUN' | 'EMAIL' | 'HOSTING' | 'BANK' | 'CATATAN' | 'LAINNYA';

export interface VaultEntry {
  id: string;
  service: string;
  username: string;
  secret: string;
  category: VaultCategory;
  notes?: string | null;
  source: 'WA Self-Chat' | 'Web' | 'Telegram';
  savedAt: string;
  updatedAt: string;
}

interface EncryptedRecord {
  id: string;
  iv: string;
  tag: string;
  data: string;
}

const DATA_DIR = config.instance.dataDir;
const VAULT_FILE = path.join(DATA_DIR, 'vault.enc.json');
const SALT = 'wa-ai-assistant-vault-salt-v1';

export class VaultStore {
  private records: EncryptedRecord[] = [];
  private key: Buffer;

  constructor() {
    const rawSecret =
      process.env.VAULT_ENCRYPTION_KEY ||
      process.env.DASHBOARD_PASSWORD ||
      process.env.TELEGRAM_BOT_TOKEN ||
      'wa-ai-assistant-local-vault-key';
    this.key = crypto.scryptSync(rawSecret, SALT, 32);
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (fs.existsSync(VAULT_FILE)) {
        const raw = fs.readFileSync(VAULT_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.records = Array.isArray(parsed) ? parsed : [];
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[VaultStore] Error loading encrypted vault:', err);
      this.records = [];
    }
  }

  private save() {
    try {
      fs.writeFileSync(VAULT_FILE, JSON.stringify(this.records, null, 2), 'utf-8');
    } catch (err) {
      console.error('[VaultStore] Error saving encrypted vault:', err);
    }
  }

  private encrypt(entry: VaultEntry): EncryptedRecord {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const plaintext = Buffer.from(JSON.stringify(entry), 'utf-8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      id: entry.id,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    };
  }

  private decrypt(rec: EncryptedRecord): VaultEntry | null {
    try {
      const iv = Buffer.from(rec.iv, 'base64');
      const tag = Buffer.from(rec.tag, 'base64');
      const data = Buffer.from(rec.data, 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
      decipher.setAuthTag(tag);
      const dec = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf-8');
      return JSON.parse(dec) as VaultEntry;
    } catch {
      return null;
    }
  }

  public getAllDecrypted(): VaultEntry[] {
    const list: VaultEntry[] = [];
    for (const rec of this.records) {
      const dec = this.decrypt(rec);
      if (dec) list.push(dec);
    }
    return list.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  public upsertEntry(input: {
    service: string;
    username?: string;
    secret: string;
    category?: VaultCategory;
    notes?: string | null;
    source: 'WA Self-Chat' | 'Web' | 'Telegram';
  }): { entry: VaultEntry; updated: boolean } {
    const nowIso = new Date().toISOString();
    const service = (input.service || 'Akun / Catatan').trim();
    const username = (input.username || '').trim();
    const existing = this.getAllDecrypted().find(
      (e) =>
        e.service.toLowerCase() === service.toLowerCase() &&
        e.username.toLowerCase() === username.toLowerCase()
    );

    if (existing) {
      const updatedEntry: VaultEntry = {
        ...existing,
        secret: input.secret.trim(),
        category: input.category || existing.category,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        source: input.source,
        updatedAt: nowIso,
      };
      const idx = this.records.findIndex((r) => r.id === existing.id);
      if (idx !== -1) this.records[idx] = this.encrypt(updatedEntry);
      this.save();
      return { entry: updatedEntry, updated: true };
    }

    const newEntry: VaultEntry = {
      id: 'vault_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      service,
      username,
      secret: input.secret.trim(),
      category: input.category || 'AKUN',
      notes: input.notes || null,
      source: input.source,
      savedAt: nowIso,
      updatedAt: nowIso,
    };
    this.records.push(this.encrypt(newEntry));
    this.save();
    return { entry: newEntry, updated: false };
  }

  public deleteEntry(id: string): boolean {
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    if (this.records.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  /** Mengembalikan jumlah entri terenkripsi yang tersimpan di vault */
  public count(): number {
    return this.records.length;
  }

  public hasEntry(id: string): boolean {
    return this.records.some((r) => r.id === id);
  }
}

export const vaultStore = new VaultStore();
