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

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast is-${type}`;
  el.innerHTML = `<span>${esc(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 200);
  }, 3200);
}

async function setActivity() {
  const input = document.getElementById('activityInput');
  const text = input.value.trim();
  if (!text) return;
  try {
    await api('/api/activity', { method: 'POST', body: JSON.stringify({ input: text }) });
    input.value = '';
    showToast('Status kegiatan diperbarui.', 'success');
    await loadState();
  } catch (err) {
    showToast(err.message || 'Format kegiatan tidak valid.', 'error');
  }
}

async function clearActivity() {
  await api('/api/activity', { method: 'DELETE' });
  showToast('Status kegiatan dihapus.', 'info');
  await loadState();
}

async function manualRefresh() {
  await loadState();
  showToast('Data dashboard disegarkan.', 'info');
}

function renderWaPairing(s) {
  const panel = document.getElementById('waPairingPanel');
  const qrImg = document.getElementById('waQrImg');
  const qrPlaceholder = document.getElementById('waQrPlaceholder');
  const statusSub = document.getElementById('waQrStatusSub');
  const timeBadge = document.getElementById('waQrTimeBadge');

  if (!panel) return;

  if (s.waConnected) {
    panel.classList.add('hidden');
    return;
  }

  panel.classList.remove('hidden');

  if (s.waLastReason) {
    statusSub.textContent = `Status: ${s.waLastReason}. Jika QR tidak muncul atau gagal discan, klik tombol "Reset Sesi & Minta QR Baru".`;
  } else {
    statusSub.textContent =
      'Sesi WhatsApp belum terhubung. Scan QR Code di samping menggunakan fitur Perangkat Tertaut di HP kamu.';
  }

  if (s.waQrDataUrl) {
    qrImg.src = s.waQrDataUrl;
    qrImg.classList.remove('hidden');
    qrPlaceholder.classList.add('hidden');
    timeBadge.textContent = s.waQrUpdatedAt
      ? 'QR diperbarui ' +
        new Date(s.waQrUpdatedAt).toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : 'QR siap discan';
  } else {
    qrImg.classList.add('hidden');
    qrPlaceholder.classList.remove('hidden');
    timeBadge.textContent = 'Menghubungkan ke server WA...';
  }
}

async function resetWaSession() {
  const btn = document.getElementById('resetWaBtn');
  if (btn) btn.disabled = true;
  try {
    await api('/api/wa/reset', { method: 'POST' });
    showToast('Sesi lama dihapus! Menyiapkan QR Code baru...', 'info');
    setTimeout(loadState, 1800);
    setTimeout(loadState, 3800);
  } catch (err) {
    showToast(err.message || 'Gagal mereset sesi WhatsApp.', 'error');
  } finally {
    if (btn) setTimeout(() => (btn.disabled = false), 2500);
  }
}

async function confirmResetWa() {
  if (!confirm('Reset sesi WhatsApp sekarang dan minta QR Code baru untuk scan ulang?')) {
    return;
  }
  await resetWaSession();
}

async function loadState() {
  try {
    const s = await api('/api/state');
    appState = s;
    showApp();
    renderTopbar(s);
    renderWaPairing(s);
    renderActivityBar(s.activity);
    renderTelemetry(s);
    renderAiStats(s.aiUsage, s.aiModels);
    renderTasks();
    renderFeed();
    renderLinks();
    renderTargets(s.targets);
    adjustPollInterval(s.waConnected);
  } catch {
    // handled by 401 redirect or transient error
  }
}

function formatRelativeTime(iso) {
  if (!iso) return 'Belum pernah';
  const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (isNaN(diffSec)) return '-';
  if (diffSec < 60) return 'Baru saja';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m lalu`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}j lalu`;
  return `${Math.floor(diffSec / 86400)}h lalu`;
}

function getDeadlineBadge(deadlineIso, isDone) {
  if (!deadlineIso) return { label: 'Tanpa deadline', cls: '' };
  const target = new Date(deadlineIso);
  if (isNaN(target.getTime())) return { label: 'Tanpa deadline', cls: '' };
  const formatted = target.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
  if (isDone) return { label: formatted, cls: '' };

  const diffHours = (target.getTime() - Date.now()) / (1000 * 60 * 60);
  if (diffHours < 0) return { label: `Terlewat • ${formatted}`, cls: 'is-overdue' };
  if (diffHours <= 24) return { label: `${Math.max(1, Math.round(diffHours))}j lagi • ${formatted}`, cls: 'is-soon' };
  const diffDays = Math.ceil(diffHours / 24);
  return { label: `${diffDays}h lagi • ${formatted}`, cls: diffDays <= 2 ? 'is-soon' : '' };
}

function renderAiStats(u, models) {
  if (!u) return;
  document.getElementById('aiDateBadge').textContent = `${u.date} • Mode: ${models?.mode || 'fallback'}`;
  const cards = [
    {
      title: 'Google Gemini',
      model: models?.gemini || 'gemini-3.5-flash-lite',
      data: u.gemini,
      accent: 'is-indigo',
      quotaText: 'Free Tier Google AI Studio (Reset harian)',
      pct: Math.min(100, Math.round(((u.gemini?.requestsToday || 0) / 1500) * 100)),
    },
    {
      title: 'Groq Chat (Key #1)',
      model: models?.groq || 'openai/gpt-oss-20b',
      data: u.groq,
      accent: '',
      quotaText: u.groq?.rateLimitRequestsRemaining
        ? `Sisa Req: ${u.groq.rateLimitRequestsRemaining}/${u.groq.rateLimitRequestsLimit || '?'} • Sisa Token: ${u.groq.rateLimitTokensRemaining || '?'}`
        : 'Menunggu panggilan Groq berikutnya',
      pct: u.groq?.rateLimitRequestsLimit && u.groq?.rateLimitRequestsRemaining
        ? Math.max(0, Math.min(100, Math.round((1 - Number(u.groq.rateLimitRequestsRemaining) / Number(u.groq.rateLimitRequestsLimit)) * 100)))
        : Math.min(100, (u.groq?.requestsToday || 0) * 2),
    },
    {
      title: 'Groq Whisper Media (Key #2)',
      model: 'whisper-large-v3-turbo',
      data: u.groqMedia,
      accent: 'is-amber',
      quotaText: u.groqMedia?.rateLimitRequestsRemaining
        ? `Sisa Req Audio: ${u.groqMedia.rateLimitRequestsRemaining}/${u.groqMedia.rateLimitRequestsLimit || '?'}`
        : 'Khusus transkrip Voice Note WA',
      pct: u.groqMedia?.rateLimitRequestsLimit && u.groqMedia?.rateLimitRequestsRemaining
        ? Math.max(0, Math.min(100, Math.round((1 - Number(u.groqMedia.rateLimitRequestsRemaining) / Number(u.groqMedia.rateLimitRequestsLimit)) * 100)))
        : Math.min(100, (u.groqMedia?.requestsToday || 0) * 4),
    },
  ];

  document.getElementById('aiStatsGrid').innerHTML = cards
    .map((c) => {
      const d = c.data || {};
      const statusBadge = d.lastError
        ? '<span class="badge badge-CRITICAL">Error</span>'
        : d.requestsToday > 0
          ? '<span class="badge badge-LOW">Aktif</span>'
          : '<span class="badge badge-LAINNYA">Standby</span>';
      const errHtml = d.lastError ? `<div class="ai-err">${esc(d.lastError.slice(0, 110))}</div>` : '';
      return `<article class="ai-card">
        <div class="ai-card-head">
          <div>
            <div class="ai-name">${esc(c.title)}</div>
            <div class="ai-model">${esc(c.model)}</div>
          </div>
          ${statusBadge}
        </div>
        <div class="progress-track"><div class="progress-fill ${c.accent}" style="width: ${c.pct}%"></div></div>
        <div class="ai-stats-row">
          <span class="muted">Hari ini</span>
          <strong class="mono">${d.requestsToday || 0} req • ${(d.totalTokensToday || 0).toLocaleString('id-ID')} tok</strong>
        </div>
        <div class="ai-stats-row">
          <span class="muted">Prompt / Output</span>
          <span class="mono muted">${(d.promptTokensToday || 0).toLocaleString('id-ID')} / ${(d.completionTokensToday || 0).toLocaleString('id-ID')}</span>
        </div>
        <div class="ai-stats-row">
          <span class="muted">Total semua (${formatRelativeTime(d.lastUsedAt)})</span>
          <span class="mono muted">${d.requestsTotal || 0} req • ${(d.totalTokensAllTime || 0).toLocaleString('id-ID')}</span>
        </div>
        <div class="ai-note">${esc(c.quotaText)}</div>
        ${errHtml}
      </article>`;
    })
    .join('');
}

function setTaskFilter(f) {
  taskFilter = f;
  document.querySelectorAll('#taskFilterBar .filter-tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.filter === f);
  });
  renderTasks();
}

function setLinkCategory(c) {
  linkCategory = c;
  document.querySelectorAll('#linkCatBar .filter-tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.cat === c);
  });
  renderLinks();
}

let calViewDate = new Date();
let pickedDateObj = null;

function initCalendarHours() {
  const sel = document.getElementById('calHourSelect');
  if (!sel || sel.options.length > 0) return;
  for (let h = 0; h < 24; h++) {
    const val = String(h).padStart(2, '0');
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = val;
    if (h === 14) opt.selected = true;
    sel.appendChild(opt);
  }
}

function toggleCalendarPicker() {
  initCalendarHours();
  const panel = document.getElementById('calendarPickerPanel');
  panel.classList.toggle('hidden');
  if (!panel.classList.contains('hidden')) {
    renderCalendarGrid();
  }
}

function shiftCalMonth(delta) {
  calViewDate = new Date(calViewDate.getFullYear(), calViewDate.getMonth() + delta, 1);
  renderCalendarGrid();
}

function pickPresetDay(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  pickedDateObj = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  calViewDate = new Date(pickedDateObj.getFullYear(), pickedDateObj.getMonth(), 1);
  renderCalendarGrid();
  updatePickedDeadline();
}

function selectCalDay(year, month, day) {
  pickedDateObj = new Date(year, month, day);
  renderCalendarGrid();
  updatePickedDeadline();
}

function setQuickTime(hh, mm) {
  initCalendarHours();
  document.getElementById('calHourSelect').value = hh;
  document.getElementById('calMinSelect').value = mm;
  if (!pickedDateObj) {
    const now = new Date();
    pickedDateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  renderCalendarGrid();
  updatePickedDeadline();
}

function updatePickedDeadline() {
  if (!pickedDateObj) return;
  const hh = parseInt(document.getElementById('calHourSelect').value || '14', 10);
  const mm = parseInt(document.getElementById('calMinSelect').value || '0', 10);
  const full = new Date(pickedDateObj.getFullYear(), pickedDateObj.getMonth(), pickedDateObj.getDate(), hh, mm, 0);
  document.getElementById('newTaskDeadline').value = full.toISOString();
  document.getElementById('deadlineDisplayText').textContent = full.toLocaleString('id-ID', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  document.getElementById('clearDeadlineBtn').classList.remove('hidden');
}

function clearPickedDeadline() {
  pickedDateObj = null;
  document.getElementById('newTaskDeadline').value = '';
  document.getElementById('deadlineDisplayText').textContent = 'Pilih tanggal & jam...';
  document.getElementById('clearDeadlineBtn').classList.add('hidden');
  renderCalendarGrid();
}

function renderCalendarGrid() {
  const year = calViewDate.getFullYear();
  const month = calViewDate.getMonth();
  const months = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
  document.getElementById('calMonthLabel').textContent = `${months[month]} ${year}`;

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = new Date();

  let html = '';
  for (let i = 0; i < firstDay; i++) {
    html += '<button type="button" class="cal-day-btn is-empty"></button>';
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday = d === today.getDate() && month === today.getMonth() && year === today.getFullYear();
    const isSel = pickedDateObj && d === pickedDateObj.getDate() && month === pickedDateObj.getMonth() && year === pickedDateObj.getFullYear();
    const cls = ['cal-day-btn', isToday ? 'is-today' : '', isSel ? 'is-selected' : ''].filter(Boolean).join(' ');
    html += `<button type="button" class="${cls}" onclick="selectCalDay(${year},${month},${d})">${d}</button>`;
  }
  document.getElementById('calDaysGrid').innerHTML = html;
}

function openTaskModal() {
  initCalendarHours();
  clearPickedDeadline();
  calViewDate = new Date();
  document.getElementById('calendarPickerPanel').classList.add('hidden');
  document.getElementById('taskModal').classList.remove('hidden');
  setTimeout(() => document.getElementById('newTaskTitle').focus(), 20);
}

function closeTaskModal() {
  document.getElementById('taskModal').classList.add('hidden');
}

async function createTask() {
  const title = document.getElementById('newTaskTitle').value.trim();
  if (!title) return;
  const urgency = document.getElementById('newTaskUrgency').value;
  const deadlineRaw = document.getElementById('newTaskDeadline').value;
  const groupName = document.getElementById('newTaskGroup').value.trim() || 'Dashboard Manual';
  const summary = document.getElementById('newTaskSummary').value.trim() || title;

  await api('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({
      title,
      urgency,
      deadlineIso: deadlineRaw ? new Date(deadlineRaw).toISOString() : null,
      groupName,
      summary,
    }),
  });

  document.getElementById('newTaskTitle').value = '';
  document.getElementById('newTaskDeadline').value = '';
  document.getElementById('newTaskGroup').value = '';
  document.getElementById('newTaskSummary').value = '';
  closeTaskModal();
  showToast(`Tugas "${title}" ditambahkan.`, 'success');
  await loadState();
}

async function reopenTask(id) {
  await api('/api/tasks/' + id + '/reopen', { method: 'POST' });
  showToast('Tugas dibuka kembali.', 'info');
  await loadState();
}

function renderTasks() {
  const box = document.getElementById('tasksList');
  const allTasks = appState?.tasks || [];
  const filtered = allTasks.filter((t) => {
    if (taskFilter === 'PENDING') return t.status !== 'DONE';
    if (taskFilter === 'DONE') return t.status === 'DONE';
    return true;
  });

  const pendingCount = allTasks.filter((t) => t.status !== 'DONE').length;
  document.getElementById('taskCountChip').textContent = `${pendingCount} aktif / ${allTasks.length}`;

  if (!filtered.length) {
    box.innerHTML = `<div class="empty-state">${taskFilter === 'DONE' ? 'Belum ada tugas selesai.' : 'Tidak ada tugas aktif saat ini.'}</div>`;
    return;
  }

  box.innerHTML = filtered
    .slice(0, 30)
    .map((t) => {
      const isDone = t.status === 'DONE';
      const dl = getDeadlineBadge(t.deadlineIso, isDone);
      const locHtml = t.locationOrLink
        ? t.locationOrLink.startsWith('http')
          ? `<a href="${esc(t.locationOrLink)}" target="_blank" rel="noopener noreferrer" class="badge badge-DRIVE" style="text-decoration:none">Buka Lampiran</a>`
          : `<span class="badge badge-LAINNYA">${esc(t.locationOrLink)}</span>`
        : '';
      return `<article class="task-item urgency-${esc(t.urgency)} ${isDone ? 'is-done' : ''}">
        <div class="task-top">
          <div class="task-title-wrap">
            <span class="badge badge-${esc(t.urgency)}">${esc(t.urgency)}</span>
            <span class="task-title">${esc(t.title)}</span>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            ${isDone
              ? `<button class="btn-ghost btn-sm" onclick="reopenTask('${t.id}')">Buka Lagi</button>`
              : `<button class="btn-green btn-sm" onclick="markDone('${t.id}')">Selesai</button>`}
            <button class="btn-red btn-sm" onclick="delTask('${t.id}')">Hapus</button>
          </div>
        </div>
        <div class="task-meta">
          <span>${esc(t.groupName)}</span>
          <span class="deadline-tag ${dl.cls}">${esc(dl.label)}</span>
          ${locHtml}
        </div>
        <div class="task-summary">${esc(t.summary)}</div>
      </article>`;
    })
    .join('');
}

function getInitials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function renderFeed() {
  const box = document.getElementById('feedList');
  const query = (document.getElementById('feedSearch')?.value || '').trim().toLowerCase();
  const all = appState?.recentHistory || [];
  const items = all.filter(
    (f) =>
      !query ||
      (f.sender || '').toLowerCase().includes(query) ||
      (f.groupName || '').toLowerCase().includes(query) ||
      (f.text || '').toLowerCase().includes(query)
  );
  document.getElementById('feedCountChip').textContent = `${items.length}`;

  if (!items.length) {
    box.innerHTML = `<div class="empty-state">${query ? 'Tidak ada pesan cocok dengan filter.' : 'Belum ada aktivitas masuk.'}</div>`;
    return;
  }

  box.innerHTML = items
    .map((f) => {
      const timeLabel = new Date(f.timestamp).toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
      });
      return `<article class="feed-item">
        <div class="avatar-circle" aria-hidden="true">${esc(getInitials(f.sender))}</div>
        <div class="feed-body">
          <div class="feed-head">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="feed-sender">${esc(f.sender)}</span>
              <span class="feed-group">${esc(f.groupName)}</span>
            </div>
            <span class="muted mono">${esc(timeLabel)}</span>
          </div>
          <div class="feed-text">${esc((f.text || '').slice(0, 180))}</div>
        </div>
      </article>`;
    })
    .join('');
}

function renderLinks() {
  const box = document.getElementById('linksBox');
  const q = (document.getElementById('linkSearch')?.value || '').trim().toLowerCase();
  const all = appState?.links || [];
  const list = all.filter((l) => {
    const matchCat = linkCategory === 'ALL' || l.category === linkCategory;
    const matchQ =
      !q ||
      (l.label || '').toLowerCase().includes(q) ||
      (l.groupName || '').toLowerCase().includes(q) ||
      (l.category || '').toLowerCase().includes(q) ||
      (l.url || '').toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  document.getElementById('linkCountChip').textContent = `${list.length}`;
  if (!list.length) {
    box.innerHTML = `<div class="empty-state">${q || linkCategory !== 'ALL' ? 'Link tidak ditemukan untuk filter ini.' : 'Belum ada link tersimpan.'}</div>`;
    return;
  }

  box.innerHTML = list
    .map(
      (l) => `<article class="link-item">
        <div class="task-top">
          <div class="task-title-wrap">
            <span class="badge badge-${esc(l.category)}">${esc(l.category)}</span>
            <strong style="font-size:13.5px">${esc(l.label)}</strong>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button type="button" class="btn-ghost btn-sm" data-url="${esc(l.url)}" onclick="copyLink(this.dataset.url)">Salin</button>
            <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none"><button type="button" class="btn-green btn-sm">Buka</button></a>
            <button type="button" class="btn-red btn-sm" onclick="delLink('${l.id}')">Hapus</button>
          </div>
        </div>
        <div class="task-meta">
          <span>${esc(l.groupName)}</span>
          <span>•</span>
          <span>${esc(l.sender)}</span>
          <span>•</span>
          <span class="mono">${formatRelativeTime(l.savedAt)}</span>
        </div>
        <div class="link-url">${esc(l.url)}</div>
      </article>`
    )
    .join('');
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
  document.getElementById('targetsBox').innerHTML = groups
    .map(
      ([label, arr]) => `<div class="target-group">
        <div class="target-label"><span>${label}</span><span class="mono">${(arr || []).length}</span></div>
        ${arr && arr.length
          ? arr
              .map(
                (v) => `<span class="pill">${esc(v)} <button type="button" data-val="${esc(v)}" onclick="rmTarget(this.dataset.val)" aria-label="Hapus ${esc(v)}">×</button></span>`
              )
              .join('')
          : '<span class="muted">Kosong</span>'}
      </div>`
    )
    .join('');
}

async function copyLink(url) {
  try {
    await navigator.clipboard.writeText(url);
    showToast('Link berhasil disalin ke clipboard.', 'success');
  } catch {
    showToast('Gagal menyalin link otomatis.', 'error');
  }
}

async function delLink(id) {
  await api('/api/links/' + id, { method: 'DELETE' });
  showToast('Link dihapus dari Vault.', 'info');
  await loadState();
}

async function markDone(id) {
  await api('/api/tasks/' + id + '/done', { method: 'POST' });
  showToast('Tugas ditandai selesai.', 'success');
  await loadState();
}

async function delTask(id) {
  await api('/api/tasks/' + id, { method: 'DELETE' });
  showToast('Tugas dihapus.', 'info');
  await loadState();
}

async function delAllTasks() {
  if (!confirm('Yakin ingin menghapus SEMUA tugas & deadline?')) return;
  const res = await api('/api/tasks', { method: 'DELETE' });
  if (res.deleted > 0) {
    showToast(`Semua tugas berhasil dihapus (${res.deleted} tugas).`, 'success');
  } else {
    showToast('Daftar tugas sudah kosong.', 'info');
  }
  await loadState();
}

async function addTarget() {
  const category = document.getElementById('addCat').value;
  const value = document.getElementById('addVal').value.trim();
  if (!value) return;
  const res = await api('/api/targets/add', { method: 'POST', body: JSON.stringify({ category, value }) });
  document.getElementById('addVal').value = '';
  showToast(res.ok ? `Target "${value}" ditambahkan.` : `Target "${value}" sudah ada.`, res.ok ? 'success' : 'info');
  await loadState();
}

async function rmTarget(value) {
  await api('/api/targets/remove', { method: 'POST', body: JSON.stringify({ value }) });
  showToast(`Target "${value}" dihapus.`, 'info');
  await loadState();
}

async function toggleVip() {
  await api(currentPaused ? '/api/vip/resume' : '/api/vip/pause', { method: 'POST' });
  showToast(currentPaused ? 'VIP Auto-Reply diaktifkan kembali.' : 'VIP Auto-Reply dijeda sementara.', 'info');
  await loadState();
}

async function summarizeNow() {
  const r = await api('/api/summarize', { method: 'POST' });
  if (r.count > 0) {
    showToast(`Berhasil merangkum ${r.count} grup ke Telegram.`, 'success');
  } else {
    showToast('Belum ada pesan baru dalam antrean rangkuman.', 'info');
  }
  await loadState();
}

document.addEventListener('keydown', (e) => {
  const tag = (e.target?.tagName || '').toLowerCase();
  const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';

  if (e.key === 'Escape') {
    const modal = document.getElementById('taskModal');
    if (modal && !modal.classList.contains('hidden')) {
      closeTaskModal();
    }
    return;
  }

  if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === '/' && !document.getElementById('appView').classList.contains('hidden')) {
    e.preventDefault();
    document.getElementById('linkSearch')?.focus();
  } else if ((e.key === 'r' || e.key === 'R') && !document.getElementById('appView').classList.contains('hidden')) {
    manualRefresh();
  }
});

let pollIntervalId = null;
let currentPollMs = 10000;

function adjustPollInterval(waConnected) {
  const targetMs = waConnected ? 10000 : 3500;
  if (pollIntervalId && currentPollMs === targetMs) return;
  if (pollIntervalId) clearInterval(pollIntervalId);
  currentPollMs = targetMs;
  pollIntervalId = setInterval(loadState, targetMs);
}

loadState();
adjustPollInterval(true);
