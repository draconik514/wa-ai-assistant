import fs from 'fs';
import path from 'path';

export type MatchMode =
  | 'VIP_EMERGENCY'
  | 'SUMMARY_GROUP'
  | 'ALERT_ONLY_GROUP'
  | 'PERSONAL_CHAT'
  | 'IGNORED';

export interface TargetConfig {
  // Kontak darurat tingkat dewa (contoh: Tiwi) -> selalu mode urgent ke Telegram
  vip_emergency: string[];
  // Grup tipe 1: Rangkum percakapan secara berkala + alert jika ada info penting
  summary_groups: string[];
  // Grup tipe 2: Tidak dirangkum, hanya kirim alert jika ada info penting/ajakan/tugas
  alert_only_groups: string[];
  // Chat pribadi tertentu yang dipantau info pentingnya
  personal_chats: string[];
  // Filter pengirim di dalam grup ("*" = semua anggota grup)
  senders_in_groups: string[];
  // Selalu false agar bot tidak membaca seluruh WA
  allow_all_personal_chats: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TARGETS_FILE = path.join(DATA_DIR, 'targets.json');

export class TargetStore {
  private config: TargetConfig = {
    vip_emergency: ['Tiwi'],
    summary_groups: [
      'Login sampe wisuda',
      'SEPUTAR KEPENGURUSAN 2026',
      'BagiProject',
      'Algomatik XI',
    ],
    alert_only_groups: ['Teknik Informatika', 'Alo & Family'],
    personal_chats: ['ayu ratih', 'liaa'],
    senders_in_groups: ['*'],
    allow_all_personal_chats: false,
  };

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(TARGETS_FILE)) {
        const raw = fs.readFileSync(TARGETS_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        // Migrasi otomatis jika masih pakai format lama ("groups")
        if (Array.isArray(parsed.groups) && !parsed.summary_groups && !parsed.alert_only_groups) {
          parsed.alert_only_groups = parsed.groups;
          delete parsed.groups;
        }
        this.config = { ...this.config, ...parsed };
        this.save();
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[TargetStore] Error loading targets file:', err);
    }
  }

  public save() {
    try {
      fs.writeFileSync(TARGETS_FILE, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch (err) {
      console.error('[TargetStore] Error saving targets file:', err);
    }
  }

  public getConfig(): TargetConfig {
    return this.config;
  }

  private matchesAny(list: string[], name: string, jid: string): string | undefined {
    return list.find((item) => {
      const cleanItem = item.trim().toLowerCase();
      if (!cleanItem) return false;
      const digits = item.replace(/[^0-9]/g, '');
      return (
        name.toLowerCase().includes(cleanItem) ||
        (digits.length >= 6 && jid.includes(digits))
      );
    });
  }

  public isAllowed(params: {
    groupName: string;
    senderName: string;
    senderJid: string;
    isGroup: boolean;
  }): { allowed: boolean; mode: MatchMode; matchedReason?: string } {
    const { groupName, senderName, senderJid, isGroup } = params;

    // 1. Cek VIP Emergency (berlaku untuk chat pribadi dari kontak VIP seperti Tiwi)
    if (!isGroup) {
      const vipMatch = this.matchesAny(this.config.vip_emergency, senderName, senderJid);
      if (vipMatch) {
        return {
          allowed: true,
          mode: 'VIP_EMERGENCY',
          matchedReason: `VIP DARURAT: "${vipMatch}"`,
        };
      }
    }

    // 2. Jika pesan dari Grup WA
    if (isGroup) {
      const summaryMatch = this.matchesAny(this.config.summary_groups, groupName, senderJid);
      const alertMatch = this.matchesAny(this.config.alert_only_groups, groupName, senderJid);

      if (!summaryMatch && !alertMatch) {
        return {
          allowed: false,
          mode: 'IGNORED',
          matchedReason: `Grup "${groupName}" tidak terdaftar`,
        };
      }

      // Cek filter pengirim di dalam grup
      const allowAllSenders =
        this.config.senders_in_groups.length === 0 ||
        this.config.senders_in_groups.includes('*');

      if (!allowAllSenders) {
        const senderMatch = this.matchesAny(this.config.senders_in_groups, senderName, senderJid);
        if (!senderMatch) {
          return {
            allowed: false,
            mode: 'IGNORED',
            matchedReason: `Pengirim "${senderName}" di grup "${groupName}" tidak ada di whitelist`,
          };
        }
      }

      if (summaryMatch) {
        return {
          allowed: true,
          mode: 'SUMMARY_GROUP',
          matchedReason: `Grup Rangkuman: "${summaryMatch}"`,
        };
      }

      return {
        allowed: true,
        mode: 'ALERT_ONLY_GROUP',
        matchedReason: `Grup Info Penting: "${alertMatch}"`,
      };
    }

    // 3. Jika pesan dari Chat Pribadi biasa
    if (this.config.allow_all_personal_chats) {
      return {
        allowed: true,
        mode: 'PERSONAL_CHAT',
        matchedReason: 'Semua chat pribadi diizinkan',
      };
    }

    const personalMatch = this.matchesAny(this.config.personal_chats, senderName, senderJid);
    if (personalMatch) {
      return {
        allowed: true,
        mode: 'PERSONAL_CHAT',
        matchedReason: `Chat Pribadi: "${personalMatch}"`,
      };
    }

    return {
      allowed: false,
      mode: 'IGNORED',
      matchedReason: `Chat pribadi "${senderName}" tidak terdaftar`,
    };
  }

  public addSummaryGroup(name: string): boolean {
    const clean = name.trim();
    if (!clean) return false;
    if (!this.config.summary_groups.some((g) => g.toLowerCase() === clean.toLowerCase())) {
      this.config.summary_groups.push(clean);
      this.save();
      return true;
    }
    return false;
  }

  public addAlertGroup(name: string): boolean {
    const clean = name.trim();
    if (!clean) return false;
    if (!this.config.alert_only_groups.some((g) => g.toLowerCase() === clean.toLowerCase())) {
      this.config.alert_only_groups.push(clean);
      this.save();
      return true;
    }
    return false;
  }

  public addVip(nameOrPhone: string): boolean {
    const clean = nameOrPhone.trim();
    if (!clean) return false;
    if (!this.config.vip_emergency.some((v) => v.toLowerCase() === clean.toLowerCase())) {
      this.config.vip_emergency.push(clean);
      this.save();
      return true;
    }
    return false;
  }

  public addPersonalChat(nameOrPhone: string): boolean {
    const clean = nameOrPhone.trim();
    if (!clean) return false;
    if (!this.config.personal_chats.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      this.config.personal_chats.push(clean);
      this.save();
      return true;
    }
    return false;
  }

  public removeTarget(keyword: string): boolean {
    const clean = keyword.trim().toLowerCase();
    if (!clean) return false;
    let removed = false;

    const filterList = (arr: string[]) => {
      const next = arr.filter((item) => item.toLowerCase() !== clean);
      if (next.length !== arr.length) removed = true;
      return next;
    };

    this.config.vip_emergency = filterList(this.config.vip_emergency);
    this.config.summary_groups = filterList(this.config.summary_groups);
    this.config.alert_only_groups = filterList(this.config.alert_only_groups);
    this.config.personal_chats = filterList(this.config.personal_chats);

    if (removed) this.save();
    return removed;
  }
}

export const targetStore = new TargetStore();
