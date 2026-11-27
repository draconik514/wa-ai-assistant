import fs from 'fs';
import path from 'path';

export interface TargetConfig {
  // Hanya grup-grup ini yang akan didengarkan dan dirangkum oleh AI
  groups: string[];
  // Jika diisi, di dalam grup hanya orang-orang ini yang didengarkan (kosongkan / isi ["*"] jika semua orang dalam grup boleh)
  senders_in_groups: string[];
  // Untuk chat pribadi (bukan grup): hanya nomor / nama orang-orang ini yang didengarkan
  personal_chats: string[];
  // Set true jika ingin dengarkan SEMUA chat pribadi
  allow_all_personal_chats: boolean;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TARGETS_FILE = path.join(DATA_DIR, 'targets.json');

export class TargetStore {
  private config: TargetConfig = {
    groups: [
      'Teknik Informatika',
      'Akreditasi',
      'Prodi',
    ],
    senders_in_groups: ['*'],
    personal_chats: [],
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
        this.config = { ...this.config, ...JSON.parse(raw) };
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

  public isAllowed(params: {
    groupName: string;
    senderName: string;
    senderJid: string;
    isGroup: boolean;
  }): { allowed: boolean; matchedReason?: string } {
    const { groupName, senderName, senderJid, isGroup } = params;

    // 1. Jika pesan dari Grup WA
    if (isGroup) {
      // Cek apakah grup ada di daftar whitelist groups
      const matchedGroup = this.config.groups.find((g) =>
        groupName.toLowerCase().includes(g.toLowerCase())
      );

      if (!matchedGroup) {
        return { allowed: false, matchedReason: `Grup "${groupName}" tidak terdaftar di targets.json` };
      }

      // Cek apakah ada filter pengirim tertentu di dalam grup
      const allowAllSendersInGroup =
        this.config.senders_in_groups.length === 0 ||
        this.config.senders_in_groups.includes('*');

      if (!allowAllSendersInGroup) {
        const matchedSender = this.config.senders_in_groups.some(
          (s) =>
            senderName.toLowerCase().includes(s.toLowerCase()) ||
            senderJid.includes(s.replace(/[^0-9]/g, ''))
        );
        if (!matchedSender) {
          return {
            allowed: false,
            matchedReason: `Pengirim "${senderName}" tidak diizinkan di grup "${groupName}"`,
          };
        }
      }

      return { allowed: true, matchedReason: `Grup terpilih: "${matchedGroup}"` };
    }

    // 2. Jika pesan dari Chat Pribadi (Direct Message)
    if (this.config.allow_all_personal_chats) {
      return { allowed: true, matchedReason: 'Semua chat pribadi diizinkan' };
    }

    const matchedPersonal = this.config.personal_chats.some(
      (p) =>
        senderName.toLowerCase().includes(p.toLowerCase()) ||
        senderJid.includes(p.replace(/[^0-9]/g, ''))
    );

    if (matchedPersonal) {
      return { allowed: true, matchedReason: `Kontak pribadi terpilih: "${senderName}"` };
    }

    return { allowed: false, matchedReason: `Chat pribadi dari "${senderName}" tidak terdaftar` };
  }

  public addGroup(name: string) {
    if (!this.config.groups.includes(name)) {
      this.config.groups.push(name);
      this.save();
    }
  }

  public addPersonalChat(nameOrPhone: string) {
    if (!this.config.personal_chats.includes(nameOrPhone)) {
      this.config.personal_chats.push(nameOrPhone);
      this.save();
    }
  }
}

export const targetStore = new TargetStore();
