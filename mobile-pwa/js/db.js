const DB_NAME = 'attendai-db';
const DB_VERSION = 1;
const SETTINGS_KEY = 'attendai_settings';

export const DEFAULT_SETTINGS = {
  aiMode: 'hybrid', // 'hybrid' | 'on-device' | 'gemini'
  geminiApiKey: '',
  threshold: 65,
  autoSaveOnMatch: false,
  requireLivenessCheck: true,
  desktopServerUrl:
    typeof window !== 'undefined' && !window.location.hostname.endsWith('netlify.app')
      ? window.location.origin
      : '',
  autoSyncDesktop: true
};

export function getSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  const next = { ...getSettings(), ...partial };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('roster')) {
        const rosterStore = db.createObjectStore('roster', { keyPath: 'id' });
        rosterStore.createIndex('name', 'name', { unique: false });
      }
      if (!db.objectStoreNames.contains('logs')) {
        const logsStore = db.createObjectStore('logs', { keyPath: 'id' });
        logsStore.createIndex('timestamp', 'timestamp', { unique: false });
        logsStore.createIndex('personId', 'personId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function withStore(storeName, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const result = fn(store);
        tx.oncomplete = () => resolve(result?.result ?? result);
        tx.onerror = () => reject(tx.error);
      })
  );
}

// --- Roster ---

export async function getAllRoster() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('roster', 'readonly');
    const req = tx.objectStore('roster').getAll();
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => a.name.localeCompare(b.name));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function savePerson(person) {
  return withStore('roster', 'readwrite', (store) => store.put(person));
}

export async function deletePerson(id) {
  return withStore('roster', 'readwrite', (store) => store.delete(id));
}

export async function replaceRosterFromDesktop(remoteRoster) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('roster', 'readwrite');
    const store = tx.objectStore('roster');
    store.clear();
    for (const person of remoteRoster) {
      store.put(person);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// --- Logs ---

export async function getAllLogs() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('logs', 'readonly');
    const req = tx.objectStore('logs').getAll();
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => b.timestamp - a.timestamp);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function addLog(log) {
  return withStore('logs', 'readwrite', (store) => store.put(log));
}

export async function deleteLog(id) {
  return withStore('logs', 'readwrite', (store) => store.delete(id));
}

export async function clearAllLogs() {
  return withStore('logs', 'readwrite', (store) => store.clear());
}

// --- Export Helpers ---

function escapeCSV(val) {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportLogsAsCSV(logs) {
  const headers = [
    'ID',
    'Timestamp (ISO)',
    'Local Time',
    'Person Name',
    'Role / ID',
    'Action',
    'Verified',
    'Confidence (%)',
    'Method',
    'AI Reasoning',
    'Note'
  ];

  const rows = logs.map((l) => [
    l.id,
    new Date(l.timestamp).toISOString(),
    new Date(l.timestamp).toLocaleString(),
    l.personName,
    l.personRole || '',
    l.action === 'out' ? 'Check Out' : 'Check In',
    l.matched ? 'PASS' : 'REVIEW',
    l.score ?? '',
    l.method || '',
    l.reasoning || '',
    l.note || ''
  ]);

  const csv = [headers, ...rows]
    .map((row) => row.map(escapeCSV).join(','))
    .join('\r\n');

  downloadFile(
    csv,
    `attendance-logs-${new Date().toISOString().slice(0, 10)}.csv`,
    'text/csv;charset=utf-8;'
  );
}

export function exportLogsAsJSON(logs, includeSnapshots = false) {
  const sanitized = logs.map((l) => {
    if (includeSnapshots) return l;
    const { snapshot, ...rest } = l;
    return rest;
  });
  downloadFile(
    JSON.stringify(sanitized, null, 2),
    `attendance-logs-${new Date().toISOString().slice(0, 10)}.json`,
    'application/json'
  );
}

function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
