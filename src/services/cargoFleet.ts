import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { config } from '../config/env.js';
import {
  applyPersonPaidToShift,
  cargoStore,
  CargoChannel,
  CargoData,
  CargoMember,
  CargoShiftLog,
  CargoShiftStatus,
  getShiftPaymentBreakdown,
  getTodayMakassar,
} from '../storage/cargoStore.js';
import { cargoAiService } from './cargoAi.js';

export interface CargoFleetInstanceDescriptor {
  id: string;
  name: string;
  port: number;
  dataDir: string;
  password: string;
  isCurrent: boolean;
}

export interface CargoFleetInstanceSummary {
  id: string;
  name: string;
  port: number;
  isCurrent: boolean;
  hasData: boolean;
  cargoEnabled: boolean;
  expressEnabled: boolean;
  pricePerPerson: number;
  todayIncome: number;
  weekIncome: number;
  monthIncome: number;
  allTimeIncome: number;
  paidIncome: number;
  pendingIncome: number;
  todayShifts: number;
  todayCargoShifts: number;
  todayExpressShifts: number;
  totalShifts: number;
  potentialDaily: number;
  activeCargoNames: string[];
  activeExpressNames: string[];
}

export interface CargoPersonAccountMetrics {
  cargoCount: number;
  expressCount: number;
  totalShifts: number;
  todayAmount: number;
  todayCount: number;
  weekAmount: number;
  weekCount: number;
  monthAmount: number;
  monthCount: number;
  allTimeAmount: number;
  paidAmount: number;
  pendingAmount: number;
}

export interface CargoPersonProfitSummary extends CargoPersonAccountMetrics {
  key: string;
  name: string;
  accounts: string[];
  byAccount: Record<string, CargoPersonAccountMetrics>;
  lastDateStr: string;
  lastChannel: CargoChannel;
  lastAccount: string;
}

export interface CargoFleetShiftEntry extends CargoShiftLog {
  instanceId: string;
  instanceName: string;
  instancePort: number;
  paidAmount: number;
  pendingAmount: number;
}

export interface CargoFleetOverview {
  todayStr: string;
  instances: CargoFleetInstanceSummary[];
  totals: {
    todayIncome: number;
    weekIncome: number;
    monthIncome: number;
    allTimeIncome: number;
    paidIncome: number;
    pendingIncome: number;
    potentialDaily: number;
    potentialMonthly: number;
    todayShifts: number;
    todayCargoShifts: number;
    todayExpressShifts: number;
    totalShifts: number;
    accountCount: number;
  };
  perPerson: CargoPersonProfitSummary[];
  shifts: CargoFleetShiftEntry[];
}

const BILLABLE_STATUSES: CargoShiftStatus[] = ['TERKIRIM', 'TERKONFIRMASI', 'LUNAS'];
const instanceTokenCache = new Map<string, string>();

function parseSimpleEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    if (!fs.existsSync(filePath)) return out;
    const raw = fs.readFileSync(filePath, 'utf-8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    // Abaikan file env yang gagal dibaca
  }
  return out;
}

function getMakassarDayOfWeek(): number {
  try {
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Makassar',
      weekday: 'short',
    }).format(new Date());
    const map: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return map[weekday] ?? new Date().getDay();
  } catch {
    return new Date().getDay();
  }
}

function getActiveRosterNamesForData(
  data: Partial<CargoData>,
  channel: CargoChannel,
  todayStr: string
): string[] {
  const cfg = (data.config || {}) as Partial<CargoData['config']>;
  const roster = Array.isArray(data.roster) ? data.roster : [];
  const activeMembers = roster.filter((m: CargoMember) => {
    if (!m.active) return false;
    const mc = m.channel || 'CARGO';
    return mc === 'BOTH' || mc === channel;
  });

  let group: 'A' | 'B' | 'ALL' = cfg.activeRosterGroup || 'A';
  if (cfg.rotationMode === 'AUTO_WEEKLY') {
    const dow = getMakassarDayOfWeek();
    const hasA = roster.some((m) => m.group === 'A' && m.active);
    const hasB = roster.some((m) => m.group === 'B' && m.active);
    const preferred: 'A' | 'B' = dow >= 1 && dow <= 3 ? 'A' : 'B';
    group = preferred === 'A' && hasA ? 'A' : preferred === 'B' && hasB ? 'B' : hasA ? 'A' : hasB ? 'B' : 'ALL';
  } else if (cfg.rotationMode === 'ALTERNATE') {
    const dayNum = parseInt(todayStr.split('-')[2] || '1', 10);
    const hasA = roster.some((m) => m.group === 'A' && m.active);
    const hasB = roster.some((m) => m.group === 'B' && m.active);
    const preferred: 'A' | 'B' = dayNum % 2 === 1 ? 'A' : 'B';
    group = preferred === 'A' && hasA ? 'A' : preferred === 'B' && hasB ? 'B' : hasA ? 'A' : hasB ? 'B' : 'ALL';
  }

  const filtered = group === 'ALL' ? activeMembers : activeMembers.filter((m) => m.group === group);
  const pool = filtered.length > 0 || channel === 'CARGO' ? filtered : activeMembers;
  const maxNames = Math.max(1, Number(cfg.maxNamesPerReply) || 5);
  return pool.slice(0, maxNames).map((m) => m.name);
}

class CargoFleetService {
  public discoverInstances(): CargoFleetInstanceDescriptor[] {
    const cwd = process.cwd();
    const byDir = new Map<string, CargoFleetInstanceDescriptor>();

    const currentDir = path.resolve(config.instance.dataDir);
    byDir.set(currentDir, {
      id: this.slugId(config.instance.name || 'utama'),
      name: config.instance.name || 'Utama',
      port: config.dashboard.port,
      dataDir: currentDir,
      password: config.dashboard.password,
      isCurrent: true,
    });

    // Bawaan worker resmi (Adik, Yusril, Tazka)
    const defaults: Array<{ id: string; name: string; port: number; dir: string; envFile: string }> = [
      { id: 'adik', name: 'Adik', port: 3001, dir: 'data-adik', envFile: '.env.adik' },
      { id: 'yusril', name: 'Yusril', port: 3002, dir: 'data-yusril', envFile: '.env.yusril' },
      { id: 'tazka', name: 'Tazka', port: 3003, dir: 'data-tazka', envFile: '.env.tazka' },
    ];

    for (const def of defaults) {
      const parsedEnv = parseSimpleEnvFile(path.join(cwd, def.envFile));
      const resolvedDir = path.resolve(cwd, parsedEnv.DATA_DIR || def.dir);
      if (byDir.has(resolvedDir)) continue;
      // Hanya sertakan kalau .env.<nama> atau data-<nama> memang ada di server
      const exists = fs.existsSync(path.join(cwd, def.envFile)) || fs.existsSync(resolvedDir);
      if (!exists) continue;
      const name = (parsedEnv.INSTANCE_NAME || def.name).trim();
      byDir.set(resolvedDir, {
        id: this.slugId(name) || def.id,
        name,
        port: parseInt(parsedEnv.DASHBOARD_PORT || String(def.port), 10) || def.port,
        dataDir: resolvedDir,
        password: parsedEnv.DASHBOARD_PASSWORD || config.dashboard.password,
        isCurrent: false,
      });
    }

    // Auto-discover file .env.* tambahan jika nanti ada worker baru
    try {
      const files = fs.readdirSync(cwd);
      for (const f of files) {
        if (!f.startsWith('.env.') || f.endsWith('.example') || f.includes('backup')) continue;
        const parsed = parseSimpleEnvFile(path.join(cwd, f));
        if (!parsed.DATA_DIR) continue;
        const resolvedDir = path.resolve(cwd, parsed.DATA_DIR);
        if (byDir.has(resolvedDir)) continue;
        const fallbackName = f.replace(/^\.env\./, '');
        const name = (parsed.INSTANCE_NAME || fallbackName).trim();
        byDir.set(resolvedDir, {
          id: this.slugId(name),
          name,
          port: parseInt(parsed.DASHBOARD_PORT || '3000', 10) || 3000,
          dataDir: resolvedDir,
          password: parsed.DASHBOARD_PASSWORD || config.dashboard.password,
          isCurrent: false,
        });
      }
    } catch {
      // Abaikan jika gagal scan cwd
    }

    return Array.from(byDir.values()).sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return a.port - b.port;
    });
  }

  private slugId(raw: string): string {
    return String(raw || 'worker')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'worker';
  }

  private readInstanceData(inst: CargoFleetInstanceDescriptor): { exists: boolean; data: Partial<CargoData> } {
    if (inst.isCurrent) {
      return {
        exists: true,
        data: {
          config: cargoStore.getConfig(),
          roster: cargoStore.getRoster(),
          shiftLogs: cargoStore.getShiftLogs(),
        },
      };
    }

    const filePath = path.join(inst.dataDir, 'cargo.json');
    if (!fs.existsSync(filePath)) {
      return { exists: false, data: {} };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<CargoData>;
      return { exists: true, data: parsed || {} };
    } catch {
      return { exists: false, data: {} };
    }
  }

  public getOverview(): CargoFleetOverview {
    const today = getTodayMakassar();
    const nowMs = Date.now();
    const weekAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    const monthPrefix = today.slice(0, 7);

    const descriptors = this.discoverInstances();
    const instances: CargoFleetInstanceSummary[] = [];
    const personMap = new Map<string, CargoPersonProfitSummary>();
    const allShifts: CargoFleetShiftEntry[] = [];

    let totalTodayIncome = 0;
    let totalWeekIncome = 0;
    let totalMonthIncome = 0;
    let totalAllTimeIncome = 0;
    let totalPaidIncome = 0;
    let totalPendingIncome = 0;
    let totalPotentialDaily = 0;
    let totalTodayShifts = 0;
    let totalTodayCargoShifts = 0;
    let totalTodayExpressShifts = 0;
    let totalShiftsAll = 0;

    for (const inst of descriptors) {
      const { exists, data } = this.readInstanceData(inst);
      const cfg = (data.config || {}) as Partial<CargoData['config']>;
      const rawShifts = Array.isArray(data.shiftLogs) ? data.shiftLogs : [];

      let todayIncome = 0;
      let weekIncome = 0;
      let monthIncome = 0;
      let allTimeIncome = 0;
      let paidIncome = 0;
      let pendingIncome = 0;
      let todayShifts = 0;
      let todayCargoShifts = 0;
      let todayExpressShifts = 0;
      let billableShiftCount = 0;

      for (const s of rawShifts) {
        const ch: CargoChannel = s.channel === 'EXPRESS' ? 'EXPRESS' : 'CARGO';
        const breakdown = getShiftPaymentBreakdown(s);

        allShifts.push({
          ...s,
          channel: ch,
          instanceId: inst.id,
          instanceName: inst.name,
          instancePort: inst.port,
          paidAmount: breakdown.paidAmount,
          pendingAmount: breakdown.pendingAmount,
        });

        if (!BILLABLE_STATUSES.includes(s.status)) continue;
        billableShiftCount += 1;

        const amt = Number(s.totalAmount) || 0;
        const ts = new Date(s.timestamp).getTime();
        const dateStr =
          typeof s.dateStr === 'string' && s.dateStr
            ? s.dateStr
            : typeof s.timestamp === 'string' && s.timestamp.length >= 10
            ? s.timestamp.slice(0, 10)
            : '';

        const isToday = dateStr === today;
        const isWeek = Number.isFinite(ts) && ts >= weekAgoMs;
        const isMonth = dateStr.startsWith(monthPrefix);

        allTimeIncome += amt;
        if (isToday) {
          todayIncome += amt;
          todayShifts += 1;
          if (ch === 'EXPRESS') todayExpressShifts += 1;
          else todayCargoShifts += 1;
        }
        if (isWeek) weekIncome += amt;
        if (isMonth) monthIncome += amt;

        paidIncome += breakdown.paidAmount;
        pendingIncome += breakdown.pendingAmount;

        // Agregasi keuntungan per nama orang
        const names = Array.isArray(s.names) ? s.names : [];
        names.forEach((rawName, idx) => {
          const cleanName = String(rawName || '').trim();
          if (!cleanName) return;
          const key = cleanName.toLowerCase();
          // Bagikan sisa pembulatan (jika ada) ke item pertama agar total per-orang = total shift
          const share =
            names.length > 0
              ? idx === 0
                ? amt - breakdown.unitAmount * (names.length - 1)
                : breakdown.unitAmount
              : 0;
          const isPersonPaid = s.status === 'LUNAS' || breakdown.paidSet.has(key);

          let entry = personMap.get(key);
          if (!entry) {
            entry = {
              key,
              name: cleanName,
              accounts: [inst.name],
              byAccount: {},
              cargoCount: 0,
              expressCount: 0,
              totalShifts: 0,
              todayAmount: 0,
              todayCount: 0,
              weekAmount: 0,
              weekCount: 0,
              monthAmount: 0,
              monthCount: 0,
              allTimeAmount: 0,
              paidAmount: 0,
              pendingAmount: 0,
              lastDateStr: dateStr,
              lastChannel: ch,
              lastAccount: inst.name,
            };
            personMap.set(key, entry);
          }

          if (!entry.accounts.includes(inst.name)) {
            entry.accounts.push(inst.name);
          }
          if (!entry.byAccount[inst.id]) {
            entry.byAccount[inst.id] = {
              cargoCount: 0,
              expressCount: 0,
              totalShifts: 0,
              todayAmount: 0,
              todayCount: 0,
              weekAmount: 0,
              weekCount: 0,
              monthAmount: 0,
              monthCount: 0,
              allTimeAmount: 0,
              paidAmount: 0,
              pendingAmount: 0,
            };
          }

          const addToMetrics = (m: CargoPersonAccountMetrics) => {
            if (ch === 'EXPRESS') m.expressCount += 1;
            else m.cargoCount += 1;
            m.totalShifts += 1;
            if (isToday) {
              m.todayAmount += share;
              m.todayCount += 1;
            }
            if (isWeek) {
              m.weekAmount += share;
              m.weekCount += 1;
            }
            if (isMonth) {
              m.monthAmount += share;
              m.monthCount += 1;
            }
            m.allTimeAmount += share;
            if (isPersonPaid) m.paidAmount += share;
            else m.pendingAmount += share;
          };

          addToMetrics(entry);
          addToMetrics(entry.byAccount[inst.id]);

          if (dateStr > entry.lastDateStr) {
            entry.lastDateStr = dateStr;
            entry.lastChannel = ch;
            entry.lastAccount = inst.name;
          }
        });
      }

      const activeCargoNames = exists ? getActiveRosterNamesForData(data, 'CARGO', today) : [];
      const activeExpressNames = exists ? getActiveRosterNamesForData(data, 'EXPRESS', today) : [];
      const pricePerPerson = Number(cfg.pricePerPerson ?? 7000);
      const potentialDaily = (activeCargoNames.length + activeExpressNames.length) * pricePerPerson;

      instances.push({
        id: inst.id,
        name: inst.name,
        port: inst.port,
        isCurrent: inst.isCurrent,
        hasData: exists,
        cargoEnabled: Boolean(cfg.enabled),
        expressEnabled: Boolean(cfg.expressEnabled),
        pricePerPerson,
        todayIncome,
        weekIncome,
        monthIncome,
        allTimeIncome,
        paidIncome,
        pendingIncome,
        todayShifts,
        todayCargoShifts,
        todayExpressShifts,
        totalShifts: billableShiftCount,
        potentialDaily,
        activeCargoNames,
        activeExpressNames,
      });

      totalTodayIncome += todayIncome;
      totalWeekIncome += weekIncome;
      totalMonthIncome += monthIncome;
      totalAllTimeIncome += allTimeIncome;
      totalPaidIncome += paidIncome;
      totalPendingIncome += pendingIncome;
      totalPotentialDaily += potentialDaily;
      totalTodayShifts += todayShifts;
      totalTodayCargoShifts += todayCargoShifts;
      totalTodayExpressShifts += todayExpressShifts;
      totalShiftsAll += billableShiftCount;
    }

    const perPerson = Array.from(personMap.values()).sort((a, b) => {
      if (b.pendingAmount !== a.pendingAmount) return b.pendingAmount - a.pendingAmount;
      if (b.monthAmount !== a.monthAmount) return b.monthAmount - a.monthAmount;
      if (b.allTimeAmount !== a.allTimeAmount) return b.allTimeAmount - a.allTimeAmount;
      return a.name.localeCompare(b.name, 'id-ID');
    });

    allShifts.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return {
      todayStr: today,
      instances,
      totals: {
        todayIncome: totalTodayIncome,
        weekIncome: totalWeekIncome,
        monthIncome: totalMonthIncome,
        allTimeIncome: totalAllTimeIncome,
        paidIncome: totalPaidIncome,
        pendingIncome: totalPendingIncome,
        potentialDaily: totalPotentialDaily,
        potentialMonthly: totalPotentialDaily * 30,
        todayShifts: totalTodayShifts,
        todayCargoShifts: totalTodayCargoShifts,
        todayExpressShifts: totalTodayExpressShifts,
        totalShifts: totalShiftsAll,
        accountCount: instances.length,
      },
      perPerson,
      shifts: allShifts.slice(0, 150),
    };
  }

  private findInstance(instanceId?: string): CargoFleetInstanceDescriptor | undefined {
    const list = this.discoverInstances();
    if (!instanceId) return list.find((x) => x.isCurrent) || list[0];
    return list.find((x) => x.id === instanceId) || list.find((x) => x.isCurrent);
  }

  private async loginWorker(inst: CargoFleetInstanceDescriptor): Promise<string | null> {
    try {
      const res = await fetch(`http://127.0.0.1:${inst.port}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: inst.password }),
      });
      if (!res.ok) return null;
      const setCookie = res.headers.get('set-cookie') || '';
      const m = setCookie.match(/wa_dash_token=([^;]+)/);
      if (m) {
        instanceTokenCache.set(inst.id, m[1]);
        return m[1];
      }
    } catch {
      return null;
    }
    return null;
  }

  private async callWorkerApi(
    inst: CargoFleetInstanceDescriptor,
    method: 'POST' | 'DELETE',
    apiPath: string,
    body?: any
  ): Promise<{ reached: boolean; ok: boolean; status?: number; data?: any }> {
    let token = instanceTokenCache.get(inst.id) || (await this.loginWorker(inst));
    if (!token) return { reached: false, ok: false };

    const doFetch = async (tok: string) =>
      fetch(`http://127.0.0.1:${inst.port}${apiPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Cookie: `wa_dash_token=${tok}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

    try {
      let res = await doFetch(token);
      if (res.status === 401) {
        token = await this.loginWorker(inst);
        if (!token) return { reached: true, ok: false, status: 401 };
        res = await doFetch(token);
      }
      const data = await res.json().catch(() => ({}));
      return { reached: true, ok: res.ok, status: res.status, data };
    } catch {
      return { reached: false, ok: false };
    }
  }

  private mutateDiskCargoJson(
    inst: CargoFleetInstanceDescriptor,
    mutator: (data: CargoData) => boolean
  ): boolean {
    const filePath = path.join(inst.dataDir, 'cargo.json');
    if (!fs.existsSync(filePath)) return false;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as CargoData;
      const changed = mutator(parsed);
      if (!changed) return false;
      fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2), 'utf-8');
      return true;
    } catch {
      return false;
    }
  }

  public async createShiftOnInstance(
    instanceId: string | undefined,
    payload: {
      names: string[];
      channel: CargoChannel;
      dateStr?: string;
      shiftLabel: string;
      rosterGroup: 'A' | 'B' | 'CADANGAN' | 'CUSTOM';
      status?: CargoShiftStatus;
      pricePerPerson?: number;
      notes?: string;
    }
  ): Promise<{ ok: boolean; error?: string }> {
    const inst = this.findInstance(instanceId);
    if (!inst) return { ok: false, error: 'Akun instance tidak ditemukan.' };

    if (inst.isCurrent) {
      const price = Number(payload.pricePerPerson ?? cargoStore.getConfig().pricePerPerson);
      cargoStore.addShiftLog({
        channel: payload.channel,
        dateStr: payload.dateStr,
        groupName:
          payload.channel === 'EXPRESS'
            ? cargoStore.getConfig().expressGroupKeywords[0] || 'JNT EXPRESS FL TONDO'
            : cargoStore.getConfig().groupKeywords[0] || 'JNT CARGO FL GUDANG LAYANA',
        shiftLabel: payload.shiftLabel || 'Manual',
        rosterGroup: payload.rosterGroup || 'CUSTOM',
        names: payload.names,
        pricePerPerson: price,
        totalAmount: payload.names.length * price,
        status: payload.status || 'TERKONFIRMASI',
        triggerText: 'Input manual dari dashboard Owner',
        replyText: cargoAiService.formatListReply(payload.names),
        aiProvider: 'MANUAL',
        notes: payload.notes,
      });
      return { ok: true };
    }

    const remote = await this.callWorkerApi(inst, 'POST', '/api/cargo/shifts', payload);
    if (remote.reached) {
      return { ok: remote.ok, error: remote.data?.error };
    }

    // Fallback disk jika worker sedang offline
    const ok = this.mutateDiskCargoJson(inst, (data) => {
      const price = Number(payload.pricePerPerson ?? data.config?.pricePerPerson ?? 7000);
      const log: CargoShiftLog = {
        id: 'cs_' + crypto.randomBytes(4).toString('hex'),
        dateStr: payload.dateStr || getTodayMakassar(),
        timestamp: new Date().toISOString(),
        channel: payload.channel,
        groupName:
          payload.channel === 'EXPRESS'
            ? data.config?.expressGroupKeywords?.[0] || 'JNT EXPRESS FL TONDO'
            : data.config?.groupKeywords?.[0] || 'JNT CARGO FL GUDANG LAYANA',
        shiftLabel: payload.shiftLabel || 'Manual',
        rosterGroup: payload.rosterGroup || 'CUSTOM',
        names: payload.names,
        pricePerPerson: price,
        totalAmount: payload.names.length * price,
        status: payload.status || 'TERKONFIRMASI',
        triggerText: 'Input manual dari dashboard Owner',
        replyText: cargoAiService.formatListReply(payload.names),
        aiProvider: 'MANUAL',
        notes: payload.notes,
      };
      data.shiftLogs = Array.isArray(data.shiftLogs) ? data.shiftLogs : [];
      data.shiftLogs.unshift(log);
      return true;
    });
    return { ok, error: ok ? undefined : `Gagal mencatat shift ke ${inst.name}.` };
  }

  public async updateShiftStatusOnInstance(
    instanceId: string | undefined,
    shiftId: string,
    status: CargoShiftStatus,
    notes?: string
  ): Promise<{ ok: boolean; error?: string }> {
    const inst = this.findInstance(instanceId);
    if (!inst) return { ok: false, error: 'Akun instance tidak ditemukan.' };

    if (inst.isCurrent) {
      const updated = cargoStore.updateShiftStatus(shiftId, status, notes);
      return { ok: Boolean(updated), error: updated ? undefined : 'Shift tidak ditemukan.' };
    }

    const remote = await this.callWorkerApi(inst, 'POST', `/api/cargo/shifts/${shiftId}/status`, {
      status,
      notes,
    });
    if (remote.reached) {
      return { ok: remote.ok, error: remote.data?.error };
    }

    const ok = this.mutateDiskCargoJson(inst, (data) => {
      const log = (data.shiftLogs || []).find((s) => s.id === shiftId);
      if (!log) return false;
      log.status = status;
      if (status === 'LUNAS') log.paidNames = [...(log.names || [])];
      else if (status === 'TERKIRIM' || status === 'TERKONFIRMASI') log.paidNames = [];
      if (notes !== undefined) log.notes = notes;
      return true;
    });
    return { ok, error: ok ? undefined : 'Shift tidak ditemukan.' };
  }

  public async deleteShiftOnInstance(
    instanceId: string | undefined,
    shiftId: string
  ): Promise<{ ok: boolean; error?: string }> {
    const inst = this.findInstance(instanceId);
    if (!inst) return { ok: false, error: 'Akun instance tidak ditemukan.' };

    if (inst.isCurrent) {
      const ok = cargoStore.deleteShiftLog(shiftId);
      return { ok, error: ok ? undefined : 'Shift tidak ditemukan.' };
    }

    const remote = await this.callWorkerApi(inst, 'DELETE', `/api/cargo/shifts/${shiftId}`);
    if (remote.reached) {
      return { ok: remote.ok, error: remote.data?.error };
    }

    const ok = this.mutateDiskCargoJson(inst, (data) => {
      const before = (data.shiftLogs || []).length;
      data.shiftLogs = (data.shiftLogs || []).filter((s) => s.id !== shiftId);
      return data.shiftLogs.length !== before;
    });
    return { ok, error: ok ? undefined : 'Shift tidak ditemukan.' };
  }

  public async markPersonPaidOnShift(
    instanceId: string | undefined,
    shiftId: string,
    personName: string,
    paid = true
  ): Promise<{ ok: boolean; error?: string }> {
    const inst = this.findInstance(instanceId);
    if (!inst) return { ok: false, error: 'Akun instance tidak ditemukan.' };

    if (inst.isCurrent) {
      const updated = cargoStore.markPersonPaidInShift(shiftId, personName, paid);
      return { ok: Boolean(updated), error: updated ? undefined : 'Shift tidak ditemukan.' };
    }

    const remote = await this.callWorkerApi(inst, 'POST', `/api/cargo/shifts/${shiftId}/pay-person`, {
      personName,
      paid,
    });
    if (remote.reached) {
      return { ok: remote.ok, error: remote.data?.error };
    }

    const ok = this.mutateDiskCargoJson(inst, (data) => {
      const log = (data.shiftLogs || []).find((s) => s.id === shiftId);
      if (!log) return false;
      return applyPersonPaidToShift(log, personName, paid);
    });
    return { ok, error: ok ? undefined : 'Shift tidak ditemukan.' };
  }

  public async markPersonPaidAcrossFleet(
    personName: string,
    paid = true,
    instanceFilter = 'ALL'
  ): Promise<{ ok: boolean; updatedShifts: number }> {
    const targetKey = personName.trim().toLowerCase();
    if (!targetKey) return { ok: false, updatedShifts: 0 };

    const descriptors = this.discoverInstances();
    let updatedShifts = 0;

    for (const inst of descriptors) {
      if (instanceFilter !== 'ALL' && inst.id !== instanceFilter) continue;
      const { exists, data } = this.readInstanceData(inst);
      if (!exists) continue;
      const shifts = Array.isArray(data.shiftLogs) ? data.shiftLogs : [];

      for (const s of shifts) {
        if (!BILLABLE_STATUSES.includes(s.status)) continue;
        const hasPerson = (s.names || []).some((n) => n.trim().toLowerCase() === targetKey);
        if (!hasPerson) continue;

        const breakdown = getShiftPaymentBreakdown(s);
        const alreadyPaid = s.status === 'LUNAS' || breakdown.paidSet.has(targetKey);
        if (paid && alreadyPaid) continue;
        if (!paid && !alreadyPaid) continue;

        const res = await this.markPersonPaidOnShift(inst.id, s.id, personName, paid);
        if (res.ok) updatedShifts += 1;
      }
    }

    return { ok: true, updatedShifts };
  }
}

export const cargoFleetService = new CargoFleetService();
