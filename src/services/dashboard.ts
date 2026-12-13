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
  lastDisconnectReason: string | null;
}

export class DashboardService {
  private validTokens = new Set<string>();

  public start(
    getWaStatus: () => WaDashboardStatus,
    onSummarizeNow: () => Promise<number>,
    onResetWa?: () => Promise<void>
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
      waConnected: waStatus.connected,
      waQrDataUrl: waStatus.qrDataUrl,
      waQrUpdatedAt: waStatus.qrUpdatedAt,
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
        if (data.length > 1e6) req.destroy();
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
