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
  setTimeout(() => document.getElementById('pwInput')?.focus(), 50);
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
  const iconMap = {
    success: '✅',
    error: '⚠️',
    info: 'ℹ️',
  };
  const el = document.createElement('div');
  el.className = `toast is-${type}`;
  el.setAttribute('role', 'status');
  const dismiss = () => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 200);
  };
  el.innerHTML = `<span class="toast-ico" aria-hidden="true">${iconMap[type] || 'ℹ️'}</span><span class="toast-msg">${esc(message)}</span><button type="button" class="toast-close" aria-label="Tutup notifikasi">×</button>`;
  el.querySelector('.toast-close')?.addEventListener('click', dismiss);
  container.appendChild(el);
  setTimeout(dismiss, type === 'error' ? 4500 : 3200);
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
  const btn = document.getElementById('refreshBtn');
  if (btn) {
    btn.classList.add('is-loading');
    btn.textContent = 'Memuat...';
  }
  try {
    await loadState();
    showToast('Data dashboard disegarkan.', 'info');
  } finally {
    if (btn) {
      btn.classList.remove('is-loading');
      btn.textContent = 'Segarkan';
    }
  }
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

let confirmResolver = null;

function askConfirm({ title = 'Konfirmasi Tindakan', message = 'Apakah kamu yakin?', okText = 'Ya, Lanjutkan', danger = true } = {}) {
  const modal = document.getElementById('confirmModal');
  if (!modal) return Promise.resolve(confirm(message));
  document.getElementById('confirmModalTitle').textContent = title;
  document.getElementById('confirmModalMessage').textContent = message;
  const okBtn = document.getElementById('confirmOkBtn');
  okBtn.textContent = okText;
  okBtn.className = danger ? 'btn-red' : 'btn-primary';
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('confirmCancelBtn')?.focus(), 20);
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function resolveConfirmModal(result) {
  const modal = document.getElementById('confirmModal');
  if (modal) modal.classList.add('hidden');
  if (confirmResolver) {
    const fn = confirmResolver;
    confirmResolver = null;
    fn(Boolean(result));
  }
}

async function confirmResetWa() {
  const ok = await askConfirm({
    title: 'Reset Sesi WhatsApp?',
    message: 'Sesi WhatsApp saat ini akan dihapus dan bot akan membuat QR Code baru untuk discan ulang.',
    okText: 'Reset WA',
    danger: true,
  });
  if (!ok) return;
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
    renderSchedule();
    renderFinance();
    renderMaterials();
    renderVault();
    updateNavBadges(s);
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
      const actionHtml =
        t.actionRequired && t.actionRequired.trim() && t.actionRequired.trim() !== (t.summary || '').trim()
          ? `<div class="task-action-hint">🎯 ${esc(t.actionRequired)}</div>`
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
        ${actionHtml}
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
  const casualSet = new Set((targets.casual_summary_groups || []).map((g) => g.toLowerCase()));
  const groups = [
    ['VIP Darurat', targets.vip_emergency, false],
    ['Rangkum + Info', targets.summary_groups, true],
    ['Rangkum Saja', targets.summary_only_groups, true],
    ['Info Penting Saja', targets.alert_only_groups, true],
    ['Chat Pribadi', targets.personal_chats, false],
  ];
  document.getElementById('targetsBox').innerHTML = groups
    .map(
      ([label, arr, isGroupList]) => `<div class="target-group">
        <div class="target-label"><span>${label}</span><span class="mono">${(arr || []).length}</span></div>
        ${arr && arr.length
          ? arr
              .map((v) => {
                const isCasual = casualSet.has(String(v).toLowerCase());
                const styleBtn = isGroupList
                  ? `<button type="button" class="style-toggle-btn" data-val="${esc(v)}" data-next="${isCasual ? 'academic' : 'casual'}" onclick="toggleGroupStyle(this.dataset.val, this.dataset.next)" title="${isCasual ? 'Mode Santai/Hobi (klik untuk ubah ke Akademik)' : 'Mode Akademik/Kuliah (klik untuk ubah ke Santai)'}">${isCasual ? '🎮' : '🎓'}</button>`
                  : '';
                return `<span class="pill">${styleBtn}${esc(v)} <button type="button" data-val="${esc(v)}" onclick="rmTarget(this.dataset.val)" aria-label="Hapus ${esc(v)}">×</button></span>`;
              })
              .join('')
          : '<span class="muted">Kosong</span>'}
      </div>`
    )
    .join('');
}

async function toggleGroupStyle(groupName, style) {
  await api('/api/targets/style', { method: 'POST', body: JSON.stringify({ groupName, style }) });
  showToast(`Mode grup "${groupName}" diubah ke ${style === 'casual' ? 'Santai/Hobi 🎮' : 'Akademik/Kuliah 🎓'}.`, 'success');
  await loadState();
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
  const ok = await askConfirm({
    title: 'Hapus Semua Tugas?',
    message: 'Seluruh daftar tugas & deadline yang tersimpan akan dihapus permanen.',
    okText: 'Hapus Semua',
    danger: true,
  });
  if (!ok) return;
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
  const btn = document.getElementById('summarizeBtn');
  if (btn) {
    btn.classList.add('is-loading');
    btn.disabled = true;
    btn.textContent = 'Merangkum...';
  }
  try {
    const r = await api('/api/summarize', { method: 'POST' });
    if (r.count > 0) {
      showToast(`Berhasil merangkum ${r.count} grup ke Telegram.`, 'success');
    } else {
      showToast('Belum ada pesan baru dalam antrean rangkuman.', 'info');
    }
    await loadState();
  } catch (err) {
    showToast(err.message || 'Gagal merangkum grup.', 'error');
  } finally {
    if (btn) {
      btn.classList.remove('is-loading');
      btn.disabled = false;
    }
  }
}

document.addEventListener('keydown', (e) => {
  const tag = (e.target?.tagName || '').toLowerCase();
  const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';

  if (e.key === 'Escape') {
    const confirmModal = document.getElementById('confirmModal');
    if (confirmModal && !confirmModal.classList.contains('hidden')) {
      resolveConfirmModal(false);
      return;
    }
    const modal = document.getElementById('taskModal');
    if (modal && !modal.classList.contains('hidden')) {
      closeTaskModal();
    }
    return;
  }

  if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === '/' && !document.getElementById('appView').classList.contains('hidden')) {
    e.preventDefault();
    const searchMap = {
      overview: 'linkSearch',
      materials: 'materialSearch',
      vault: 'vaultSearch',
    };
    const targetId = searchMap[activePage] || 'feedSearch';
    document.getElementById(targetId)?.focus();
  } else if ((e.key === 'r' || e.key === 'R') && !document.getElementById('appView').classList.contains('hidden')) {
    manualRefresh();
  } else if (['1', '2', '3', '4', '5'].includes(e.key) && !document.getElementById('appView').classList.contains('hidden')) {
    const pages = ['overview', 'academic', 'finance', 'materials', 'vault'];
    const target = pages[Number(e.key) - 1];
    if (target) switchPage(target);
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

let activePage = localStorage.getItem('wa_dash_page') || 'overview';
let activeMaterialCourse = 'ALL';
const revealedVaultIds = new Set();
const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function updateNavBadges(s) {
  if (!s) return;
  const setBadge = (id, count) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = String(count);
    el.classList.toggle('hidden', !count || count <= 0);
  };
  const pendingTasks = (s.tasks || []).filter((t) => t.status !== 'DONE').length;
  setBadge('navBadgeOverview', pendingTasks);
  setBadge('navBadgeAcademic', (s.schedule || []).length);
  setBadge('navBadgeFinance', (s.finance?.transactions || []).length);
  setBadge('navBadgeMaterials', (s.materials || []).length);
  setBadge('navBadgeVault', (s.vault || []).length);
}

function switchPage(page) {
  activePage = page;
  localStorage.setItem('wa_dash_page', page);
  document.querySelectorAll('.page-view').forEach((el) => {
    el.classList.toggle('hidden', el.dataset.page !== page);
  });
  document.querySelectorAll('.page-nav-btn').forEach((btn) => {
    const isActive = btn.dataset.page === page;
    btn.classList.toggle('is-active', isActive);
    if (isActive) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  if (window.innerWidth <= 640) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function fmtRp(n) {
  return 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
}

// --- PAGE 2: AKADEMIK & JADWAL ---
function renderSchedule() {
  const list = appState?.schedule || [];
  const chip = document.getElementById('scheduleCountChip');
  if (chip) chip.textContent = String(list.length);
  const box = document.getElementById('scheduleList');
  if (box) {
    if (list.length === 0) {
      box.innerHTML = '<div class="empty-state">Belum ada jadwal kuliah. Tambahkan jadwal mingguan di atas agar dapat pengingat H-30 menit.</div>';
    } else {
      const now = new Date();
      const todayDow = now.getDay();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const ordered = [...list].sort((a, b) => {
        const aToday = a.dayOfWeek === todayDow ? 0 : 1;
        const bToday = b.dayOfWeek === todayDow ? 0 : 1;
        if (aToday !== bToday) return aToday - bToday;
        const da = (a.dayOfWeek - todayDow + 7) % 7;
        const db = (b.dayOfWeek - todayDow + 7) % 7;
        if (da !== db) return da - db;
        return String(a.startTime || '').localeCompare(String(b.startTime || ''));
      });
      box.innerHTML = ordered
        .map((s) => {
          const isToday = s.dayOfWeek === todayDow;
          const todayBadge = isToday ? '<span class="badge badge-LOW">Hari Ini</span>' : '';
          const ov =
            s.overrideDate === todayStr && s.overrideStatus && s.overrideStatus !== 'NORMAL'
              ? `<span class="badge badge-HIGH">${esc(s.overrideStatus)}: ${esc(s.overrideNote || '')}</span>`
              : '';
          return `<div class="list-item ${isToday ? 'is-today-class' : ''}">
            <div class="item-top">
              <div class="item-title-row">
                ${todayBadge}
                <span class="badge badge-MEDIUM">${DAY_NAMES[s.dayOfWeek] || '-'} ${esc(s.startTime)}-${esc(s.endTime)}</span>
                ${ov}
                <strong>${esc(s.course)}</strong>
              </div>
              <div class="item-actions">
                <button type="button" class="btn-red btn-sm" onclick="delSchedule('${esc(s.id)}')">Hapus</button>
              </div>
            </div>
            <div class="item-meta">📍 ${esc(s.room || '-')} • 👨‍🏫 ${esc(s.lecturer || '-')}</div>
          </div>`;
        })
        .join('');
    }
  }

  const prev = document.getElementById('academicTasksPreview');
  if (prev) {
    const pending = (appState?.tasks || []).filter((t) => t.status === 'PENDING');
    if (pending.length === 0) {
      prev.innerHTML = '<div class="empty-state">Tidak ada tugas aktif saat ini!</div>';
    } else {
      prev.innerHTML = pending
        .map((t) => {
          const dl = t.deadlineIso
            ? new Date(t.deadlineIso).toLocaleString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
            : 'Tanpa deadline';
          return `<div class="list-item">
            <div class="item-top">
              <strong>${esc(t.title)}</strong>
              <span class="badge badge-${esc(t.urgency || 'MEDIUM')}">${esc(dl)}</span>
            </div>
            <div class="muted" style="font-size:12px; margin-top:4px;">🏢 ${esc(t.groupName)} — ${esc(t.summary || '')}</div>
          </div>`;
        })
        .join('');
    }
  }
}

async function addSchedule() {
  const payload = {
    dayOfWeek: Number(document.getElementById('schedDay').value),
    startTime: document.getElementById('schedStart').value,
    endTime: document.getElementById('schedEnd').value,
    course: document.getElementById('schedCourse').value.trim(),
    room: document.getElementById('schedRoom').value.trim(),
    lecturer: document.getElementById('schedLecturer').value.trim(),
  };
  if (!payload.course) return;
  await api('/api/schedule', { method: 'POST', body: JSON.stringify(payload) });
  document.getElementById('schedCourse').value = '';
  document.getElementById('schedRoom').value = '';
  document.getElementById('schedLecturer').value = '';
  showToast(`Jadwal "${payload.course}" ditambahkan.`, 'success');
  await loadState();
}

async function delSchedule(id) {
  await api('/api/schedule/' + id, { method: 'DELETE' });
  showToast('Jadwal dihapus.', 'info');
  await loadState();
}

// --- PAGE 3: KEUANGAN & STRUK/QRIS ---
function renderFinance() {
  const fin = appState?.finance;
  if (!fin) return;
  const s = fin.summary;
  const txs = fin.transactions || [];

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt('finTodayOut', fmtRp(s.today.expense));
  setTxt('finTodayIn', '+' + fmtRp(s.today.income));
  setTxt('finWeekOut', fmtRp(s.week.expense));
  setTxt('finWeekPct', `${s.weeklyBudgetPct}%`);
  setTxt('finWeekRem', `Sisa: ${fmtRp(s.weeklyBudgetRemaining)} / ${fmtRp(s.config.weeklyBudget)}`);
  const bar = document.getElementById('finWeekBar');
  if (bar) {
    bar.style.width = `${Math.min(100, s.weeklyBudgetPct)}%`;
    bar.style.background = s.weeklyBudgetPct >= 85 ? '#ef4444' : s.weeklyBudgetPct >= 60 ? '#f59e0b' : '#22c55e';
  }
  setTxt('finMonthOut', fmtRp(s.month.expense));
  setTxt('finMonthIn', `Pemasukan: ${fmtRp(s.month.income)}`);
  setTxt('finMonthNet', `Net ${fmtRp(s.month.net)}`);
  setTxt('finYearOut', fmtRp(s.year.expense));
  setTxt('finYearIn', `Pemasukan: ${fmtRp(s.year.income)}`);
  setTxt('finYearNet', `Net ${fmtRp(s.year.net)}`);

  const wInp = document.getElementById('budgetWeeklyInput');
  const mInp = document.getElementById('budgetMonthlyInput');
  if (wInp && document.activeElement !== wInp) wInp.value = s.config.weeklyBudget;
  if (mInp && document.activeElement !== mInp) mInp.value = s.config.monthlyBudget;

  // Grafik 12 bulan
  const chartEl = document.getElementById('finMonthlyChart');
  if (chartEl && Array.isArray(s.monthlySeries)) {
    const maxVal = Math.max(1, ...s.monthlySeries.map((m) => Math.max(m.income, m.expense)));
    chartEl.innerHTML = s.monthlySeries
      .map((m) => {
        const hIn = Math.round((m.income / maxVal) * 100);
        const hOut = Math.round((m.expense / maxVal) * 100);
        return `<div class="fin-col" title="${m.label}: Masuk ${fmtRp(m.income)} | Keluar ${fmtRp(m.expense)}">
          <div class="fin-bars">
            <div class="fin-bar-in" style="height:${hIn}%"></div>
            <div class="fin-bar-out" style="height:${hOut}%"></div>
          </div>
          <span class="fin-col-label">${esc(m.label)}</span>
        </div>`;
      })
      .join('');
  }

  // Kategori bulan ini
  const catEl = document.getElementById('finCategoryChart');
  if (catEl) {
    const entries = Object.entries(s.categoryExpensesMonth || {}).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) {
      catEl.innerHTML = '<div class="muted" style="font-size:12px;">Belum ada pengeluaran bulan ini.</div>';
    } else {
      const totalExp = Math.max(1, s.month.expense);
      catEl.innerHTML = entries
        .map(([cat, amt]) => {
          const pct = Math.round((amt / totalExp) * 100);
          return `<div class="cat-row">
            <div class="cat-row-head"><span>${esc(cat)}</span><span class="mono">${fmtRp(amt)} (${pct}%)</span></div>
            <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          </div>`;
        })
        .join('');
    }
  }

  // Daftar transaksi
  const filterType = document.getElementById('finFilterType')?.value || 'ALL';
  const filtered = txs.filter((t) => filterType === 'ALL' || t.type === filterType);
  setTxt('finCountChip', String(filtered.length));
  const listEl = document.getElementById('finTxList');
  if (listEl) {
    if (filtered.length === 0) {
      listEl.innerHTML = '<div class="empty-state">Belum ada transaksi tercatat. Upload foto struk/QRIS atau catat manual!</div>';
    } else {
      listEl.innerHTML = filtered
        .map((t) => {
          const isInc = t.type === 'INCOME';
          const dt = new Date(t.dateIso).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
          const itemsLine = t.items && t.items.length ? `<div class="muted" style="font-size:11.5px; margin-top:4px;">Item: ${esc(t.items.slice(0, 4).join(', '))}</div>` : '';
          return `<div class="list-item">
            <div class="item-top">
              <div>
                <strong style="color:${isInc ? '#4ade80' : '#f87171'};">${isInc ? '+' : '-'}${fmtRp(t.amount)}</strong>
                <span style="margin-left:6px; font-weight:600;">${esc(t.title)}</span>
              </div>
              <button type="button" class="btn-ghost btn-sm" onclick="delFinanceTx('${esc(t.id)}')">×</button>
            </div>
            <div class="muted" style="font-size:12px; margin-top:3px;">
              ${esc(t.category)} • ${esc(t.paymentMethod || t.source)} • ${esc(dt)}
            </div>
            ${itemsLine}
          </div>`;
        })
        .join('');
    }
  }
}

async function addFinanceTx() {
  const payload = {
    type: document.getElementById('finType').value,
    amount: Number(document.getElementById('finAmount').value),
    category: document.getElementById('finCategory').value,
    title: document.getElementById('finTitle').value.trim(),
    paymentMethod: document.getElementById('finMethod').value.trim() || null,
  };
  if (!payload.amount || !payload.title) return;
  await api('/api/finance/transaction', { method: 'POST', body: JSON.stringify(payload) });
  document.getElementById('finAmount').value = '';
  document.getElementById('finTitle').value = '';
  showToast('Transaksi berhasil dicatat!', 'success');
  await loadState();
}

function previewReceiptFile(file) {
  const img = document.getElementById('receiptPreviewImg');
  const txt = document.getElementById('receiptDropText');
  const clearBtn = document.getElementById('receiptClearBtn');
  if (!file || !img || !txt) return;
  const reader = new FileReader();
  reader.onload = () => {
    img.src = String(reader.result);
    img.classList.remove('hidden');
    txt.classList.add('hidden');
    clearBtn?.classList.remove('hidden');
  };
  reader.readAsDataURL(file);
}

function clearReceiptPreview() {
  const fileInp = document.getElementById('receiptFileInput');
  const img = document.getElementById('receiptPreviewImg');
  const txt = document.getElementById('receiptDropText');
  const clearBtn = document.getElementById('receiptClearBtn');
  if (fileInp) fileInp.value = '';
  if (img) {
    img.src = '';
    img.classList.add('hidden');
  }
  txt?.classList.remove('hidden');
  clearBtn?.classList.add('hidden');
}

function initReceiptDropzone() {
  const zone = document.getElementById('receiptDropzone');
  const fileInp = document.getElementById('receiptFileInput');
  if (!zone || !fileInp || zone.dataset.bound) return;
  zone.dataset.bound = '1';
  ['dragenter', 'dragover'].forEach((evt) => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      zone.classList.add('is-dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      zone.classList.remove('is-dragover');
    });
  });
  zone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) {
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInp.files = dt.files;
      previewReceiptFile(file);
    }
  });
}

async function analyzeReceiptWeb() {
  const fileInp = document.getElementById('receiptFileInput');
  const file = fileInp?.files?.[0];
  if (!file) return;
  const btn = document.getElementById('analyzeReceiptBtn');
  const statusBox = document.getElementById('receiptStatusBox');
  btn.disabled = true;
  statusBox.textContent = '⏳ Mengunggah & menganalisis foto struk/QRIS dengan Gemini Vision...';

  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const caption = document.getElementById('receiptCaptionInput')?.value?.trim() || '';
    const res = await api('/api/finance/analyze-receipt', {
      method: 'POST',
      body: JSON.stringify({ imageBase64: base64, mimeType: file.type || 'image/jpeg', caption }),
    });
    clearReceiptPreview();
    document.getElementById('receiptCaptionInput').value = '';
    statusBox.textContent = `✅ Tercatat: ${res.transaction.title} (${fmtRp(res.transaction.amount)} - ${res.transaction.category})`;
    showToast('Struk/QRIS berhasil dianalisis & dicatat!', 'success');
    await loadState();
  } catch (err) {
    statusBox.textContent = '❌ ' + (err.message || 'Gagal menganalisis foto struk.');
    showToast(err.message || 'Gagal menganalisis foto struk.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function saveFinanceBudget() {
  const weeklyBudget = Number(document.getElementById('budgetWeeklyInput').value);
  const monthlyBudget = Number(document.getElementById('budgetMonthlyInput').value);
  await api('/api/finance/budget', { method: 'POST', body: JSON.stringify({ weeklyBudget, monthlyBudget }) });
  showToast('Budget mingguan & bulanan diperbarui!', 'success');
  await loadState();
}

async function delFinanceTx(id) {
  await api('/api/finance/transaction/' + id, { method: 'DELETE' });
  showToast('Transaksi dihapus.', 'info');
  await loadState();
}

async function clearAllFinance() {
  const ok = await askConfirm({
    title: 'Hapus Riwayat Keuangan?',
    message: 'Seluruh riwayat transaksi pengeluaran dan pemasukan akan dihapus permanen.',
    okText: 'Hapus Semua',
    danger: true,
  });
  if (!ok) return;
  const res = await api('/api/finance/transactions', { method: 'DELETE' });
  showToast(res.deleted > 0 ? `Semua riwayat transaksi dihapus (${res.deleted} item).` : 'Riwayat transaksi sudah kosong.', 'info');
  await loadState();
}

// --- PAGE 4: SECOND BRAIN MATERI KULIAH ---
function setMaterialCourse(course) {
  activeMaterialCourse = course;
  renderMaterials();
}

function renderMaterials() {
  const all = appState?.materials || [];
  const courses = appState?.materialCourses || [];
  const q = (document.getElementById('materialSearch')?.value || '').trim().toLowerCase();

  const chipsEl = document.getElementById('materialCourseChips');
  if (chipsEl) {
    const allChips = ['ALL', ...courses];
    chipsEl.innerHTML = allChips
      .map((c) => `<button type="button" class="filter-tab ${activeMaterialCourse === c ? 'is-active' : ''}" data-c="${esc(c)}" onclick="setMaterialCourse(this.dataset.c)">${c === 'ALL' ? 'Semua Matkul' : esc(c)}</button>`)
      .join('');
  }

  const filtered = all.filter((m) => {
    if (activeMaterialCourse !== 'ALL' && m.course !== activeMaterialCourse) return false;
    if (!q) return true;
    return (
      m.course.toLowerCase().includes(q) ||
      m.title.toLowerCase().includes(q) ||
      (m.summaryPoints || []).some((p) => p.toLowerCase().includes(q))
    );
  });

  const chip = document.getElementById('materialCountChip');
  if (chip) chip.textContent = String(filtered.length);
  const box = document.getElementById('materialsList');
  if (!box) return;

  if (filtered.length === 0) {
    box.innerHTML = '<div class="empty-state">Belum ada materi tersimpan. File PDF/PPT/DOC atau foto papan tulis dari grup kuliah akan otomatis muncul &amp; dirangkum di sini!</div>';
    return;
  }

  box.innerHTML = filtered
    .map((m) => {
      const pts = (m.summaryPoints || []).map((p) => `<li>${esc(p)}</li>`).join('');
      const dlBtn = m.storedRelPath
        ? `<a class="btn-indigo btn-sm" href="/api/materials/${encodeURIComponent(m.id)}/download" style="text-decoration:none;">⬇️ Unduh File</a>`
        : m.url
        ? `<a class="btn-indigo btn-sm" href="${esc(m.url)}" target="_blank" rel="noopener" style="text-decoration:none;">🔗 Buka Link</a>`
        : '';
      return `<div class="list-item">
        <div class="item-top">
          <div>
            <span class="badge badge-MEDIUM">${esc(m.course)}</span>
            <span class="badge badge-LOW">${esc(m.fileType)}</span>
            <strong style="margin-left:6px;">${esc(m.title)}</strong>
          </div>
          <div style="display:flex; gap:6px;">
            ${dlBtn}
            <button type="button" class="btn-red btn-sm" onclick="delMaterial('${esc(m.id)}')">Hapus</button>
          </div>
        </div>
        ${pts ? `<ul style="margin:6px 0 4px 18px; font-size:12.5px; color:#cbd5e1;">${pts}</ul>` : ''}
        <div class="muted" style="font-size:11.5px;">🏢 ${esc(m.groupName)} • 👤 ${esc(m.sender)} • ${new Date(m.savedAt).toLocaleDateString('id-ID')}</div>
      </div>`;
    })
    .join('');
}

async function addMaterialManual() {
  const course = document.getElementById('matCourse').value.trim();
  const title = document.getElementById('matTitle').value.trim();
  const url = document.getElementById('matUrl').value.trim();
  const summary = document.getElementById('matSummary').value.trim();
  if (!course || !title) return;
  await api('/api/materials', { method: 'POST', body: JSON.stringify({ course, title, url, summary }) });
  document.getElementById('matTitle').value = '';
  document.getElementById('matUrl').value = '';
  document.getElementById('matSummary').value = '';
  showToast(`Materi "${title}" disimpan ke [${course}].`, 'success');
  await loadState();
}

async function delMaterial(id) {
  await api('/api/materials/' + id, { method: 'DELETE' });
  showToast('Materi dihapus.', 'info');
  await loadState();
}

// --- PAGE 5: ENCRYPTED PASSWORD BACKUP VAULT ---
function renderVault() {
  const all = appState?.vault || [];
  const numInp = document.getElementById('selfVaultNumberInput');
  if (numInp && document.activeElement !== numInp && appState?.selfVaultNumber) {
    numInp.value = appState.selfVaultNumber;
  }

  const q = (document.getElementById('vaultSearch')?.value || '').trim().toLowerCase();
  const filtered = all.filter(
    (v) =>
      !q ||
      v.service.toLowerCase().includes(q) ||
      (v.username || '').toLowerCase().includes(q) ||
      (v.notes || '').toLowerCase().includes(q)
  );

  const chip = document.getElementById('vaultCountChip');
  if (chip) chip.textContent = String(filtered.length);
  const box = document.getElementById('vaultList');
  if (!box) return;

  if (filtered.length === 0) {
    const selfNum = appState?.selfVaultNumber || 'nomor WA kamu sendiri';
    box.innerHTML = `<div class="empty-state">${q ? 'Tidak ada entri sandi cocok dengan pencarian.' : `Backup sandi masih kosong. Kirim teks sandi atau screenshot login ke chat WA ${esc(selfNum)} atau tambah manual di atas.`}</div>`;
    return;
  }

  box.innerHTML = filtered
    .map((v) => {
      const isShown = revealedVaultIds.has(v.id);
      const masked = isShown ? esc(v.secret) : '••••••••••••';
      return `<div class="list-item">
        <div class="item-top">
          <div class="item-title-row">
            <span class="badge badge-MEDIUM">${esc(v.category)}</span>
            <strong>${esc(v.service)}</strong>
            <span class="muted" style="font-size:12px;">(${esc(v.username || '-')})</span>
          </div>
          <div class="item-actions">
            <button type="button" class="btn-ghost btn-sm" onclick="toggleVaultReveal('${esc(v.id)}')">${isShown ? '🙈 Sembunyikan' : '👁️ Lihat'}</button>
            <button type="button" class="btn-indigo btn-sm" data-sec="${esc(v.secret)}" onclick="copyVaultSecret(this.dataset.sec)">Salin</button>
            <button type="button" class="btn-red btn-sm" onclick="delVaultEntry('${esc(v.id)}')">Hapus</button>
          </div>
        </div>
        <div class="item-meta">
          <button type="button" class="vault-secret-box" data-sec="${esc(v.secret)}" onclick="copyVaultSecret(this.dataset.sec)" title="Klik untuk menyalin sandi">${masked}</button>
          <span>Sumber: ${esc(v.source)} • Update: ${new Date(v.updatedAt).toLocaleDateString('id-ID')}</span>
        </div>
        ${v.notes ? `<div class="muted" style="font-size:12px;">📝 ${esc(v.notes)}</div>` : ''}
      </div>`;
    })
    .join('');
}

function toggleVaultReveal(id) {
  if (revealedVaultIds.has(id)) revealedVaultIds.delete(id);
  else revealedVaultIds.add(id);
  renderVault();
}

async function copyVaultSecret(secret) {
  try {
    await navigator.clipboard.writeText(secret);
    showToast('Sandi berhasil disalin ke clipboard.', 'success');
  } catch {
    showToast('Gagal menyalin otomatis.', 'error');
  }
}

async function addVaultEntry() {
  const payload = {
    service: document.getElementById('vaultService').value.trim(),
    username: document.getElementById('vaultUsername').value.trim() || '-',
    secret: document.getElementById('vaultSecret').value.trim(),
    category: document.getElementById('vaultCategory').value,
    notes: document.getElementById('vaultNotes').value.trim() || null,
  };
  if (!payload.service || !payload.secret) return;
  await api('/api/vault', { method: 'POST', body: JSON.stringify(payload) });
  document.getElementById('vaultService').value = '';
  document.getElementById('vaultUsername').value = '';
  document.getElementById('vaultSecret').value = '';
  document.getElementById('vaultNotes').value = '';
  showToast(`Sandi "${payload.service}" tersimpan terenkripsi!`, 'success');
  await loadState();
}

async function delVaultEntry(id) {
  const ok = await askConfirm({
    title: 'Hapus Data Sandi?',
    message: 'Entri sandi ini akan dihapus permanen dari Backup Vault terenkripsi.',
    okText: 'Hapus',
    danger: true,
  });
  if (!ok) return;
  await api('/api/vault/' + id, { method: 'DELETE' });
  showToast('Data sandi dihapus.', 'info');
  await loadState();
}

async function saveSelfVaultNumber() {
  const number = document.getElementById('selfVaultNumberInput').value.trim();
  if (!number) return;
  const res = await api('/api/vault/self-number', { method: 'POST', body: JSON.stringify({ number }) });
  showToast(`Nomor WA Self-Chat diperbarui ke ${res.selfNumber}.`, 'success');
  await loadState();
}

switchPage(activePage);
initReceiptDropzone();
loadState();
adjustPollInterval(true);
