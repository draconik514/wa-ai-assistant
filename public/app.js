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
  const inst = s.instance || { name: 'Utama', port: 3000, cargoOnlyMode: false };
  const instPill = document.getElementById('topInstancePill');
  if (instPill) {
    instPill.textContent = `${inst.name} • :${inst.port}`;
  }
  const titleEl = document.querySelector('.topbar-title');
  if (titleEl) {
    titleEl.textContent = inst.cargoOnlyMode
      ? `WA Cargo Worker — ${inst.name}`
      : 'WA AI Operations Console';
  }
  document.title = inst.cargoOnlyMode
    ? `WA Cargo (${inst.name}) — Console`
    : 'WA AI Assistant — Operations Console';

  // Pada worker cargo-only (misal Adik / Yusril), sembunyikan tab pribadi dan fokus di Bisnis Cargo
  const nonCargoPages = ['overview', 'academic', 'finance', 'materials', 'vault'];
  document.querySelectorAll('.page-nav-btn').forEach((btn) => {
    const p = btn.dataset.page;
    if (nonCargoPages.includes(p)) {
      btn.classList.toggle('hidden', Boolean(inst.cargoOnlyMode));
    }
  });
  document.getElementById('vipToggleBtn')?.classList.toggle('hidden', Boolean(inst.cargoOnlyMode));
  document.getElementById('summarizeBtn')?.classList.toggle('hidden', Boolean(inst.cargoOnlyMode));
  if (inst.cargoOnlyMode && activePage !== 'cargo') {
    switchPage('cargo');
  }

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

  const codeBox = document.getElementById('waPairingCodeBox');
  const codeVal = document.getElementById('waPairingCodeVal');
  const phoneLbl = document.getElementById('waPairingPhoneLabel');
  if (codeBox && codeVal && phoneLbl) {
    if (s.waPairingCode) {
      codeVal.textContent = s.waPairingCode;
      phoneLbl.textContent = s.waPairingPhone || '-';
      codeBox.classList.remove('hidden');
    } else {
      codeBox.classList.add('hidden');
    }
  }
}

async function requestWaPairingCode() {
  const input = document.getElementById('waPairingPhoneInput');
  const btn = document.getElementById('waPairingCodeBtn');
  const phone = input?.value?.trim();
  if (!phone) {
    showToast('Masukkan nomor WA yang ingin ditautkan (misal: 0812...).', 'error');
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Meminta kode...';
  }
  try {
    const res = await api('/api/wa/pairing-code', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    });
    showToast(`Kode tautan siap: ${res.code}! Masukkan di WA HP Yusril.`, 'success');
    await loadState();
  } catch (err) {
    showToast(err.message || 'Gagal meminta kode tautan.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Minta Kode 8 Digit';
    }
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
    renderCargo();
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
    const personModal = document.getElementById('cargoPersonModal');
    if (personModal && !personModal.classList.contains('hidden')) {
      closeCargoPersonModal();
      return;
    }
    const shiftModal = document.getElementById('cargoShiftEditModal');
    if (shiftModal && !shiftModal.classList.contains('hidden')) {
      closeCargoShiftEditModal();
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
  } else if (['1', '2', '3', '4', '5', '6'].includes(e.key) && !document.getElementById('appView').classList.contains('hidden')) {
    const pages = ['overview', 'academic', 'finance', 'materials', 'vault', 'cargo'];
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
  setBadge('navBadgeCargo', s.cargo?.stats?.todayShifts || 0);
}

function switchPage(page) {
  if (appState?.instance?.cargoOnlyMode && page !== 'cargo') {
    page = 'cargo';
  }
  activePage = page;
  if (!appState?.instance?.cargoOnlyMode) {
    localStorage.setItem('wa_dash_page', page);
  }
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

// --- PAGE 6: BISNIS CARGO & EXPRESS (JNT FL) ---
let cargoConfigHydrated = false;
let cargoRosterFilter = 'ALL';
let fleetPeriod = 'MONTH';

function setCargoRosterFilter(filter) {
  cargoRosterFilter = filter;
  ['ALL', 'CARGO', 'EXPRESS'].forEach((k) => {
    const btn = document.getElementById('rosterFilter' + k);
    if (btn) btn.classList.toggle('is-active', k === filter);
  });
  renderCargo();
}

function setFleetPeriod(period) {
  fleetPeriod = period;
  ['TODAY', 'WEEK', 'MONTH', 'ALL'].forEach((k) => {
    const btn = document.getElementById('fleetPeriod' + k);
    if (btn) btn.classList.toggle('is-active', k === period);
  });
  renderCargo();
}

function syncSelectOptions(selectEl, items, includeAllLabel) {
  if (!selectEl) return;
  const prev = selectEl.value;
  const optsHtml =
    (includeAllLabel ? `<option value="ALL">${esc(includeAllLabel)}</option>` : '') +
    items.map((it) => `<option value="${esc(it.value)}">${esc(it.label)}</option>`).join('');
  if (selectEl.innerHTML !== optsHtml) {
    selectEl.innerHTML = optsHtml;
    if (prev && Array.from(selectEl.options).some((o) => o.value === prev)) {
      selectEl.value = prev;
    }
  }
}

function formatCargoPreview(names, cfg) {
  if (!names || names.length === 0) return 'Belum ada anggota aktif.';
  const prefix = (cfg.replyPrefix || '').trim();
  const fmt = cfg.replyFormat || 'SIMPLE';
  let body = '';
  if (fmt === 'COMMA') body = names.join(', ');
  else if (fmt === 'SIMPLE') body = names.join('\n');
  else body = names.map((n, i) => `${i + 1}. ${n}`).join('\n');
  return prefix ? `${prefix}\n${body}` : body;
}

function renderCargo() {
  const cargo = appState?.cargo;
  if (!cargo) return;
  const cfg = cargo.config || {};
  const stats = cargo.stats || {};
  const fleet = cargo.fleet || null;
  const isWorker = Boolean(appState?.instance?.cargoOnlyMode);
  const unitPrice = cfg.pricePerPerson ?? 7000;

  // Sembunyikan fitur tagihan/cuan/AI pool di dashboard worker (Adik, Yusril, Tazka)
  document.getElementById('cargoRevenueStrip')?.classList.toggle('hidden', isWorker);
  document.getElementById('cargoAiPoolSection')?.classList.toggle('hidden', isWorker);
  document.getElementById('cargoShiftBillingPanel')?.classList.toggle('hidden', isWorker);
  document.getElementById('cargoPriceField')?.classList.toggle('hidden', isWorker);
  document.getElementById('cargoBottomGrid')?.classList.toggle('is-single-col', isWorker);

  const heroSub = document.getElementById('cargoHeroSubtitle');
  if (heroSub) {
    heroSub.innerHTML = isWorker
      ? 'Bot otomatis memantau list kosong dari <strong>admin grup</strong> di <strong>JNT CARGO FL GUDANG LAYANA</strong> &amp; <strong>JNT EXPRESS FL TONDO</strong>, dengan 2 list roster terpisah.'
      : 'Bot otomatis memantau list kosong dari <strong>admin grup</strong> di <strong>JNT CARGO FL GUDANG LAYANA</strong> &amp; <strong>JNT EXPRESS FL TONDO</strong>, dengan 2 list roster terpisah (tarif default <strong>Rp 7.000/orang</strong>).';
  }

  // Hero Badges
  const enabledBadge = document.getElementById('cargoEnabledBadge');
  const toggleBtn = document.getElementById('cargoToggleBtn');
  if (enabledBadge) {
    enabledBadge.textContent = cfg.enabled ? 'Cargo ON' : 'Cargo OFF';
    enabledBadge.className = 'badge ' + (cfg.enabled ? 'badge-LOW' : 'badge-HIGH');
  }
  if (toggleBtn) {
    toggleBtn.textContent = cfg.enabled ? 'Matikan Cargo' : 'Aktifkan Cargo';
    toggleBtn.className = 'btn-sm ' + (cfg.enabled ? 'btn-red' : 'btn-green');
  }

  const expEnabledBadge = document.getElementById('expressEnabledBadge');
  const expToggleBtn = document.getElementById('expressToggleBtn');
  if (expEnabledBadge) {
    expEnabledBadge.textContent = cfg.expressEnabled ? 'Express ON' : 'Express OFF';
    expEnabledBadge.className = 'badge ' + (cfg.expressEnabled ? 'badge-LOW' : 'badge-HIGH');
  }
  if (expToggleBtn) {
    expToggleBtn.textContent = cfg.expressEnabled ? 'Matikan Express' : 'Aktifkan Express';
    expToggleBtn.className = 'btn-sm ' + (cfg.expressEnabled ? 'btn-red' : 'btn-green');
  }

  const lockBadge = document.getElementById('cargoLockBadge');
  if (lockBadge) {
    if (cfg.lastAnnounceLocked === true) {
      lockBadge.textContent = '🔒 Cargo Terkunci';
      lockBadge.className = 'badge badge-HIGH';
    } else if (cfg.lastAnnounceLocked === false) {
      lockBadge.textContent = '🔓 Cargo Terbuka';
      lockBadge.className = 'badge badge-LOW';
    } else {
      lockBadge.textContent = 'Cargo Belum Dicek';
      lockBadge.className = 'badge badge-MEDIUM';
    }
  }

  const expLockBadge = document.getElementById('expressLockBadge');
  if (expLockBadge) {
    if (cfg.expressLastAnnounceLocked === true) {
      expLockBadge.textContent = '🔒 Express Terkunci';
      expLockBadge.className = 'badge badge-HIGH';
    } else if (cfg.expressLastAnnounceLocked === false) {
      expLockBadge.textContent = '🔓 Express Terbuka';
      expLockBadge.className = 'badge badge-LOW';
    } else {
      expLockBadge.textContent = 'Express Belum Dicek';
      expLockBadge.className = 'badge badge-MEDIUM';
    }
  }

  const antiBadge = document.getElementById('cargoAntiBadge');
  if (antiBadge) {
    antiBadge.textContent = cfg.antiSuspicionEnabled ? 'Anti-Curiga Palu-Kaili ON' : 'Anti-Curiga OFF';
    antiBadge.className = 'badge ' + (cfg.antiSuspicionEnabled ? 'badge-LOW' : 'badge-MEDIUM');
  }

  const groupBadge = document.getElementById('cargoActiveGroupBadge');
  if (groupBadge) {
    groupBadge.textContent = `Aktif Hari Ini: Kelompok ${stats.activeRosterGroup || 'A'}`;
  }

  // KPI Revenue (Owner: gabungan semua akun WA bila fleet tersedia)
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  if (!isWorker) {
    const kpi = fleet?.totals || stats;
    const accLabel = fleet?.totals ? ` (${fleet.totals.accountCount} akun)` : '';
    setText('cargoTodayIncome', fmtRp(kpi.todayIncome));
    setText('cargoTodayShiftsChip', `C:${kpi.todayCargoShifts || 0} E:${kpi.todayExpressShifts || 0}`);
    setText('cargoTodayPotential', `Potensi hari ini: ${fmtRp(kpi.potentialDaily)}${accLabel}`);
    setText('cargoWeekIncome', fmtRp(kpi.weekIncome));
    setText('cargoTotalShiftsChip', `${kpi.totalShifts || 0} shift${accLabel}`);
    setText('cargoWeekSub', fleet?.totals ? `Gabungan ${fleet.totals.accountCount} akun WA (7 hari)` : 'Estimasi 1 minggu terakhir');
    setText('cargoMonthIncome', fmtRp(kpi.monthIncome));
    setText('cargoMonthPotential', `Potensi/bln: ${fmtRp(kpi.potentialMonthly)}`);
    setText('cargoPendingIncome', fmtRp(kpi.pendingIncome));
    setText('cargoPaidIncome', `Sudah Lunas: ${fmtRp(kpi.paidIncome)}`);
  }

  // Owner Multi-Account & Per-Person Profit Section
  const fleetSec = document.getElementById('cargoFleetProfitSection');
  if (fleetSec) {
    fleetSec.classList.toggle('hidden', isWorker || !fleet);
    if (!isWorker && fleet) {
      const instList = fleet.instances || [];
      const selectItems = instList.map((i) => ({ value: i.id, label: `${i.name} (:${i.port})` }));
      syncSelectOptions(document.getElementById('fleetAccountFilter'), selectItems, 'Semua Akun WA');
      syncSelectOptions(document.getElementById('cargoShiftAccountFilter'), selectItems, 'Semua Akun WA');
      syncSelectOptions(document.getElementById('cargoManualShiftInstance'), selectItems, null);

      const shiftAccFilterEl = document.getElementById('cargoShiftAccountFilter');
      const manualInstEl = document.getElementById('cargoManualShiftInstance');
      shiftAccFilterEl?.classList.remove('hidden');
      manualInstEl?.classList.remove('hidden');

      const t = fleet.totals || {};
      setText(
        'cargoFleetSummaryLine',
        `Total gabungan ${instList.length} akun WA • Belum lunas: ${fmtRp(t.pendingIncome)} • Sudah lunas: ${fmtRp(t.paidIncome)}`
      );

      const knownDataList = document.getElementById('cargoKnownPeopleList');
      if (knownDataList) {
        knownDataList.innerHTML = (fleet.knownPeople || [])
          .map((n) => `<option value="${esc(n)}"></option>`)
          .join('');
      }

      const accGrid = document.getElementById('cargoFleetAccountsGrid');
      if (accGrid) {
        accGrid.innerHTML = instList
          .map((inst) => {
            const anyOn = inst.cargoEnabled || inst.expressEnabled;
            return `<div class="cargo-fleet-card ${anyOn ? 'is-active-worker' : ''}">
              <div class="cargo-fleet-card-head">
                <strong>${esc(inst.name)} <span class="muted mono" style="font-size:11px;">:${inst.port}</span></strong>
                <div style="display:flex; gap:4px;">
                  <span class="badge ${inst.cargoEnabled ? 'badge-LOW' : 'badge-HIGH'}" style="font-size:10px;">C:${inst.cargoEnabled ? 'ON' : 'OFF'}</span>
                  <span class="badge ${inst.expressEnabled ? 'badge-LOW' : 'badge-HIGH'}" style="font-size:10px;">E:${inst.expressEnabled ? 'ON' : 'OFF'}</span>
                </div>
              </div>
              <div class="cargo-fleet-card-val mono">${fmtRp(inst.todayIncome)} <span class="muted" style="font-size:11px; font-weight:400;">hari ini</span></div>
              <div class="muted mono" style="font-size:11.5px;">Bulan ini: ${fmtRp(inst.monthIncome)} • ${inst.totalShifts} shift</div>
              <div class="muted mono" style="font-size:11.5px;">Belum lunas: <strong style="color:#fcd34d;">${fmtRp(inst.pendingIncome)}</strong></div>
              <div class="muted" style="font-size:11px;">Roster aktif: ${inst.activeCargoNames.length} Cargo, ${inst.activeExpressNames.length} Express</div>
            </div>`;
          })
          .join('');
      }

      const accFilter = document.getElementById('fleetAccountFilter')?.value || 'ALL';
      const searchQ = (document.getElementById('fleetPersonSearch')?.value || '').trim().toLowerCase();
      const filteredPeople = (fleet.perPerson || []).filter((p) => {
        if (accFilter !== 'ALL' && !p.byAccount?.[accFilter]) {
          return false;
        }
        if (searchQ && !p.name.toLowerCase().includes(searchQ)) return false;
        return true;
      });
      setText('cargoPersonCount', String(filteredPeople.length));

      const personBox = document.getElementById('cargoPersonProfitList');
      if (personBox) {
        if (filteredPeople.length === 0) {
          personBox.innerHTML = '<div class="empty-state">Belum ada data keuntungan pekerja untuk filter ini.</div>';
        } else {
          const periodLabel =
            fleetPeriod === 'TODAY'
              ? 'Hari Ini'
              : fleetPeriod === 'WEEK'
              ? '7 Hari'
              : fleetPeriod === 'MONTH'
              ? 'Bulan Ini'
              : 'Total';
          personBox.innerHTML = filteredPeople
            .map((p) => {
              const pm = accFilter !== 'ALL' ? p.byAccount?.[accFilter] || p : p;
              const pAmt =
                fleetPeriod === 'TODAY'
                  ? pm.todayAmount
                  : fleetPeriod === 'WEEK'
                  ? pm.weekAmount
                  : fleetPeriod === 'MONTH'
                  ? pm.monthAmount
                  : pm.allTimeAmount;
              const pCnt =
                fleetPeriod === 'TODAY'
                  ? pm.todayCount
                  : fleetPeriod === 'WEEK'
                  ? pm.weekCount
                  : fleetPeriod === 'MONTH'
                  ? pm.monthCount
                  : pm.totalShifts;
              const accBadges = (p.accounts || [])
                .map((a) => `<span class="badge badge-MEDIUM" style="font-size:10px;">${esc(a)}</span>`)
                .join('');
              const rateBadge =
                p.customPrice !== null && p.customPrice !== undefined
                  ? `<span class="badge badge-MEDIUM" style="font-size:10px;" title="Tarif khusus per list">Tarif Khusus ${fmtRp(p.customPrice)}</span>`
                  : `<span class="muted mono" style="font-size:10.5px;">Tarif ${fmtRp(p.effectivePrice)}</span>`;
              const debtSeg = pm.debtAmount > 0 ? ` • Utang: +${fmtRp(pm.debtAmount)}` : '';
              const creditSeg = pm.creditBalance > 0 ? ` • <span style="color:#7dd3fc;">Saldo lebih: ${fmtRp(pm.creditBalance)}</span>` : '';
              return `<div class="cargo-person-row">
                <div style="min-width:0; flex:1;">
                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    <strong>${esc(p.name)}</strong>
                    ${accBadges}
                    <span class="badge badge-LOW" style="font-size:10px;">Cargo ${pm.cargoCount}×</span>
                    <span class="badge badge-HIGH" style="font-size:10px;">Express ${pm.expressCount}×</span>
                    ${rateBadge}
                  </div>
                  <div class="muted mono" style="font-size:11.5px; margin-top:4px;">
                    Shift: ${fmtRp(pm.shiftAmount)} (${pm.totalShifts}×)${debtSeg} • Terbayar: <span style="color:#6ee7b7;">${fmtRp(pm.paidAmount)}</span> • Belum: <span style="color:${pm.pendingAmount > 0 ? '#fcd34d' : '#94a3b8'};">${fmtRp(pm.pendingAmount)}</span>${creditSeg}
                  </div>
                </div>
                <div class="cargo-person-right">
                  <div style="text-align:right;">
                    <div class="mono" style="font-size:15px; font-weight:700; color:#6ee7b7;">${fmtRp(pAmt)}</div>
                    <div class="muted mono" style="font-size:11px;">${esc(periodLabel)} (${pCnt} shift)</div>
                  </div>
                  <button type="button" class="btn-amber btn-sm" data-person="${esc(p.name)}" onclick="openCargoPersonModal(this.dataset.person, 'DEBT')">+ Utang</button>
                  <button type="button" class="btn-green btn-sm" data-person="${esc(p.name)}" onclick="openCargoPersonModal(this.dataset.person, 'PAYMENT')">+ Bayar</button>
                  <button type="button" class="btn-indigo btn-sm" data-person="${esc(p.name)}" onclick="openCargoPersonModal(this.dataset.person)">Edit / Hapus</button>
                  ${
                    pm.pendingAmount > 0
                      ? `<button type="button" class="btn-green btn-sm" data-person="${esc(p.name)}" onclick="payCargoPerson(this.dataset.person, true)">Lunaskan ${fmtRp(pm.pendingAmount)}</button>`
                      : '<span class="badge badge-LOW">✓ Lunas</span>'
                  }
                </div>
              </div>`;
            })
            .join('');
        }
      }

      // Catatan Utang & Bayaran Manual (Owner only)
      const ledgerList = fleet.ledger || [];
      const ledgerWrap = document.getElementById('cargoLedgerWrapper');
      const ledgerBox = document.getElementById('cargoLedgerList');
      setText('cargoLedgerCount', String(ledgerList.length));
      if (ledgerWrap && ledgerBox) {
        ledgerWrap.classList.toggle('hidden', ledgerList.length === 0);
        if (ledgerList.length > 0) {
          ledgerBox.innerHTML = ledgerList
            .map((l) => {
              const isPay = l.type === 'PAYMENT';
              return `<div class="cargo-edit-row">
                <div style="min-width:0; flex:1;">
                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    <span class="badge ${isPay ? 'badge-LOW' : 'badge-HIGH'}">${isPay ? '💵 BAYAR' : '💸 UTANG'}</span>
                    <strong>${esc(l.personName)}</strong>
                    <span class="mono" style="font-weight:700; color:${isPay ? '#6ee7b7' : '#fcd34d'};">${fmtRp(l.amount)}</span>
                    <span class="muted mono" style="font-size:11px;">${esc(l.dateStr)}</span>
                  </div>
                  ${l.notes ? `<div class="muted" style="font-size:11.5px; margin-top:2px;">${esc(l.notes)}</div>` : ''}
                </div>
                <div style="display:flex; gap:6px;">
                  <button type="button" class="btn-indigo btn-sm" data-person="${esc(l.personName)}" onclick="openCargoPersonModal(this.dataset.person)">Edit</button>
                  <button type="button" class="btn-red btn-sm" onclick="deleteCargoLedgerEntry('${esc(l.id)}')">Hapus</button>
                </div>
              </div>`;
            })
            .join('');
        }
      }
    }
  }

  // 2 Preview Balasan (Cargo & Express) — gunakan tarif custom per orang bila ada
  const personPrices = cargo.personPrices || {};
  const calcPreviewPrice = (names) =>
    names.reduce((sum, n) => {
      const k = String(n || '').trim().toLowerCase();
      const custom = Object.prototype.hasOwnProperty.call(personPrices, k) ? Number(personPrices[k]) : unitPrice;
      return sum + (Number.isFinite(custom) && custom >= 0 ? custom : unitPrice);
    }, 0);
  const cargoNames = stats.activeMemberNames || [];
  const expNames = stats.expressMemberNames || [];
  setText('cargoPreviewMeta', isWorker ? `${cargoNames.length} org` : `${cargoNames.length} org • ${fmtRp(calcPreviewPrice(cargoNames))}`);
  setText('cargoReplyPreview', formatCargoPreview(cargoNames, cfg));
  setText('expressPreviewMeta', isWorker ? `${expNames.length} org` : `${expNames.length} org • ${fmtRp(calcPreviewPrice(expNames))}`);
  setText('expressReplyPreview', formatCargoPreview(expNames, cfg));

  // Roster List (with channel filter)
  const allRoster = cargo.roster || [];
  const roster = allRoster.filter((m) => {
    const ch = m.channel || 'CARGO';
    if (cargoRosterFilter === 'CARGO') return ch === 'CARGO' || ch === 'BOTH';
    if (cargoRosterFilter === 'EXPRESS') return ch === 'EXPRESS' || ch === 'BOTH';
    return true;
  });
  setText('cargoRosterCount', String(allRoster.length));
  const rosterBox = document.getElementById('cargoRosterList');
  if (rosterBox) {
    if (roster.length === 0) {
      rosterBox.innerHTML = '<div class="empty-state">Belum ada nama di daftar ini. Tambahkan nama teman Cargo atau Express di atas.</div>';
    } else {
      rosterBox.innerHTML = roster
        .map((m) => {
          const nextGrp = m.group === 'A' ? 'B' : 'A';
          const ch = m.channel || 'CARGO';
          const chLabel = ch === 'BOTH' ? 'CARGO+EXP' : ch;
          const chCls = ch === 'EXPRESS' ? 'badge-HIGH' : ch === 'BOTH' ? 'badge-MEDIUM' : 'badge-LOW';
          const nextCh = ch === 'CARGO' ? 'EXPRESS' : ch === 'EXPRESS' ? 'BOTH' : 'CARGO';
          const hasCustomRate = !isWorker && Object.prototype.hasOwnProperty.call(personPrices, m.name.trim().toLowerCase());
          const memberRate = hasCustomRate ? Number(personPrices[m.name.trim().toLowerCase()]) : null;
          return `<div class="cargo-roster-row">
            <div>
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <strong>${esc(m.name)}</strong>
                <span class="badge ${chCls}">${esc(chLabel)}</span>
                <span class="badge ${m.group === 'A' ? 'badge-LOW' : m.group === 'B' ? 'badge-MEDIUM' : 'badge-HIGH'}">Klp ${esc(m.group)}</span>
                ${memberRate !== null ? `<span class="badge badge-MEDIUM" title="Tarif khusus">Rp ${memberRate.toLocaleString('id-ID')}</span>` : ''}
                ${m.isSelf ? '<span class="badge badge-LOW">Saya</span>' : ''}
                ${!m.active ? '<span class="badge badge-MEDIUM">Nonaktif</span>' : ''}
              </div>
              ${m.notes ? `<div class="muted" style="font-size:11.5px; margin-top:3px;">${esc(m.notes)}</div>` : ''}
            </div>
            <div class="cargo-row-actions">
              ${!isWorker ? `<button type="button" class="btn-indigo btn-sm" data-person="${esc(m.name)}" onclick="openCargoPersonModal(this.dataset.person)" title="Atur tarif khusus / utang / bayaran">Rp</button>` : ''}
              <button type="button" class="btn-ghost btn-sm" onclick="toggleCargoMemberActive('${esc(m.id)}', ${!m.active})">${m.active ? 'Off' : 'On'}</button>
              <button type="button" class="btn-ghost btn-sm" onclick="moveCargoMemberChannel('${esc(m.id)}', '${nextCh}')" title="Ganti list Cargo / Express / Keduanya">⇄ ${nextCh === 'BOTH' ? '2x' : nextCh === 'EXPRESS' ? 'Exp' : 'Crg'}</button>
              <button type="button" class="btn-ghost btn-sm" onclick="moveCargoMemberGroup('${esc(m.id)}', '${nextGrp}')">→ ${nextGrp}</button>
              <button type="button" class="btn-red btn-sm" onclick="deleteCargoMember('${esc(m.id)}')">Hapus</button>
            </div>
          </div>`;
        })
        .join('');
    }
  }

  // Hydrate Config Form sekali atau saat tidak sedang difokus user
  const activeTag = document.activeElement?.tagName;
  const insideCargoForm = document.getElementById('cargoConfigForm')?.contains(document.activeElement);
  if (!cargoConfigHydrated || (!insideCargoForm && activeTag !== 'INPUT' && activeTag !== 'SELECT' && activeTag !== 'TEXTAREA')) {
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = v;
    };
    const setChk = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(v);
    };
    setVal('cargoGroupKeywords', (cfg.groupKeywords || []).join(', '));
    setVal('expressGroupKeywords', (cfg.expressGroupKeywords || ['JNT EXPRESS FL TONDO']).join(', '));
    setVal('cargoAdminNames', (cfg.adminNames || []).join(', '));
    setVal('cargoPricePerPerson', cfg.pricePerPerson ?? 7000);
    setVal('cargoMaxShifts', cfg.maxShiftsPerDay ?? 1);
    setVal('cargoMaxNames', cfg.maxNamesPerReply ?? 5);
    setVal('cargoRotationMode', cfg.rotationMode || 'AUTO_WEEKLY');
    setVal('cargoActiveGroupSelect', cfg.activeRosterGroup || 'A');
    setVal('cargoReplyFormat', cfg.replyFormat || 'SIMPLE');
    setVal('cargoReplyPrefix', cfg.replyPrefix || '');
    setVal('cargoTypingMin', cfg.typingDelayMinSec ?? 2);
    setVal('cargoTypingMax', cfg.typingDelayMaxSec ?? 5);
    setVal('cargoCooldown', cfg.cooldownMinutes ?? 60);
    setChk('cargoAdminOnlyStrict', cfg.adminOnlyStrict !== false);
    setChk('cargoRespectLock', cfg.respectAnnounceLock !== false);
    setChk('cargoAntiSuspicion', cfg.antiSuspicionEnabled !== false);
    setChk('cargoNeverTakeAll', Boolean(cfg.neverTakeAllSlots));
    setChk('cargoAutoDisableAfterSend', cfg.autoDisableAfterSend !== false);
    setVal('cargoAiMode', cfg.aiMode || 'round_robin');
    cargoConfigHydrated = true;
  }

  // Detected Admins Strip (Cargo + Express)
  const adminsBox = document.getElementById('cargoDetectedAdminsBox');
  if (adminsBox) {
    const cAdmins = cfg.knownAdmins || [];
    const eAdmins = cfg.expressKnownAdmins || [];
    if (cAdmins.length === 0 && eAdmins.length === 0) {
      adminsBox.innerHTML = '<span class="muted" style="font-size:12px;">Admin WA terdeteksi otomatis: klik "Cek Status Grup &amp; Admin".</span>';
    } else {
      const renderGroup = (title, admins) =>
        admins.length === 0
          ? ''
          : `<span class="muted" style="font-size:11.5px; width:100%; margin-top:4px;">${title} (${admins.length}):</span>` +
            admins
              .map((a) => {
                const label = a.name || (a.pn || a.jid || '').split('@')[0];
                return `<span class="badge badge-LOW" title="${esc(a.pn || a.jid)}">${esc(label)} (${esc(a.role)})</span>`;
              })
              .join('');
      adminsBox.innerHTML =
        renderGroup(`Admin ${esc(cfg.lastGroupSubject || 'Cargo')}`, cAdmins) +
        renderGroup(`Admin ${esc(cfg.expressLastGroupSubject || 'Express')}`, eAdmins);
    }
  }

  // AI Accounts Grid (2x Gemini + 2x Grok) — hanya dirender di dashboard Owner
  const aiGrid = document.getElementById('cargoAiAccountsGrid');
  if (!isWorker && aiGrid && !aiGrid.contains(document.activeElement)) {
    const accounts = cargo.aiAccounts || [];
    aiGrid.innerHTML = accounts
      .map((acc) => {
        const isGrok = acc.provider === 'grok';
        return `<div class="cargo-ai-card ${acc.hasKey ? 'is-configured' : ''}">
          <div class="cargo-ai-card-head">
            <div>
              <strong>${esc(acc.label)}</strong>
              <span class="badge ${acc.hasKey ? 'badge-LOW' : 'badge-MEDIUM'}" style="margin-left:6px;">${acc.hasKey ? 'Aktif: ' + esc(acc.maskedKey) : 'Belum Diisi'}</span>
            </div>
            <label class="cargo-check-inline">
              <input type="checkbox" ${acc.enabled ? 'checked' : ''} onchange="toggleCargoAiEnabled('${esc(acc.id)}', this.checked)" />
              <span>On</span>
            </label>
          </div>
          <div class="form-row">
            <input id="aiModel_${esc(acc.id)}" value="${esc(acc.model)}" placeholder="Model" />
            ${isGrok ? `<input id="aiUrl_${esc(acc.id)}" value="${esc(acc.baseUrl || 'https://api.x.ai/v1')}" placeholder="Base URL" />` : ''}
          </div>
          <div style="display:flex; gap:6px;">
            <input type="password" id="aiKey_${esc(acc.id)}" placeholder="${acc.hasKey ? 'Masukkan API Key baru untuk ganti...' : 'Tempel API Key di sini...'}" style="flex:1;" />
            <button type="button" class="btn-primary btn-sm" onclick="saveCargoAiAccount('${esc(acc.id)}', ${isGrok})">Simpan</button>
            ${acc.hasKey ? `<button type="button" class="btn-red btn-sm" onclick="clearCargoAiKey('${esc(acc.id)}')">Hapus</button>` : ''}
          </div>
          <div class="muted mono" style="font-size:11px; display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
            <span>Req: ${acc.requests || 0} • Err: ${acc.errors || 0}</span>
            <span>${acc.lastUsedAt ? 'Terakhir: ' + formatRelativeTime(acc.lastUsedAt) : 'Belum dipakai'}</span>
          </div>
          ${acc.lastError ? `<div class="alert-error" style="font-size:11px; padding:5px 8px;">${esc(acc.lastError)}</div>` : ''}
        </div>`;
      })
      .join('');
  }

  // Shift History & Billing — hanya dirender di dashboard Owner (gabungan semua akun WA)
  if (!isWorker) {
    const rawShifts = fleet?.shifts || cargo.shiftLogs || [];
    const shiftAccFilter = document.getElementById('cargoShiftAccountFilter')?.value || 'ALL';
    const shifts = rawShifts.filter((s) => shiftAccFilter === 'ALL' || (s.instanceId || 'utama') === shiftAccFilter);
    setText('cargoShiftCount', String(shifts.length));
    const shiftBox = document.getElementById('cargoShiftList');
    if (shiftBox) {
      if (shifts.length === 0) {
        shiftBox.innerHTML = '<div class="empty-state">Belum ada riwayat shift. List otomatis yang terkirim akan tercatat di sini.</div>';
      } else {
        shiftBox.innerHTML = shifts
          .map((s) => {
            const badgeCls =
              s.status === 'LUNAS'
                ? 'badge-LOW'
                : s.status === 'TERKIRIM' || s.status === 'TERKONFIRMASI'
                ? 'badge-MEDIUM'
                : 'badge-HIGH';
            const instArg = s.instanceId ? `'${esc(s.instanceId)}'` : 'undefined';
            const instBadge = s.instanceName
              ? `<span class="badge badge-MEDIUM" style="font-size:10px;">${esc(s.instanceName)}</span>`
              : '';
            const partialNote =
              s.status !== 'LUNAS' && Array.isArray(s.paidNames) && s.paidNames.length > 0
                ? `<div style="font-size:11px; color:#6ee7b7; margin-top:2px;">Sudah bayar (${fmtRp(s.paidAmount)}): ${esc(s.paidNames.join(', '))} • Sisa: ${fmtRp(s.pendingAmount)}</div>`
                : '';
            return `<div class="cargo-shift-row">
              <div style="flex:1; min-width:0;">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  ${instBadge}
                  <span class="badge ${badgeCls}">${esc(s.status)}</span>
                  <span class="badge ${s.channel === 'EXPRESS' ? 'badge-HIGH' : 'badge-LOW'}">${esc(s.channel || 'CARGO')}</span>
                  <strong>${esc(s.dateStr)} • Shift ${esc(s.shiftLabel)}</strong>
                  <span class="muted mono" style="font-size:11.5px;">Klp ${esc(s.rosterGroup)}</span>
                  <span class="mono" style="color:#10b981; font-weight:700;">${fmtRp(s.totalAmount)}</span>
                </div>
                <div style="font-size:12.5px; margin-top:4px;">${esc((s.names || []).join(', ') || '-')}</div>
                ${partialNote}
                <div class="muted" style="font-size:11px; margin-top:2px;">${esc(s.aiProvider || '')} ${s.notes ? '• ' + esc(s.notes) : ''}</div>
              </div>
              <div class="cargo-row-actions">
                <button type="button" class="btn-indigo btn-sm" onclick="openCargoShiftEditModal('${esc(s.id)}', ${instArg})">Edit Bayar</button>
                ${s.status !== 'LUNAS' && s.totalAmount > 0 ? `<button type="button" class="btn-green btn-sm" onclick="setCargoShiftStatus('${esc(s.id)}', 'LUNAS', ${instArg})">Lunas</button>` : ''}
                ${s.status === 'TERKIRIM' ? `<button type="button" class="btn-amber btn-sm" onclick="setCargoShiftStatus('${esc(s.id)}', 'TERKONFIRMASI', ${instArg})">OK</button>` : ''}
                <button type="button" class="btn-red btn-sm" onclick="deleteCargoShift('${esc(s.id)}', ${instArg})">Hapus</button>
              </div>
            </div>`;
          })
          .join('');
      }
    }
  }

  // Activity Log
  const logs = cargo.activityLogs || [];
  setText('cargoLogCount', String(logs.length));
  const logBox = document.getElementById('cargoActivityList');
  if (logBox) {
    if (logs.length === 0) {
      logBox.innerHTML = '<div class="empty-state">Belum ada aktivitas di grup cargo.</div>';
    } else {
      logBox.innerHTML = logs
        .map((l) => {
          const cls = l.level === 'success' ? 'badge-LOW' : l.level === 'warn' ? 'badge-MEDIUM' : l.level === 'error' ? 'badge-HIGH' : 'badge-LOW';
          return `<div class="cargo-log-row">
            <div style="flex:1;">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <span class="badge ${cls}">${esc(l.event)}</span>
                <span class="muted mono" style="font-size:11px;">${formatRelativeTime(l.timestamp)}</span>
              </div>
              <div style="font-size:12px; margin-top:3px; line-height:1.45;">${esc(l.detail)}</div>
            </div>
          </div>`;
        })
        .join('');
    }
  }
}

async function toggleCargoEnabled() {
  const cur = Boolean(appState?.cargo?.config?.enabled);
  try {
    const res = await api('/api/cargo/config', {
      method: 'POST',
      body: JSON.stringify({ enabled: !cur }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast(!cur ? 'Auto-List CARGO DIAKTIFKAN!' : 'Auto-List CARGO DIMATIKAN.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah status cargo', 'error');
  }
}

async function toggleExpressEnabled() {
  const cur = Boolean(appState?.cargo?.config?.expressEnabled);
  try {
    const res = await api('/api/cargo/config', {
      method: 'POST',
      body: JSON.stringify({ expressEnabled: !cur }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast(!cur ? 'Auto-List EXPRESS DIAKTIFKAN!' : 'Auto-List EXPRESS DIMATIKAN.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah status express', 'error');
  }
}

async function quickToggleCargoFlag(key, value, label) {
  try {
    const res = await api('/api/cargo/config', {
      method: 'POST',
      body: JSON.stringify({ [key]: Boolean(value) }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast(`${label} ${value ? 'DIAKTIFKAN' : 'DIMATIKAN'} & tersimpan!`, 'success');
  } catch (err) {
    showToast(err.message || `Gagal menyimpan ${label}`, 'error');
  }
}

async function checkCargoGroupStatus() {
  const btn = document.getElementById('cargoCheckGroupBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/cargo/check-group', { method: 'POST' });
    if (appState && res.cargo) appState.cargo = res.cargo;
    renderCargo();
    showToast(res.message || 'Status grup diperbarui.', res.ok ? 'success' : 'error');
  } catch (err) {
    showToast(err.message || 'Gagal cek grup WA', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function saveCargoConfig() {
  const payload = {
    groupKeywords: document.getElementById('cargoGroupKeywords').value.split(',').map((s) => s.trim()).filter(Boolean),
    expressGroupKeywords: document.getElementById('expressGroupKeywords').value.split(',').map((s) => s.trim()).filter(Boolean),
    adminNames: document.getElementById('cargoAdminNames').value.split(',').map((s) => s.trim()).filter(Boolean),
    pricePerPerson: Number(document.getElementById('cargoPricePerPerson').value || 7000),
    maxShiftsPerDay: Number(document.getElementById('cargoMaxShifts').value || 1),
    maxNamesPerReply: Number(document.getElementById('cargoMaxNames').value || 5),
    rotationMode: document.getElementById('cargoRotationMode').value,
    activeRosterGroup: document.getElementById('cargoActiveGroupSelect').value,
    replyFormat: document.getElementById('cargoReplyFormat').value,
    replyPrefix: document.getElementById('cargoReplyPrefix').value,
    typingDelayMinSec: Number(document.getElementById('cargoTypingMin').value || 2),
    typingDelayMaxSec: Number(document.getElementById('cargoTypingMax').value || 5),
    cooldownMinutes: Number(document.getElementById('cargoCooldown').value || 60),
    adminOnlyStrict: document.getElementById('cargoAdminOnlyStrict').checked,
    respectAnnounceLock: document.getElementById('cargoRespectLock').checked,
    antiSuspicionEnabled: document.getElementById('cargoAntiSuspicion').checked,
    neverTakeAllSlots: document.getElementById('cargoNeverTakeAll').checked,
    autoDisableAfterSend: document.getElementById('cargoAutoDisableAfterSend').checked,
  };
  try {
    const res = await api('/api/cargo/config', { method: 'POST', body: JSON.stringify(payload) });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast('Pengaturan Bisnis Cargo tersimpan!', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal menyimpan pengaturan', 'error');
  }
}

async function saveCargoAiMode() {
  const mode = document.getElementById('cargoAiMode').value;
  try {
    const res = await api('/api/cargo/config', { method: 'POST', body: JSON.stringify({ aiMode: mode }) });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast(`Mode rotasi AI diubah ke ${mode}.`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah mode AI', 'error');
  }
}

async function saveCargoAiAccount(id, isGrok) {
  const model = document.getElementById(`aiModel_${id}`)?.value?.trim();
  const apiKey = document.getElementById(`aiKey_${id}`)?.value?.trim();
  const baseUrl = isGrok ? document.getElementById(`aiUrl_${id}`)?.value?.trim() : undefined;
  try {
    const res = await api('/api/cargo/ai-account', {
      method: 'POST',
      body: JSON.stringify({ id, model, apiKey: apiKey || undefined, baseUrl }),
    });
    if (appState) appState.cargo = res.cargo;
    const keyInput = document.getElementById(`aiKey_${id}`);
    if (keyInput) keyInput.value = '';
    renderCargo();
    showToast('Akun AI Cargo diperbarui!', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal simpan akun AI', 'error');
  }
}

async function toggleCargoAiEnabled(id, enabled) {
  try {
    const res = await api('/api/cargo/ai-account', {
      method: 'POST',
      body: JSON.stringify({ id, enabled }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
  } catch (err) {
    showToast(err.message || 'Gagal ubah status akun AI', 'error');
  }
}

async function clearCargoAiKey(id) {
  try {
    const res = await api('/api/cargo/ai-account', {
      method: 'POST',
      body: JSON.stringify({ id, clearKey: true }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast('API Key akun dihapus.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal hapus key', 'error');
  }
}

async function addCargoMember() {
  const name = document.getElementById('cargoMemberName').value.trim();
  if (!name) return;
  const channel = document.getElementById('cargoMemberChannel')?.value || 'CARGO';
  const group = document.getElementById('cargoMemberGroup').value;
  const notes = document.getElementById('cargoMemberNotes').value.trim();
  const isSelf = document.getElementById('cargoMemberSelf').checked;
  try {
    const res = await api('/api/cargo/roster', {
      method: 'POST',
      body: JSON.stringify({ name, channel, group, notes, isSelf }),
    });
    if (appState) appState.cargo = res.cargo;
    document.getElementById('cargoMemberName').value = '';
    document.getElementById('cargoMemberNotes').value = '';
    document.getElementById('cargoMemberSelf').checked = false;
    renderCargo();
    showToast(`${name} ditambahkan ke ${channel} (Kelompok ${group}).`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal tambah anggota', 'error');
  }
}

async function moveCargoMemberChannel(id, channel) {
  try {
    const res = await api(`/api/cargo/roster/${id}`, {
      method: 'POST',
      body: JSON.stringify({ channel }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast(`List dipindah ke ${channel}.`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal pindah list', 'error');
  }
}

async function toggleCargoMemberActive(id, active) {
  try {
    const res = await api(`/api/cargo/roster/${id}`, {
      method: 'POST',
      body: JSON.stringify({ active }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
  } catch (err) {
    showToast(err.message || 'Gagal ubah status anggota', 'error');
  }
}

async function moveCargoMemberGroup(id, group) {
  try {
    const res = await api(`/api/cargo/roster/${id}`, {
      method: 'POST',
      body: JSON.stringify({ group }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast(`Dipindah ke Kelompok ${group}.`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal pindah kelompok', 'error');
  }
}

async function deleteCargoMember(id) {
  try {
    const res = await api(`/api/cargo/roster/${id}`, { method: 'DELETE' });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast('Anggota dihapus dari roster.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal hapus anggota', 'error');
  }
}

function fillCargoSimPreset(kind) {
  const ta = document.getElementById('cargoSimInput');
  const chk = document.getElementById('cargoSimIsAdmin');
  if (!ta || !chk) return;
  if (kind === 'empty') {
    chk.checked = true;
    ta.value = `Daftar nama-nama yang masuk Besok\nJNT CARGO\nSENIN, 22 Desember 2026 (JAM MENYUSUL)\nDIBUTUHKAN 15 ORANG\n\n1. \n2. \n3. \n4. \n5. \n6. \n\n@all silahkan isi list ya`;
  } else if (kind === 'partial4') {
    chk.checked = true;
    ta.value = `Dibutuhkan 5 orang besok pagi di Cargo\n1. Irgi\n2. \n3. \n4. \n5. `;
  } else if (kind === 'continue8') {
    chk.checked = true;
    ta.value = `Dibutuhkan 8 orang besok pagi di JNT Cargo\n1. Irgi\n2. Mahol\n3. Nasar\n4. Bayu\n5. Wahyu`;
  } else if (kind === 'full') {
    chk.checked = true;
    ta.value = `Dibutuhkan 5 orang besok pagi jam 07:44 di Express\n1. ABDILLAH IRMAN SIMUK\n2. Fikri\n3. Ahmad\n4. Fahreza\n5. Gilang Ramadhan`;
  } else {
    chk.checked = false;
    ta.value = `Woy bro kok cepat banget ko masuk list? Pakai bot atau AI kah?`;
  }
}

async function runCargoSimulator() {
  const message = document.getElementById('cargoSimInput').value.trim();
  const isAdmin = document.getElementById('cargoSimIsAdmin').checked;
  const channel = document.getElementById('cargoSimChannel')?.value || 'CARGO';
  const out = document.getElementById('cargoSimResult');
  const btn = document.getElementById('cargoSimRunBtn');
  if (!message) {
    showToast('Masukkan teks simulasi dulu.', 'error');
    return;
  }
  if (btn) btn.disabled = true;
  out.innerHTML = '<span class="muted">Menganalisis pesan dengan Cargo AI...</span>';
  try {
    const res = await api('/api/cargo/simulate', {
      method: 'POST',
      body: JSON.stringify({ message, isAdmin, channel }),
    });
    const a = res.analysis;
    const badgeCls = a.intent === 'OPEN_LIST' ? 'badge-LOW' : a.intent === 'SUSPICION_QUESTION' ? 'badge-MEDIUM' : 'badge-HIGH';
    out.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <span class="badge ${badgeCls}">${esc(a.intent)}</span>
        <span class="badge badge-MEDIUM">Shift: ${esc(a.shiftLabel)}</span>
        <span class="muted mono" style="font-size:11.5px;">${esc(a.aiProvider)} • conf ${Math.round((a.confidence || 0) * 100)}%</span>
      </div>
      <div style="font-size:12.5px; line-height:1.5;">${esc(a.reason)}</div>
      ${res.slotInfo ? `<div class="muted mono" style="font-size:11.5px;">Slot: ${esc(res.slotInfo.filledCount)} terisi / butuh ${esc(res.slotInfo.neededCount ?? '?')} • Sisa: ${esc(res.slotInfo.remainingSlots ?? '?')} • Diisi: ${esc(res.slotInfo.selectedNames?.length || 0)} org${res.slotInfo.alreadyListedNames?.length ? ` • Sudah ada: ${esc(res.slotInfo.alreadyListedNames.join(', '))}` : ''} (${esc(res.slotInfo.cappedReason)})</div>` : ''}
      <div class="cargo-preview-box">
        <div class="cargo-preview-head"><strong>${res.previewReply ? 'Balasan yang Akan Dikirim Bot:' : 'Bot TIDAK Akan Membalas'}</strong></div>
        <pre class="cargo-preview-pre">${esc(res.previewReply || '(Diam / Tidak mengirim pesan ke grup)')}</pre>
      </div>
    `;
    if (appState && res.cargo) appState.cargo = res.cargo;
    renderCargo();
  } catch (err) {
    out.innerHTML = `<div class="alert-error">${esc(err.message || 'Simulasi gagal')}</div>`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function addManualCargoShift() {
  const names = document.getElementById('cargoManualShiftNames').value.trim();
  if (!names) return;
  const instanceEl = document.getElementById('cargoManualShiftInstance');
  const instanceId = !instanceEl?.classList.contains('hidden') && instanceEl?.value ? instanceEl.value : undefined;
  const channel = document.getElementById('cargoManualShiftChannel')?.value || 'CARGO';
  const shiftLabel = document.getElementById('cargoManualShiftLabel').value;
  const rosterGroup = document.getElementById('cargoManualShiftGroup').value;
  try {
    const res = await api('/api/cargo/shifts', {
      method: 'POST',
      body: JSON.stringify({ names, channel, shiftLabel, rosterGroup, status: 'TERKONFIRMASI', instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    document.getElementById('cargoManualShiftNames').value = '';
    renderCargo();
    showToast('Shift berhasil dicatat!', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal mencatat shift', 'error');
  }
}

async function setCargoShiftStatus(id, status, instanceId) {
  try {
    const res = await api(`/api/cargo/shifts/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast(`Status shift diubah menjadi ${status}.`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah status shift', 'error');
  }
}

async function deleteCargoShift(id, instanceId) {
  try {
    const qs = instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : '';
    const res = await api(`/api/cargo/shifts/${id}${qs}`, { method: 'DELETE' });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast('Riwayat shift dihapus.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal hapus shift', 'error');
  }
}

async function payCargoPerson(personName, paid = true) {
  const accFilter = document.getElementById('fleetAccountFilter')?.value || 'ALL';
  try {
    const res = await api('/api/cargo/fleet/pay-person', {
      method: 'POST',
      body: JSON.stringify({ personName, paid, instanceId: accFilter }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    refreshOpenCargoModals();
    showToast(
      res.updatedShifts > 0
        ? `Tagihan ${personName} ditandai LUNAS!`
        : `Tidak ada tagihan tertunda untuk ${personName}.`,
      'success'
    );
  } catch (err) {
    showToast(err.message || 'Gagal melunasi tagihan pekerja', 'error');
  }
}

function onCargoQuickTypeChange() {
  const type = document.getElementById('cargoQuickType')?.value;
  const notesEl = document.getElementById('cargoQuickNotes');
  const amtEl = document.getElementById('cargoQuickAmount');
  if (notesEl) {
    notesEl.classList.toggle('hidden', type === 'PRICE');
  }
  if (amtEl) {
    amtEl.placeholder =
      type === 'PRICE'
        ? 'Tarif per list (Rp, misal: 5000 / 0)'
        : type === 'PAYMENT'
        ? 'Nominal Bayaran (Rp)'
        : 'Nominal Utang (Rp)';
  }
}

async function submitCargoQuickAction() {
  const personName = document.getElementById('cargoQuickName')?.value?.trim();
  const type = document.getElementById('cargoQuickType')?.value || 'DEBT';
  const amount = Number(document.getElementById('cargoQuickAmount')?.value);
  const notes = document.getElementById('cargoQuickNotes')?.value?.trim() || '';
  if (!personName) return;

  try {
    if (type === 'PRICE') {
      if (!Number.isFinite(amount) || amount < 0) {
        showToast('Nominal tarif harus >= 0.', 'error');
        return;
      }
      const res = await api('/api/cargo/fleet/person-price', {
        method: 'POST',
        body: JSON.stringify({ personName, price: amount, applyToUnpaid: false }),
      });
      if (appState) appState.cargo = res.cargo;
      showToast(`Tarif khusus ${personName} diatur ke ${fmtRp(amount)}/list!`, 'success');
    } else {
      if (!Number.isFinite(amount) || amount <= 0) {
        showToast('Nominal harus lebih dari 0.', 'error');
        return;
      }
      const accFilter = document.getElementById('fleetAccountFilter')?.value || 'ALL';
      const instanceId = type === 'PAYMENT' ? (accFilter !== 'ALL' ? accFilter : 'auto') : accFilter !== 'ALL' ? accFilter : undefined;
      const res = await api('/api/cargo/ledger', {
        method: 'POST',
        body: JSON.stringify({ personName, type, amount, notes, instanceId }),
      });
      if (appState) appState.cargo = res.cargo;
      showToast(
        type === 'PAYMENT'
          ? `Bayaran ${fmtRp(amount)} dari ${personName} tercatat!`
          : `Utang ${fmtRp(amount)} untuk ${personName} tercatat!`,
        'success'
      );
    }
    document.getElementById('cargoQuickAmount').value = '';
    document.getElementById('cargoQuickNotes').value = '';
    renderCargo();
    refreshOpenCargoModals();
  } catch (err) {
    showToast(err.message || 'Gagal menyimpan data', 'error');
  }
}

async function deleteCargoLedgerEntry(id) {
  try {
    const res = await api(`/api/cargo/ledger/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    refreshOpenCargoModals();
    showToast('Catatan utang/bayaran dihapus.', 'info');
  } catch (err) {
    showToast(err.message || 'Gagal menghapus catatan', 'error');
  }
}

let activeModalPersonName = null;
let activeModalShift = null;

function refreshOpenCargoModals() {
  const pm = document.getElementById('cargoPersonModal');
  if (pm && !pm.classList.contains('hidden') && activeModalPersonName) {
    renderCargoPersonModalBody();
  }
  const sm = document.getElementById('cargoShiftEditModal');
  if (sm && !sm.classList.contains('hidden') && activeModalShift) {
    renderCargoShiftEditModalBody();
  }
}

function openCargoPersonModal(personName, initialType = 'DEBT') {
  activeModalPersonName = personName;
  const titleEl = document.getElementById('cargoPersonModalTitle');
  if (titleEl) titleEl.textContent = `Kelola Harga, Utang & Bayaran — ${personName}`;
  renderCargoPersonModalBody(initialType);
  document.getElementById('cargoPersonModal')?.classList.remove('hidden');
  setTimeout(() => {
    const amtEl = document.getElementById('pmLedgerAmount');
    if (amtEl && (initialType === 'DEBT' || initialType === 'PAYMENT' || initialType === 'SHIFT')) {
      amtEl.focus();
    }
  }, 40);
}

function closeCargoPersonModal() {
  activeModalPersonName = null;
  document.getElementById('cargoPersonModal')?.classList.add('hidden');
}

function onPmActionTypeChange() {
  const type = document.getElementById('pmLedgerType')?.value || 'DEBT';
  const shiftOpts = document.getElementById('pmShiftExtraFields');
  const notesEl = document.getElementById('pmLedgerNotes');
  const amtEl = document.getElementById('pmLedgerAmount');
  if (shiftOpts) shiftOpts.classList.toggle('hidden', type !== 'SHIFT');
  if (notesEl) notesEl.classList.toggle('hidden', type === 'SHIFT');
  if (amtEl) {
    amtEl.placeholder = type === 'SHIFT' ? 'Tarif Rp' : 'Nominal (Rp)';
    if (type === 'SHIFT' && !amtEl.value) {
      amtEl.value = document.getElementById('pmCustomPriceInput')?.value || '7000';
    }
  }
}

function renderCargoPersonModalBody(initialType = 'DEBT') {
  const bodyEl = document.getElementById('cargoPersonModalBody');
  const fleet = appState?.cargo?.fleet;
  if (!bodyEl || !fleet || !activeModalPersonName) return;

  const key = activeModalPersonName.trim().toLowerCase();
  const person = (fleet.perPerson || []).find((p) => p.key === key);
  const defaultPrice = fleet.defaultPricePerPerson ?? 7000;
  const hasCustom = Object.prototype.hasOwnProperty.call(fleet.personPrices || {}, key);
  const currentRate = hasCustom ? Number(fleet.personPrices[key]) : defaultPrice;
  const instList = fleet.instances || [];

  const personShifts = (fleet.shifts || []).filter((s) =>
    (s.names || []).some((n) => n.trim().toLowerCase() === key)
  );
  const personLedger = (fleet.ledger || []).filter(
    (l) => l.personName.trim().toLowerCase() === key
  );

  const summaryHtml = person
    ? `<div class="muted mono" style="font-size:12px; margin-bottom:12px;">
        Total Tagihan: <strong>${fmtRp(person.allTimeAmount)}</strong> (Shift ${fmtRp(person.shiftAmount)} + Utang ${fmtRp(person.debtAmount)}) •
        Terbayar: <strong style="color:#6ee7b7;">${fmtRp(person.paidAmount)}</strong> •
        Sisa Belum Lunas: <strong style="color:${person.pendingAmount > 0 ? '#fcd34d' : '#94a3b8'};">${fmtRp(person.pendingAmount)}</strong>
      </div>`
    : `<div class="muted" style="font-size:12px; margin-bottom:12px;">Belum ada shift tercatat untuk ${esc(activeModalPersonName)}. Tarif default: ${fmtRp(defaultPrice)}.</div>`;

  const shiftsHtml =
    personShifts.length === 0
      ? '<div class="muted" style="font-size:12px;">Belum ada riwayat shift untuk orang ini.</div>'
      : personShifts
          .map((s) => {
            const curAmt = s.amountsByKey?.[key] ?? (s.names?.length ? Math.round((Number(s.totalAmount) || 0) / s.names.length) : defaultPrice);
            const isPaid = s.status === 'LUNAS' || (Array.isArray(s.paidNames) && s.paidNames.some((n) => n.trim().toLowerCase() === key));
            const instId = s.instanceId || 'utama';
            return `<div class="cargo-edit-row">
              <div style="flex:1; min-width:170px;">
                <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                  <span class="badge badge-MEDIUM" style="font-size:10px;">${esc(s.instanceName || 'Utama')}</span>
                  <span class="badge ${s.channel === 'EXPRESS' ? 'badge-HIGH' : 'badge-LOW'}" style="font-size:10px;">${esc(s.channel || 'CARGO')}</span>
                  <strong>${esc(s.dateStr)} • ${esc(s.shiftLabel)}</strong>
                </div>
                <div class="muted" style="font-size:11px; margin-top:2px;">Status shift: ${esc(s.status)} • Total shift: ${fmtRp(s.totalAmount)}</div>
              </div>
              <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                <input type="number" min="0" step="500" id="pmShiftAmt_${esc(s.id)}" value="${curAmt}" style="width:95px; margin:0; padding:5px 8px;" />
                <button type="button" class="btn-primary btn-sm" onclick="savePersonShiftAmountFromModal('${esc(s.id)}', '${esc(instId)}')">Simpan</button>
                <button type="button" class="btn-sm ${isPaid ? 'btn-amber' : 'btn-green'}" onclick="togglePersonShiftPaidFromModal('${esc(s.id)}', '${esc(instId)}', ${!isPaid})">${isPaid ? '✓ Lunas' : 'Lunaskan'}</button>
                <button type="button" class="btn-red btn-sm" onclick="removePersonFromShiftModal('${esc(s.id)}', '${esc(instId)}')" title="Hapus ${esc(activeModalPersonName)} dari shift ini">Hapus</button>
              </div>
            </div>`;
          })
          .join('');

  const ledgerHtml =
    personLedger.length === 0
      ? '<div class="muted" style="font-size:12px;">Belum ada catatan utang atau bayaran manual.</div>'
      : personLedger
          .map((l) => {
            return `<div class="cargo-edit-row">
              <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; flex:1;">
                <select id="pmLedType_${esc(l.id)}" style="width:auto; margin:0; padding:4px 6px; font-size:11.5px;">
                  <option value="DEBT" ${l.type === 'DEBT' ? 'selected' : ''}>💸 UTANG</option>
                  <option value="PAYMENT" ${l.type === 'PAYMENT' ? 'selected' : ''}>💵 BAYAR</option>
                </select>
                <input type="number" min="1" step="500" id="pmLedAmt_${esc(l.id)}" value="${l.amount}" style="width:95px; margin:0; padding:4px 8px;" />
                <input id="pmLedNotes_${esc(l.id)}" value="${esc(l.notes || '')}" placeholder="Catatan..." style="flex:1; min-width:110px; margin:0; padding:4px 8px;" />
                <span class="muted mono" style="font-size:11px;">${esc(l.dateStr)}</span>
              </div>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn-primary btn-sm" onclick="saveLedgerEditFromModal('${esc(l.id)}')">Simpan</button>
                <button type="button" class="btn-red btn-sm" onclick="deleteCargoLedgerEntry('${esc(l.id)}')">Hapus</button>
              </div>
            </div>`;
          })
          .join('');

  const instOptions = instList
    .map((i) => `<option value="${esc(i.id)}">${esc(i.name)} (:${i.port})</option>`)
    .join('');

  bodyEl.innerHTML = `
    ${summaryHtml}
    <div class="cargo-modal-section">
      <h4>1. Tambah Utang, Bayaran, atau List Shift Baru</h4>
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <select id="pmLedgerType" onchange="onPmActionTypeChange()" style="width:auto; margin:0;">
          <option value="DEBT" ${initialType === 'DEBT' ? 'selected' : ''}>💸 + Utang / Kasbon</option>
          <option value="PAYMENT" ${initialType === 'PAYMENT' ? 'selected' : ''}>💵 + Bayaran / Cicilan</option>
          <option value="SHIFT" ${initialType === 'SHIFT' ? 'selected' : ''}>📋 + Tambah List Shift</option>
        </select>
        <input type="number" id="pmLedgerAmount" min="0" step="500" placeholder="Nominal (Rp)" style="width:125px; margin:0;" />
        <input id="pmLedgerNotes" placeholder="Catatan (opsional)" style="flex:1; min-width:130px; margin:0;" />
        <button type="button" class="btn-green btn-sm" onclick="submitPersonModalLedger()">+ Simpan</button>
      </div>
      <div id="pmShiftExtraFields" class="${initialType === 'SHIFT' ? '' : 'hidden'}" style="display:flex; gap:8px; flex-wrap:wrap; margin-top:8px;">
        <select id="pmShiftInst" style="width:auto; margin:0;">${instOptions}</select>
        <select id="pmShiftChannel" style="width:auto; margin:0;">
          <option value="CARGO">Cargo</option>
          <option value="EXPRESS">Express</option>
        </select>
        <select id="pmShiftLabel" style="width:auto; margin:0;">
          <option value="Pagi">Shift Pagi</option>
          <option value="Malam">Shift Malam</option>
          <option value="Express">Express</option>
          <option value="Manual">Manual</option>
        </select>
        <select id="pmShiftStatus" style="width:auto; margin:0;">
          <option value="TERKONFIRMASI">Belum Lunas</option>
          <option value="LUNAS">Sudah Lunas</option>
        </select>
      </div>
    </div>

    <div class="cargo-modal-section">
      <h4>2. Daftar List Shift (${personShifts.length} shift) — Edit Nominal / Hapus dari List</h4>
      <div style="max-height:220px; overflow-y:auto;">${shiftsHtml}</div>
    </div>

    <div class="cargo-modal-section">
      <h4>3. Edit &amp; Hapus Utang / Bayaran Manual (${personLedger.length})</h4>
      <div style="max-height:180px; overflow-y:auto;">${ledgerHtml}</div>
    </div>

    <div class="cargo-modal-section" style="margin-bottom:0;">
      <h4>4. Tarif Khusus per List (Otomatis untuk List Berikutnya)</h4>
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <input type="number" id="pmCustomPriceInput" min="0" step="500" value="${currentRate}" style="width:130px; margin:0;" />
        <label class="cargo-check-inline">
          <input type="checkbox" id="pmApplyToUnpaid" checked />
          <span>Terapkan ke shift belum lunas</span>
        </label>
        <button type="button" class="btn-primary btn-sm" onclick="savePersonModalPrice(false)">Simpan Tarif</button>
        ${hasCustom ? `<button type="button" class="btn-ghost btn-sm" onclick="savePersonModalPrice(true)">Reset Default (${fmtRp(defaultPrice)})</button>` : ''}
      </div>
    </div>
  `;
  onPmActionTypeChange();
}

async function savePersonModalPrice(clear = false) {
  if (!activeModalPersonName) return;
  const price = Number(document.getElementById('pmCustomPriceInput')?.value);
  const applyToUnpaid = Boolean(document.getElementById('pmApplyToUnpaid')?.checked);
  if (!clear && (!Number.isFinite(price) || price < 0)) {
    showToast('Nominal tarif harus >= 0.', 'error');
    return;
  }
  try {
    const res = await api('/api/cargo/fleet/person-price', {
      method: 'POST',
      body: JSON.stringify({ personName: activeModalPersonName, price, clear, applyToUnpaid }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoPersonModalBody();
    showToast(
      clear
        ? `Tarif ${activeModalPersonName} dikembalikan ke default!`
        : `Tarif ${activeModalPersonName} disimpan (${fmtRp(price)}/list)${res.updatedShifts ? ` & ${res.updatedShifts} shift diperbarui!` : '!'}`,
      'success'
    );
  } catch (err) {
    showToast(err.message || 'Gagal menyimpan tarif', 'error');
  }
}

async function submitPersonModalLedger() {
  if (!activeModalPersonName) return;
  const type = document.getElementById('pmLedgerType')?.value || 'DEBT';
  const amount = Number(document.getElementById('pmLedgerAmount')?.value);
  const notes = document.getElementById('pmLedgerNotes')?.value?.trim() || '';

  try {
    if (type === 'SHIFT') {
      if (!Number.isFinite(amount) || amount < 0) {
        showToast('Nominal tarif shift harus >= 0.', 'error');
        return;
      }
      const instanceId = document.getElementById('pmShiftInst')?.value || undefined;
      const channel = document.getElementById('pmShiftChannel')?.value || 'CARGO';
      const shiftLabel = document.getElementById('pmShiftLabel')?.value || 'Manual';
      const status = document.getElementById('pmShiftStatus')?.value || 'TERKONFIRMASI';
      const res = await api('/api/cargo/shifts', {
        method: 'POST',
        body: JSON.stringify({
          names: [activeModalPersonName],
          channel,
          shiftLabel,
          rosterGroup: 'CUSTOM',
          status,
          pricePerPerson: amount,
          instanceId,
        }),
      });
      if (appState) appState.cargo = res.cargo;
      renderCargo();
      renderCargoPersonModalBody('SHIFT');
      showToast(`List shift baru untuk ${activeModalPersonName} (${fmtRp(amount)}) ditambahkan!`, 'success');
      return;
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('Nominal harus lebih dari 0.', 'error');
      return;
    }
    const res = await api('/api/cargo/ledger', {
      method: 'POST',
      body: JSON.stringify({
        personName: activeModalPersonName,
        type,
        amount,
        notes,
        instanceId: type === 'PAYMENT' ? 'auto' : undefined,
      }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoPersonModalBody(type);
    showToast(
      type === 'PAYMENT' ? `Bayaran ${fmtRp(amount)} tercatat!` : `Utang ${fmtRp(amount)} tercatat!`,
      'success'
    );
  } catch (err) {
    showToast(err.message || 'Gagal menyimpan data', 'error');
  }
}

async function saveLedgerEditFromModal(ledgerId) {
  const type = document.getElementById(`pmLedType_${ledgerId}`)?.value || 'DEBT';
  const amount = Number(document.getElementById(`pmLedAmt_${ledgerId}`)?.value);
  const notes = document.getElementById(`pmLedNotes_${ledgerId}`)?.value || '';
  if (!Number.isFinite(amount) || amount <= 0) {
    showToast('Nominal harus lebih dari 0.', 'error');
    return;
  }
  try {
    const res = await api(`/api/cargo/ledger/${encodeURIComponent(ledgerId)}`, {
      method: 'POST',
      body: JSON.stringify({ type, amount, notes }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoPersonModalBody();
    showToast('Catatan utang/bayaran diperbarui!', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal edit catatan', 'error');
  }
}

async function removePersonFromShiftModal(shiftId, instanceId) {
  if (!activeModalPersonName) return;
  try {
    const res = await api(`/api/cargo/shifts/${shiftId}/remove-person`, {
      method: 'POST',
      body: JSON.stringify({ personName: activeModalPersonName, instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoPersonModalBody();
    showToast(`${activeModalPersonName} dihapus dari shift ini.`, 'info');
  } catch (err) {
    showToast(err.message || 'Gagal hapus dari shift', 'error');
  }
}

async function savePersonShiftAmountFromModal(shiftId, instanceId) {
  if (!activeModalPersonName) return;
  const amt = Number(document.getElementById(`pmShiftAmt_${shiftId}`)?.value);
  if (!Number.isFinite(amt) || amt < 0) {
    showToast('Nominal bayaran harus >= 0.', 'error');
    return;
  }
  try {
    const res = await api(`/api/cargo/shifts/${shiftId}/person-amount`, {
      method: 'POST',
      body: JSON.stringify({ personName: activeModalPersonName, amount: amt, instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoPersonModalBody();
    showToast(`Bayaran ${activeModalPersonName} pada shift ini diubah jadi ${fmtRp(amt)}!`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah nominal shift', 'error');
  }
}

async function togglePersonShiftPaidFromModal(shiftId, instanceId, paid) {
  if (!activeModalPersonName) return;
  try {
    const res = await api(`/api/cargo/shifts/${shiftId}/pay-person`, {
      method: 'POST',
      body: JSON.stringify({ personName: activeModalPersonName, paid, instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoPersonModalBody();
    showToast(paid ? 'Ditandai Lunas!' : 'Status Lunas dibatalkan.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah status bayar', 'error');
  }
}

function openCargoShiftEditModal(shiftId, instanceId) {
  activeModalShift = { shiftId, instanceId: instanceId || 'utama' };
  renderCargoShiftEditModalBody();
  document.getElementById('cargoShiftEditModal')?.classList.remove('hidden');
}

function closeCargoShiftEditModal() {
  activeModalShift = null;
  document.getElementById('cargoShiftEditModal')?.classList.add('hidden');
}

function renderCargoShiftEditModalBody() {
  const bodyEl = document.getElementById('cargoShiftEditModalBody');
  const titleEl = document.getElementById('cargoShiftEditModalTitle');
  const fleet = appState?.cargo?.fleet;
  const list = fleet?.shifts || appState?.cargo?.shiftLogs || [];
  if (!bodyEl || !activeModalShift) return;

  const s = list.find((x) => x.id === activeModalShift.shiftId);
  if (!s) {
    bodyEl.innerHTML = '<div class="muted">Shift tidak ditemukan.</div>';
    return;
  }
  if (titleEl) {
    titleEl.textContent = `Edit Bayaran Shift • ${s.dateStr} (${s.channel || 'CARGO'})`;
  }

  const names = s.names || [];
  const defaultUnit = names.length ? Math.round((Number(s.totalAmount) || 0) / names.length) : 7000;
  const instId = s.instanceId || activeModalShift.instanceId || 'utama';

  bodyEl.innerHTML = `
    <div class="muted mono" style="font-size:12px; margin-bottom:10px;">
      Akun: <strong>${esc(s.instanceName || 'Utama')}</strong> • Status: <strong>${esc(s.status)}</strong> • Total Shift: <strong style="color:#6ee7b7;">${fmtRp(s.totalAmount)}</strong>
    </div>
    <div class="cargo-modal-section" style="margin-bottom:0;">
      ${names
        .map((n, i) => {
          const k = n.trim().toLowerCase();
          const curAmt = s.amountsByKey?.[k] ?? defaultUnit;
          const isPaid = s.status === 'LUNAS' || (Array.isArray(s.paidNames) && s.paidNames.some((p) => p.trim().toLowerCase() === k));
          return `<div class="cargo-edit-row">
            <div>
              <strong>${i + 1}. ${esc(n)}</strong>
              <span class="badge ${isPaid ? 'badge-LOW' : 'badge-HIGH'}" style="font-size:10px; margin-left:6px;">${isPaid ? 'Lunas' : 'Belum'}</span>
            </div>
            <div style="display:flex; gap:6px; align-items:center;">
              <input type="number" min="0" step="500" id="seAmt_${i}" value="${curAmt}" style="width:105px; margin:0; padding:5px 8px;" />
              <button type="button" class="btn-primary btn-sm" data-person="${esc(n)}" onclick="saveShiftEditRow('${esc(s.id)}', '${esc(instId)}', this.dataset.person, ${i})">Simpan</button>
              <button type="button" class="btn-sm ${isPaid ? 'btn-amber' : 'btn-green'}" data-person="${esc(n)}" onclick="toggleShiftEditPaid('${esc(s.id)}', '${esc(instId)}', this.dataset.person, ${!isPaid})">${isPaid ? 'Batal' : 'Lunas'}</button>
              <button type="button" class="btn-red btn-sm" data-person="${esc(n)}" onclick="removePersonFromShiftEditModal('${esc(s.id)}', '${esc(instId)}', this.dataset.person)">Hapus</button>
            </div>
          </div>`;
        })
        .join('')}
    </div>
  `;
}

async function saveShiftEditRow(shiftId, instanceId, personName, idx) {
  const amt = Number(document.getElementById(`seAmt_${idx}`)?.value);
  if (!Number.isFinite(amt) || amt < 0) {
    showToast('Nominal bayaran harus >= 0.', 'error');
    return;
  }
  try {
    const res = await api(`/api/cargo/shifts/${shiftId}/person-amount`, {
      method: 'POST',
      body: JSON.stringify({ personName, amount: amt, instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoShiftEditModalBody();
    showToast(`Bayaran ${personName} diubah ke ${fmtRp(amt)}!`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah bayaran shift', 'error');
  }
}

async function toggleShiftEditPaid(shiftId, instanceId, personName, paid) {
  try {
    const res = await api(`/api/cargo/shifts/${shiftId}/pay-person`, {
      method: 'POST',
      body: JSON.stringify({ personName, paid, instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    renderCargoShiftEditModalBody();
    showToast(paid ? `${personName} ditandai Lunas!` : `Lunas ${personName} dibatalkan.`, 'success');
  } catch (err) {
    showToast(err.message || 'Gagal ubah status bayar', 'error');
  }
}

async function removePersonFromShiftEditModal(shiftId, instanceId, personName) {
  try {
    const res = await api(`/api/cargo/shifts/${shiftId}/remove-person`, {
      method: 'POST',
      body: JSON.stringify({ personName, instanceId }),
    });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    if (res.deletedShift) {
      closeCargoShiftEditModal();
      showToast(`${personName} dihapus & shift kosong ikut dihapus.`, 'info');
    } else {
      renderCargoShiftEditModalBody();
      showToast(`${personName} dihapus dari shift ini.`, 'info');
    }
  } catch (err) {
    showToast(err.message || 'Gagal hapus dari shift', 'error');
  }
}

async function clearCargoLogs() {
  try {
    const res = await api('/api/cargo/logs', { method: 'DELETE' });
    if (appState) appState.cargo = res.cargo;
    renderCargo();
    showToast('Log aktivitas cargo dibersihkan.', 'success');
  } catch (err) {
    showToast(err.message || 'Gagal bersihkan log', 'error');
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
