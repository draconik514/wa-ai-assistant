let appState = null;
let currentPaused = false;
let taskFilter = 'PENDING';
let linkCategory = 'ALL';

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (res.status === 401) {
    showLogin();
    throw new Error('Unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && data?.error) {
    throw new Error(data.error);
  }
  return data;
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showLogin() {
  document.getElementById('loginView').classList.remove('hidden');
  document.getElementById('appView').classList.add('hidden');
}

function showApp() {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appView').classList.remove('hidden');
}

function togglePasswordVisibility() {
  const input = document.getElementById('pwInput');
  const btn = document.getElementById('pwToggleBtn');
  const isPassword = input.type === 'password';
  input.type = isPassword ? 'text' : 'password';
  btn.textContent = isPassword ? 'Sembunyi' : 'Lihat';
}

async function login() {
  const pw = document.getElementById('pwInput').value;
  const errEl = document.getElementById('loginErr');
  const submitBtn = document.getElementById('loginSubmitBtn');
  errEl.classList.add('hidden');
  submitBtn.disabled = true;

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pw }),
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById('pwInput').value = '';
      showApp();
      await loadState();
    } else {
      errEl.textContent = data.error || 'Password tidak sesuai.';
      errEl.classList.remove('hidden');
    }
  } catch {
    errEl.textContent = 'Gagal terhubung ke server dashboard.';
    errEl.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
  }
}

async function logout() {
  await fetch('/api/logout', { method: 'POST' });
  showLogin();
}

function renderTopbar(s) {
  const waPill = document.getElementById('topWaPill');
  const waText = document.getElementById('topWaText');
  waPill.className = 'status-pill ' + (s.waConnected ? 'is-online' : 'is-connecting');
  waText.textContent = s.waConnected ? 'WhatsApp Terhubung' : 'Menghubungkan';

  const modePill = document.getElementById('topModePill');
  modePill.textContent = s.quietHours ? 'Quiet Hours' : 'Mode Aktif';

  document.getElementById('lastSync').textContent =
    'Update ' + new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  currentPaused = (s.targets?.paused_vips || []).length > 0;
  const vipBtn = document.getElementById('vipToggleBtn');
  vipBtn.textContent = currentPaused ? 'Resume VIP' : 'Pause VIP';
  vipBtn.className = 'btn-sm ' + (currentPaused ? 'btn-green' : 'btn-amber');

  const pendingTotal = (s.pendingSummaries || []).reduce((acc, g) => acc + g.count, 0);
  const sumBtn = document.getElementById('summarizeBtn');
  sumBtn.textContent = pendingTotal > 0 ? `Rangkum Grup (${pendingTotal})` : 'Rangkum Grup';
}

function renderActivityBar(activity) {
  const bar = document.getElementById('activityBar');
  const badge = document.getElementById('activityStatusBadge');
  const title = document.getElementById('activityTitle');
  const sub = document.getElementById('activitySub');
  const clearBtn = document.getElementById('clearActivityBtn');

  if (activity) {
    bar.classList.add('is-busy');
    badge.className = 'badge badge-HIGH';
    badge.textContent = `Sibuk s/d ${activity.endTimeLabel}`;
    title.textContent = activity.description;
    sub.textContent = 'Balasan otomatis VIP sedang menyesuaikan status kegiatan ini.';
    clearBtn.classList.remove('hidden');
  } else {
    bar.classList.remove('is-busy');
    badge.className = 'badge badge-LOW';
    badge.textContent = 'Standby';
    title.textContent = 'Tidak ada kegiatan terjadwal';
    sub.textContent = 'Set status kegiatan agar balasan otomatis VIP lebih kontekstual.';
    clearBtn.classList.add('hidden');
  }
}

function renderTelemetry(s) {
  document.getElementById('stTz').textContent = s.timezone || 'Asia/Makassar';
  document.getElementById('stWa').innerHTML = s.waConnected
    ? '<span style="color:#6ee7b7">Online</span>'
    : '<span style="color:#fcd34d">Connecting</span>';

  const hours = Math.floor(s.uptimeSec / 3600);
  const mins = Math.floor((s.uptimeSec % 3600) / 60);
  document.getElementById('stUp').textContent = `Uptime ${hours}j ${mins}m`;

  const totalGb = parseFloat(s.totalMemGb) || 1;
  const freeGb = parseFloat(s.freeMemGb) || 0;
  const usedPct = Math.min(100, Math.max(0, Math.round(((totalGb - freeGb) / totalGb) * 100)));
  document.getElementById('stMem').textContent = `${s.botMemMb} MB`;
  document.getElementById('stMemPct').textContent = `${usedPct}% RAM`;
  const memBar = document.getElementById('stMemBar');
  memBar.style.width = `${usedPct}%`;
  memBar.className = 'progress-fill ' + (usedPct > 85 ? 'is-rose' : usedPct > 65 ? 'is-amber' : '');
  document.getElementById('stMemSub').textContent = `Free ${s.freeMemGb} GB / ${s.totalMemGb} GB`;

  const pendingGroups = s.pendingSummaries || [];
  const totalMsgs = pendingGroups.reduce((sum, item) => sum + item.count, 0);
  document.getElementById('stDisk').textContent = s.diskInfo || 'N/A';
  document.getElementById('stQueueCount').textContent = `${pendingGroups.length} grup`;
  document.getElementById('stQueueSub').textContent =
    totalMsgs > 0 ? `${totalMsgs} pesan siap dirangkum` : 'Antrean rangkuman bersih';

  const u = s.aiUsage;
  const totalReqToday = (u?.gemini?.requestsToday || 0) + (u?.groq?.requestsToday || 0) + (u?.groqMedia?.requestsToday || 0);
  const totalTokToday = (u?.gemini?.totalTokensToday || 0) + (u?.groq?.totalTokensToday || 0) + (u?.groqMedia?.totalTokensToday || 0);
  document.getElementById('stAiMode').textContent = s.aiModels?.mode || 'fallback';
  document.getElementById('stAiTotal').textContent = `${totalReqToday} req`;
  document.getElementById('stAiTokens').textContent = `${totalTokToday.toLocaleString('id-ID')} token hari ini`;
}

async function setActivity() {
  const input = document.getElementById('activityInput');
  const text = input.value.trim();
  if (!text) return;
  try {
    await api('/api/activity', { method: 'POST', body: JSON.stringify({ input: text }) });
    input.value = '';
    await loadState();
  } catch (err) {
    alert(err.message);
  }
}

async function clearActivity() {
  await api('/api/activity', { method: 'DELETE' });
  await loadState();
}

async function manualRefresh() {
  await loadState();
}

async function loadState() {
  try {
    const s = await api('/api/state');
    appState = s;
    showApp();
    renderTopbar(s);
    renderActivityBar(s.activity);
    renderTelemetry(s);
    renderAiStats(s.aiUsage, s.aiModels);
    renderTasks();
    renderFeed();
    renderLinks();
    renderTargets(s.targets);
  } catch {
    // handled by 401 redirect or transient error
  }
}

function renderAiStats(u, models) {
  if (!u) return;
  document.getElementById('aiDateBadge').textContent = `${u.date} • ${models?.mode || 'fallback'}`;
  const cards = [
    { title: 'Google Gemini', model: models?.gemini || '-', data: u.gemini },
    { title: 'Groq Chat (Key #1)', model: models?.groq || '-', data: u.groq },
    { title: 'Groq Whisper Media', model: 'whisper-large-v3-turbo', data: u.groqMedia },
  ];
  document.getElementById('aiStatsGrid').innerHTML = cards
    .map(
      (c) => `<div class="ai-card">
        <div class="ai-card-head">
          <div><div class="ai-name">${esc(c.title)}</div><div class="ai-model">${esc(c.model)}</div></div>
        </div>
        <div class="ai-stats-row"><span>Hari ini</span><strong class="mono">${c.data.requestsToday} req • ${(c.data.totalTokensToday || 0).toLocaleString('id-ID')} tok</strong></div>
      </div>`
    )
    .join('');
}

function setTaskFilter(f) { taskFilter = f; renderTasks(); }
function setLinkCategory(c) { linkCategory = c; renderLinks(); }
function openTaskModal() { document.getElementById('taskModal').classList.remove('hidden'); }
function closeTaskModal() { document.getElementById('taskModal').classList.add('hidden'); }
async function createTask() { closeTaskModal(); }

function renderTasks() {
  const box = document.getElementById('tasksList');
  const tasks = appState?.tasks || [];
  document.getElementById('taskCountChip').textContent = String(tasks.length);
  if (!tasks.length) { box.innerHTML = '<div class="empty-state">Belum ada tugas tercatat.</div>'; return; }
  box.innerHTML = tasks.slice(0, 20).map((t) => `<div class="task-item urgency-${esc(t.urgency)} ${t.status === 'DONE' ? 'is-done' : ''}">
    <div class="task-top">
      <div class="task-title-wrap"><span class="badge badge-${esc(t.urgency)}">${esc(t.urgency)}</span><span class="task-title">${esc(t.title)}</span></div>
      <div style="display:flex;gap:6px">
        ${t.status !== 'DONE' ? `<button class="btn-green btn-sm" onclick="markDone('${t.id}')">Selesai</button>` : ''}
        <button class="btn-red btn-sm" onclick="delTask('${t.id}')">Hapus</button>
      </div>
    </div>
    <div class="task-summary">${esc(t.summary)}</div>
  </div>`).join('');
}

function renderFeed() {
  const box = document.getElementById('feedList');
  const items = appState?.recentHistory || [];
  document.getElementById('feedCountChip').textContent = String(items.length);
  if (!items.length) { box.innerHTML = '<div class="empty-state">Belum ada aktivitas masuk.</div>'; return; }
  box.innerHTML = items.map((f) => `<div class="feed-item"><div class="feed-body"><div class="feed-head"><span class="feed-sender">${esc(f.sender)}</span><span class="feed-group">${esc(f.groupName)}</span></div><div class="feed-text">${esc((f.text || '').slice(0, 160))}</div></div></div>`).join('');
}

function renderLinks() {
  const box = document.getElementById('linksBox');
  const links = appState?.links || [];
  document.getElementById('linkCountChip').textContent = String(links.length);
  if (!links.length) { box.innerHTML = '<div class="empty-state">Belum ada link tersimpan.</div>'; return; }
  box.innerHTML = links.map((l) => `<div class="link-item"><div class="task-top"><div><span class="badge badge-${esc(l.category)}">${esc(l.category)}</span> <strong>${esc(l.label)}</strong></div><button class="btn-red btn-sm" onclick="delLink('${l.id}')">Hapus</button></div><div class="link-url">${esc(l.url)}</div></div>`).join('');
}

function renderTargets(targets) {
  if (!targets) return;
  const groups = [
    ['VIP Darurat', targets.vip_emergency],
    ['Rangkum + Info', targets.summary_groups],
    ['Rangkum Saja', targets.summary_only_groups],
    ['Info Penting Saja', targets.alert_only_groups],
    ['Chat Pribadi', targets.personal_chats],
  ];
  document.getElementById('targetsBox').innerHTML = groups.map(([label, arr]) => `<div class="target-group"><div class="target-label"><span>${label}</span><span class="mono">${(arr || []).length}</span></div>${(arr && arr.length) ? arr.map((v) => `<span class="pill">${esc(v)} <button onclick="rmTarget('${esc(v)}')">×</button></span>`).join('') : '<span class="muted">Kosong</span>'}</div>`).join('');
}

async function delLink(id) { await api('/api/links/' + id, { method: 'DELETE' }); await loadState(); }
async function markDone(id) { await api('/api/tasks/' + id + '/done', { method: 'POST' }); await loadState(); }
async function delTask(id) { await api('/api/tasks/' + id, { method: 'DELETE' }); await loadState(); }
async function addTarget() {
  const category = document.getElementById('addCat').value;
  const value = document.getElementById('addVal').value.trim();
  if (!value) return;
  await api('/api/targets/add', { method: 'POST', body: JSON.stringify({ category, value }) });
  document.getElementById('addVal').value = '';
  await loadState();
}
async function rmTarget(value) { await api('/api/targets/remove', { method: 'POST', body: JSON.stringify({ value }) }); await loadState(); }
async function toggleVip() { await api(currentPaused ? '/api/vip/resume' : '/api/vip/pause', { method: 'POST' }); await loadState(); }
async function summarizeNow() { await api('/api/summarize', { method: 'POST' }); await loadState(); }

loadState();
setInterval(loadState, 10000);
