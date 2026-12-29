/**
 * DDC GAS CONTROL v2 — Shared Data Store, Real-Time Sync & Zalo Bot Client
 * Works seamlessly in 2 modes:
 *  1) Connected to local PowerShell server or Vercel API (/api/store & /api/zalo-notify)
 *  2) Offline / static fallback using localStorage + BroadcastChannel across tabs
 */
(function (global) {
  const STORAGE_KEY = 'ddc_gas_control_v2_db';
  const SHEETS_URL_KEY = 'ddc_gas_control_v2_sheets_url';
  const DEFAULT_SHEETS_URL = 'https://script.google.com/macros/s/AKfycbxbAXrUTXsCWUw8B5t4eygdvuObA38S_aAo4PyR74hkdA-D8eG0PmDCJrbRmzSVcI5vZg/exec';
  const ID_COUNTERS_KEY = 'ddc_gas_control_v2_id_counters';
  const CHANNEL_NAME = 'ddc_gas_control_v2_sync';
  const ALLOWED_TOAST_TYPES = new Set(['success', 'error', 'warn', 'zalo', 'info']);

  const SHEETS_FETCH_TIMEOUT_MS = 15000;
  const LEGACY_DEMO_GAS_IDS = new Set(['co2-40l', 'gas-45kg']);

  function isValidAppsScriptUrl(url) {
    if (!url || typeof url !== 'string') return false;
    try {
      const u = new URL(url.trim());
      if (u.protocol !== 'https:' || u.hostname !== 'script.google.com') return false;
      return /^\/(a\/macros\/[^/]+\/)?macros\/s\/[^/]+\/exec$/.test(u.pathname);
    } catch (_) {
      return false;
    }
  }

  function stripSheetsQueryParam() {
    try {
      if (!global.history || typeof global.history.replaceState !== 'function') return;
      const u = new URL(global.location.href);
      if (!u.searchParams.has('sheets')) return;
      u.searchParams.delete('sheets');
      global.history.replaceState({}, '', u.pathname + u.search + u.hash);
    } catch (_) {}
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = SHEETS_FETCH_TIMEOUT_MS) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const opts = controller ? { ...options, signal: controller.signal } : options;
      return await fetch(url, opts);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Kết nối tới Google Sheets quá thời gian (15 giây). Vui lòng kiểm tra mạng hoặc thử lại.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function parseAppsScriptJson(res) {
    const contentType = (res.headers && res.headers.get('content-type')) || '';
    const rawText = await res.text();
    const trimmed = rawText.trim();
    const looksHtml =
      contentType.toLowerCase().includes('text/html') ||
      /^<!doctype\s+html/i.test(trimmed) ||
      /^<html[\s>]/i.test(trimmed);
    if (looksHtml) {
      throw new Error(
        'Google Apps Script trả về trang HTML (có thể là trang đăng nhập Google). Kiểm tra quyền triển khai Web App: chọn "Bất kỳ ai (Anyone)" và dùng đúng link /exec.'
      );
    }
    if (!trimmed) {
      throw new Error(`Phản hồi rỗng từ Google Apps Script (HTTP ${res.status}).`);
    }
    try {
      return JSON.parse(trimmed);
    } catch (_) {
      throw new Error(`Phản hồi không phải JSON hợp lệ từ Google Apps Script (HTTP ${res.status}).`);
    }
  }

  function getSheetsUrl() {
    try {
      const saved = global.localStorage.getItem(SHEETS_URL_KEY);
      if (saved === '') return ''; // User explicitly disconnected to use local mode
      if (saved && isValidAppsScriptUrl(saved)) return saved.trim();
    } catch (_) {}
    return isValidAppsScriptUrl(DEFAULT_SHEETS_URL) ? DEFAULT_SHEETS_URL : '';
  }

  function setSheetsUrl(url) {
    const clean = String(url || '').trim();
    try {
      if (!clean) {
        global.localStorage.setItem(SHEETS_URL_KEY, '');
        stripSheetsQueryParam();
        hasSyncedWithServer = false;
        broadcastUpdate('sheets_url_changed');
        return true;
      }
      if (!isValidAppsScriptUrl(clean)) return false;
      global.localStorage.setItem(SHEETS_URL_KEY, clean);
      stripSheetsQueryParam();
      hasSyncedWithServer = false;
      broadcastUpdate('sheets_url_changed');
      return true;
    } catch (_) {
      return false;
    }
  }

  // Auto-absorb ?sheets=<AppsScriptUrl> from shared links (e.g. App De Nghi on worker phones)
  (function absorbSheetsQueryParam() {
    try {
      const params = new URLSearchParams(global.location.search || '');
      const paramUrl = params.get('sheets');
      if (paramUrl && isValidAppsScriptUrl(paramUrl)) {
        global.localStorage.setItem(SHEETS_URL_KEY, paramUrl.trim());
        stripSheetsQueryParam();
      }
    } catch (_) {}
  })();

  function buildShareableUrl(relativePath) {
    const base = new URL(relativePath, global.location.href);
    const sheetsUrl = getSheetsUrl();
    if (sheetsUrl) {
      base.searchParams.set('sheets', sheetsUrl);
    }
    return base.href;
  }

  async function testSheetsConnection(url) {
    const target = String(url || getSheetsUrl() || '').trim();
    if (!isValidAppsScriptUrl(target)) {
      return { ok: false, error: 'URL phải là link Google Apps Script Web App hợp lệ (https://script.google.com/macros/s/.../exec).' };
    }
    try {
      const sep = target.includes('?') ? '&' : '?';
      const res = await fetchWithTimeout(`${target}${sep}action=ping&_t=${Date.now()}`, { cache: 'no-store' });
      const data = await parseAppsScriptJson(res);
      if (res.ok && data && data.ok) {
        return { ok: true, sheetName: data.sheetName || 'Google Sheets' };
      }
      return { ok: false, error: (data && data.error) || `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'Không kết nối được tới Google Apps Script.' };
    }
  }

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function nowTimeHM() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function formatDateVN(iso) {
    if (!iso) return '';
    const parts = String(iso).split('-');
    if (parts.length !== 3) return String(iso);
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function isValidISODate(val) {
    return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val);
  }

  function safeNum(val) {
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function createDefaultState() {
    const today = todayISO();
    return {
      version: 2,
      revision: 1,
      updatedAt: new Date().toISOString(),
      gases: [
        {
          id: '11000579',
          code: '11000579',
          name: 'Khí CO₂ – 40L',
          shortName: 'CO₂ – 40L',
          lot: '40L',
          unit: 'chai',
          openingFull: 170,
          openingEmpty: 35
        },
        {
          id: '11000581',
          code: '11000581',
          name: 'Khí Gas – 45KG',
          shortName: 'Gas – 45KG',
          lot: '45KG',
          unit: 'bình',
          openingFull: 18,
          openingEmpty: 8
        },
        {
          id: '11000582',
          code: '11000582',
          name: 'Cụm khí Oxy 16C-50L',
          shortName: 'Oxy 16C-50L',
          lot: '16C-50L',
          unit: 'cụm',
          openingFull: 0,
          openingEmpty: 0
        },
        {
          id: '11000584',
          code: '11000584',
          name: 'Khí Oxy lỏng 160KG',
          shortName: 'Oxy lỏng 160KG',
          lot: '160KG',
          unit: 'bình',
          openingFull: 0,
          openingEmpty: 0
        },
        {
          id: '11000588',
          code: '11000588',
          name: 'Khí Oxy – 50L',
          shortName: 'Oxy – 50L',
          lot: '50L',
          unit: 'chai',
          openingFull: 0,
          openingEmpty: 0
        },
        {
          id: '11000589',
          code: '11000589',
          name: 'Khí Argon – 50L',
          shortName: 'Argon – 50L',
          lot: '50L',
          unit: 'chai',
          openingFull: 0,
          openingEmpty: 0
        }
      ],
      departments: [
        'VT1 TỔ HÀN 1',
        'VT2 TỔ HÀN 1',
        'VT3 TỔ HÀN 2',
        'VT5 TỔ HÀN 1',
        'DD TỔ RÁP 1',
        'TỔ CẮT PHÔI',
        'TỔ BẢO TRÌ'
      ],
      requests: [
        {
          id: 'DN-001',
          requesterName: 'Nguyễn Văn Hùng',
          department: 'VT1 TỔ HÀN 1',
          gasId: '11000579',
          quantity: 6,
          emptyReturn: 4,
          note: 'Cấp cho khu vực block 102',
          status: 'pending', // pending | approved | rejected
          createdAt: new Date(Date.now() - 25 * 60000).toISOString(),
          requestDate: today,
          requestTime: nowTimeHM(),
          approvedAt: null,
          approvedBy: null,
          rejectReason: null,
          transactionId: null,
          zaloStatus: null
        },
        {
          id: 'DN-002',
          requesterName: 'Trần Minh Tuấn',
          department: 'VT2 TỔ HÀN 1',
          gasId: '11000581',
          quantity: 2,
          emptyReturn: 2,
          note: 'Cắt tôn xưởng 2',
          status: 'pending',
          createdAt: new Date(Date.now() - 10 * 60000).toISOString(),
          requestDate: today,
          requestTime: nowTimeHM(),
          approvedAt: null,
          approvedBy: null,
          rejectReason: null,
          transactionId: null,
          zaloStatus: null
        }
      ],
      transactions: [
        {
          id: 'KHI-001',
          type: 'issue', // issue (xuất sản xuất) | supplier (giao nhận NCC)
          date: today,
          time: '08:15',
          unit: 'VT1 TỔ HÀN 1',
          personName: 'Lê Hoàng Nam',
          phone: '',
          gasId: '11000579',
          fullDelta: -8, // negative = xuất kho, positive = nhập từ NCC
          emptyDelta: 8, // positive = nhận vỏ về kho, negative = trả vỏ NCC
          voucherStatus: 'pending', // pending | completed
          requestVoucherNo: '',
          issueVoucherNo: '',
          voucherDate: '',
          note: 'Xuất đầu ca sáng',
          sourceRequestId: null
        },
        {
          id: 'KHI-002',
          type: 'supplier',
          date: today,
          time: '09:00',
          unit: 'NCC Khí Công Nghiệp Vũng Tàu',
          personName: 'NV Kho',
          phone: '',
          gasId: '11000579',
          fullDelta: 20,
          emptyDelta: -15,
          voucherStatus: 'completed',
          requestVoucherNo: 'PYC-2026-01',
          issueVoucherNo: 'PNK-2026-01',
          voucherDate: today,
          note: 'Nhập bổ sung định kỳ',
          sourceRequestId: null
        }
      ],
      physicalCounts: {
        // [date]: { [gasId]: { full, empty, note, updatedAt } }
      },
      zaloConfig: {
        enabled: true,
        mode: 'simulate', // simulate | webhook | zalo_oa
        groupName: 'GROUP KHO KHÍ — ĐẠI DŨNG SHIPYARD',
        webhookUrl: '',
        webhookToken: '',
        oaAccessToken: '',
        oaGroupId: '',
        botName: 'DDC Gas Bot'
      },
      zaloLogs: []
    };
  }

  let serverAvailable = false;
  let hasSyncedWithServer = false;
  const memoryIdCounters = {};
  let channel = null;
  try {
    if ('BroadcastChannel' in global) {
      channel = new BroadcastChannel(CHANNEL_NAME);
    }
  } catch (_) {}

  function isValidState(obj) {
    return Boolean(
      obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Array.isArray(obj.gases) &&
      Array.isArray(obj.requests) &&
      Array.isArray(obj.transactions)
    );
  }

  const PHOTO_TTL_MS = 7 * 24 * 60 * 60 * 1000; // Tự động xóa ảnh sau 7 ngày

  function isPhotoExpired(record) {
    const tsRaw = record && (record.photosSavedAt || record.createdAt || record.date);
    if (!tsRaw) return false;
    const ms = Date.parse(tsRaw);
    if (!Number.isFinite(ms)) return false;
    return Date.now() - ms > PHOTO_TTL_MS;
  }

  function pruneExpiredPhotos(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    for (const arrName of ['requests', 'transactions']) {
      const list = obj[arrName];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || !Array.isArray(item.photos) || item.photos.length === 0) continue;
        if (isPhotoExpired(item)) {
          item.photos = [];
          item.photosExpired = true;
        }
      }
    }
    return obj;
  }

  function normalizeState(obj) {
    if (!Number.isFinite(Number(obj.revision)) || Number(obj.revision) < 1) {
      obj.revision = 1;
    } else {
      obj.revision = Number(obj.revision);
    }
    pruneExpiredPhotos(obj);
    return obj;
  }

  function readLocal() {
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (isValidState(parsed)) {
          return normalizeState(parsed);
        }
      }
    } catch (_) {}
    const def = createDefaultState();
    saveLocal(def);
    return def;
  }

  function saveLocal(state) {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function broadcastUpdate(reason) {
    if (channel) {
      try {
        channel.postMessage({ type: 'DB_UPDATED', reason, ts: Date.now() });
      } catch (_) {}
    }
  }

  function mergeById(serverArr, localArr) {
    const result = [];
    const seen = new Map();
    for (const item of (Array.isArray(localArr) ? localArr : [])) {
      if (item && item.id != null) {
        seen.set(item.id, item);
        result.push(item);
      }
    }
    for (const item of (Array.isArray(serverArr) ? serverArr : [])) {
      if (!item || item.id == null) continue;
      if (!seen.has(item.id)) {
        seen.set(item.id, item);
        result.push(item);
      } else {
        // Keep whichever has progressed further (e.g., approved/rejected over pending, completed over pending)
        const existing = seen.get(item.id);
        const serverProgressed =
          (existing.status === 'pending' && item.status && item.status !== 'pending') ||
          (existing.voucherStatus === 'pending' && item.voucherStatus === 'completed');
        if (serverProgressed) {
          const idx = result.indexOf(existing);
          if (idx >= 0) result[idx] = item;
          seen.set(item.id, item);
        }
      }
    }
    return result;
  }

  function mergeGases(serverGases, localGases, reason) {
    const sArr = Array.isArray(serverGases) ? serverGases : [];
    const lArr = Array.isArray(localGases) ? localGases : [];
    if ((reason === 'catalog' || reason === 'reset') && lArr.length > 0) {
      return lArr;
    }
    if (!sArr.length) return lArr;
    const result = [];
    const seenIds = new Set();
    const seenCodes = new Set();
    for (const g of sArr) {
      if (!g || g.id == null) continue;
      seenIds.add(String(g.id));
      if (g.code) seenCodes.add(String(g.code).trim());
      result.push(g);
    }
    for (const g of lArr) {
      if (!g || g.id == null) continue;
      const gid = String(g.id);
      const gcode = g.code ? String(g.code).trim() : '';
      if (seenIds.has(gid)) continue;
      // Never re-inject legacy 2-gas demo slugs when server already has the matching code or production gases
      if (LEGACY_DEMO_GAS_IDS.has(gid) && (seenCodes.has(gcode) || sArr.length >= 2)) continue;
      seenIds.add(gid);
      if (gcode) seenCodes.add(gcode);
      result.push(g);
    }
    return result;
  }

  function mergePhysicalCounts(serverCounts, localCounts) {
    const base = { ...(serverCounts || {}) };
    for (const [dateKey, entries] of Object.entries(localCounts || {})) {
      if (entries && typeof entries === 'object') {
        base[dateKey] = { ...(base[dateKey] || {}), ...entries };
      }
    }
    return base;
  }

  function mergeTransactionsSafe(serverArr, localArr) {
    const merged = mergeById(serverArr, localArr);
    const seenSourceKey = new Set();
    const result = [];
    // Server transactions take priority for sourceRequestId deduplication
    const ordered = [
      ...(Array.isArray(serverArr) ? serverArr : []),
      ...merged
    ];
    const seenId = new Set();
    for (const tx of ordered) {
      if (!tx || tx.id == null || seenId.has(tx.id)) continue;
      if (tx.sourceRequestId) {
        const srcKey = `${tx.sourceRequestId}::${tx.gasId || ''}::${tx.type || ''}`;
        if (seenSourceKey.has(srcKey)) continue;
        seenSourceKey.add(srcKey);
      }
      seenId.add(tx.id);
      result.push(tx);
    }
    return result;
  }

  function mergeStates(serverState, localState, reason = 'update') {
    const isExplicitConfigUpdate = reason === 'zalo_config' || reason === 'test_zalo' || reason === 'reset';
    const isExplicitCatalogUpdate = reason === 'catalog' || reason === 'reset';
    const merged = {
      ...serverState,
      version: localState.version || serverState.version || 2,
      gases: mergeGases(serverState.gases, localState.gases, reason),
      departments: isExplicitCatalogUpdate && Array.isArray(localState.departments)
        ? localState.departments
        : Array.from(new Set([...(serverState.departments || []), ...(localState.departments || [])])),
      requests: mergeById(serverState.requests, localState.requests),
      transactions: mergeTransactionsSafe(serverState.transactions, localState.transactions),
      vouchers: mergeById(serverState.vouchers, localState.vouchers),
      zaloLogs: mergeById(serverState.zaloLogs, localState.zaloLogs).slice(0, 60),
      auditLogs: mergeById(serverState.auditLogs, localState.auditLogs).slice(0, 200),
      physicalCounts: mergePhysicalCounts(serverState.physicalCounts, localState.physicalCounts),
      zaloConfig: isExplicitConfigUpdate
        ? { ...(serverState.zaloConfig || {}), ...(localState.zaloConfig || {}) }
        : { ...(localState.zaloConfig || {}), ...(serverState.zaloConfig || {}) }
    };
    const serverRev = Number.isFinite(Number(serverState.revision)) ? Number(serverState.revision) : 1;
    merged.revision = serverRev + 1;
    merged.updatedAt = new Date().toISOString();
    return merged;
  }

  async function fetchSheetsState(sheetsUrl) {
    const sep = sheetsUrl.includes('?') ? '&' : '?';
    const res = await fetchWithTimeout(`${sheetsUrl}${sep}action=load&_t=${Date.now()}`, { cache: 'no-store' });
    const body = await parseAppsScriptJson(res);
    if (!res.ok) throw new Error((body && body.error) || `HTTP ${res.status}`);
    if (!body || body.ok === false) {
      throw new Error((body && body.error) || 'Apps Script error');
    }
    return body.empty ? {} : (body.state || {});
  }

  async function postSheetsState(sheetsUrl, stateObj, expectedRevision) {
    // text/plain avoids CORS preflight OPTIONS on Google Apps Script Web Apps
    const res = await fetchWithTimeout(sheetsUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'save',
        expectedRevision: Number.isFinite(expectedRevision) ? expectedRevision : null,
        state: stateObj
      })
    });
    const body = await parseAppsScriptJson(res);
    if (res.ok && body && body.ok) {
      return { ok: true, revision: body.revision };
    }
    if (body && body.conflict) {
      return {
        ok: false,
        conflict: true,
        currentRevision: body.currentRevision,
        serverState: body.serverState
      };
    }
    return { ok: false, status: res.status, error: (body && body.error) || `HTTP ${res.status}` };
  }

  async function loadDB() {
    const sheetsUrl = getSheetsUrl();
    if (sheetsUrl) {
      try {
        const data = await fetchSheetsState(sheetsUrl);
        serverAvailable = true;
        if (isValidState(data)) {
          normalizeState(data);
          hasSyncedWithServer = true;
          saveLocal(data);
          return { state: data, serverConnected: true, storageMode: 'sheets' };
        }
        if (data && typeof data === 'object' && Object.keys(data).length === 0) {
          if (!hasSyncedWithServer) {
            const initial = readLocal();
            initial.revision = 1;
            const seedRes = await postSheetsState(sheetsUrl, initial, 0);
            if (seedRes.ok) {
              hasSyncedWithServer = true;
              if (Number.isFinite(seedRes.revision)) initial.revision = seedRes.revision;
              saveLocal(initial);
              return { state: initial, serverConnected: true, storageMode: 'sheets' };
            }
            if (seedRes.conflict && isValidState(seedRes.serverState)) {
              normalizeState(seedRes.serverState);
              hasSyncedWithServer = true;
              saveLocal(seedRes.serverState);
              return { state: seedRes.serverState, serverConnected: true, storageMode: 'sheets' };
            }
            serverAvailable = false;
            return {
              state: readLocal(),
              serverConnected: false,
              storageMode: 'sheets_offline',
              error: seedRes.error || 'Không thể khởi tạo dữ liệu lên Google Sheets.'
            };
          }
          serverAvailable = false;
          return {
            state: readLocal(),
            serverConnected: false,
            storageMode: 'sheets_offline',
            error: 'Google Sheets trả về dữ liệu trống bất thường.'
          };
        }
        serverAvailable = false;
        return {
          state: readLocal(),
          serverConnected: false,
          storageMode: 'sheets_offline',
          error: 'Dữ liệu từ Google Sheets không hợp lệ.'
        };
      } catch (err) {
        serverAvailable = false;
        return {
          state: readLocal(),
          serverConnected: false,
          storageMode: 'sheets_offline',
          error: (err && err.message) || 'Mất kết nối tới Google Sheets.'
        };
      }
    }

    try {
      const res = await fetch('/api/store', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        serverAvailable = true;
        if (isValidState(data)) {
          normalizeState(data);
          hasSyncedWithServer = true;
          saveLocal(data);
          return { state: data, serverConnected: true, storageMode: 'server' };
        }
        // Server returned empty object {} -> only seed if this is a genuinely empty server DB
        // Use X-Expected-Revision: 0 so we never clobber concurrent seeds or existing server data.
        if (data && typeof data === 'object' && Object.keys(data).length === 0 && !hasSyncedWithServer) {
          const initial = createDefaultState();
          const seedRes = await postStoreWithRevision(initial, 0);
          if (seedRes.ok) {
            hasSyncedWithServer = true;
            saveLocal(initial);
            return { state: initial, serverConnected: true, storageMode: 'server' };
          }
          if (seedRes.conflict && isValidState(seedRes.serverState)) {
            normalizeState(seedRes.serverState);
            hasSyncedWithServer = true;
            saveLocal(seedRes.serverState);
            return { state: seedRes.serverState, serverConnected: true, storageMode: 'server' };
          }
        }
        return { state: readLocal(), serverConnected: true, storageMode: 'server' };
      }
    } catch (_) {
      serverAvailable = false;
    }
    return { state: readLocal(), serverConnected: false, storageMode: 'local' };
  }

  async function postStoreWithRevision(stateObj, expectedRevision) {
    const sheetsUrl = getSheetsUrl();
    if (sheetsUrl) {
      return postSheetsState(sheetsUrl, stateObj, expectedRevision);
    }
    const headers = { 'Content-Type': 'application/json' };
    if (Number.isFinite(expectedRevision)) {
      headers['X-Expected-Revision'] = String(expectedRevision);
    }
    const res = await fetch('/api/store', {
      method: 'POST',
      headers,
      body: JSON.stringify(stateObj)
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      return { ok: true, revision: body.revision };
    }
    if (res.status === 409) {
      return {
        ok: false,
        conflict: true,
        currentRevision: body.currentRevision,
        serverState: body.serverState
      };
    }
    return { ok: false, status: res.status, error: body.error };
  }

  async function saveDB(state, reason = 'update', options = {}) {
    pruneExpiredPhotos(state);
    const sheetsUrl = getSheetsUrl();
    const expectedRevision = Number.isFinite(Number(state.revision)) ? Number(state.revision) : 0;
    state.revision = expectedRevision + 1;
    state.updatedAt = new Date().toISOString();
    if (!options.noMergeOnConflict) {
      saveLocal(state);
      broadcastUpdate(reason);
    }

    try {
      const firstTry = await postStoreWithRevision(state, expectedRevision);
      if (firstTry.ok) {
        serverAvailable = true;
        hasSyncedWithServer = true;
        if (Number.isFinite(firstTry.revision)) {
          state.revision = firstTry.revision;
        }
        saveLocal(state);
        broadcastUpdate(reason);
        return { ok: true, serverConnected: true, storageMode: sheetsUrl ? 'sheets' : 'server' };
      }

      if (firstTry.conflict) {
        serverAvailable = true;
        let serverState = firstTry.serverState;
        if (!isValidState(serverState)) {
          if (sheetsUrl) {
            serverState = await fetchSheetsState(sheetsUrl).catch(() => null);
          } else {
            const reloadRes = await fetch('/api/store', { cache: 'no-store' });
            if (reloadRes.ok) {
              serverState = await reloadRes.json().catch(() => null);
            }
          }
        }
        if (options.noMergeOnConflict) {
          if (isValidState(serverState)) {
            normalizeState(serverState);
            saveLocal(serverState);
            broadcastUpdate('conflict_reload');
          }
          return {
            ok: false,
            conflict: true,
            serverState: isValidState(serverState) ? serverState : null,
            serverConnected: true,
            storageMode: sheetsUrl ? 'sheets' : 'server',
            error: 'Dữ liệu vừa được thủ kho khác cập nhật cùng lúc.'
          };
        }
        if (isValidState(serverState)) {
          normalizeState(serverState);
          const merged = mergeStates(serverState, state, reason);
          const retryRes = await postStoreWithRevision(merged, serverState.revision);
          if (retryRes.ok) {
            Object.assign(state, merged);
            if (Number.isFinite(retryRes.revision)) {
              state.revision = retryRes.revision;
            }
            saveLocal(state);
            broadcastUpdate(reason);
            return { ok: true, serverConnected: true, merged: true, storageMode: sheetsUrl ? 'sheets' : 'server' };
          }
          if (sheetsUrl && !retryRes.conflict) {
            serverAvailable = false;
            return {
              ok: false,
              serverConnected: false,
              storageMode: 'sheets_offline',
              error: retryRes.error || 'Lỗi lưu dữ liệu lên Google Sheets.'
            };
          }
        }
        return {
          ok: false,
          conflict: true,
          serverConnected: true,
          storageMode: sheetsUrl ? 'sheets' : 'server',
          error: 'Xung đột dữ liệu đồng thời, vui lòng thử lại.'
        };
      }

      if (sheetsUrl) {
        serverAvailable = false;
        return {
          ok: false,
          serverConnected: false,
          storageMode: 'sheets_offline',
          error: firstTry.error || 'Lỗi lưu dữ liệu lên Google Sheets.'
        };
      }
    } catch (err) {
      serverAvailable = false;
      if (sheetsUrl) {
        return {
          ok: false,
          serverConnected: false,
          storageMode: 'sheets_offline',
          error: (err && err.message) || 'Mất kết nối tới Google Sheets.'
        };
      }
    }
    return { ok: true, serverConnected: false, storageMode: 'local' };
  }

  async function mutateDB(mutator, reason = 'update', maxRetries = 2) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const loaded = await loadDB();
      const state = loaded.state;
      const result = await mutator(state);
      if (result === false) {
        return { ok: false, aborted: true, state };
      }
      const saved = await saveDB(state, reason);
      if (saved.ok) {
        return { ok: true, state, serverConnected: saved.serverConnected, storageMode: saved.storageMode, merged: Boolean(saved.merged) };
      }
      if (!saved.conflict) {
        return { ok: false, state, serverConnected: saved.serverConnected, storageMode: saved.storageMode, error: saved.error };
      }
    }
    return { ok: false, conflict: true };
  }

  function readIdCounters() {
    try {
      const raw = global.localStorage.getItem(ID_COUNTERS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed;
        }
      }
    } catch (_) {}
    return {};
  }

  function saveIdCounters(counters) {
    try {
      global.localStorage.setItem(ID_COUNTERS_KEY, JSON.stringify(counters));
    } catch (_) {}
  }

  function nextId(prefix, list) {
    const cleanPrefix = String(prefix || 'ID').trim();
    const pattern = new RegExp(`^${escapeRegExp(cleanPrefix)}-(\\d+)$`);
    let max = 0;
    for (const item of (Array.isArray(list) ? list : [])) {
      if (!item || typeof item.id !== 'string') continue;
      const m = item.id.match(pattern);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > max) max = n;
      }
    }
    const stored = readIdCounters();
    const prevStored = Number.isFinite(Number(stored[cleanPrefix])) ? Number(stored[cleanPrefix]) : 0;
    const prevMem = Number.isFinite(Number(memoryIdCounters[cleanPrefix])) ? Number(memoryIdCounters[cleanPrefix]) : 0;
    const next = Math.max(max, prevStored, prevMem) + 1;
    memoryIdCounters[cleanPrefix] = next;
    stored[cleanPrefix] = next;
    saveIdCounters(stored);
    return `${cleanPrefix}-${String(next).padStart(3, '0')}`;
  }

  function getGasById(state, gasId) {
    const gases = Array.isArray(state && state.gases) ? state.gases : [];
    return gases.find((g) => g && g.id === gasId) || {
      id: gasId,
      name: gasId,
      shortName: gasId,
      unit: 'chai',
      code: '',
      openingFull: 0,
      openingEmpty: 0
    };
  }

  function computeStockOnDate(state, gasId, dateISO) {
    const gas = getGasById(state, gasId);
    const targetDate = isValidISODate(dateISO) ? dateISO : todayISO();
    const transactions = Array.isArray(state && state.transactions) ? state.transactions : [];

    let openingFull = safeNum(gas.openingFull);
    let openingEmpty = safeNum(gas.openingEmpty);
    let inFull = 0;
    let outFull = 0;
    let inEmpty = 0;
    let outEmpty = 0;
    let pendingVouchers = 0;

    for (const tx of transactions) {
      if (!tx || typeof tx !== 'object') continue;
      if (tx.gasId !== gasId) continue;
      if (!isValidISODate(tx.date)) continue;

      const fd = safeNum(tx.fullDelta);
      const ed = safeNum(tx.emptyDelta);

      if (tx.date < targetDate) {
        openingFull += fd;
        openingEmpty += ed;
      } else if (tx.date === targetDate) {
        if (fd > 0) inFull += fd;
        if (fd < 0) outFull += Math.abs(fd);
        if (ed > 0) inEmpty += ed;
        if (ed < 0) outEmpty += Math.abs(ed);
      }
      if (tx.date <= targetDate && tx.voucherStatus === 'pending') {
        pendingVouchers++;
      }
    }

    return {
      openingFull,
      openingEmpty,
      inFull,
      outFull,
      inEmpty,
      outEmpty,
      closingFull: openingFull + inFull - outFull,
      closingEmpty: openingEmpty + inEmpty - outEmpty,
      pendingVouchers
    };
  }

  function buildZaloMessage({
    requestType,
    requesterName,
    phone,
    department,
    gasName,
    unit,
    quantity,
    emptyReturn,
    exchangeLabel,
    hasVoucher,
    voucherNo,
    isPreCreatedVoucher,
    photoCount,
    supplierItems,
    productionItems,
    missingVoucherSummary,
    txId,
    requestId,
    timeStr,
    dateStr
  }) {
    if (requestType === 'missing_voucher_summary' && missingVoucherSummary) {
      const lines = [
        `📋 [TỔNG HỢP THIẾU PHIẾU CUỐI NGÀY — DDC GAS CONTROL]`,
        `📅 Ngày: ${dateStr || formatDateVN(todayISO())} · Lúc ${timeStr || nowTimeHM()}`,
        `────────────────────`
      ];
      if (!missingVoucherSummary.groups || !missingVoucherSummary.groups.length) {
        lines.push(`✅ Hôm nay không còn giao dịch nào thiếu phiếu!`);
      } else {
        lines.push(`⚠️ Tổng cộng: ${missingVoucherSummary.totalCount} lượt chưa đủ phiếu`);
        for (const g of missingVoucherSummary.groups) {
          lines.push(`• ${g.unit} — ${g.gasName}: ${g.count} lượt (${g.totalQty} ${g.unitLabel || 'chai'})`);
        }
        lines.push(`👉 Đề nghị các tổ sớm bổ sung phiếu xuất kho về kho khí.`);
      }
      return lines.join('\n');
    }

    if (requestType === 'supplier' && Array.isArray(supplierItems) && supplierItems.length) {
      const lines = [
        `🚚 [THÔNG BÁO NHẬP KHÍ NCC — DDC GAS CONTROL]`,
        `✅ Thủ kho đã nhập kho trực tiếp từ Nhà cung cấp`,
        `────────────────────`,
        `🏢 Nhà cung cấp: ${department}`,
        `👤 Người giao/nhận: ${requesterName}${phone ? ` (${phone})` : ''}`
      ];
      if (voucherNo) {
        lines.push(`📄 Số phiếu nhập kho: ${voucherNo}`);
      }
      for (const it of supplierItems) {
        lines.push(`• ${it.gasName}: Nhập +${it.inQty} ${it.unit || 'chai'} đầy | Trả ${it.emptyReturn} vỏ`);
      }
      if (safeNum(photoCount) > 0) {
        lines.push(`📷 Ảnh minh chứng: ${photoCount} ảnh`);
      }
      lines.push(`🔖 Mã giao dịch: ${txId || '-'}`);
      lines.push(`🕒 Thời gian: ${timeStr || nowTimeHM()} · ${dateStr || formatDateVN(todayISO())}`);
      return lines.join('\n');
    }

    const lines = [
      `📢 [THÔNG BÁO ĐỔI / CẤP KHÍ — DDC GAS CONTROL]`,
      `✅ Đã duyệt${exchangeLabel ? ` · ${exchangeLabel}` : ''}${isPreCreatedVoucher ? ' · Phiếu lập trước' : ''}`,
      `────────────────────`,
      `👤 Người đổi khí: ${requesterName}${phone ? ` (${phone})` : ''}`,
      `🏭 Bộ phận: ${department}`
    ];

    if (Array.isArray(productionItems) && productionItems.length > 0) {
      for (const it of productionItems) {
        lines.push(`• ${it.gasName}: Lấy ${safeNum(it.fullQty)} ${it.unit || 'chai'} đầy | Trả ${safeNum(it.emptyReturn)} vỏ`);
      }
    } else {
      lines.push(`🧯 Loại khí: ${gasName}`);
      lines.push(`📦 Lấy khí mới: ${safeNum(quantity)} ${unit || 'chai'}`);
      if (safeNum(emptyReturn) > 0) {
        lines.push(`♻️ Trả vỏ rỗng: ${emptyReturn} vỏ`);
      }
    }

    if (voucherNo) {
      lines.push(`📄 Số phiếu YC xuất kho: ${voucherNo}${isPreCreatedVoucher ? ' (Phiếu lập trước)' : ''}`);
    } else if (hasVoucher === false) {
      lines.push(`📄 Phiếu YC xuất kho: Chưa có (nợ phiếu)`);
    }
    if (safeNum(photoCount) > 0) {
      lines.push(`📷 Ảnh minh chứng: ${photoCount} ảnh`);
    }
    lines.push(`🔖 Mã phiếu: ${txId || '-'} (Đề nghị: ${requestId || '-'})`);
    lines.push(`🕒 Thời gian: ${timeStr || nowTimeHM()} · ${dateStr || formatDateVN(todayISO())}`);
    return lines.join('\n');
  }

  async function dispatchZaloNotification(state, payload) {
    const cfg = (state && state.zaloConfig) || createDefaultState().zaloConfig;
    const mode = cfg.mode || 'simulate';
    const message = buildZaloMessage(payload);

    const logEntry = {
      id: nextId('ZL', (state && state.zaloLogs) || []),
      timestamp: new Date().toISOString(),
      timeLabel: `${nowTimeHM()} ${formatDateVN(todayISO())}`,
      groupName: cfg.groupName || 'Group Zalo Kho Khí',
      mode,
      message,
      payload,
      status: 'simulated',
      detail: 'Đã gửi vào mô phỏng Group Zalo (chưa cấu hình Webhook/OA thực).'
    };

    if (!cfg.enabled) {
      logEntry.status = 'skipped';
      logEntry.detail = 'Bot Zalo đang tắt trong mục Cấu hình.';
    } else if (mode === 'simulate') {
      logEntry.status = 'simulated';
      logEntry.detail = 'Đã gửi vào mô phỏng Group Zalo (chưa cấu hình Webhook/OA thực).';
    } else if (mode === 'webhook' || mode === 'zalo_oa') {
      const sheetsUrl = getSheetsUrl();
      const requestBody = {
        action: 'zalo_notify',
        mode,
        webhookUrl: cfg.webhookUrl,
        webhookToken: cfg.webhookToken,
        oaAccessToken: cfg.oaAccessToken,
        oaGroupId: cfg.oaGroupId,
        groupName: cfg.groupName,
        message,
        data: payload
      };
      try {
        let res;
        let result;
        if (sheetsUrl) {
          // Relay through Google Apps Script so Bot Zalo works on GitHub Pages with zero CORS
          res = await fetchWithTimeout(sheetsUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(requestBody)
          });
          result = await parseAppsScriptJson(res);
        } else {
          res = await fetch('/api/zalo-notify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody)
          });
          result = await res.json().catch(() => ({}));
        }
        if (res.ok && result && result.ok) {
          logEntry.status = 'sent';
          logEntry.detail = result.detail || 'Đã gửi thành công tới Group Zalo.';
        } else {
          logEntry.status = 'error';
          logEntry.detail = (result && result.error) || `Lỗi kết nối Zalo API (HTTP ${res.status}).`;
        }
      } catch (err) {
        const reason = err && err.message ? err.message : 'Lỗi kết nối mạng';
        logEntry.status = 'error';
        logEntry.detail = sheetsUrl
          ? `Không gửi được qua Google Apps Script (${reason}).`
          : `Không gọi được /api/zalo-notify (${reason}). Hãy kết nối Google Sheets hoặc chạy qua server.ps1.`;
      }
    } else {
      logEntry.status = 'error';
      logEntry.detail = `Chế độ Bot Zalo không hợp lệ: "${mode}".`;
    }

    if (state) {
      state.zaloLogs = [logEntry, ...(state.zaloLogs || [])].slice(0, 60);
    }
    return logEntry;
  }

  function onSync(callback) {
    if (typeof callback !== 'function') return () => {};
    const onChannelMessage = (ev) => {
      if (ev.data && ev.data.type === 'DB_UPDATED') callback(ev.data);
    };
    const onStorageEvent = (ev) => {
      if (ev.key === STORAGE_KEY || ev.key === SHEETS_URL_KEY) {
        callback({ reason: ev.key === SHEETS_URL_KEY ? 'sheets_url_changed' : 'storage' });
      }
    };
    if (channel) {
      channel.addEventListener('message', onChannelMessage);
    }
    global.addEventListener('storage', onStorageEvent);

    return () => {
      if (channel) {
        channel.removeEventListener('message', onChannelMessage);
      }
      global.removeEventListener('storage', onStorageEvent);
    };
  }

  function showToast(text, type = 'success') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const safeType = ALLOWED_TOAST_TYPES.has(type) ? type : 'success';
    const el = document.createElement('div');
    el.className = `toast ${safeType}`;
    el.textContent = text;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3800);
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getPhotoThumbUrl(url) {
    const s = String(url || '').trim();
    const m = s.match(/drive\.google\.com\/file\/d\/([^/]+)/i);
    if (m) return `https://drive.google.com/thumbnail?id=${m[1]}&sz=w800`;
    return s;
  }

  async function uploadPhotosToDrive(photos, prefix = 'IMG', onProgress) {
    const list = Array.isArray(photos) ? photos.filter(Boolean) : [];
    if (!list.length) return { ok: true, urls: [] };
    const sheetsUrl = getSheetsUrl();
    if (!sheetsUrl) {
      return { ok: true, urls: list, localFallback: true };
    }

    const uploadedUrls = [];
    const BATCH_SIZE = 4;
    for (let i = 0; i < list.length; i += BATCH_SIZE) {
      const batch = list.slice(i, i + BATCH_SIZE);
      if (typeof onProgress === 'function') {
        onProgress(Math.min(i + batch.length, list.length), list.length);
      }
      try {
        const res = await fetchWithTimeout(
          sheetsUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'upload_photos',
              prefix: `${prefix}_${i + 1}`,
              photos: batch
            })
          },
          30000
        );
        const body = await parseAppsScriptJson(res);
        if (res.ok && body && body.ok && Array.isArray(body.urls)) {
          uploadedUrls.push(...body.urls);
        } else {
          return {
            ok: false,
            error: (body && body.error) || `Lỗi tải ảnh lên Google Drive (HTTP ${res.status}).`
          };
        }
      } catch (err) {
        return {
          ok: false,
          error: (err && err.message) || 'Không thể tải ảnh lên Google Drive.'
        };
      }
    }
    return { ok: true, urls: uploadedUrls };
  }

  /* ================= v4 VOUCHER LEDGER & ALLOCATION ENGINE ================= */
  function getTxDebt(tx) {
    if (!tx) return 0;
    if (tx.type === 'supplier' || tx.type === 'adjustment' || tx.type === 'internal_extra') return 0;
    const issued = tx.fullDelta < 0 ? Math.abs(safeNum(tx.fullDelta)) : 0;
    if (issued === 0) return 0;
    if (Array.isArray(tx.allocations) && tx.allocations.length > 0) {
      const allocated = tx.allocations.reduce((s, a) => s + Math.max(0, safeNum(a.qty)), 0);
      return Math.max(0, issued - allocated);
    }
    return tx.voucherStatus === 'completed' ? 0 : issued;
  }

  function getVoucherUsed(state, voucherId, gasId) {
    if (!state || !voucherId) return 0;
    let total = 0;
    for (const tx of (state.transactions || [])) {
      if (!tx || String(tx.gasId) !== String(gasId)) continue;
      if (!Array.isArray(tx.allocations)) continue;
      for (const a of tx.allocations) {
        if (a && a.voucherId === voucherId) total += Math.max(0, safeNum(a.qty));
      }
    }
    return total;
  }

  function getVoucherLeft(state, voucher, gasId) {
    if (!voucher || !voucher.lines) return 0;
    const cap = Math.max(0, safeNum(voucher.lines[gasId]));
    return Math.max(0, cap - getVoucherUsed(state, voucher.id, gasId));
  }

  function voucherHasRemaining(state, voucher) {
    if (!voucher || !voucher.lines) return false;
    return Object.keys(voucher.lines).some((gId) => getVoucherLeft(state, voucher, gId) > 0);
  }

  function getAvailableVouchers(state, gasId, unit = '') {
    if (!state || !Array.isArray(state.vouchers)) return [];
    return state.vouchers.filter((v) => {
      if (!v || v.handedOverAt) return false;
      if (unit && v.unit && v.unit !== unit) return false;
      return getVoucherLeft(state, v, gasId) > 0;
    });
  }

  function isValidVoucherId(id) {
    return /^[A-Z0-9][A-Z0-9./_-]{0,27}$/.test(String(id || '').trim().toUpperCase());
  }

  global.DDCStore = {
    todayISO,
    nowTimeHM,
    formatDateVN,
    createDefaultState,
    loadDB,
    saveDB,
    mutateDB,
    nextId,
    getGasById,
    computeStockOnDate,
    getTxDebt,
    getVoucherUsed,
    getVoucherLeft,
    voucherHasRemaining,
    getAvailableVouchers,
    isValidVoucherId,
    buildZaloMessage,
    dispatchZaloNotification,
    uploadPhotosToDrive,
    getPhotoThumbUrl,
    onSync,
    showToast,
    escapeHTML,
    getSheetsUrl,
    setSheetsUrl,
    testSheetsConnection,
    buildShareableUrl,
    isServerAvailable: () => serverAvailable
  };
})(window);
