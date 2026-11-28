import http from 'http';
import crypto from 'crypto';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { config } from '../config/env.js';
import { taskStore } from '../storage/taskStore.js';
import { targetStore } from '../storage/targetStore.js';
import { linkStore } from '../storage/linkStore.js';
import { aiUsageStore } from '../storage/aiUsageStore.js';
import { summaryBuffer } from '../storage/summaryBuffer.js';
import { quietQueue } from '../storage/quietQueue.js';

const execFileAsync = promisify(execFile);

export class DashboardService {
  private validTokens = new Set<string>();

  public start(
    isWaConnected: () => boolean,
    onSummarizeNow: () => Promise<number>
  ) {
    const port = config.dashboard.port;

    const server = http.createServer(async (req, res) => {
      const url = (req.url || '/').split('?')[0];
      const method = req.method || 'GET';

      // Serve UI HTML
      if (method === 'GET' && url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(this.renderHtml());
        return;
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
          const state = await this.buildState(isWaConnected);
          this.sendJson(res, 200, state);
          return;
        }

        if (method === 'POST' && url.startsWith('/api/tasks/') && url.endsWith('/done')) {
          const id = url.split('/')[3];
          const updated = taskStore.updateTask(id, { status: 'DONE' });
          this.sendJson(res, updated ? 200 : 404, { ok: Boolean(updated) });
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

  private async buildState(isWaConnected: () => boolean) {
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

    return {
      waConnected: isWaConnected(),
      uptimeSec: Math.floor(process.uptime()),
      botMemMb: (process.memoryUsage().rss / 1024 / 1024).toFixed(1),
      totalMemGb: (os.totalmem() / 1024 / 1024 / 1024).toFixed(2),
      freeMemGb: (os.freemem() / 1024 / 1024 / 1024).toFixed(2),
      diskInfo,
      quietHours: quietQueue.isQuietHours(),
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

  private renderHtml(): string {
    return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>WA AI Assistant — Control Center</title>
  <style>
    :root {
      --bg: #0b1120;
      --card: #131c31;
      --border: #23304c;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --green: #22c55e;
      --red: #ef4444;
      --amber: #f59e0b;
    }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: var(--bg); color: var(--text); min-height: 100vh; }
    .container { max-width: 1100px; margin: 0 auto; padding: 20px; }
    .login-box { max-width: 380px; margin: 12vh auto; background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 28px; box-shadow: 0 20px 40px rgba(0,0,0,.4); }
    h1, h2, h3 { margin: 0 0 12px; }
    input, select { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: #0f172a; color: var(--text); margin-bottom: 12px; outline: none; }
    input:focus, select:focus { border-color: var(--accent); }
    button { cursor: pointer; padding: 9px 14px; border-radius: 8px; border: none; font-weight: 600; transition: .15s; }
    .btn-primary { background: var(--accent); color: #082f49; }
    .btn-green { background: rgba(34,197,94,.18); color: #4ade80; border: 1px solid rgba(34,197,94,.4); }
    .btn-red { background: rgba(239,68,68,.18); color: #f87171; border: 1px solid rgba(239,68,68,.4); }
    .btn-amber { background: rgba(245,158,11,.18); color: #fbbf24; border: 1px solid rgba(245,158,11,.4); }
    .btn-sm { padding: 5px 10px; font-size: 12px; }
    .topbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 20px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-bottom: 22px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 16px; }
    .stat-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .5px; }
    .stat-val { font-size: 20px; font-weight: 700; margin-top: 6px; }
    .two-col { display: grid; grid-template-columns: 1.2fr 1fr; gap: 18px; }
    @media (max-width: 820px) { .two-col { grid-template-columns: 1fr; } }
    .pill { display: inline-flex; align-items: center; gap: 6px; background: #1e293b; border: 1px solid var(--border); padding: 5px 10px; border-radius: 999px; font-size: 13px; margin: 4px 4px 0 0; }
    .pill button { background: none; color: #f87171; padding: 0 3px; font-size: 14px; }
    .task-item { border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 10px; background: #0f172a; }
    .task-done { opacity: .55; text-decoration: line-through; }
    .badge { font-size: 11px; padding: 2px 7px; border-radius: 6px; font-weight: 700; }
    .badge-CRITICAL { background: rgba(239,68,68,.25); color: #fca5a5; }
    .badge-HIGH { background: rgba(245,158,11,.25); color: #fcd34d; }
    .badge-MEDIUM, .badge-LOW { background: rgba(56,189,248,.2); color: #7dd3fc; }
    .feed-item { border-bottom: 1px solid var(--border); padding: 8px 0; font-size: 13px; }
    .feed-item:last-child { border-bottom: none; }
    .muted { color: var(--muted); font-size: 12px; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <div id="loginView" class="login-box">
    <h2>🤖 WA AI Control Center</h2>
    <p class="muted" style="margin-bottom:16px">Masukkan password dashboard kamu untuk masuk.</p>
    <input type="password" id="pwInput" placeholder="Password Dashboard" onkeydown="if(event.key==='Enter')login()" />
    <button class="btn-primary" style="width:100%" onclick="login()">Masuk Dashboard</button>
    <p id="loginErr" style="color:#f87171;font-size:13px;margin-top:10px"></p>
  </div>

  <div id="appView" class="container hidden">
    <div class="topbar">
      <div>
        <h2 style="margin:0">🤖 WA AI Assistant Dashboard</h2>
        <span class="muted" id="lastSync">Memuat data...</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="vipToggleBtn" class="btn-amber" onclick="toggleVip()">⏸️ Pause VIP</button>
        <button class="btn-green" onclick="summarizeNow()">📰 Rangkum Grup Sekarang</button>
        <button class="btn-red" onclick="logout()">Keluar</button>
      </div>
    </div>

    <div class="grid">
      <div class="card"><div class="stat-label">Status WhatsApp</div><div class="stat-val" id="stWa">-</div></div>
      <div class="card"><div class="stat-label">RAM Bot / Server</div><div class="stat-val" id="stMem">-</div></div>
      <div class="card"><div class="stat-label">Storage VPS</div><div class="stat-val" id="stDisk">-</div></div>
      <div class="card"><div class="stat-label">Uptime & Mode</div><div class="stat-val" id="stUp">-</div></div>
    </div>

    <div class="card" style="margin-bottom:20px">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px">
        <h3 style="margin:0">🤖 Monitor Token & Limit AI</h3>
        <span class="muted" id="aiDateBadge">Mode: -</span>
      </div>
      <div class="grid" style="margin-bottom:0" id="aiStatsGrid"></div>
    </div>

    <div class="two-col">
      <div>
        <div class="card" style="margin-bottom:18px">
          <h3>✅ Daftar Tugas & Deadline</h3>
          <div id="tasksList"></div>
        </div>
        <div class="card">
          <h3>💬 Live Activity Terbaru</h3>
          <div id="feedList" style="max-height:340px;overflow-y:auto"></div>
        </div>
      </div>

      <div>
        <div class="card" style="margin-bottom:18px">
          <h3>🎛️ Kelola Grup & VIP</h3>
          <div style="display:flex;gap:8px;margin-bottom:14px">
            <select id="addCat" style="flex:1;margin:0">
              <option value="vip">🚨 VIP Darurat</option>
              <option value="rangkum_info">📰 Rangkum + Info</option>
              <option value="rangkum_aja">📝 Rangkum Saja</option>
              <option value="info">📌 Info Penting Saja</option>
              <option value="chat">💬 Chat Pribadi</option>
            </select>
            <input id="addVal" placeholder="Nama / 628..." style="flex:1.2;margin:0" />
            <button class="btn-primary" onclick="addTarget()">+</button>
          </div>
          <div id="targetsBox"></div>
        </div>

        <div class="card">
          <h3>🔗 Link Vault (Drive, Zoom, Form)</h3>
          <input id="linkSearch" placeholder="Cari link (zoom, absen, drive)..." oninput="renderLinks()" style="margin-bottom:10px" />
          <div id="linksBox" style="max-height:360px;overflow-y:auto"></div>
        </div>
      </div>
    </div>
  </div>

<script>
let currentPaused = false;

async function api(url, opts = {}) {
  const r = await fetch(url, { headers: {'Content-Type':'application/json'}, ...opts });
  if (r.status === 401) { showLogin(); throw new Error('401'); }
  return r.json();
}

function showLogin() {
  document.getElementById('loginView').classList.remove('hidden');
  document.getElementById('appView').classList.add('hidden');
}

function showApp() {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appView').classList.remove('hidden');
}

async function login() {
  const pw = document.getElementById('pwInput').value;
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ password: pw })
  });
  const data = await res.json();
  if (data.ok) { showApp(); loadState(); }
  else document.getElementById('loginErr').textContent = data.error || 'Gagal login';
}

async function logout() {
  await fetch('/api/logout', { method: 'POST' });
  showLogin();
}

function esc(s) {
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

async function loadState() {
  try {
    const s = await api('/api/state');
    showApp();
    document.getElementById('stWa').innerHTML = s.waConnected ? '<span style="color:#4ade80">● Terhubung</span>' : '<span style="color:#fbbf24">● Connecting</span>';
    document.getElementById('stMem').textContent = s.botMemMb + ' MB / Free ' + s.freeMemGb + ' GB';
    document.getElementById('stDisk').textContent = s.diskInfo;
    const h = Math.floor(s.uptimeSec/3600), m = Math.floor((s.uptimeSec%3600)/60);
    document.getElementById('stUp').textContent = h + 'j ' + m + 'm ' + (s.quietHours ? '🌙' : '☀️');
    document.getElementById('lastSync').textContent = 'Update: ' + new Date().toLocaleTimeString('id-ID');

    currentPaused = (s.targets.paused_vips || []).length > 0;
    const btn = document.getElementById('vipToggleBtn');
    btn.textContent = currentPaused ? '▶️ Resume VIP' : '⏸️ Pause VIP';
    btn.className = currentPaused ? 'btn-green' : 'btn-amber';

    // Tasks
    const tBox = document.getElementById('tasksList');
    if (!s.tasks.length) tBox.innerHTML = '<p class="muted">Belum ada tugas tercatat.</p>';
    else tBox.innerHTML = s.tasks.slice(0, 20).map(t => {
      const dl = t.deadlineIso ? new Date(t.deadlineIso).toLocaleString('id-ID', {dateStyle:'medium', timeStyle:'short'}) : 'Tanpa deadline';
      return \`<div class="task-item \${t.status==='DONE'?'task-done':''}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <div><span class="badge badge-\${t.urgency}">\${esc(t.urgency)}</span> <b>\${esc(t.title)}</b></div>
          <div style="display:flex;gap:6px">
            \${t.status!=='DONE' ? \`<button class="btn-green btn-sm" onclick="markDone('\${t.id}')">✓</button>\` : ''}
            <button class="btn-red btn-sm" onclick="delTask('\${t.id}')">✕</button>
          </div>
        </div>
        <div class="muted" style="margin-top:4px">🏢 \${esc(t.groupName)} • ⏰ \${dl}</div>
        <div style="font-size:13px;margin-top:4px">\${esc(t.summary)}</div>
      </div>\`;
    }).join('');

    // Targets
    const groups = [
      ['🚨 VIP Darurat', s.targets.vip_emergency],
      ['📰 Rangkum + Info', s.targets.summary_groups],
      ['📝 Rangkum Saja', s.targets.summary_only_groups],
      ['📌 Info Penting Saja', s.targets.alert_only_groups],
      ['💬 Chat Pribadi', s.targets.personal_chats],
    ];
    document.getElementById('targetsBox').innerHTML = groups.map(([label, arr]) => \`
      <div style="margin-bottom:14px">
        <div class="muted" style="margin-bottom:4px">\${label}</div>
        \${(arr && arr.length) ? arr.map(v => \`<span class="pill">\${esc(v)} <button onclick="rmTarget('\${esc(v)}')">×</button></span>\`).join('') : '<span class="muted"><i>(kosong)</i></span>'}
      </div>
    \`).join('');

    // Feed
    const fBox = document.getElementById('feedList');
    if (!s.recentHistory.length) fBox.innerHTML = '<p class="muted">Belum ada aktivitas masuk.</p>';
    else fBox.innerHTML = s.recentHistory.map(f => {
      const tm = new Date(f.timestamp).toLocaleTimeString('id-ID', {hour:'2-digit', minute:'2-digit'});
      return \`<div class="feed-item"><b>[\${esc(f.groupName)}] \${esc(f.sender)}</b> <span class="muted">\${tm}</span><br/>\${esc(f.text.slice(0,140))}</div>\`;
    }).join('');

    window._allLinks = s.links || [];
    renderLinks();
    renderAiStats(s.aiUsage, s.aiModels);
  } catch (e) {}
}

function renderAiStats(u, models) {
  if (!u) return;
  document.getElementById('aiDateBadge').textContent = 'Tanggal: ' + esc(u.date) + ' | Mode: ' + esc(models?.mode || 'fallback');
  const cards = [
    {
      title: '🔵 Google Gemini',
      model: models?.gemini || 'gemini-3.5-flash-lite',
      data: u.gemini,
      limitNote: 'Free Tier Google AI Studio (Reset Harian)'
    },
    {
      title: '🟣 Groq Chat (Key #1)',
      model: models?.groq || 'openai/gpt-oss-20b',
      data: u.groq,
      limitNote: u.groq.rateLimitRequestsRemaining
        ? 'Sisa Req: ' + u.groq.rateLimitRequestsRemaining + ' / ' + (u.groq.rateLimitRequestsLimit || '?') + ' | Sisa Token: ' + (u.groq.rateLimitTokensRemaining || '?')
        : 'Menunggu panggilan Groq berikutnya...'
    },
    {
      title: '🎙️ Groq Whisper Media (Key #2)',
      model: 'whisper-large-v3-turbo',
      data: u.groqMedia,
      limitNote: u.groqMedia.rateLimitRequestsRemaining
        ? 'Sisa Req Audio: ' + u.groqMedia.rateLimitRequestsRemaining + ' / ' + (u.groqMedia.rateLimitRequestsLimit || '?')
        : 'Khusus transkrip Voice Note'
    }
  ];
  document.getElementById('aiStatsGrid').innerHTML = cards.map(c => {
    const errHtml = c.data.lastError ? \`<div style="color:#f87171;font-size:11px;margin-top:6px">⚠️ \${esc(c.data.lastError.slice(0,90))}</div>\` : '';
    return \`<div class="task-item" style="margin:0">
      <div style="font-weight:700;font-size:14px">\${c.title}</div>
      <div class="muted" style="margin-bottom:8px">\${esc(c.model)}</div>
      <div style="font-size:13px">Hari ini: <b>\${c.data.requestsToday}</b> req • <b>\${(c.data.totalTokensToday||0).toLocaleString('id-ID')}</b> token</div>
      <div class="muted" style="margin-top:3px">Total semua: \${c.data.requestsTotal} req • \${(c.data.totalTokensAllTime||0).toLocaleString('id-ID')} token</div>
      <div style="font-size:11px;color:#7dd3fc;margin-top:6px">\${esc(c.limitNote)}</div>
      \${errHtml}
    </div>\`;
  }).join('');
}

function renderLinks() {
  const q = (document.getElementById('linkSearch')?.value || '').toLowerCase();
  const list = (window._allLinks || []).filter(l =>
    !q || l.label.toLowerCase().includes(q) || l.groupName.toLowerCase().includes(q) || l.category.toLowerCase().includes(q) || l.url.toLowerCase().includes(q)
  );
  const box = document.getElementById('linksBox');
  if (!list.length) { box.innerHTML = '<p class="muted">Belum ada link tersimpan.</p>'; return; }
  box.innerHTML = list.map(l => \`
    <div class="task-item">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <div><span class="badge badge-MEDIUM">\${esc(l.category)}</span> <b>\${esc(l.label)}</b></div>
        <div style="display:flex;gap:6px">
          <a href="\${esc(l.url)}" target="_blank" style="text-decoration:none"><button class="btn-green btn-sm">Buka ↗</button></a>
          <button class="btn-red btn-sm" onclick="delLink('\${l.id}')">✕</button>
        </div>
      </div>
      <div class="muted" style="margin-top:4px">🏢 \${esc(l.groupName)} • 👤 \${esc(l.sender)}</div>
      <div class="muted" style="word-break:break-all;margin-top:2px">\${esc(l.url)}</div>
    </div>
  \`).join('');
}

async function delLink(id) { await api('/api/links/' + id, { method:'DELETE' }); loadState(); }

async function markDone(id) { await api('/api/tasks/' + id + '/done', { method:'POST' }); loadState(); }
async function delTask(id) { await api('/api/tasks/' + id, { method:'DELETE' }); loadState(); }
async function addTarget() {
  const category = document.getElementById('addCat').value;
  const value = document.getElementById('addVal').value;
  if (!value.trim()) return;
  await api('/api/targets/add', { method:'POST', body: JSON.stringify({ category, value }) });
  document.getElementById('addVal').value = '';
  loadState();
}
async function rmTarget(value) { await api('/api/targets/remove', { method:'POST', body: JSON.stringify({ value }) }); loadState(); }
async function toggleVip() { await api(currentPaused ? '/api/vip/resume' : '/api/vip/pause', { method:'POST' }); loadState(); }
async function summarizeNow() {
  const r = await api('/api/summarize', { method:'POST' });
  alert(r.count > 0 ? 'Berhasil merangkum ' + r.count + ' grup ke Telegram!' : 'Belum ada pesan baru untuk dirangkum.');
}

loadState();
setInterval(loadState, 10000);
</script>
</body>
</html>`;
  }
}

export const dashboardService = new DashboardService();
