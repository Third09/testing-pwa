import {
  getSettings,
  saveSettings,
  getAllRoster,
  savePerson,
  deletePerson,
  replaceRosterFromDesktop,
  getAllLogs,
  addLog,
  deleteLog,
  clearAllLogs,
  exportLogsAsCSV,
  exportLogsAsJSON
} from './db.js';
import { CameraController, fileToDataUrl } from './camera.js';
import { extractDescriptor, verifyAttendance, testGeminiConnection } from './vision.js';

const checkinCam = new CameraController();
const enrollCam = new CameraController();

let state = {
  activeTab: 'tab-checkin',
  action: 'in',
  roster: [],
  logs: [],
  settings: getSettings(),
  pendingResult: null,
  pendingSnapshot: null,
  enrollPhotoDataUrl: null,
  modalLogId: null,
  deferredInstallPrompt: null
};

// --- DOM Helpers ---
const $ = (id) => document.getElementById(id);

function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), duration);
}

function updateNetworkStatus() {
  const pill = $('network-pill');
  const online = navigator.onLine;
  pill.textContent = online ? 'Online' : 'Offline';
  pill.className = `status-pill ${online ? 'online' : 'offline'}`;
}

function updateHeaderMode() {
  const labels = {
    hybrid: state.settings.geminiApiKey ? 'Hybrid AI Mode' : 'Hybrid (On-Device Ready)',
    'on-device': 'On-Device Offline AI',
    gemini: 'Gemini Vision AI'
  };
  $('header-mode-label').textContent = labels[state.settings.aiMode] || 'Hybrid AI Mode';
}

// --- Initialization ---
async function init() {
  applyServerQueryParam();
  registerSW();
  setupInstallPrompt();
  updateNetworkStatus();
  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);

  bindNavigation();
  bindCheckinEvents();
  bindRosterEvents();
  bindLogsEvents();
  bindSettingsEvents();
  bindModalEvents();

  await refreshData();
  applySettingsToUI();
  if (state.settings.autoSyncDesktop && navigator.onLine) {
    syncWithDesktop(true);
  }
  window.addEventListener('online', () => {
    if (state.settings.autoSyncDesktop) syncWithDesktop(true);
  });
  await startCheckinCamera();
}

function applyServerQueryParam() {
  const params = new URLSearchParams(window.location.search);
  const serverParam = params.get('server');
  if (serverParam) {
    const cleanUrl = serverParam.trim().replace(/\/+$/, '');
    state.settings = saveSettings({ desktopServerUrl: cleanUrl, autoSyncDesktop: true });
    params.delete('server');
    const remaining = params.toString();
    const nextUrl = window.location.pathname + (remaining ? `?${remaining}` : '');
    window.history.replaceState({}, '', nextUrl);
  }
}

function getDesktopBaseUrl() {
  const url = (state.settings.desktopServerUrl || '').trim().replace(/\/+$/, '');
  return url;
}

const SYNC_HEADERS = {
  'Bypass-Tunnel-Reminder': 'true',
  'ngrok-skip-browser-warning': 'true'
};

async function syncWithDesktop(quiet = false) {
  const baseUrl = getDesktopBaseUrl();
  if (!baseUrl || baseUrl === 'null' || baseUrl.startsWith('file:')) {
    if (!quiet) showToast('Set your Laptop Server / Tunnel URL in Settings.');
    return;
  }

  try {
    // 1. Pull initial roster (names & ID pictures) from Desktop
    const rosterRes = await fetch(`${baseUrl}/api/roster`, { headers: SYNC_HEADERS });
    if (!rosterRes.ok) throw new Error(`Desktop roster HTTP ${rosterRes.status}`);
    const rosterData = await rosterRes.json();
    if (Array.isArray(rosterData.roster)) {
      await replaceRosterFromDesktop(rosterData.roster);
    }

    // 2. Push any unsynced local logs to Desktop
    const allLogs = await getAllLogs();
    const unsynced = allLogs.filter((l) => !l.synced);
    if (unsynced.length > 0) {
      const pushRes = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...SYNC_HEADERS },
        body: JSON.stringify({ logs: unsynced })
      });
      if (pushRes.ok) {
        for (const l of unsynced) {
          await addLog({ ...l, synced: true });
        }
      }
    }

    await refreshData();
    if (!quiet) {
      showToast(`Synced ${rosterData.roster?.length ?? 0} people & ${unsynced.length} new log(s).`);
    }
  } catch (err) {
    if (!quiet) showToast(`Desktop sync failed: ${err.message}`);
  }
}

function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  }
}

function setupInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('install-btn').classList.remove('hidden');
  });

  $('install-btn').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $('install-btn').classList.add('hidden');
  });
}

async function refreshData() {
  const [roster, logs] = await Promise.all([getAllRoster(), getAllLogs()]);
  state.roster = roster;
  state.logs = logs;
  renderPersonSelect();
  renderRosterList();
  renderLogsList();
}

// --- Navigation ---
function bindNavigation() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.dataset.tab;
      if (target === state.activeTab) return;

      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(target).classList.add('active');
      state.activeTab = target;

      if (target === 'tab-checkin') {
        if (!state.pendingResult) {
          await startCheckinCamera();
        }
      } else {
        checkinCam.stop();
        enrollCam.stop();
      }
    });
  });
}

// --- Check-In Tab ---
async function startCheckinCamera() {
  $('camera-error').classList.add('hidden');
  $('checkin-preview-img').classList.add('hidden');
  $('checkin-video').classList.remove('hidden');
  $('face-guide').classList.remove('hidden');

  const res = await checkinCam.start($('checkin-video'));
  if (!res.ok) {
    $('camera-error-text').textContent = res.error;
    $('camera-error').classList.remove('hidden');
  }
}

function resetCheckinView() {
  state.pendingResult = null;
  state.pendingSnapshot = null;
  $('verify-result-card').classList.add('hidden');
  startCheckinCamera();
}

function bindCheckinEvents() {
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.action = btn.dataset.action;
    });
  });

  $('retry-camera-btn').addEventListener('click', startCheckinCamera);

  $('switch-cam-btn').addEventListener('click', async () => {
    const res = await checkinCam.switchCamera($('checkin-video'));
    if (!res.ok) showToast(res.error);
  });

  $('capture-verify-btn').addEventListener('click', async () => {
    if (!checkinCam.isActive()) {
      showToast('Camera is not active. Use upload or retry camera.');
      return;
    }
    const frame = checkinCam.captureFrame($('checkin-video'));
    await runVerification(frame.dataUrl);
  });

  $('checkin-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await fileToDataUrl(file);
      await runVerification(dataUrl);
    } catch (err) {
      showToast(err.message);
    } finally {
      e.target.value = '';
    }
  });

  $('retake-btn').addEventListener('click', resetCheckinView);
  $('save-log-btn').addEventListener('click', confirmAndSaveLog);
}

async function runVerification(liveDataUrl) {
  if (state.roster.length === 0) {
    showToast('Enroll at least one person in the Roster tab first.');
    return;
  }

  const btn = $('capture-verify-btn');
  const labelEl = btn.querySelector('.shutter-label');
  btn.disabled = true;
  labelEl.textContent = 'Verifying...';

  // Freeze preview
  checkinCam.stop();
  $('checkin-video').classList.add('hidden');
  $('face-guide').classList.add('hidden');
  $('checkin-preview-img').src = liveDataUrl;
  $('checkin-preview-img').classList.remove('hidden');

  try {
    const selectedId = $('checkin-person').value;
    const person =
      selectedId === '__auto__'
        ? null
        : state.roster.find((p) => p.id === selectedId) || null;

    const result = await verifyAttendance({
      liveDataUrl,
      person,
      roster: state.roster,
      settings: state.settings
    });

    state.pendingResult = result;
    state.pendingSnapshot = liveDataUrl;

    if (state.settings.autoSaveOnMatch && result.matched) {
      await confirmAndSaveLog();
      showToast(`Logged ${result.person.name} (${result.score}%)`);
      return;
    }

    renderVerificationResult(result, liveDataUrl);
  } catch (err) {
    showToast(err.message || 'Verification failed.');
    resetCheckinView();
  } finally {
    btn.disabled = false;
    labelEl.textContent = 'Capture & Verify';
  }
}

function renderVerificationResult(result, liveDataUrl) {
  const badge = $('result-badge');
  badge.textContent = result.matched ? 'VERIFIED' : 'NEEDS REVIEW';
  badge.className = `badge ${result.matched ? 'pass' : 'review'}`;

  $('result-person-name').textContent = result.person.name;
  $('result-meta').textContent = `${state.action === 'out' ? 'Check Out' : 'Check In'} • ${result.method}`;
  $('result-score-text').textContent = `${result.score}%`;
  $('result-score-ring').style.borderColor = result.matched ? 'var(--success)' : 'var(--warn)';

  $('result-ref-img').src = result.person.referencePhoto;
  $('result-live-img').src = liveDataUrl;
  $('result-reasoning').textContent = result.reasoning;

  $('verify-result-card').classList.remove('hidden');
  $('verify-result-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function confirmAndSaveLog() {
  if (!state.pendingResult || !state.pendingSnapshot) return;
  const r = state.pendingResult;

  const logEntry = {
    id: crypto.randomUUID ? crypto.randomUUID() : `log-${Date.now()}`,
    personId: r.person.id,
    personName: r.person.name,
    personRole: r.person.role || '',
    action: state.action,
    timestamp: Date.now(),
    matched: r.matched,
    score: r.score,
    method: r.method,
    reasoning: r.reasoning,
    note: $('checkin-note').value.trim(),
    snapshot: state.pendingSnapshot,
    synced: false
  };

  await addLog(logEntry);
  $('checkin-note').value = '';
  if (state.settings.autoSyncDesktop && navigator.onLine) {
    await syncWithDesktop(true);
  } else {
    await refreshData();
  }
  resetCheckinView();
  showToast(`${logEntry.action === 'out' ? 'Check-Out' : 'Check-In'} logged for ${logEntry.personName}`);
}

// --- Roster Tab ---
function renderPersonSelect() {
  const select = $('checkin-person');
  const prev = select.value;
  select.innerHTML = '<option value="__auto__">✨ Auto-Identify (Scan Roster)</option>';
  for (const person of state.roster) {
    const opt = document.createElement('option');
    opt.value = person.id;
    opt.textContent = person.role ? `${person.name} (${person.role})` : person.name;
    select.appendChild(opt);
  }
  if ([...select.options].some((o) => o.value === prev)) {
    select.value = prev;
  }
}

function bindRosterEvents() {
  $('sync-roster-btn').addEventListener('click', () => syncWithDesktop(false));
  $('open-enroll-btn').addEventListener('click', () => {
    $('enroll-card').classList.remove('hidden');
  });

  $('close-enroll-btn').addEventListener('click', closeEnrollForm);

  $('enroll-cam-btn').addEventListener('click', async () => {
    $('enroll-placeholder').classList.add('hidden');
    $('enroll-preview').classList.add('hidden');
    $('enroll-video').classList.remove('hidden');
    const res = await enrollCam.start($('enroll-video'), 'user');
    if (!res.ok) {
      showToast(res.error);
      $('enroll-video').classList.add('hidden');
      $('enroll-placeholder').classList.remove('hidden');
      return;
    }
    $('enroll-snap-btn').classList.remove('hidden');
  });

  $('enroll-snap-btn').addEventListener('click', () => {
    const frame = enrollCam.captureFrame($('enroll-video'));
    state.enrollPhotoDataUrl = frame.dataUrl;
    enrollCam.stop();
    $('enroll-video').classList.add('hidden');
    $('enroll-snap-btn').classList.add('hidden');
    $('enroll-preview').src = frame.dataUrl;
    $('enroll-preview').classList.remove('hidden');
  });

  $('enroll-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await fileToDataUrl(file);
      state.enrollPhotoDataUrl = dataUrl;
      enrollCam.stop();
      $('enroll-video').classList.add('hidden');
      $('enroll-snap-btn').classList.add('hidden');
      $('enroll-placeholder').classList.add('hidden');
      $('enroll-preview').src = dataUrl;
      $('enroll-preview').classList.remove('hidden');
    } catch (err) {
      showToast(err.message);
    } finally {
      e.target.value = '';
    }
  });

  $('save-person-btn').addEventListener('click', async () => {
    const name = $('enroll-name').value.trim();
    const role = $('enroll-role').value.trim();
    if (!name) {
      showToast('Please enter a name.');
      return;
    }
    if (!state.enrollPhotoDataUrl) {
      showToast('Please capture or upload a reference photo.');
      return;
    }

    const btn = $('save-person-btn');
    btn.disabled = true;
    btn.textContent = 'Processing...';
    try {
      const descriptor = await extractDescriptor(state.enrollPhotoDataUrl);
      await savePerson({
        id: crypto.randomUUID ? crypto.randomUUID() : `person-${Date.now()}`,
        name,
        role,
        referencePhoto: state.enrollPhotoDataUrl,
        descriptor,
        createdAt: Date.now()
      });
      await refreshData();
      closeEnrollForm();
      showToast(`${name} enrolled!`);
    } catch (err) {
      showToast(err.message || 'Failed to enroll.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save to Roster';
    }
  });
}

function closeEnrollForm() {
  enrollCam.stop();
  state.enrollPhotoDataUrl = null;
  $('enroll-name').value = '';
  $('enroll-role').value = '';
  $('enroll-video').classList.add('hidden');
  $('enroll-snap-btn').classList.add('hidden');
  $('enroll-preview').classList.add('hidden');
  $('enroll-placeholder').classList.remove('hidden');
  $('enroll-card').classList.add('hidden');
}

function renderRosterList() {
  const list = $('roster-list');
  const empty = $('roster-empty');
  list.innerHTML = '';

  if (state.roster.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  for (const person of state.roster) {
    const item = document.createElement('div');
    item.className = 'list-item';
    item.innerHTML = `
      <img class="avatar" src="${person.referencePhoto}" alt="${escapeHtml(person.name)}" />
      <div class="item-body">
        <div class="item-title">${escapeHtml(person.name)}</div>
        <div class="item-sub">${escapeHtml(person.role || 'Enrolled member')}</div>
      </div>
      <button class="btn danger small" type="button">Remove</button>
    `;
    item.querySelector('button').addEventListener('click', async () => {
      await deletePerson(person.id);
      await refreshData();
      showToast(`Removed ${person.name}`);
    });
    list.appendChild(item);
  }
}

// --- Logs Tab ---
function bindLogsEvents() {
  $('logs-search').addEventListener('input', renderLogsList);
  $('logs-filter').addEventListener('change', renderLogsList);

  $('export-csv-btn').addEventListener('click', () => {
    if (state.logs.length === 0) return showToast('No logs to export.');
    exportLogsAsCSV(state.logs);
    showToast('CSV exported.');
  });

  $('export-json-btn').addEventListener('click', () => {
    if (state.logs.length === 0) return showToast('No logs to export.');
    exportLogsAsJSON(state.logs);
    showToast('JSON exported.');
  });

  $('clear-logs-btn').addEventListener('click', async () => {
    if (state.logs.length === 0) return;
    if (!confirm('Clear all attendance logs from this device?')) return;
    await clearAllLogs();
    await refreshData();
    showToast('All logs cleared.');
  });
}

function renderLogsList() {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayLogs = state.logs.filter((l) => l.timestamp >= todayStart.getTime());
  const verifiedCount = state.logs.filter((l) => l.matched).length;
  const verifiedPct = state.logs.length
    ? Math.round((verifiedCount / state.logs.length) * 100)
    : 0;

  $('stat-today').textContent = todayLogs.length;
  $('stat-verified').textContent = `${verifiedPct}%`;
  $('stat-total').textContent = state.logs.length;

  const query = $('logs-search').value.trim().toLowerCase();
  const filter = $('logs-filter').value;

  const filtered = state.logs.filter((l) => {
    if (filter === 'verified' && !l.matched) return false;
    if (filter === 'review' && l.matched) return false;
    if (query) {
      const hay = `${l.personName} ${l.personRole} ${l.note}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const list = $('logs-list');
  const empty = $('logs-empty');
  list.innerHTML = '';

  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  for (const log of filtered) {
    const item = document.createElement('div');
    item.className = 'list-item clickable';
    const timeStr = new Date(log.timestamp).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    const actionLabel = log.action === 'out' ? 'OUT' : 'IN';
    item.innerHTML = `
      <img class="avatar" src="${log.snapshot}" alt="${escapeHtml(log.personName)}" />
      <div class="item-body">
        <div class="item-title">${escapeHtml(log.personName)}</div>
        <div class="item-sub">${actionLabel} • ${timeStr} • ${log.score}% (${escapeHtml(log.method)})</div>
      </div>
      <span class="badge ${log.matched ? 'pass' : 'review'}">${log.matched ? 'PASS' : 'REVIEW'}</span>
    `;
    item.addEventListener('click', () => openLogModal(log));
    list.appendChild(item);
  }
}

// --- Modal ---
function bindModalEvents() {
  $('modal-close-btn').addEventListener('click', closeLogModal);
  $('modal-backdrop').addEventListener('click', closeLogModal);
  $('modal-delete-btn').addEventListener('click', async () => {
    if (!state.modalLogId) return;
    await deleteLog(state.modalLogId);
    closeLogModal();
    await refreshData();
    showToast('Log deleted.');
  });
}

function openLogModal(log) {
  state.modalLogId = log.id;
  $('modal-title').textContent = `${log.personName} — ${log.action === 'out' ? 'Check Out' : 'Check In'}`;
  $('modal-img').src = log.snapshot;
  $('modal-details').innerHTML = `
    <div><strong>Time:</strong> ${new Date(log.timestamp).toLocaleString()}</div>
    <div><strong>Status:</strong> ${log.matched ? 'Verified' : 'Needs Review'} (${log.score}%)</div>
    <div><strong>Method:</strong> ${escapeHtml(log.method)}</div>
    ${log.note ? `<div><strong>Note:</strong> ${escapeHtml(log.note)}</div>` : ''}
    <div><strong>AI Reasoning:</strong> ${escapeHtml(log.reasoning)}</div>
  `;
  $('log-modal').classList.remove('hidden');
}

function closeLogModal() {
  state.modalLogId = null;
  $('log-modal').classList.add('hidden');
}

// --- Settings ---
function applySettingsToUI() {
  $('setting-desktop-url').value = state.settings.desktopServerUrl || '';
  $('setting-autosync').checked = Boolean(state.settings.autoSyncDesktop);
  $('setting-aimode').value = state.settings.aiMode;
  $('setting-apikey').value = state.settings.geminiApiKey;
  $('setting-threshold').value = state.settings.threshold;
  $('threshold-val').textContent = `${state.settings.threshold}%`;
  $('setting-autolog').checked = Boolean(state.settings.autoSaveOnMatch);
  $('setting-liveness').checked = Boolean(state.settings.requireLivenessCheck);
  updateHeaderMode();
}

function bindSettingsEvents() {
  $('setting-desktop-url').addEventListener('input', (e) => {
    state.settings = saveSettings({ desktopServerUrl: e.target.value.trim() });
  });

  $('setting-autosync').addEventListener('change', (e) => {
    state.settings = saveSettings({ autoSyncDesktop: e.target.checked });
  });

  $('sync-now-btn').addEventListener('click', () => syncWithDesktop(false));

  $('setting-aimode').addEventListener('change', (e) => {
    state.settings = saveSettings({ aiMode: e.target.value });
    updateHeaderMode();
    showToast('AI mode updated.');
  });

  $('setting-apikey').addEventListener('input', (e) => {
    state.settings = saveSettings({ geminiApiKey: e.target.value.trim() });
    updateHeaderMode();
  });

  $('toggle-key-btn').addEventListener('click', () => {
    const input = $('setting-apikey');
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    $('toggle-key-btn').textContent = isHidden ? 'Hide' : 'Show';
  });

  $('setting-threshold').addEventListener('input', (e) => {
    const val = Number(e.target.value);
    $('threshold-val').textContent = `${val}%`;
    state.settings = saveSettings({ threshold: val });
  });

  $('setting-autolog').addEventListener('change', (e) => {
    state.settings = saveSettings({ autoSaveOnMatch: e.target.checked });
  });

  $('setting-liveness').addEventListener('change', (e) => {
    state.settings = saveSettings({ requireLivenessCheck: e.target.checked });
  });

  $('test-gemini-btn').addEventListener('click', async () => {
    const key = $('setting-apikey').value.trim();
    if (!key) return showToast('Enter a Gemini API key first.');
    const btn = $('test-gemini-btn');
    btn.disabled = true;
    btn.textContent = 'Testing...';
    try {
      await testGeminiConnection(key);
      showToast('Gemini API connected successfully!');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test Gemini Connection';
    }
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();
