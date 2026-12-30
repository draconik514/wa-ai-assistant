import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { config } from '../config/env.js';
import { taskStore } from '../storage/taskStore.js';
import { targetStore } from '../storage/targetStore.js';
import { linkStore } from '../storage/linkStore.js';
import { aiUsageStore } from '../storage/aiUsageStore.js';
import { summaryBuffer } from '../storage/summaryBuffer.js';
import { quietQueue } from '../storage/quietQueue.js';
import { activityStore } from '../storage/activityStore.js';
import { scheduleStore } from '../storage/scheduleStore.js';
import { financeStore } from '../storage/financeStore.js';
import { materialStore } from '../storage/materialStore.js';
import { vaultStore } from '../storage/vaultStore.js';
import { cargoStore } from '../storage/cargoStore.js';
import { cargoAiService } from './cargoAi.js';
import { cargoFleetService } from './cargoFleet.js';
import { geminiService } from './gemini.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../../public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export interface WaDashboardStatus {
  connected: boolean;
  isConnecting: boolean;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  pairingCode?: string | null;
  pairingPhone?: string | null;
  pairingUpdatedAt?: string | null;
  lastDisconnectReason: string | null;
}

export class DashboardService {
  private validTokens = new Set<string>();

  public start(
    getWaStatus: () => WaDashboardStatus,
    onSummarizeNow: () => Promise<number>,
    onResetWa?: () => Promise<void>,
    onCheckCargoGroup?: () => Promise<{ ok: boolean; message: string; groupSubject?: string; announceLocked?: boolean; admins?: any[] }>,
    onRequestPairingCode?: (phone: string) => Promise<{ ok: boolean; code?: string; phone?: string; error?: string }>
  ) {
    const port = config.dashboard.port;

    const server = http.createServer(async (req, res) => {
      const url = (req.url || '/').split('?')[0];
      const method = req.method || 'GET';

      // Serve static assets from public/
      if (method === 'GET' && !url.startsWith('/api/')) {
        if (this.serveStatic(url, res)) return;
      }

      // Login endpoint
      if (method === 'POST' && url === '/api/login') {
        const body = await this.readJsonBody(req);
        if (body?.password === config.dashboard.password) {
          const token = crypto.randomBytes(24).toString('hex');
          this.validTokens.add(token);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': `wa_dash_token=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`,
          });
          res.end(JSON.stringify({ ok: true }));
        } else {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Password salah!' }));
        }
        return;
      }

      // Logout endpoint
      if (method === 'POST' && url === '/api/logout') {
        const token = this.getCookieToken(req);
        if (token) this.validTokens.delete(token);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'wa_dash_token=; HttpOnly; Path=/; Max-Age=0',
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      // Auth guard for all other /api/* routes
      if (url.startsWith('/api/')) {
        const token = this.getCookieToken(req);
        if (!token || !this.validTokens.has(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
          return;
        }
      }

      try {
        if (method === 'GET' && url === '/api/state') {
          const state = await this.buildState(getWaStatus);
          this.sendJson(res, 200, state);
          return;
        }

        if (method === 'POST' && url === '/api/wa/reset') {
          if (onResetWa) {
            await onResetWa();
          }
          this.sendJson(res, 200, { ok: true });
          return;
        }

        if (method === 'POST' && url === '/api/wa/pairing-code') {
          const body = await this.readJsonBody(req);
          if (!onRequestPairingCode) {
            this.sendJson(res, 503, { ok: false, error: 'Handler pairing code belum aktif.' });
            return;
          }
          const result = await onRequestPairingCode(String(body?.phone || ''));
          this.sendJson(res, result.ok ? 200 : 400, result);
          return;
        }

        if (method === 'POST' && url === '/api/tasks') {
          const body = await this.readJsonBody(req);
          const title = (body?.title || '').trim();
          if (!title) {
            this.sendJson(res, 400, { ok: false, error: 'Judul tugas wajib diisi.' });
            return;
          }
          const urgency = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(body?.urgency)
            ? body.urgency
            : 'MEDIUM';
          const deadlineIso = body?.deadlineIso ? new Date(body.deadlineIso).toISOString() : null;
          const task = taskStore.addTask({
            type: (body?.type || 'MANUAL').trim(),
            title,
            summary: (body?.summary || title).trim(),
            actionRequired: (body?.actionRequired || 'Kerjakan sesuai jadwal').trim(),
            deadlineIso,
            locationOrLink: body?.locationOrLink ? String(body.locationOrLink).trim() : null,
            urgency,
            groupName: (body?.groupName || 'Dashboard Manual').trim(),
            sender: 'Dashboard',
            messageSnippet: (body?.summary || title).trim().slice(0, 200),
          });
          this.sendJson(res, 201, { ok: true, task });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/tasks/') && url.endsWith('/done')) {
          const id = url.split('/')[3];
          const updated = taskStore.updateTask(id, { status: 'DONE' });
          this.sendJson(res, updated ? 200 : 404, { ok: Boolean(updated) });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/tasks/') && url.endsWith('/reopen')) {
          const id = url.split('/')[3];
          const updated = taskStore.updateTask(id, { status: 'PENDING' });
          this.sendJson(res, updated ? 200 : 404, { ok: Boolean(updated) });
          return;
        }

        if (method === 'DELETE' && url === '/api/tasks') {
          const deleted = taskStore.clearAll();
          this.sendJson(res, 200, { ok: true, deleted });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/tasks/')) {
          const id = url.split('/')[3];
          const ok = taskStore.deleteTask(id);
          this.sendJson(res, ok ? 200 : 404, { ok });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/links/')) {
          const id = url.split('/')[3];
          const ok = linkStore.deleteLink(id);
          this.sendJson(res, ok ? 200 : 404, { ok });
          return;
        }

        if (method === 'POST' && url === '/api/targets/add') {
          const body = await this.readJsonBody(req);
          const category = body?.category as string;
          const value = (body?.value || '').trim();
          let ok = false;
          if (value) {
            if (category === 'vip') ok = targetStore.addVip(value);
            else if (category === 'rangkum_info') ok = targetStore.addSummaryGroup(value);
            else if (category === 'rangkum_aja') ok = targetStore.addSummaryOnlyGroup(value);
            else if (category === 'info') ok = targetStore.addAlertGroup(value);
            else if (category === 'chat') ok = targetStore.addPersonalChat(value);
          }
          this.sendJson(res, 200, { ok, targets: targetStore.getConfig() });
          return;
        }

        if (method === 'POST' && url === '/api/targets/remove') {
          const body = await this.readJsonBody(req);
          const ok = targetStore.removeTarget(body?.value || '');
          this.sendJson(res, 200, { ok, targets: targetStore.getConfig() });
          return;
        }

        if (method === 'POST' && url === '/api/vip/pause') {
          targetStore.pauseVip('*');
          this.sendJson(res, 200, { ok: true, targets: targetStore.getConfig() });
          return;
        }

        if (method === 'POST' && url === '/api/vip/resume') {
          targetStore.resumeVip('*');
          this.sendJson(res, 200, { ok: true, targets: targetStore.getConfig() });
          return;
        }

        if (method === 'POST' && url === '/api/summarize') {
          const count = await onSummarizeNow();
          this.sendJson(res, 200, { ok: true, count });
          return;
        }

        if (method === 'POST' && url === '/api/activity') {
          const body = await this.readJsonBody(req);
          const result = activityStore.setFromCommand(body?.input || '');
          this.sendJson(res, result.ok ? 200 : 400, result);
          return;
        }

        if (method === 'DELETE' && url === '/api/activity') {
          activityStore.clear();
          this.sendJson(res, 200, { ok: true });
          return;
        }

        // --- GROUP SUMMARY STYLE (ACADEMIC vs CASUAL) ---
        if (method === 'POST' && url === '/api/targets/style') {
          const body = await this.readJsonBody(req);
          if (!body.groupName || !['academic', 'casual'].includes(body.style)) {
            this.sendJson(res, 400, { ok: false, error: 'groupName & style (academic|casual) wajib diisi.' });
            return;
          }
          targetStore.setGroupStyle(body.groupName, body.style);
          this.sendJson(res, 200, { ok: true });
          return;
        }

        // --- SCHEDULE (JADWAL KULIAH) ---
        if (method === 'POST' && url === '/api/schedule') {
          const body = await this.readJsonBody(req);
          if (body.dayOfWeek === undefined || !body.startTime || !body.course) {
            this.sendJson(res, 400, { ok: false, error: 'Hari, jam mulai, dan nama mata kuliah wajib diisi.' });
            return;
          }
          const item = scheduleStore.addItem({
            dayOfWeek: Number(body.dayOfWeek),
            startTime: String(body.startTime).trim(),
            endTime: String(body.endTime || body.startTime).trim(),
            course: String(body.course).trim(),
            room: String(body.room || '').trim(),
            lecturer: String(body.lecturer || '').trim(),
            notes: body.notes ? String(body.notes).trim() : undefined,
          });
          this.sendJson(res, 201, { ok: true, item });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/schedule/')) {
          const id = url.split('/')[3];
          const ok = scheduleStore.deleteItem(id);
          this.sendJson(res, ok ? 200 : 404, { ok });
          return;
        }

        // --- FINANCE (PEMASUKAN & PENGELUARAN + FOTO STRUK/QRIS) ---
        if (method === 'POST' && url === '/api/finance/transaction') {
          const body = await this.readJsonBody(req);
          const amount = Number(body.amount);
          if (!amount || isNaN(amount) || amount <= 0) {
            this.sendJson(res, 400, { ok: false, error: 'Nominal harus lebih dari 0.' });
            return;
          }
          const tx = financeStore.addTransaction({
            type: body.type === 'INCOME' ? 'INCOME' : 'EXPENSE',
            amount,
            category: body.category || 'Lainnya',
            title: body.title || 'Transaksi Manual',
            merchant: body.merchant || null,
            paymentMethod: body.paymentMethod || null,
            dateIso: body.dateIso || new Date().toISOString(),
            source: 'Web',
            notes: body.notes || null,
          });
          this.sendJson(res, 201, { ok: true, transaction: tx, summary: financeStore.getSummary() });
          return;
        }

        if (method === 'POST' && url === '/api/finance/analyze-receipt') {
          const body = await this.readJsonBody(req);
          const rawB64: string = body.imageBase64 || '';
          if (!rawB64) {
            this.sendJson(res, 400, { ok: false, error: 'Gambar struk tidak ditemukan.' });
            return;
          }
          const cleanedB64 = rawB64.includes(',') ? rawB64.split(',')[1] : rawB64;
          const buffer = Buffer.from(cleanedB64, 'base64');
          const mimeType = body.mimeType || 'image/jpeg';
          const parsed = await geminiService.analyzeReceiptImage(buffer, mimeType, body.caption || undefined);
          if (!parsed) {
            this.sendJson(res, 422, { ok: false, error: 'AI tidak mendeteksi nominal transaksi pada foto struk/QRIS ini.' });
            return;
          }
          const tx = financeStore.addTransaction({
            type: parsed.type,
            amount: parsed.amount,
            category: parsed.category,
            title: parsed.title,
            merchant: parsed.merchant || null,
            paymentMethod: parsed.paymentMethod || 'QRIS/Struk',
            items: parsed.items || [],
            dateIso: parsed.dateIso || new Date().toISOString(),
            source: 'Web',
            notes: parsed.notes || body.caption || null,
          });
          this.sendJson(res, 201, { ok: true, transaction: tx, summary: financeStore.getSummary() });
          return;
        }

        if (method === 'GET' && url === '/api/finance/export.csv') {
          const csv = '\uFEFF' + financeStore.toCsv();
          const dateStr = new Date().toISOString().slice(0, 10);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="keuangan-${dateStr}.csv"`,
          });
          res.end(csv);
          return;
        }

        if (method === 'POST' && url === '/api/finance/budget') {
          const body = await this.readJsonBody(req);
          const cfg = financeStore.setBudget(
            body.weeklyBudget !== undefined ? Number(body.weeklyBudget) : undefined,
            body.monthlyBudget !== undefined ? Number(body.monthlyBudget) : undefined
          );
          this.sendJson(res, 200, { ok: true, config: cfg });
          return;
        }

        if (method === 'DELETE' && url === '/api/finance/transactions') {
          const deleted = financeStore.clearAll();
          this.sendJson(res, 200, { ok: true, deleted });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/finance/transaction/')) {
          const id = url.split('/')[4];
          const ok = financeStore.deleteTransaction(id);
          this.sendJson(res, ok ? 200 : 404, { ok });
          return;
        }

        // --- MATERIALS (SECOND BRAIN MATERI KULIAH) ---
        if (method === 'POST' && url === '/api/materials') {
          const body = await this.readJsonBody(req);
          if (!body.title) {
            this.sendJson(res, 400, { ok: false, error: 'Judul materi wajib diisi.' });
            return;
          }
          const pts = typeof body.summary === 'string'
            ? body.summary.split('\n').map((s: string) => s.trim()).filter(Boolean)
            : Array.isArray(body.summaryPoints) ? body.summaryPoints : [];
          const item = materialStore.addMaterial({
            course: body.course || 'Umum',
            title: body.title,
            summaryPoints: pts,
            fileType: body.url ? 'LINK' : 'NOTE',
            url: body.url || null,
            groupName: 'Web Manual',
            sender: 'Abi',
          });
          this.sendJson(res, 201, { ok: true, item });
          return;
        }

        if (method === 'GET' && url.startsWith('/api/materials/') && url.endsWith('/download')) {
          const id = url.split('/')[3];
          const item = materialStore.getById(id);
          const absPath = item ? materialStore.resolveFilePath(item) : null;
          if (!item || !absPath) {
            this.sendJson(res, 404, { ok: false, error: 'File tidak ditemukan di VPS.' });
            return;
          }
          const dlName = (item.fileName || path.basename(absPath)).replace(/"/g, '');
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${dlName}"`,
          });
          fs.createReadStream(absPath).pipe(res);
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/materials/')) {
          const id = url.split('/')[3];
          const ok = materialStore.deleteMaterial(id);
          this.sendJson(res, ok ? 200 : 404, { ok });
          return;
        }

        // --- ENCRYPTED PASSWORD BACKUP VAULT ---
        if (method === 'POST' && url === '/api/vault') {
          const body = await this.readJsonBody(req);
          if (!body.service || !body.secret) {
            this.sendJson(res, 400, { ok: false, error: 'Nama layanan & sandi/rahasia wajib diisi.' });
            return;
          }
          const resVault = vaultStore.upsertEntry({
            service: String(body.service),
            username: String(body.username || '-'),
            secret: String(body.secret),
            category: body.category || 'AKUN',
            notes: body.notes || null,
            source: 'Web',
          });
          this.sendJson(res, 201, { ok: true, ...resVault });
          return;
        }

        if (method === 'POST' && url === '/api/vault/self-number') {
          const body = await this.readJsonBody(req);
          if (!body.number) {
            this.sendJson(res, 400, { ok: false, error: 'Nomor WA wajib diisi.' });
            return;
          }
          targetStore.setSelfVaultNumber(String(body.number));
          this.sendJson(res, 200, { ok: true, selfNumber: targetStore.getSelfVaultNumber() });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/vault/')) {
          const id = url.split('/')[3];
          const ok = vaultStore.deleteEntry(id);
          this.sendJson(res, ok ? 200 : 404, { ok });
          return;
        }

        // --- BISNIS CARGO (JNT CARGO FL GUDANG LAYANA) ---
        if (method === 'GET' && url === '/api/cargo/state') {
          this.sendJson(res, 200, { ok: true, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/config') {
          const body = await this.readJsonBody(req);
          const updated = cargoStore.updateConfig(body || {});
          this.sendJson(res, 200, { ok: true, config: updated, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/check-group') {
          if (!onCheckCargoGroup) {
            this.sendJson(res, 503, { ok: false, error: 'Handler cek grup belum aktif.' });
            return;
          }
          const result = await onCheckCargoGroup();
          this.sendJson(res, 200, { ...result, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/ai-account') {
          const body = await this.readJsonBody(req);
          if (!body?.id) {
            this.sendJson(res, 400, { ok: false, error: 'ID akun AI wajib diisi.' });
            return;
          }
          const updated = cargoStore.updateAiAccount(String(body.id), {
            label: body.label,
            apiKey: body.apiKey,
            clearKey: Boolean(body.clearKey),
            baseUrl: body.baseUrl,
            model: body.model,
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          });
          if (!updated) {
            this.sendJson(res, 404, { ok: false, error: 'Akun AI tidak ditemukan.' });
            return;
          }
          this.sendJson(res, 200, { ok: true, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/roster') {
          const body = await this.readJsonBody(req);
          const name = String(body?.name || '').trim();
          if (!name) {
            this.sendJson(res, 400, { ok: false, error: 'Nama anggota wajib diisi.' });
            return;
          }
          const member = cargoStore.addMember({
            name,
            group: body?.group || 'A',
            channel: body?.channel || 'CARGO',
            isSelf: Boolean(body?.isSelf),
            phone: body?.phone,
            notes: body?.notes,
            active: body?.active !== false,
          });
          this.sendJson(res, 201, { ok: true, member, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/cargo/roster/')) {
          const id = url.split('/')[4];
          const body = await this.readJsonBody(req);
          const updated = cargoStore.updateMember(id, body || {});
          this.sendJson(res, updated ? 200 : 404, {
            ok: Boolean(updated),
            member: updated,
            cargo: this.getCargoPayload(),
          });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/cargo/roster/')) {
          const id = url.split('/')[4];
          const ok = cargoStore.deleteMember(id);
          this.sendJson(res, ok ? 200 : 404, { ok, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/shifts') {
          const body = await this.readJsonBody(req);
          const names: string[] = Array.isArray(body?.names)
            ? body.names.map((n: any) => String(n).trim()).filter(Boolean)
            : String(body?.names || '')
                .split(/[\n,]+/)
                .map((s) => s.trim())
                .filter(Boolean);
          if (names.length === 0) {
            this.sendJson(res, 400, { ok: false, error: 'Minimal 1 nama pekerja wajib diisi.' });
            return;
          }
          const channel = body?.channel === 'EXPRESS' ? 'EXPRESS' : 'CARGO';
          const targetInstanceId = !config.instance.cargoOnlyMode && body?.instanceId
            ? String(body.instanceId)
            : undefined;

          if (targetInstanceId) {
            const created = await cargoFleetService.createShiftOnInstance(targetInstanceId, {
              names,
              channel,
              dateStr: body?.dateStr || undefined,
              shiftLabel: String(body?.shiftLabel || 'Manual'),
              rosterGroup: body?.rosterGroup || 'CUSTOM',
              status: body?.status || 'TERKONFIRMASI',
              pricePerPerson: body?.pricePerPerson !== undefined ? Number(body.pricePerPerson) : undefined,
              notes: body?.notes || undefined,
            });
            this.sendJson(res, created.ok ? 201 : 400, { ...created, cargo: this.getCargoPayload() });
            return;
          }

          const pricePerPerson = Number(body?.pricePerPerson ?? cargoStore.getConfig().pricePerPerson);
          const pricing = cargoStore.calculateShiftPricing(names, pricePerPerson);
          const log = cargoStore.addShiftLog({
            channel,
            dateStr: body?.dateStr || undefined,
            groupName: String(
              body?.groupName ||
                (channel === 'EXPRESS'
                  ? cargoStore.getConfig().expressGroupKeywords[0] || 'JNT EXPRESS FL TONDO'
                  : cargoStore.getConfig().groupKeywords[0] || 'JNT CARGO FL GUDANG LAYANA')
            ),
            shiftLabel: String(body?.shiftLabel || 'Manual'),
            rosterGroup: body?.rosterGroup || 'CUSTOM',
            names,
            personAmounts: pricing.personAmounts,
            pricePerPerson,
            totalAmount: pricing.totalAmount,
            status: body?.status || 'TERKONFIRMASI',
            triggerText: 'Input manual dari dashboard Bisnis Cargo',
            replyText: cargoAiService.formatListReply(names),
            aiProvider: 'MANUAL',
            notes: body?.notes || undefined,
          });
          this.sendJson(res, 201, { ok: true, shift: log, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/cargo/shifts/') && url.endsWith('/status')) {
          const id = url.split('/')[4];
          const body = await this.readJsonBody(req);
          const valid = ['TERKIRIM', 'TERKONFIRMASI', 'LUNAS', 'GAGAL', 'TERKUNCI_ADMIN', 'SIMULASI'];
          if (!valid.includes(body?.status)) {
            this.sendJson(res, 400, { ok: false, error: 'Status shift tidak valid.' });
            return;
          }
          const targetInstanceId = !config.instance.cargoOnlyMode && body?.instanceId
            ? String(body.instanceId)
            : undefined;
          if (targetInstanceId) {
            const result = await cargoFleetService.updateShiftStatusOnInstance(
              targetInstanceId,
              id,
              body.status,
              body?.notes
            );
            this.sendJson(res, result.ok ? 200 : 404, { ...result, cargo: this.getCargoPayload() });
            return;
          }
          const updated = cargoStore.updateShiftStatus(id, body.status, body?.notes);
          this.sendJson(res, updated ? 200 : 404, {
            ok: Boolean(updated),
            shift: updated,
            cargo: this.getCargoPayload(),
          });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/cargo/shifts/') && url.endsWith('/pay-person')) {
          const id = url.split('/')[4];
          const body = await this.readJsonBody(req);
          const personName = String(body?.personName || '').trim();
          const paid = body?.paid !== false;
          if (!personName) {
            this.sendJson(res, 400, { ok: false, error: 'Nama pekerja wajib diisi.' });
            return;
          }
          const targetInstanceId = !config.instance.cargoOnlyMode && body?.instanceId
            ? String(body.instanceId)
            : undefined;
          if (targetInstanceId) {
            const result = await cargoFleetService.markPersonPaidOnShift(targetInstanceId, id, personName, paid);
            this.sendJson(res, result.ok ? 200 : 404, { ...result, cargo: this.getCargoPayload() });
            return;
          }
          const updated = cargoStore.markPersonPaidInShift(id, personName, paid);
          this.sendJson(res, updated ? 200 : 404, {
            ok: Boolean(updated),
            shift: updated,
            cargo: this.getCargoPayload(),
          });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/cargo/shifts/') && url.endsWith('/person-amount')) {
          const id = url.split('/')[4];
          const body = await this.readJsonBody(req);
          const personName = String(body?.personName || '').trim();
          const amount = Number(body?.amount);
          const paid = typeof body?.paid === 'boolean' ? body.paid : undefined;
          if (!personName || !Number.isFinite(amount) || amount < 0) {
            this.sendJson(res, 400, { ok: false, error: 'Nama pekerja & nominal >= 0 wajib diisi.' });
            return;
          }
          const targetInstanceId = !config.instance.cargoOnlyMode && body?.instanceId
            ? String(body.instanceId)
            : undefined;
          if (targetInstanceId) {
            const result = await cargoFleetService.updateShiftPersonAmountOnInstance(
              targetInstanceId,
              id,
              personName,
              amount,
              paid
            );
            this.sendJson(res, result.ok ? 200 : 404, { ...result, cargo: this.getCargoPayload() });
            return;
          }
          const updated = cargoStore.updateShiftPersonAmount(id, personName, amount, paid);
          this.sendJson(res, updated ? 200 : 404, {
            ok: Boolean(updated),
            shift: updated,
            cargo: this.getCargoPayload(),
          });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/cargo/shifts/') && url.endsWith('/remove-person')) {
          const id = url.split('/')[4];
          const body = await this.readJsonBody(req);
          const personName = String(body?.personName || '').trim();
          if (!personName) {
            this.sendJson(res, 400, { ok: false, error: 'Nama pekerja wajib diisi.' });
            return;
          }
          const targetInstanceId = !config.instance.cargoOnlyMode && body?.instanceId
            ? String(body.instanceId)
            : undefined;
          if (targetInstanceId) {
            const result = await cargoFleetService.removePersonFromShiftOnInstance(
              targetInstanceId,
              id,
              personName
            );
            this.sendJson(res, result.ok ? 200 : 404, { ...result, cargo: this.getCargoPayload() });
            return;
          }
          const result = cargoStore.removePersonFromShift(id, personName);
          this.sendJson(res, result.ok ? 200 : 404, {
            ...result,
            cargo: this.getCargoPayload(),
          });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/person-prices') {
          const body = await this.readJsonBody(req);
          const personPrices = cargoStore.setPersonPricesMap(body?.personPrices || {});
          this.sendJson(res, 200, { ok: true, personPrices, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/fleet/person-price') {
          if (config.instance.cargoOnlyMode) {
            this.sendJson(res, 403, { ok: false, error: 'Hanya tersedia di dashboard Owner.' });
            return;
          }
          const body = await this.readJsonBody(req);
          const personName = String(body?.personName || '').trim();
          if (!personName) {
            this.sendJson(res, 400, { ok: false, error: 'Nama pekerja wajib diisi.' });
            return;
          }
          const clear = Boolean(body?.clear);
          const price = clear ? null : Number(body?.price);
          if (!clear && (!Number.isFinite(price) || (price as number) < 0)) {
            this.sendJson(res, 400, { ok: false, error: 'Nominal harga harus angka >= 0.' });
            return;
          }
          const result = await cargoFleetService.setPersonPriceAcrossFleet(
            personName,
            price,
            Boolean(body?.applyToUnpaid)
          );
          this.sendJson(res, 200, { ...result, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/ledger') {
          if (config.instance.cargoOnlyMode) {
            this.sendJson(res, 403, { ok: false, error: 'Hanya tersedia di dashboard Owner.' });
            return;
          }
          const body = await this.readJsonBody(req);
          const personName = String(body?.personName || '').trim();
          const type = body?.type === 'PAYMENT' ? 'PAYMENT' : 'DEBT';
          const amount = Number(body?.amount);
          if (!personName || !Number.isFinite(amount) || amount <= 0) {
            this.sendJson(res, 400, { ok: false, error: 'Nama & nominal (> 0) wajib diisi.' });
            return;
          }
          const entry = cargoStore.addLedgerEntry({
            personName,
            type,
            amount,
            notes: body?.notes ? String(body.notes) : undefined,
            dateStr: body?.dateStr ? String(body.dateStr) : undefined,
            instanceId: body?.instanceId ? String(body.instanceId) : undefined,
          });
          this.sendJson(res, 201, { ok: true, entry, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url.startsWith('/api/cargo/ledger/')) {
          if (config.instance.cargoOnlyMode) {
            this.sendJson(res, 403, { ok: false, error: 'Hanya tersedia di dashboard Owner.' });
            return;
          }
          const id = url.split('/')[4];
          const body = await this.readJsonBody(req);
          const updated = cargoStore.updateLedgerEntry(id, {
            personName: body?.personName,
            type: body?.type,
            amount: body?.amount !== undefined ? Number(body.amount) : undefined,
            notes: body?.notes,
            dateStr: body?.dateStr,
          });
          this.sendJson(res, updated ? 200 : 404, {
            ok: Boolean(updated),
            entry: updated,
            cargo: this.getCargoPayload(),
          });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/cargo/ledger/')) {
          if (config.instance.cargoOnlyMode) {
            this.sendJson(res, 403, { ok: false, error: 'Hanya tersedia di dashboard Owner.' });
            return;
          }
          const id = url.split('/')[4];
          const ok = cargoStore.deleteLedgerEntry(id);
          this.sendJson(res, ok ? 200 : 404, { ok, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/fleet/pay-person') {
          if (config.instance.cargoOnlyMode) {
            this.sendJson(res, 403, { ok: false, error: 'Hanya tersedia di dashboard Owner.' });
            return;
          }
          const body = await this.readJsonBody(req);
          const personName = String(body?.personName || '').trim();
          if (!personName) {
            this.sendJson(res, 400, { ok: false, error: 'Nama pekerja wajib diisi.' });
            return;
          }
          const result = await cargoFleetService.markPersonPaidAcrossFleet(
            personName,
            body?.paid !== false,
            String(body?.instanceId || 'ALL')
          );
          this.sendJson(res, 200, { ...result, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'DELETE' && url.startsWith('/api/cargo/shifts/')) {
          const id = url.split('/')[4];
          const queryInstance = new URL(req.url || '/', 'http://localhost').searchParams.get('instanceId');
          const targetInstanceId = !config.instance.cargoOnlyMode && queryInstance ? queryInstance : undefined;
          if (targetInstanceId) {
            const result = await cargoFleetService.deleteShiftOnInstance(targetInstanceId, id);
            this.sendJson(res, result.ok ? 200 : 404, { ...result, cargo: this.getCargoPayload() });
            return;
          }
          const ok = cargoStore.deleteShiftLog(id);
          this.sendJson(res, ok ? 200 : 404, { ok, cargo: this.getCargoPayload() });
          return;
        }

        if (method === 'POST' && url === '/api/cargo/simulate') {
          const body = await this.readJsonBody(req);
          const text = String(body?.message || '').trim();
          const isAdmin = body?.isAdmin !== false;
          const senderName = String(body?.senderName || (isAdmin ? 'Admin JNT' : 'Anggota Grup')).trim();
          if (!text) {
            this.sendJson(res, 400, { ok: false, error: 'Teks pesan simulasi wajib diisi.' });
            return;
          }
          const channel = body?.channel === 'EXPRESS' ? 'EXPRESS' : 'CARGO';
          const targetGroupName =
            channel === 'EXPRESS'
              ? cargoStore.getConfig().expressGroupKeywords[0] || 'JNT EXPRESS FL TONDO'
              : cargoStore.getConfig().groupKeywords[0] || 'JNT CARGO FL GUDANG LAYANA';
          const analysis = await cargoAiService.analyzeMessage(text, {
            isAdmin,
            senderName,
            groupName: targetGroupName,
          });
          let previewReply = '';
          let previewProvider = analysis.aiProvider;
          let slotInfo: any = null;
          if (analysis.intent === 'OPEN_LIST' && analysis.shouldReply) {
            const target = cargoStore.getTargetNamesForToday(channel);
            const selection = cargoAiService.selectNamesForList(
              text,
              target.members.map((m) => m.name)
            );
            slotInfo = selection;
            previewReply = cargoAiService.composeFilledListReply(text, selection.selectedNames);
          } else if (analysis.intent === 'SUSPICION_QUESTION') {
            const anti = await cargoAiService.generateAntiSuspicionReply(senderName, text);
            previewReply = anti.text;
            previewProvider = anti.providerLabel;
          }
          this.sendJson(res, 200, {
            ok: true,
            channel,
            analysis: { ...analysis, aiProvider: previewProvider },
            slotInfo,
            previewReply,
            targetGroup: cargoStore.getTargetNamesForToday(channel).rosterGroup,
            cargo: this.getCargoPayload(),
          });
          return;
        }

        if (method === 'DELETE' && url === '/api/cargo/logs') {
          cargoStore.clearActivityLogs();
          this.sendJson(res, 200, { ok: true, cargo: this.getCargoPayload() });
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      } catch (err) {
        console.error('[Dashboard] API error:', err);
        this.sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
      }
    });

    server.listen(port, '0.0.0.0', () => {
      console.log(`🌐 [Dashboard] Web Dashboard aktif di http://0.0.0.0:${port}`);
    });
  }

  private serveStatic(urlPath: string, res: http.ServerResponse): boolean {
    const cleanPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const resolved = path.resolve(PUBLIC_DIR, cleanPath);

    // Prevent directory traversal outside PUBLIC_DIR
    if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return true;
    }

    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      return false;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = fs.readFileSync(resolved);

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
    });
    res.end(content);
    return true;
  }

  private getCargoPayload() {
    const base = cargoStore.getDashboardState();
    if (config.instance.cargoOnlyMode) return base;
    return {
      ...base,
      fleet: cargoFleetService.getOverview(),
    };
  }

  private async buildState(getWaStatus: () => WaDashboardStatus) {
    let diskInfo = 'N/A';
    if (process.platform !== 'win32') {
      try {
        const { stdout } = await execFileAsync('df', ['-h', '/']);
        const lines = stdout.trim().split('\n');
        if (lines[1]) {
          const cols = lines[1].trim().split(/\s+/);
          diskInfo = `${cols[2]} / ${cols[1]} (${cols[4]})`;
        }
      } catch {
        diskInfo = 'N/A';
      }
    }

    const pendingSummaries = summaryBuffer
      .getGroupsWithPendingMessages()
      .map((group) => ({ group, count: summaryBuffer.getCount(group) }));

    const waStatus = getWaStatus();

    return {
      instance: {
        name: config.instance.name,
        port: config.dashboard.port,
        cargoOnlyMode: config.instance.cargoOnlyMode,
      },
      waConnected: waStatus.connected,
      waQrDataUrl: waStatus.qrDataUrl,
      waQrUpdatedAt: waStatus.qrUpdatedAt,
      waPairingCode: waStatus.pairingCode || null,
      waPairingPhone: waStatus.pairingPhone || null,
      waPairingUpdatedAt: waStatus.pairingUpdatedAt || null,
      waLastReason: waStatus.lastDisconnectReason,
      uptimeSec: Math.floor(process.uptime()),
      botMemMb: (process.memoryUsage().rss / 1024 / 1024).toFixed(1),
      totalMemGb: (os.totalmem() / 1024 / 1024 / 1024).toFixed(2),
      freeMemGb: (os.freemem() / 1024 / 1024 / 1024).toFixed(2),
      diskInfo,
      quietHours: quietQueue.isQuietHours(),
      timezone: config.cron.timezone,
      activity: activityStore.getActive(),
      pendingSummaries,
      aiUsage: aiUsageStore.getStats(),
      aiModels: {
        gemini: config.gemini.model,
        groq: config.grok.model,
        mode: config.grok.mode,
      },
      tasks: taskStore.getAll().slice().reverse(),
      links: linkStore.getAll(),
      targets: targetStore.getConfig(),
      recentHistory: summaryBuffer.getRecentHistory().slice().reverse(),
      schedule: scheduleStore.getAll(),
      finance: {
        summary: financeStore.getSummary(),
        transactions: financeStore.getAll().slice(0, 150),
      },
      materials: materialStore.getAll(),
      materialCourses: materialStore.getCourses(),
      vault: vaultStore.getAllDecrypted(),
      selfVaultNumber: targetStore.getSelfVaultNumber(),
      cargo: this.getCargoPayload(),
    };
  }

  private sendJson(res: http.ServerResponse, status: number, data: any) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  private getCookieToken(req: http.IncomingMessage): string | null {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/wa_dash_token=([^;]+)/);
    return match ? match[1] : null;
  }

  private readJsonBody(req: http.IncomingMessage): Promise<any> {
    return new Promise((resolve) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 12e6) req.destroy();
      });
      req.on('end', () => {
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch {
          resolve({});
        }
      });
    });
  }
}

export const dashboardService = new DashboardService();
