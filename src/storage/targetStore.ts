import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';
import { cargoStore } from './cargoStore.js';

export type MatchMode =
  | 'VIP_EMERGENCY'
  | 'CARGO_GROUP'
  | 'SUMMARY_GROUP'
  | 'SUMMARY_ONLY_GROUP'
  | 'ALERT_ONLY_GROUP'
  | 'PERSONAL_CHAT'
  | 'IGNORED';

export interface TargetConfig {
  // Kontak darurat tingkat dewa (Tiwi, Bunda) -> selalu mode urgent ke Telegram
  vip_emergency: string[];
  // Grup tipe 1: Rangkum percakapan + alert info penting seketika
  summary_groups: string[];
  // Grup tipe 2: Rangkum percakapan harian saja (tanpa alert satuan)
  summary_only_groups: string[];
  // Grup tipe 3: Hanya kirim alert info penting (tanpa rangkum obrolan biasa)
  alert_only_groups: string[];
  // Chat pribadi tertentu yang dipantau info pentingnya
  personal_chats: string[];
  // Filter pengirim di dalam grup ("*" = semua anggota grup)
  senders_in_groups: string[];
  // Selalu false agar bot tidak membaca seluruh WA
  allow_all_personal_chats: boolean;
  // Daftar VIP yang sedang di-pause sementara (isi ["*"] untuk pause semua VIP)
  paused_vips?: string[];
  // Grup santai / hobi / tambahan (rangkuman tetap mencakup info menarik di luar kuliah, misal BagiProject)
  casual_summary_groups?: string[];
  // Nomor WA milik sendiri untuk auto-backup sandi & rahasia (self-chat)
  self_vault_number?: string;
}

const DATA_DIR = config.instance.dataDir;
const TARGETS_FILE = path.join(DATA_DIR, 'targets.json');

export class TargetStore {
  private config: TargetConfig = {
    vip_emergency: ['Tiwi', 'Bunda'],
    summary_groups: ['Login sampe wisuda', 'SMARTIC TI A', 'INFORMATIKA 2024'],
    summary_only_groups: ['BagiProject'],
    alert_only_groups: ['Pariwisata cuyu'],
    personal_chats: [],
    senders_in_groups: ['*'],
    allow_all_personal_chats: false,
    paused_vips: [],
    casual_summary_groups: ['BagiProject'],
    self_vault_number: '6282227269424',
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

  public isCasualGroup(groupName: string): boolean {
    const list = this.config.casual_summary_groups || [];
    return Boolean(this.matchesAny(list, groupName, ''));
  }

  public setGroupStyle(groupName: string, style: 'academic' | 'casual'): void {
    if (!this.config.casual_summary_groups) this.config.casual_summary_groups = [];
    const low = groupName.trim().toLowerCase();
    this.config.casual_summary_groups = this.config.casual_summary_groups.filter(
      (g) => g.trim().toLowerCase() !== low
    );
    if (style === 'casual') {
      this.config.casual_summary_groups.push(groupName.trim());
    }
    this.save();
  }

  public getSelfVaultNumber(): string {
    const raw = (this.config.self_vault_number || '6282227269424').replace(/[^0-9]/g, '');
    return raw.startsWith('0') ? '62' + raw.slice(1) : raw;
  }

  public setSelfVaultNumber(num: string): void {
    const digits = num.replace(/[^0-9]/g, '');
    this.config.self_vault_number = digits.startsWith('0') ? '62' + digits.slice(1) : digits;
    this.save();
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

    // Mode khusus Worker Cargo: HANYA memantau grup Bisnis Cargo & Express (chat pribadi/grup lain diabaikan total)
    if (config.instance.cargoOnlyMode) {
      if (isGroup && cargoStore.isCargoGroup(groupName)) {
        return {
          allowed: true,
          mode: 'CARGO_GROUP',
          matchedReason: `Grup Bisnis Cargo [${config.instance.name}]: "${groupName}"`,
        };
      }
      return {
        allowed: false,
        mode: 'IGNORED',
        matchedReason: 'Mode CARGO_ONLY_MODE aktif',
      };
    }

    // 1. Cek VIP Emergency (chat pribadi dari kontak VIP seperti Tiwi, Bunda)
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
      // 2a. Grup Bisnis Cargo (JNT CARGO FL GUDANG LAYANA, dsb) selalu diizinkan masuk handler cargo khusus
      if (cargoStore.isCargoGroup(groupName)) {
        return {
          allowed: true,
          mode: 'CARGO_GROUP',
          matchedReason: `Grup Bisnis Cargo: "${groupName}"`,
        };
      }

      const summaryInfoMatch = this.matchesAny(this.config.summary_groups, groupName, senderJid);
      const summaryOnlyMatch = this.matchesAny(this.config.summary_only_groups, groupName, senderJid);
      const alertMatch = this.matchesAny(this.config.alert_only_groups, groupName, senderJid);

      if (!summaryInfoMatch && !summaryOnlyMatch && !alertMatch) {
        return {
          allowed: false,
          mode: 'IGNORED',
          matchedReason: `Grup "${groupName}" tidak terdaftar`,
        };
      }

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

      if (summaryInfoMatch) {
        return {
          allowed: true,
          mode: 'SUMMARY_GROUP',
          matchedReason: `Grup Rangkum+Info: "${summaryInfoMatch}"`,
        };
      }

      if (summaryOnlyMatch) {
        return {
          allowed: true,
          mode: 'SUMMARY_ONLY_GROUP',
          matchedReason: `Grup Rangkum Saja: "${summaryOnlyMatch}"`,
        };
      }

      return {
        allowed: true,
        mode: 'ALERT_ONLY_GROUP',
        matchedReason: `Grup Info Saja: "${alertMatch}"`,
      };
    }

    // 3. Chat Pribadi biasa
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

  private addUnique(arr: string[], value: string): boolean {
    const clean = value.trim();
    if (!clean) return false;
    if (!arr.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      arr.push(clean);
      this.save();
      return true;
    }
    return false;
  }

  public addSummaryGroup(name: string): boolean {
    return this.addUnique(this.config.summary_groups, name);
  }

  public addSummaryOnlyGroup(name: string): boolean {
    return this.addUnique(this.config.summary_only_groups, name);
  }

  public addAlertGroup(name: string): boolean {
    return this.addUnique(this.config.alert_only_groups, name);
  }

  public addVip(nameOrPhone: string): boolean {
    return this.addUnique(this.config.vip_emergency, nameOrPhone);
  }

  public addPersonalChat(nameOrPhone: string): boolean {
    return this.addUnique(this.config.personal_chats, nameOrPhone);
  }

  public editTarget(oldName: string, newName: string): boolean {
    const oldClean = oldName.trim().toLowerCase();
    const newClean = newName.trim();
    if (!oldClean || !newClean) return false;

    let updated = false;
    const lists = [
      this.config.vip_emergency,
      this.config.summary_groups,
      this.config.summary_only_groups,
      this.config.alert_only_groups,
      this.config.personal_chats,
    ];

    for (const arr of lists) {
      const idx = arr.findIndex((item) => item.toLowerCase() === oldClean);
      if (idx !== -1) {
        arr[idx] = newClean;
        updated = true;
      }
    }

    if (updated) this.save();
    return updated;
  }

  public moveTarget(
    name: string,
    targetType: 'rangkum_info' | 'rangkum_aja' | 'info' | 'vip' | 'chat'
  ): boolean {
    const clean = name.trim();
    if (!clean) return false;
    this.removeTarget(clean);

    switch (targetType) {
      case 'rangkum_info':
        return this.addSummaryGroup(clean);
      case 'rangkum_aja':
        return this.addSummaryOnlyGroup(clean);
      case 'info':
        return this.addAlertGroup(clean);
      case 'vip':
        return this.addVip(clean);
      case 'chat':
        return this.addPersonalChat(clean);
    }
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
    this.config.summary_only_groups = filterList(this.config.summary_only_groups);
    this.config.alert_only_groups = filterList(this.config.alert_only_groups);
    this.config.personal_chats = filterList(this.config.personal_chats);

    if (removed) this.save();
    return removed;
  }

  public pauseVip(target: string = '*'): void {
    const list = this.config.paused_vips || [];
    const clean = target.trim() || '*';
    if (!list.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      list.push(clean);
      this.config.paused_vips = list;
      this.save();
    }
  }

  public resumeVip(target?: string): void {
    if (!target || target === '*') {
      this.config.paused_vips = [];
      this.save();
      return;
    }
    const clean = target.trim().toLowerCase();
    this.config.paused_vips = (this.config.paused_vips || []).filter(
      (x) => x.toLowerCase() !== clean && x !== '*'
    );
    this.save();
  }

  public isVipPaused(senderName: string, senderJid: string): boolean {
    const list = this.config.paused_vips || [];
    if (list.length === 0) return false;
    if (list.includes('*')) return true;
    return Boolean(this.matchesAny(list, senderName, senderJid));
  }
}

export const targetStore = new TargetStore();
