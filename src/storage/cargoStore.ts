import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { config } from '../config/env.js';

export type CargoRosterGroup = 'A' | 'B' | 'CADANGAN';
export type CargoChannel = 'CARGO' | 'EXPRESS';
export type CargoMemberChannel = 'CARGO' | 'EXPRESS' | 'BOTH';
export type CargoRotationMode = 'MANUAL' | 'AUTO_WEEKLY' | 'ALTERNATE';
export type CargoShiftStatus =
  | 'TERKIRIM'
  | 'TERKONFIRMASI'
  | 'LUNAS'
  | 'GAGAL'
  | 'TERKUNCI_ADMIN'
  | 'SIMULASI';

export interface CargoAiAccount {
  id: string;
  provider: 'gemini' | 'grok';
  label: string;
  apiKey: string;
  baseUrl?: string;
  model: string;
  enabled: boolean;
  requests: number;
  errors: number;
  lastUsedAt: string | null;
  lastError: string | null;
}

export interface CargoMember {
  id: string;
  name: string;
  group: CargoRosterGroup;
  channel: CargoMemberChannel;
  isSelf?: boolean;
  active: boolean;
  phone?: string;
  notes?: string;
  createdAt: string;
}

export interface CargoKnownAdmin {
  jid: string;
  pn?: string;
  name?: string;
  role: 'admin' | 'superadmin';
}

export interface CargoPersonLedgerEntry {
  id: string;
  dateStr: string; // YYYY-MM-DD in Asia/Makassar
  timestamp: string;
  personName: string;
  type: 'DEBT' | 'PAYMENT';
  amount: number;
  notes?: string;
  instanceId?: string;
}

export interface CargoShiftLog {
  id: string;
  dateStr: string; // YYYY-MM-DD in Asia/Makassar
  timestamp: string;
  channel?: CargoChannel;
  groupName: string;
  shiftLabel: string;
  rosterGroup: CargoRosterGroup | 'CUSTOM';
  names: string[];
  paidNames?: string[];
  personAmounts?: Record<string, number>;
  pricePerPerson: number;
  totalAmount: number;
  status: CargoShiftStatus;
  triggerText: string;
  replyText: string;
  aiProvider: string;
  notes?: string;
  triggerMsgId?: string;
}

export interface CargoActivityLog {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  event: string;
  detail: string;
  sender?: string;
}

export interface CargoConfig {
  enabled: boolean;
  expressEnabled: boolean;
  antiSuspicionEnabled: boolean;
  groupKeywords: string[];
  expressGroupKeywords: string[];
  adminNames: string[];
  seededDefaultAdmins?: string[];
  adminOnlyStrict: boolean;
  respectAnnounceLock: boolean;
  pricePerPerson: number;
  maxShiftsPerDay: number;
  maxNamesPerReply: number;
  activeRosterGroup: 'A' | 'B' | 'ALL';
  rotationMode: CargoRotationMode;
  typingDelayMinSec: number;
  typingDelayMaxSec: number;
  replyFormat: 'COPY_LIST' | 'NUMBERED' | 'COMMA' | 'SIMPLE';
  replyPrefix: string;
  neverTakeAllSlots: boolean;
  autoDisableAfterSend: boolean;
  cooldownMinutes: number;
  antiSuspicionCooldownMinutes: number;
  aiMode: 'round_robin' | 'fallback';
  lastAnnounceLocked: boolean | null;
  lastGroupCheckAt: string | null;
  lastGroupJid: string | null;
  lastGroupSubject: string | null;
  expressLastAnnounceLocked: boolean | null;
  expressLastGroupCheckAt: string | null;
  expressLastGroupJid: string | null;
  expressLastGroupSubject: string | null;
  lastReplyAt: string | null;
  expressLastReplyAt: string | null;
  lastAntiSuspicionAt: string | null;
  knownAdmins: CargoKnownAdmin[];
  expressKnownAdmins: CargoKnownAdmin[];
}

export interface CargoData {
  config: CargoConfig;
  aiAccounts: CargoAiAccount[];
  roster: CargoMember[];
  shiftLogs: CargoShiftLog[];
  activityLogs: CargoActivityLog[];
  repliedMsgIds: string[];
  repliedListHashes: { hash: string; sentAt: string }[];
  personPrices: Record<string, number>;
  personLedger: CargoPersonLedgerEntry[];
}

export function computeListFingerprint(text: string): string {
  const normalized = String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim();
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

const DATA_DIR = config.instance.dataDir;
const CARGO_FILE = path.join(DATA_DIR, 'cargo.json');

export function getTodayMakassar(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Makassar',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function getShiftPaymentBreakdown(s: CargoShiftLog): {
  unitAmount: number;
  paidAmount: number;
  pendingAmount: number;
  paidSet: Set<string>;
  amountsByKey: Record<string, number>;
} {
  const names = Array.isArray(s.names) ? s.names : [];
  const total = Number(s.totalAmount) || 0;
  const count = names.length;
  const unitAmount = count > 0 ? Math.round(total / count) : Number(s.pricePerPerson) || 0;

  // Bangun peta nominal per nama (dukungan tarif custom per orang & fallback merata)
  const rawOverrides = s.personAmounts || {};
  const overrideMap = new Map<string, number>();
  for (const [k, v] of Object.entries(rawOverrides)) {
    const cleanKey = k.trim().toLowerCase();
    const num = Number(v);
    if (cleanKey && Number.isFinite(num) && num >= 0) {
      overrideMap.set(cleanKey, Math.round(num));
    }
  }

  const amountsByKey: Record<string, number> = {};
  if (overrideMap.size > 0 && count > 0) {
    const fallbackUnit = Number(s.pricePerPerson) || unitAmount;
    for (const rawName of names) {
      const key = rawName.trim().toLowerCase();
      if (!key) continue;
      amountsByKey[key] = overrideMap.has(key) ? overrideMap.get(key)! : fallbackUnit;
    }
  } else if (count > 0) {
    names.forEach((rawName, idx) => {
      const key = rawName.trim().toLowerCase();
      if (!key) return;
      amountsByKey[key] = idx === 0 ? total - unitAmount * (count - 1) : unitAmount;
    });
  }

  if (s.status === 'LUNAS') {
    const paidSet = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
    return { unitAmount, paidAmount: total, pendingAmount: 0, paidSet, amountsByKey };
  }

  const rawPaid = Array.isArray(s.paidNames) ? s.paidNames : [];
  const paidSet = new Set(rawPaid.map((n) => n.trim().toLowerCase()).filter(Boolean));
  if (paidSet.size === 0 || count === 0) {
    return { unitAmount, paidAmount: 0, pendingAmount: total, paidSet, amountsByKey };
  }

  let paidAmount = 0;
  for (const n of names) {
    const key = n.trim().toLowerCase();
    if (key && paidSet.has(key)) {
      paidAmount += amountsByKey[key] ?? unitAmount;
    }
  }
  paidAmount = Math.min(total, paidAmount);
  const pendingAmount = Math.max(0, total - paidAmount);
  return { unitAmount, paidAmount, pendingAmount, paidSet, amountsByKey };
}

export function applyPersonAmountToShift(
  log: CargoShiftLog,
  personName: string,
  amount: number,
  paid?: boolean
): boolean {
  const key = personName.trim().toLowerCase();
  if (!key || !Number.isFinite(amount) || amount < 0) return false;

  const names = Array.isArray(log.names) ? log.names : [];
  if (!names.some((n) => n.trim().toLowerCase() === key)) return false;

  const prev = getShiftPaymentBreakdown(log);
  const nextAmounts: Record<string, number> = {};
  let newTotal = 0;
  for (const rawName of names) {
    const nKey = rawName.trim().toLowerCase();
    if (!nKey) continue;
    const val = nKey === key ? Math.round(amount) : prev.amountsByKey[nKey] ?? prev.unitAmount;
    nextAmounts[nKey] = val;
    newTotal += val;
  }

  log.personAmounts = nextAmounts;
  log.totalAmount = newTotal;

  if (typeof paid === 'boolean') {
    applyPersonPaidToShift(log, personName, paid);
  }
  return true;
}

export function removePersonFromShiftLog(
  log: CargoShiftLog,
  personName: string
): { changed: boolean; isEmpty: boolean } {
  const key = personName.trim().toLowerCase();
  if (!key) return { changed: false, isEmpty: false };

  const names = Array.isArray(log.names) ? log.names : [];
  const nextNames = names.filter((n) => n.trim().toLowerCase() !== key);
  if (nextNames.length === names.length) {
    return { changed: false, isEmpty: false };
  }

  const prevBreakdown = getShiftPaymentBreakdown(log);
  log.names = nextNames;
  if (Array.isArray(log.paidNames)) {
    log.paidNames = log.paidNames.filter((n) => n.trim().toLowerCase() !== key);
  }

  if (nextNames.length === 0) {
    log.personAmounts = {};
    log.totalAmount = 0;
    return { changed: true, isEmpty: true };
  }

  const nextAmounts: Record<string, number> = {};
  let nextTotal = 0;
  for (const n of nextNames) {
    const nKey = n.trim().toLowerCase();
    const amt = prevBreakdown.amountsByKey[nKey] ?? prevBreakdown.unitAmount;
    nextAmounts[nKey] = amt;
    nextTotal += amt;
  }
  log.personAmounts = nextAmounts;
  log.totalAmount = nextTotal;

  if (Array.isArray(log.paidNames) && log.paidNames.length >= nextNames.length) {
    log.status = 'LUNAS';
  }
  return { changed: true, isEmpty: false };
}

export function applyPersonPaidToShift(log: CargoShiftLog, personName: string, paid = true): boolean {
  const key = personName.trim().toLowerCase();
  if (!key) return false;

  const names = Array.isArray(log.names) ? log.names : [];
  const currentSet =
    log.status === 'LUNAS'
      ? new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))
      : new Set((log.paidNames || []).map((n) => n.trim().toLowerCase()).filter(Boolean));

  if (paid) currentSet.add(key);
  else currentSet.delete(key);

  const updatedPaidNames = names.filter((n) => currentSet.has(n.trim().toLowerCase()));
  log.paidNames = updatedPaidNames;

  if (names.length > 0 && updatedPaidNames.length >= names.length) {
    log.status = 'LUNAS';
  } else if (log.status === 'LUNAS') {
    log.status = 'TERKONFIRMASI';
  }
  return true;
}

function getMakassarDayOfWeek(): number {
  try {
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Makassar',
      weekday: 'short',
    }).format(new Date());
    const map: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    return map[weekday] ?? new Date().getDay();
  } catch {
    return new Date().getDay();
  }
}

function createDefaultAiAccounts(): CargoAiAccount[] {
  return [
    {
      id: 'gemini-1',
      provider: 'gemini',
      label: 'Gemini Akun 1',
      apiKey: '',
      model: 'gemini-2.5-flash',
      enabled: true,
      requests: 0,
      errors: 0,
      lastUsedAt: null,
      lastError: null,
    },
    {
      id: 'gemini-2',
      provider: 'gemini',
      label: 'Gemini Akun 2',
      apiKey: '',
      model: 'gemini-2.5-flash',
      enabled: true,
      requests: 0,
      errors: 0,
      lastUsedAt: null,
      lastError: null,
    },
    {
      id: 'grok-1',
      provider: 'grok',
      label: 'Grok Akun 1',
      apiKey: '',
      baseUrl: 'https://api.x.ai/v1',
      model: 'grok-3-mini-fast',
      enabled: true,
      requests: 0,
      errors: 0,
      lastUsedAt: null,
      lastError: null,
    },
    {
      id: 'grok-2',
      provider: 'grok',
      label: 'Grok Akun 2',
      apiKey: '',
      baseUrl: 'https://api.x.ai/v1',
      model: 'grok-3-mini-fast',
      enabled: true,
      requests: 0,
      errors: 0,
      lastUsedAt: null,
      lastError: null,
    },
  ];
}

const DEFAULT_MANUAL_ADMINS = ['6281933267774', 'Elsa Isabella Br Ginting'];

function createDefaultData(): CargoData {
  const now = new Date().toISOString();
  return {
    config: {
      enabled: false, // Aman secara default sampai user siap & sudah cek grup/roster
      expressEnabled: false,
      antiSuspicionEnabled: false,
      groupKeywords: ['JNT CARGO FL GUDANG LAYANA'],
      expressGroupKeywords: ['JNT EXPRESS FL TONDO'],
      adminNames: [...DEFAULT_MANUAL_ADMINS],
      seededDefaultAdmins: [...DEFAULT_MANUAL_ADMINS],
      adminOnlyStrict: true,
      respectAnnounceLock: true,
      pricePerPerson: 7000,
      maxShiftsPerDay: 1,
      maxNamesPerReply: config.instance.defaultMaxNames,
      activeRosterGroup: 'A',
      rotationMode: 'AUTO_WEEKLY',
      typingDelayMinSec: 2,
      typingDelayMaxSec: 5,
      replyFormat: 'SIMPLE',
      replyPrefix: '',
      neverTakeAllSlots: false,
      autoDisableAfterSend: true,
      cooldownMinutes: 60,
      antiSuspicionCooldownMinutes: 20,
      aiMode: 'round_robin',
      lastAnnounceLocked: null,
      lastGroupCheckAt: null,
      lastGroupJid: null,
      lastGroupSubject: null,
      expressLastAnnounceLocked: null,
      expressLastGroupCheckAt: null,
      expressLastGroupJid: null,
      expressLastGroupSubject: null,
      lastReplyAt: null,
      expressLastReplyAt: null,
      lastAntiSuspicionAt: null,
      knownAdmins: [],
      expressKnownAdmins: [],
    },
    aiAccounts: createDefaultAiAccounts(),
    roster: config.instance.cargoOnlyMode
      ? []
      : [
          { id: 'c_ex_1', name: 'Ajid', group: 'A', channel: 'CARGO', active: true, notes: 'Adik (contoh - bisa diedit/hapus)', createdAt: now },
          { id: 'c_ex_2', name: 'Ruslan', group: 'A', channel: 'CARGO', active: true, notes: 'Contoh - bisa diedit/hapus', createdAt: now },
          { id: 'c_ex_3', name: 'Ruslin', group: 'A', channel: 'CARGO', active: true, notes: 'Contoh - bisa diedit/hapus', createdAt: now },
          { id: 'c_ex_4', name: 'Abe', group: 'A', channel: 'CARGO', active: true, notes: 'Contoh - bisa diedit/hapus', createdAt: now },
          { id: 'c_ex_5', name: 'Radit', group: 'A', channel: 'CARGO', active: true, notes: 'Contoh - bisa diedit/hapus', createdAt: now },
        ],
    shiftLogs: [],
    activityLogs: [],
    repliedMsgIds: [],
    repliedListHashes: [],
    personPrices: {},
    personLedger: [],
  };
}

export function maskApiKey(key: string): string {
  const clean = (key || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export class CargoStore {
  private data: CargoData;

  constructor() {
    this.data = createDefaultData();
    this.load();
  }

  private load() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (!fs.existsSync(CARGO_FILE)) {
        this.save();
        return;
      }
      const raw = JSON.parse(fs.readFileSync(CARGO_FILE, 'utf-8')) as Partial<CargoData>;
      const def = createDefaultData();

      this.data = {
        config: {
          ...def.config,
          ...(raw.config || {}),
          groupKeywords:
            Array.isArray(raw.config?.groupKeywords) && raw.config.groupKeywords.length > 0
              ? raw.config.groupKeywords
              : def.config.groupKeywords,
          expressGroupKeywords:
            Array.isArray(raw.config?.expressGroupKeywords) && raw.config.expressGroupKeywords.length > 0
              ? raw.config.expressGroupKeywords
              : def.config.expressGroupKeywords,
          adminNames: Array.isArray(raw.config?.adminNames) ? raw.config.adminNames : [],
          seededDefaultAdmins: Array.isArray(raw.config?.seededDefaultAdmins)
            ? raw.config.seededDefaultAdmins
            : [],
          knownAdmins: Array.isArray(raw.config?.knownAdmins) ? raw.config.knownAdmins : [],
          expressKnownAdmins: Array.isArray(raw.config?.expressKnownAdmins) ? raw.config.expressKnownAdmins : [],
        },
        aiAccounts: def.aiAccounts.map((slot) => {
          const saved = raw.aiAccounts?.find((a) => a.id === slot.id);
          return saved ? { ...slot, ...saved } : slot;
        }),
        roster: Array.isArray(raw.roster)
          ? raw.roster.map((m: any) => ({
              ...m,
              channel: ['CARGO', 'EXPRESS', 'BOTH'].includes(m?.channel) ? m.channel : 'CARGO',
            }))
          : def.roster,
        shiftLogs: Array.isArray(raw.shiftLogs)
          ? raw.shiftLogs.map((s: any) => ({
              ...s,
              channel: s?.channel === 'EXPRESS' ? 'EXPRESS' : 'CARGO',
              dateStr:
                typeof s?.dateStr === 'string' && s.dateStr.trim()
                  ? s.dateStr
                  : typeof s?.timestamp === 'string' && s.timestamp.length >= 10
                  ? s.timestamp.slice(0, 10)
                  : getTodayMakassar(),
            }))
          : [],
        activityLogs: Array.isArray(raw.activityLogs) ? raw.activityLogs : [],
        repliedMsgIds: Array.isArray(raw.repliedMsgIds) ? raw.repliedMsgIds : [],
        repliedListHashes: Array.isArray(raw.repliedListHashes) ? raw.repliedListHashes : [],
        personPrices:
          raw.personPrices && typeof raw.personPrices === 'object' ? raw.personPrices : {},
        personLedger: Array.isArray(raw.personLedger) ? raw.personLedger : [],
      };

      // Seed admin whitelist bawaan sekali saja ke config lama tanpa menimpa kalau user hapus manual nanti
      const seededSet = new Set(
        (this.data.config.seededDefaultAdmins || []).map((s) => s.trim().toLowerCase())
      );
      const existingAdminsLower = new Set(
        (this.data.config.adminNames || []).map((s) => s.trim().toLowerCase())
      );
      let seededDirty = false;
      for (const defAdmin of DEFAULT_MANUAL_ADMINS) {
        const key = defAdmin.trim().toLowerCase();
        if (!seededSet.has(key)) {
          if (!existingAdminsLower.has(key)) {
            this.data.config.adminNames.push(defAdmin);
            existingAdminsLower.add(key);
          }
          this.data.config.seededDefaultAdmins = this.data.config.seededDefaultAdmins || [];
          this.data.config.seededDefaultAdmins.push(defAdmin);
          seededSet.add(key);
          seededDirty = true;
        }
      }
      if (seededDirty) {
        this.save();
      }
    } catch (err) {
      console.error('[CargoStore] Gagal memuat cargo.json:', err);
    }
  }

  public save() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(CARGO_FILE, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (err) {
      console.error('[CargoStore] Gagal menyimpan cargo.json:', err);
    }
  }

  public getConfig(): CargoConfig {
    return this.data.config;
  }

  public updateConfig(patch: Partial<CargoConfig>): CargoConfig {
    const c = this.data.config;
    if (typeof patch.enabled === 'boolean') c.enabled = patch.enabled;
    if (typeof patch.expressEnabled === 'boolean') c.expressEnabled = patch.expressEnabled;
    if (typeof patch.antiSuspicionEnabled === 'boolean') c.antiSuspicionEnabled = patch.antiSuspicionEnabled;
    if (typeof patch.adminOnlyStrict === 'boolean') c.adminOnlyStrict = patch.adminOnlyStrict;
    if (typeof patch.respectAnnounceLock === 'boolean') c.respectAnnounceLock = patch.respectAnnounceLock;
    if (Array.isArray(patch.groupKeywords)) {
      const cleaned = patch.groupKeywords.map((s) => String(s).trim()).filter(Boolean);
      c.groupKeywords = cleaned.length > 0 ? cleaned : ['JNT CARGO FL GUDANG LAYANA'];
    }
    if (Array.isArray(patch.expressGroupKeywords)) {
      const cleaned = patch.expressGroupKeywords.map((s) => String(s).trim()).filter(Boolean);
      c.expressGroupKeywords = cleaned.length > 0 ? cleaned : ['JNT EXPRESS FL TONDO'];
    }
    if (Array.isArray(patch.adminNames)) {
      c.adminNames = patch.adminNames.map((s) => String(s).trim()).filter(Boolean);
    }
    if (patch.pricePerPerson !== undefined && Number.isFinite(Number(patch.pricePerPerson))) {
      c.pricePerPerson = Math.max(0, Math.round(Number(patch.pricePerPerson)));
    }
    if (patch.maxShiftsPerDay !== undefined && Number.isFinite(Number(patch.maxShiftsPerDay))) {
      c.maxShiftsPerDay = Math.max(1, Math.min(5, Math.round(Number(patch.maxShiftsPerDay))));
    }
    if (patch.maxNamesPerReply !== undefined && Number.isFinite(Number(patch.maxNamesPerReply))) {
      c.maxNamesPerReply = Math.max(1, Math.min(20, Math.round(Number(patch.maxNamesPerReply))));
    }
    if (patch.activeRosterGroup && ['A', 'B', 'ALL'].includes(patch.activeRosterGroup)) {
      c.activeRosterGroup = patch.activeRosterGroup;
    }
    if (patch.rotationMode && ['MANUAL', 'AUTO_WEEKLY', 'ALTERNATE'].includes(patch.rotationMode)) {
      c.rotationMode = patch.rotationMode;
    }
    if (patch.typingDelayMinSec !== undefined && Number.isFinite(Number(patch.typingDelayMinSec))) {
      c.typingDelayMinSec = Math.max(1, Math.min(30, Math.round(Number(patch.typingDelayMinSec))));
    }
    if (patch.typingDelayMaxSec !== undefined && Number.isFinite(Number(patch.typingDelayMaxSec))) {
      c.typingDelayMaxSec = Math.max(c.typingDelayMinSec, Math.min(45, Math.round(Number(patch.typingDelayMaxSec))));
    }
    if (patch.replyFormat && ['COPY_LIST', 'NUMBERED', 'COMMA', 'SIMPLE'].includes(patch.replyFormat)) {
      c.replyFormat = patch.replyFormat;
    }
    if (typeof patch.replyPrefix === 'string') {
      c.replyPrefix = patch.replyPrefix.trim().slice(0, 80);
    }
    if (typeof patch.neverTakeAllSlots === 'boolean') {
      c.neverTakeAllSlots = patch.neverTakeAllSlots;
    }
    if (typeof patch.autoDisableAfterSend === 'boolean') {
      c.autoDisableAfterSend = patch.autoDisableAfterSend;
    }
    if (patch.cooldownMinutes !== undefined && Number.isFinite(Number(patch.cooldownMinutes))) {
      c.cooldownMinutes = Math.max(1, Math.min(720, Math.round(Number(patch.cooldownMinutes))));
    }
    if (patch.antiSuspicionCooldownMinutes !== undefined && Number.isFinite(Number(patch.antiSuspicionCooldownMinutes))) {
      c.antiSuspicionCooldownMinutes = Math.max(1, Math.min(240, Math.round(Number(patch.antiSuspicionCooldownMinutes))));
    }
    if (patch.aiMode && ['round_robin', 'fallback'].includes(patch.aiMode)) {
      c.aiMode = patch.aiMode;
    }
    this.save();
    return c;
  }

  public detectChannel(groupName: string): CargoChannel | null {
    if (!groupName) return null;
    const low = groupName.trim().toLowerCase();
    const isExpress = (this.data.config.expressGroupKeywords || []).some((kw) => {
      const k = kw.trim().toLowerCase();
      return k.length > 0 && low.includes(k);
    });
    if (isExpress) return 'EXPRESS';
    const isCargo = (this.data.config.groupKeywords || []).some((kw) => {
      const k = kw.trim().toLowerCase();
      return k.length > 0 && low.includes(k);
    });
    if (isCargo) return 'CARGO';
    return null;
  }

  public isCargoGroup(groupName: string): boolean {
    return this.detectChannel(groupName) !== null;
  }

  public updateGroupMetaSnapshot(info: {
    groupJid: string;
    subject: string;
    announceLocked: boolean;
    admins: CargoKnownAdmin[];
    channel?: CargoChannel;
  }) {
    const ch = info.channel || this.detectChannel(info.subject) || 'CARGO';
    if (ch === 'EXPRESS') {
      this.data.config.expressLastGroupJid = info.groupJid;
      this.data.config.expressLastGroupSubject = info.subject;
      this.data.config.expressLastAnnounceLocked = info.announceLocked;
      this.data.config.expressLastGroupCheckAt = new Date().toISOString();
      this.data.config.expressKnownAdmins = info.admins;
    } else {
      this.data.config.lastGroupJid = info.groupJid;
      this.data.config.lastGroupSubject = info.subject;
      this.data.config.lastAnnounceLocked = info.announceLocked;
      this.data.config.lastGroupCheckAt = new Date().toISOString();
      this.data.config.knownAdmins = info.admins;
    }
    this.save();
  }

  public isManualAdminMatch(senderName: string, combinedJid: string): boolean {
    const manual = this.data.config.adminNames || [];
    if (manual.length === 0) return false;
    const lowName = (senderName || '').toLowerCase();
    const jidClean = (combinedJid || '').toLowerCase();
    const jidDigits = jidClean.replace(/[^0-9,]/g, '');

    return manual.some((entry) => {
      const clean = entry.trim().toLowerCase();
      if (!clean) return false;
      if (lowName.includes(clean)) return true;

      const digits = entry.replace(/[^0-9]/g, '');
      if (digits.length < 6) return false;
      const variants = [digits];
      if (digits.startsWith('0')) variants.push('62' + digits.slice(1));
      else if (digits.startsWith('62')) variants.push('0' + digits.slice(2));

      return variants.some((v) => jidClean.includes(v) || jidDigits.includes(v));
    });
  }

  // --- AI ACCOUNTS (2x Gemini + 2x Grok) ---
  public getRawAiAccounts(): CargoAiAccount[] {
    return this.data.aiAccounts;
  }

  public getMaskedAiAccounts() {
    return this.data.aiAccounts.map((acc) => ({
      id: acc.id,
      provider: acc.provider,
      label: acc.label,
      hasKey: Boolean(acc.apiKey && acc.apiKey.trim().length > 5),
      maskedKey: maskApiKey(acc.apiKey),
      baseUrl: acc.baseUrl || '',
      model: acc.model,
      enabled: acc.enabled,
      requests: acc.requests,
      errors: acc.errors,
      lastUsedAt: acc.lastUsedAt,
      lastError: acc.lastError,
    }));
  }

  public updateAiAccount(
    id: string,
    patch: {
      label?: string;
      apiKey?: string;
      clearKey?: boolean;
      baseUrl?: string;
      model?: string;
      enabled?: boolean;
    }
  ): CargoAiAccount | null {
    const acc = this.data.aiAccounts.find((a) => a.id === id);
    if (!acc) return null;

    if (typeof patch.label === 'string' && patch.label.trim()) {
      acc.label = patch.label.trim().slice(0, 40);
    }
    if (patch.clearKey) {
      acc.apiKey = '';
      acc.lastError = null;
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      acc.apiKey = patch.apiKey.trim();
      acc.lastError = null;
    }
    if (typeof patch.baseUrl === 'string' && patch.baseUrl.trim()) {
      acc.baseUrl = patch.baseUrl.trim().replace(/\/+$/, '');
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      acc.model = patch.model.trim();
    }
    if (typeof patch.enabled === 'boolean') {
      acc.enabled = patch.enabled;
    }

    this.save();
    return acc;
  }

  public recordAiSuccess(id: string) {
    const acc = this.data.aiAccounts.find((a) => a.id === id);
    if (!acc) return;
    acc.requests += 1;
    acc.lastUsedAt = new Date().toISOString();
    acc.lastError = null;
    this.save();
  }

  public recordAiError(id: string, errMsg: string) {
    const acc = this.data.aiAccounts.find((a) => a.id === id);
    if (!acc) return;
    acc.errors += 1;
    acc.lastError = String(errMsg).slice(0, 200);
    this.save();
  }

  // --- ROSTER MANAGEMENT ---
  public getRoster(): CargoMember[] {
    return this.data.roster;
  }

  public addMember(input: {
    name: string;
    group: CargoRosterGroup;
    channel?: CargoMemberChannel;
    isSelf?: boolean;
    phone?: string;
    notes?: string;
    active?: boolean;
  }): CargoMember {
    const member: CargoMember = {
      id: 'cm_' + crypto.randomBytes(4).toString('hex'),
      name: input.name.trim(),
      group: ['A', 'B', 'CADANGAN'].includes(input.group) ? input.group : 'A',
      channel: input.channel && ['CARGO', 'EXPRESS', 'BOTH'].includes(input.channel) ? input.channel : 'CARGO',
      isSelf: Boolean(input.isSelf),
      active: input.active !== false,
      phone: input.phone?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      createdAt: new Date().toISOString(),
    };
    this.data.roster.push(member);
    this.save();
    return member;
  }

  public updateMember(id: string, patch: Partial<CargoMember>): CargoMember | null {
    const m = this.data.roster.find((x) => x.id === id);
    if (!m) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) m.name = patch.name.trim();
    if (patch.group && ['A', 'B', 'CADANGAN'].includes(patch.group)) m.group = patch.group;
    if (patch.channel && ['CARGO', 'EXPRESS', 'BOTH'].includes(patch.channel)) m.channel = patch.channel;
    if (typeof patch.isSelf === 'boolean') m.isSelf = patch.isSelf;
    if (typeof patch.active === 'boolean') m.active = patch.active;
    if (typeof patch.phone === 'string') m.phone = patch.phone.trim() || undefined;
    if (typeof patch.notes === 'string') m.notes = patch.notes.trim() || undefined;
    this.save();
    return m;
  }

  public deleteMember(id: string): boolean {
    const before = this.data.roster.length;
    this.data.roster = this.data.roster.filter((x) => x.id !== id);
    if (this.data.roster.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  /**
   * Menentukan kelompok aktif hari ini berdasarkan aturan rotasi anti-curiga:
   * - MANUAL: ikut setting activeRosterGroup
   * - AUTO_WEEKLY: 3 hari Kelompok A (Senin-Rabu), 4 hari Kelompok B (Kamis-Minggu)
   * - ALTERNATE: selang-seling hari ganjil/genap
   */
  public resolveActiveGroupForToday(): 'A' | 'B' | 'ALL' {
    const cfg = this.data.config;
    if (cfg.rotationMode === 'MANUAL') return cfg.activeRosterGroup;

    if (cfg.rotationMode === 'AUTO_WEEKLY') {
      const dow = getMakassarDayOfWeek(); // 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
      const hasA = this.data.roster.some((m) => m.group === 'A' && m.active);
      const hasB = this.data.roster.some((m) => m.group === 'B' && m.active);
      // 3 hari A (Senin, Selasa, Rabu), 4 hari B (Kamis, Jumat, Sabtu, Minggu)
      const preferred: 'A' | 'B' = dow >= 1 && dow <= 3 ? 'A' : 'B';
      if (preferred === 'A' && hasA) return 'A';
      if (preferred === 'B' && hasB) return 'B';
      return hasA ? 'A' : hasB ? 'B' : 'ALL';
    }

    // ALTERNATE
    const dayNum = parseInt(getTodayMakassar().split('-')[2] || '1', 10);
    const hasA = this.data.roster.some((m) => m.group === 'A' && m.active);
    const hasB = this.data.roster.some((m) => m.group === 'B' && m.active);
    const preferred: 'A' | 'B' = dayNum % 2 === 1 ? 'A' : 'B';
    if (preferred === 'A' && hasA) return 'A';
    if (preferred === 'B' && hasB) return 'B';
    return hasA ? 'A' : hasB ? 'B' : 'ALL';
  }

  public getTargetNamesForToday(channel: CargoChannel = 'CARGO'): {
    rosterGroup: 'A' | 'B' | 'ALL';
    channel: CargoChannel;
    members: CargoMember[];
  } {
    const group = this.resolveActiveGroupForToday();
    const activeMembers = this.data.roster.filter((m) => {
      if (!m.active) return false;
      const mc = m.channel || 'CARGO';
      return mc === 'BOTH' || mc === channel;
    });
    const filtered =
      group === 'ALL'
        ? activeMembers
        : activeMembers.filter((m) => m.group === group);
    // Khusus Express: jika di kelompok rotasi hari ini kosong, ambil semua yang aktif untuk Express
    const pool = filtered.length > 0 || channel === 'CARGO' ? filtered : activeMembers;
    const finalList = pool.slice(0, this.data.config.maxNamesPerReply);
    return { rosterGroup: group, channel, members: finalList };
  }

  // --- SHIFT & DEDUP ---
  public hasRepliedMessage(msgId?: string): boolean {
    if (!msgId) return false;
    return this.data.repliedMsgIds.includes(msgId);
  }

  public markRepliedMessage(msgId?: string) {
    if (!msgId) return;
    if (!this.data.repliedMsgIds.includes(msgId)) {
      this.data.repliedMsgIds.push(msgId);
      if (this.data.repliedMsgIds.length > 500) {
        this.data.repliedMsgIds = this.data.repliedMsgIds.slice(-500);
      }
      this.save();
    }
  }

  /**
   * Cek apakah konten list yang sama persis sudah pernah dibalas dalam 6 jam terakhir
   * (mencegah kirim ulang walaupun msgId berbeda akibat forward/retry WA).
   */
  public hasRepliedListContent(text: string, maxAgeHours = 6): boolean {
    if (!text || text.trim().length < 10) return false;
    const hash = computeListFingerprint(text);
    const cutoffMs = Date.now() - maxAgeHours * 60 * 60 * 1000;
    return (this.data.repliedListHashes || []).some(
      (item) => item.hash === hash && new Date(item.sentAt).getTime() >= cutoffMs
    );
  }

  public markRepliedListContent(text: string) {
    if (!text || text.trim().length < 10) return;
    const hash = computeListFingerprint(text);
    const nowIso = new Date().toISOString();
    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    const cleaned = (this.data.repliedListHashes || []).filter(
      (item) => item.hash !== hash && new Date(item.sentAt).getTime() >= cutoffMs
    );
    cleaned.push({ hash, sentAt: nowIso });
    this.data.repliedListHashes = cleaned.slice(-200);
    this.save();
  }

  public getShiftsCountToday(channel?: CargoChannel): number {
    const today = getTodayMakassar();
    return this.data.shiftLogs.filter((s) => {
      if (s.dateStr !== today) return false;
      if (channel && (s.channel || 'CARGO') !== channel) return false;
      return s.status === 'TERKIRIM' || s.status === 'TERKONFIRMASI' || s.status === 'LUNAS';
    }).length;
  }

  public canReplyNow(channel: CargoChannel = 'CARGO'): { ok: boolean; reason?: string } {
    const cfg = this.data.config;
    const todayCount = this.getShiftsCountToday(channel);
    if (todayCount >= cfg.maxShiftsPerDay) {
      return {
        ok: false,
        reason: `Batas ${cfg.maxShiftsPerDay} shift/hari untuk ${channel} sudah tercapai (${todayCount}/${cfg.maxShiftsPerDay})`,
      };
    }

    const lastAt = channel === 'EXPRESS' ? cfg.expressLastReplyAt : cfg.lastReplyAt;
    if (lastAt) {
      const elapsedMin = (Date.now() - new Date(lastAt).getTime()) / 60000;
      if (elapsedMin < cfg.cooldownMinutes) {
        return {
          ok: false,
          reason: `Cooldown ${channel} aktif (${Math.ceil(cfg.cooldownMinutes - elapsedMin)} menit lagi)`,
        };
      }
    }

    return { ok: true };
  }

  public canSendAntiSuspicionReply(): boolean {
    const cfg = this.data.config;
    if (!cfg.antiSuspicionEnabled) return false;
    if (!cfg.lastAntiSuspicionAt) return true;
    const elapsedMin = (Date.now() - new Date(cfg.lastAntiSuspicionAt).getTime()) / 60000;
    return elapsedMin >= cfg.antiSuspicionCooldownMinutes;
  }

  public recordAntiSuspicionSent() {
    this.data.config.lastAntiSuspicionAt = new Date().toISOString();
    this.save();
  }

  public addShiftLog(input: Omit<CargoShiftLog, 'id' | 'dateStr' | 'timestamp'> & { dateStr?: string }): CargoShiftLog {
    const nowIso = new Date().toISOString();
    const { dateStr: inputDate, ...rest } = input;
    const log: CargoShiftLog = {
      ...rest,
      id: 'cs_' + crypto.randomBytes(4).toString('hex'),
      dateStr: typeof inputDate === 'string' && inputDate.trim() ? inputDate.trim() : getTodayMakassar(),
      timestamp: nowIso,
    };
    this.data.shiftLogs.unshift(log);
    if (this.data.shiftLogs.length > 500) {
      this.data.shiftLogs = this.data.shiftLogs.slice(0, 500);
    }
    if (log.status === 'TERKIRIM') {
      if ((log.channel || 'CARGO') === 'EXPRESS') {
        this.data.config.expressLastReplyAt = log.timestamp;
      } else {
        this.data.config.lastReplyAt = log.timestamp;
      }
    }
    this.save();
    return log;
  }

  public updateShiftStatus(
    id: string,
    status: CargoShiftStatus,
    notes?: string,
    paidNames?: string[]
  ): CargoShiftLog | null {
    const log = this.data.shiftLogs.find((s) => s.id === id);
    if (!log) return null;
    log.status = status;
    if (Array.isArray(paidNames)) {
      log.paidNames = paidNames;
    } else if (status === 'LUNAS') {
      log.paidNames = [...(log.names || [])];
    } else if (status === 'TERKIRIM' || status === 'TERKONFIRMASI') {
      log.paidNames = [];
    }
    if (notes !== undefined) log.notes = notes;
    this.save();
    return log;
  }

  /** Tandai 1 nama pekerja sebagai sudah membayar pada shift ini; otomatis LUNAS jika semua nama sudah bayar. */
  public markPersonPaidInShift(id: string, personName: string, paid = true): CargoShiftLog | null {
    const log = this.data.shiftLogs.find((s) => s.id === id);
    if (!log) return null;
    if (!applyPersonPaidToShift(log, personName, paid)) return null;
    this.save();
    return log;
  }

  /** Hapus 1 nama pekerja dari shift ini & hitung ulang totalAmount; hapus shift jika kosong */
  public removePersonFromShift(
    id: string,
    personName: string
  ): { ok: boolean; deletedShift: boolean; shift?: CargoShiftLog } {
    const log = this.data.shiftLogs.find((s) => s.id === id);
    if (!log) return { ok: false, deletedShift: false };
    const res = removePersonFromShiftLog(log, personName);
    if (!res.changed) return { ok: false, deletedShift: false };
    if (res.isEmpty) {
      this.data.shiftLogs = this.data.shiftLogs.filter((s) => s.id !== id);
      this.save();
      return { ok: true, deletedShift: true };
    }
    this.save();
    return { ok: true, deletedShift: false, shift: log };
  }

  /** Edit nominal bayaran 1 pekerja pada shift ini & hitung ulang totalAmount otomatis */
  public updateShiftPersonAmount(
    id: string,
    personName: string,
    amount: number,
    paid?: boolean
  ): CargoShiftLog | null {
    const log = this.data.shiftLogs.find((s) => s.id === id);
    if (!log) return null;
    if (!applyPersonAmountToShift(log, personName, amount, paid)) return null;
    this.save();
    return log;
  }

  // --- TARIF KHUSUS PER ORANG & LEDGER UTANG/BAYARAN ---
  public getPersonPrices(): Record<string, number> {
    return this.data.personPrices || {};
  }

  public getPriceForPerson(name: string, basePrice?: number): number {
    const key = String(name || '').trim().toLowerCase();
    const map = this.data.personPrices || {};
    if (key && Object.prototype.hasOwnProperty.call(map, key)) {
      const val = Number(map[key]);
      if (Number.isFinite(val) && val >= 0) return Math.round(val);
    }
    return Math.max(0, Math.round(Number(basePrice ?? this.data.config.pricePerPerson) || 0));
  }

  public calculateShiftPricing(
    names: string[],
    basePrice?: number
  ): { totalAmount: number; personAmounts: Record<string, number> } {
    const personAmounts: Record<string, number> = {};
    let totalAmount = 0;
    for (const raw of names) {
      const key = String(raw || '').trim().toLowerCase();
      if (!key) continue;
      const amt = this.getPriceForPerson(raw, basePrice);
      personAmounts[key] = amt;
      totalAmount += amt;
    }
    return { totalAmount, personAmounts };
  }

  public setPersonPrice(personName: string, price: number | null): Record<string, number> {
    const key = String(personName || '').trim().toLowerCase();
    if (!key) return this.getPersonPrices();
    this.data.personPrices = this.data.personPrices || {};
    if (price === null || !Number.isFinite(price) || price < 0) {
      delete this.data.personPrices[key];
    } else {
      this.data.personPrices[key] = Math.round(price);
    }
    this.save();
    return this.getPersonPrices();
  }

  public setPersonPricesMap(nextMap: Record<string, number>): Record<string, number> {
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(nextMap || {})) {
      const key = k.trim().toLowerCase();
      const num = Number(v);
      if (key && Number.isFinite(num) && num >= 0) {
        clean[key] = Math.round(num);
      }
    }
    this.data.personPrices = clean;
    this.save();
    return this.data.personPrices;
  }

  public getLedger(): CargoPersonLedgerEntry[] {
    return this.data.personLedger || [];
  }

  public addLedgerEntry(input: {
    personName: string;
    type: 'DEBT' | 'PAYMENT';
    amount: number;
    notes?: string;
    dateStr?: string;
    instanceId?: string;
  }): CargoPersonLedgerEntry {
    const entry: CargoPersonLedgerEntry = {
      id: 'cl_' + crypto.randomBytes(4).toString('hex'),
      dateStr:
        typeof input.dateStr === 'string' && input.dateStr.trim()
          ? input.dateStr.trim()
          : getTodayMakassar(),
      timestamp: new Date().toISOString(),
      personName: input.personName.trim(),
      type: input.type === 'PAYMENT' ? 'PAYMENT' : 'DEBT',
      amount: Math.max(0, Math.round(Number(input.amount) || 0)),
      notes: input.notes?.trim() || undefined,
      instanceId: input.instanceId?.trim() || undefined,
    };
    this.data.personLedger = this.data.personLedger || [];
    this.data.personLedger.unshift(entry);
    if (this.data.personLedger.length > 500) {
      this.data.personLedger = this.data.personLedger.slice(0, 500);
    }
    this.save();
    return entry;
  }

  public updateLedgerEntry(
    id: string,
    patch: {
      personName?: string;
      type?: 'DEBT' | 'PAYMENT';
      amount?: number;
      notes?: string;
      dateStr?: string;
    }
  ): CargoPersonLedgerEntry | null {
    const entry = (this.data.personLedger || []).find((e) => e.id === id);
    if (!entry) return null;
    if (typeof patch.personName === 'string' && patch.personName.trim()) {
      entry.personName = patch.personName.trim();
    }
    if (patch.type === 'DEBT' || patch.type === 'PAYMENT') {
      entry.type = patch.type;
    }
    if (patch.amount !== undefined && Number.isFinite(Number(patch.amount)) && Number(patch.amount) > 0) {
      entry.amount = Math.round(Number(patch.amount));
    }
    if (typeof patch.notes === 'string') {
      entry.notes = patch.notes.trim() || undefined;
    }
    if (typeof patch.dateStr === 'string' && patch.dateStr.trim()) {
      entry.dateStr = patch.dateStr.trim();
    }
    this.save();
    return entry;
  }

  public deleteLedgerEntry(id: string): boolean {
    const before = (this.data.personLedger || []).length;
    this.data.personLedger = (this.data.personLedger || []).filter((e) => e.id !== id);
    if (this.data.personLedger.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  public deleteShiftLog(id: string): boolean {
    const before = this.data.shiftLogs.length;
    this.data.shiftLogs = this.data.shiftLogs.filter((s) => s.id !== id);
    if (this.data.shiftLogs.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  public getShiftLogs(): CargoShiftLog[] {
    return this.data.shiftLogs;
  }

  // --- ACTIVITY LOGS ---
  public addActivity(
    level: 'info' | 'success' | 'warn' | 'error',
    event: string,
    detail: string,
    sender?: string
  ) {
    this.data.activityLogs.unshift({
      id: 'ca_' + crypto.randomBytes(3).toString('hex'),
      timestamp: new Date().toISOString(),
      level,
      event,
      detail: detail.slice(0, 320),
      sender,
    });
    if (this.data.activityLogs.length > 60) {
      this.data.activityLogs = this.data.activityLogs.slice(0, 60);
    }
    this.save();
  }

  public getActivityLogs(): CargoActivityLog[] {
    return this.data.activityLogs;
  }

  public clearActivityLogs() {
    this.data.activityLogs = [];
    this.save();
  }

  // --- REVENUE & STATS ---
  public getStats() {
    const today = getTodayMakassar();
    const nowMs = Date.now();
    const weekAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    const monthPrefix = today.slice(0, 7);

    const billableStatuses: CargoShiftStatus[] = ['TERKIRIM', 'TERKONFIRMASI', 'LUNAS'];
    let todayIncome = 0;
    let weekIncome = 0;
    let monthIncome = 0;
    let paidIncome = 0;
    let pendingIncome = 0;
    let totalShifts = 0;
    let todayShifts = 0;

    let allTimeIncome = 0;
    let paidShiftIncome = 0;
    let totalDebts = 0;
    let totalPayments = 0;

    for (const s of this.data.shiftLogs) {
      if (!billableStatuses.includes(s.status)) continue;
      totalShifts += 1;
      const amt = Number(s.totalAmount) || 0;
      const ts = new Date(s.timestamp).getTime();
      const dateStr =
        typeof s.dateStr === 'string' && s.dateStr
          ? s.dateStr
          : typeof s.timestamp === 'string' && s.timestamp.length >= 10
          ? s.timestamp.slice(0, 10)
          : '';

      allTimeIncome += amt;
      if (dateStr === today) {
        todayIncome += amt;
        todayShifts += 1;
      }
      if (ts >= weekAgoMs) weekIncome += amt;
      if (dateStr.startsWith(monthPrefix)) monthIncome += amt;

      const breakdown = getShiftPaymentBreakdown(s);
      paidShiftIncome += breakdown.paidAmount;
    }

    for (const l of this.data.personLedger || []) {
      const amt = Number(l.amount) || 0;
      if (amt <= 0) continue;
      if (l.type === 'DEBT') {
        totalDebts += amt;
        const ts = new Date(l.timestamp).getTime();
        const dateStr = l.dateStr || (l.timestamp || '').slice(0, 10);
        if (dateStr === today) todayIncome += amt;
        if (ts >= weekAgoMs) weekIncome += amt;
        if (dateStr.startsWith(monthPrefix)) monthIncome += amt;
      } else if (l.type === 'PAYMENT') {
        totalPayments += amt;
      }
    }

    const totalCharge = allTimeIncome + totalDebts;
    paidIncome = Math.min(totalCharge, paidShiftIncome + totalPayments);
    pendingIncome = Math.max(0, totalCharge - (paidShiftIncome + totalPayments));

    const activeCargo = this.getTargetNamesForToday('CARGO');
    const activeExpress = this.getTargetNamesForToday('EXPRESS');
    const todayCargoShifts = this.getShiftsCountToday('CARGO');
    const todayExpressShifts = this.getShiftsCountToday('EXPRESS');
    const potentialDaily =
      this.calculateShiftPricing(activeCargo.members.map((m) => m.name)).totalAmount +
      this.calculateShiftPricing(activeExpress.members.map((m) => m.name)).totalAmount;
    const potentialMonthly = potentialDaily * 30;

    return {
      todayStr: today,
      todayIncome,
      weekIncome,
      monthIncome,
      paidIncome,
      pendingIncome,
      totalShifts,
      todayShifts,
      todayCargoShifts,
      todayExpressShifts,
      maxShiftsPerDay: this.data.config.maxShiftsPerDay,
      activeRosterGroup: activeCargo.rosterGroup,
      activeMemberCount: activeCargo.members.length,
      activeMemberNames: activeCargo.members.map((m) => m.name),
      expressMemberCount: activeExpress.members.length,
      expressMemberNames: activeExpress.members.map((m) => m.name),
      potentialDaily,
      potentialMonthly,
    };
  }

  public getDashboardState() {
    return {
      config: this.data.config,
      stats: this.getStats(),
      aiAccounts: this.getMaskedAiAccounts(),
      roster: this.data.roster,
      shiftLogs: this.data.shiftLogs.slice(0, 80),
      activityLogs: this.data.activityLogs.slice(0, 50),
      personPrices: this.data.personPrices || {},
      personLedger: (this.data.personLedger || []).slice(0, 120),
    };
  }
}

export const cargoStore = new CargoStore();
