(function () {
  const PROFILE_KEY = 'ddc_requester_profile_v2';
  const MAX_PHOTOS = 5;

  let state = null;
  let lastDeptSignature = '';
  let lastGasSignature = '';
  let isSubmitting = false;
  let isRefreshing = false;
  let historyScope = 'mine'; // mine | all
  let evidencePhotos = [];
  let workerRows = []; // [{ gasId, fullQty, emptyReturn }]

  const form = document.getElementById('request-form');
  const nameInput = document.getElementById('req-name');
  const phoneInput = document.getElementById('req-phone');
  const deptSelect = document.getElementById('req-dept');
  const deptCustom = document.getElementById('req-dept-custom');
  const itemsContainer = document.getElementById('worker-items-container');
  const voucherWrap = document.getElementById('voucher-status-wrap');
  const voucherNoInput = document.getElementById('req-voucher-no');
  const noteInput = document.getElementById('req-note');
  const submitBtn = document.getElementById('btn-submit');
  const syncBadge = document.getElementById('sync-badge');
  const recentContainer = document.getElementById('recent-requests');
  const successBanner = document.getElementById('success-banner');
  const photoPreviewGrid = document.getElementById('photo-preview-grid');
  const photoCountLabel = document.getElementById('photo-count-label');
  const lightbox = document.getElementById('photo-lightbox');
  const lightboxImg = document.getElementById('lightbox-img');

  function loadSavedProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return {};
  }

  function saveProfile(name, phone, dept) {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({ name, phone, dept }));
    } catch (_) {}
  }

  function normalizePhone(val) {
    return String(val || '').replace(/[\s.\-()]/g, '').trim();
  }

  function isValidPhone(val) {
    const clean = normalizePhone(val);
    return /^(\+84|0)\d{8,10}$/.test(clean);
  }

  /* ================= AUTO-DETECTION & VOUCHER AUTO-HIDE ================= */
  function detectExchangeInfoFromRows(rows) {
    let totalFull = 0;
    let totalEmpty = 0;
    for (const r of rows || []) {
      totalFull += Math.max(0, parseInt(r.fullQty, 10) || 0);
      totalEmpty += Math.max(0, parseInt(r.emptyReturn, 10) || 0);
    }
    if (totalFull === 0 && totalEmpty > 0) {
      return {
        code: 'return_only',
        css: 'type-return-only',
        label: 'Chỉ trả vỏ rỗng',
        title: '♻️ Nhận diện: Chỉ trả vỏ rỗng (không lấy khí mới)',
        detail: `Tổng trả ${totalEmpty} vỏ · Tự động ẩn mục Số phiếu yêu cầu xuất kho`,
        totalFull,
        totalEmpty
      };
    }
    if (totalFull > 0 && totalEmpty === 0) {
      return {
        code: 'new_only',
        css: 'type-new-only',
        label: 'Lấy mới không trả vỏ',
        title: '⬆️ Nhận diện: Lấy khí mới (không trả vỏ)',
        detail: `Tổng lấy ${totalFull} đầy · Chưa trả vỏ (chênh +${totalFull})`,
        totalFull,
        totalEmpty
      };
    }
    if (totalFull > 0 && totalFull === totalEmpty) {
      return {
        code: 'exchange_1_1',
        css: 'type-exchange',
        label: 'Đổi vỏ 1-1',
        title: '🔄 Nhận diện: Đổi vỏ 1-1 cân bằng',
        detail: `Tổng lấy ${totalFull} đầy · Trả ${totalEmpty} vỏ rỗng`,
        totalFull,
        totalEmpty
      };
    }
    if (totalFull > 0 && totalEmpty > 0) {
      const diff = totalFull - totalEmpty;
      return {
        code: 'exchange_diff',
        css: 'type-mismatch',
        label: 'Đổi khí lệch vỏ',
        title: '🔄 Nhận diện: Đổi khí có chênh lệch vỏ',
        detail: `Tổng lấy ${totalFull} đầy · Trả ${totalEmpty} vỏ (chênh ${diff > 0 ? '+' + diff : diff})`,
        totalFull,
        totalEmpty
      };
    }
    return {
      code: 'invalid',
      css: 'type-new-only',
      label: 'Chưa nhập số lượng',
      title: '⚠️ Vui lòng nhập số lượng lấy mới hoặc trả vỏ > 0',
      detail: 'Ít nhất 1 loại khí có số lượng > 0',
      totalFull: 0,
      totalEmpty: 0
    };
  }

  function updateAutoDetectionUI() {
    const info = detectExchangeInfoFromRows(workerRows);
    const box = document.getElementById('auto-detect-box');
    box.className = `detect-box ${info.css}`;
    document.getElementById('auto-detect-title').textContent = info.title;
    document.getElementById('auto-detect-detail').textContent = info.detail;
    voucherWrap.style.display = info.code === 'return_only' ? 'none' : 'flex';
  }

  /* ================= MULTI-GAS WORKER ROWS ================= */
  function renderWorkerRows(force = false) {
    if (!state || !state.gases || !state.gases.length) return;
    const gases = state.gases;
    const today = DDCStore.todayISO();
    const gasSig = gases.map((g) => `${g.id}:${DDCStore.computeStockOnDate(state, g.id, today).closingFull}`).join('|');

    if (!workerRows.length) {
      workerRows = [{ gasId: gases[0].id, fullQty: 1, emptyReturn: 1, voucherMode: 'none', voucherQty: 0, voucherNo: '' }];
    }
    const vSig = (state.vouchers || []).map((v) => `${v.id}:${v.handedOverAt ? 1 : 0}`).join(',');
    const fullSig = `${gasSig}||${vSig}`;
    // Avoid rebuilding while user is focused inside rows unless forced
    if (!force && fullSig === lastGasSignature && itemsContainer.children.length === workerRows.length) {
      return;
    }
    if (!force && itemsContainer.contains(document.activeElement)) {
      return;
    }
    lastGasSignature = fullSig;

    const currentDept = deptSelect.value === '__OTHER__' ? deptCustom.value.trim() : deptSelect.value.trim();

    itemsContainer.innerHTML = workerRows
      .map((row, idx) => {
        const opts = gases
          .map((g) => {
            const s = DDCStore.computeStockOnDate(state, g.id, today);
            return `<option value="${DDCStore.escapeHTML(g.id)}" ${g.id === row.gasId ? 'selected' : ''}>${DDCStore.escapeHTML(g.name)} (Tồn: ${s.closingFull} ${DDCStore.escapeHTML(g.unit || 'chai')})</option>`;
          })
          .join('');
        const availVouchers = DDCStore.getAvailableVouchers(state, row.gasId, currentDept);
        const vMode = row.voucherMode || 'none';
        const showVoucherRow = Number(row.fullQty || 0) > 0;
        const selectedOpenVoucher = availVouchers.find((v) => v.id === vMode);
        const openLeft = selectedOpenVoucher ? DDCStore.getVoucherLeft(state, selectedOpenVoucher, row.gasId) : 0;
        const overHint =
          selectedOpenVoucher && Number(row.fullQty || 0) > openLeft
            ? `<div class="text-sm" style="color:var(--warn);grid-column:1 / -1;">⚠️ Phiếu ${DDCStore.escapeHTML(selectedOpenVoucher.id)} chỉ còn ${openLeft} — lấy ${row.fullQty} sẽ dùng hết ${openLeft} và ghi thiếu phiếu ${row.fullQty - openLeft}.</div>`
            : '';

        return `
          <div class="gas-item-row" data-row-idx="${idx}">
            <div class="form-group gas-select-col">
              <label class="form-label">Loại khí #${idx + 1}</label>
              <select class="form-control wk-row-gas">${opts}</select>
            </div>
            <div class="form-group">
              <label class="form-label">Lấy mới (đầy)</label>
              <input type="number" min="0" max="500" value="${row.fullQty}" class="form-control tabular wk-row-full" />
            </div>
            <div class="form-group">
              <label class="form-label">Trả vỏ rỗng</label>
              <input type="number" min="0" max="500" value="${row.emptyReturn}" class="form-control tabular wk-row-empty" />
            </div>
            <div>
              <button type="button" class="btn btn-danger-outline btn-sm wk-row-del" title="Xóa dòng" ${workerRows.length <= 1 ? 'disabled' : ''}>✕</button>
            </div>
            ${showVoucherRow ? `
            <div class="form-group" style="grid-column:1 / -1;display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;padding-top:6px;border-top:1px dashed var(--border-strong);">
              <div class="form-group">
                <label class="form-label">Chứng từ dòng #${idx + 1}</label>
                <select class="form-control wk-row-vmode">
                  <option value="none" ${vMode === 'none' ? 'selected' : ''}>Chưa có phiếu</option>
                  <option value="new" ${vMode === 'new' ? 'selected' : ''}>Phiếu mới</option>
                  ${availVouchers.map((v) => {
                    const l = DDCStore.getVoucherLeft(state, v, row.gasId);
                    return `<option value="${DDCStore.escapeHTML(v.id)}" ${vMode === v.id ? 'selected' : ''}>${DDCStore.escapeHTML(v.id)} · còn ${l}</option>`;
                  }).join('')}
                </select>
              </div>
              ${vMode === 'new' ? `
              <div class="form-group">
                <label class="form-label">SL trên phiếu</label>
                <input type="number" min="1" max="500" value="${row.voucherQty || row.fullQty || 1}" class="form-control tabular wk-row-vqty" />
              </div>
              <div class="form-group">
                <label class="form-label">Số phiếu (tùy chọn)</label>
                <input type="text" value="${DDCStore.escapeHTML(row.voucherNo || '')}" placeholder="VD: YC-003" class="form-control wk-row-vno" />
              </div>` : ''}
              ${overHint}
            </div>` : ''}
          </div>
        `;
      })
      .join('');

    itemsContainer.querySelectorAll('.gas-item-row').forEach((el) => {
      const idx = parseInt(el.dataset.rowIdx, 10);
      el.querySelector('.wk-row-gas').addEventListener('change', (ev) => {
        workerRows[idx].gasId = ev.target.value;
        workerRows[idx].voucherMode = 'none';
        renderWorkerRows(true);
      });
      el.querySelector('.wk-row-full').addEventListener('input', (ev) => {
        const prev = workerRows[idx].fullQty;
        const next = Math.min(500, Math.max(0, parseInt(ev.target.value, 10) || 0));
        workerRows[idx].fullQty = next;
        updateAutoDetectionUI();
        if ((prev === 0) !== (next === 0)) renderWorkerRows(true);
      });
      el.querySelector('.wk-row-empty').addEventListener('input', (ev) => {
        workerRows[idx].emptyReturn = Math.min(500, Math.max(0, parseInt(ev.target.value, 10) || 0));
        updateAutoDetectionUI();
      });
      const vModeEl = el.querySelector('.wk-row-vmode');
      if (vModeEl) {
        vModeEl.addEventListener('change', (ev) => {
          workerRows[idx].voucherMode = ev.target.value;
          if (ev.target.value === 'new' && !workerRows[idx].voucherQty) {
            workerRows[idx].voucherQty = workerRows[idx].fullQty || 1;
          }
          renderWorkerRows(true);
        });
      }
      const vQtyEl = el.querySelector('.wk-row-vqty');
      if (vQtyEl) {
        vQtyEl.addEventListener('input', (ev) => {
          workerRows[idx].voucherQty = Math.min(500, Math.max(0, parseInt(ev.target.value, 10) || 0));
        });
      }
      const vNoEl = el.querySelector('.wk-row-vno');
      if (vNoEl) {
        vNoEl.addEventListener('input', (ev) => {
          workerRows[idx].voucherNo = ev.target.value.trim().toUpperCase();
        });
      }
      el.querySelector('.wk-row-del').addEventListener('click', () => {
        if (workerRows.length <= 1) return;
        workerRows.splice(idx, 1);
        renderWorkerRows(true);
        updateAutoDetectionUI();
      });
    });

    updateAutoDetectionUI();
  }

  document.getElementById('btn-add-gas-row').addEventListener('click', () => {
    const gases = (state && state.gases) || [];
    const used = new Set(workerRows.map((r) => r.gasId));
    const nextGas = gases.find((g) => !used.has(g.id)) || gases[0];
    workerRows.push({ gasId: nextGas ? nextGas.id : '', fullQty: 1, emptyReturn: 1, voucherMode: 'none', voucherQty: 0, voucherNo: '' });
    renderWorkerRows(true);
  });

  /* ================= CAMERA / PHOTO COMPRESSION (MAX 5) ================= */
  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('File không phải ảnh hợp lệ.'));
        img.onload = () => {
          const MAX_W = 720;
          let w = img.width;
          let h = img.height;
          if (w > MAX_W) {
            h = Math.round((h * MAX_W) / w);
            w = MAX_W;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.62));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function handlePhotoFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    for (const file of files) {
      if (evidencePhotos.length >= MAX_PHOTOS) {
        DDCStore.showToast(`Chỉ đính kèm tối đa ${MAX_PHOTOS} ảnh minh chứng.`, 'warn');
        break;
      }
      try {
        const dataUrl = await compressImageFile(file);
        evidencePhotos.push(dataUrl);
      } catch (err) {
        DDCStore.showToast(err.message || 'Lỗi xử lý ảnh.', 'error');
      }
    }
    renderPhotoPreviews();
  }

  function renderPhotoPreviews() {
    photoCountLabel.textContent = `${evidencePhotos.length}/${MAX_PHOTOS}`;
    photoPreviewGrid.innerHTML = evidencePhotos
      .map(
        (src, i) => `
        <div class="photo-thumb">
          <img src="${src}" alt="Ảnh minh chứng ${i + 1}" data-view-idx="${i}" />
          <button type="button" class="remove-photo" data-rm-idx="${i}" title="Xóa ảnh">×</button>
        </div>
      `
      )
      .join('');

    photoPreviewGrid.querySelectorAll('[data-view-idx]').forEach((img) => {
      img.addEventListener('click', () => openLightbox(img.src));
    });
    photoPreviewGrid.querySelectorAll('[data-rm-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        evidencePhotos.splice(parseInt(btn.dataset.rmIdx, 10), 1);
        renderPhotoPreviews();
      });
    });
  }

  function openLightbox(src) {
    lightboxImg.src = src;
    lightbox.classList.add('open');
  }
  lightbox.addEventListener('click', () => lightbox.classList.remove('open'));

  document.getElementById('photo-camera-input').addEventListener('change', async (ev) => {
    await handlePhotoFiles(ev.target.files);
    ev.target.value = '';
  });
  document.getElementById('photo-gallery-input').addEventListener('change', async (ev) => {
    await handlePhotoFiles(ev.target.files);
    ev.target.value = '';
  });

  /* ================= RENDER DEPARTMENTS & WORKER-ONLY HISTORY ================= */
  function renderDepartments() {
    const depts = state.departments || [];
    const signature = JSON.stringify(depts);
    const prevVal = deptSelect.value;
    if (document.activeElement === deptSelect && signature === lastDeptSignature) return;
    if (signature === lastDeptSignature && deptSelect.options.length > 0) return;

    const targetVal = prevVal || loadSavedProfile().dept || '';
    deptSelect.innerHTML =
      '<option value="">-- Chọn bộ phận --</option>' +
      depts.map((d) => `<option value="${DDCStore.escapeHTML(d)}">${DDCStore.escapeHTML(d)}</option>`).join('') +
      '<option value="__OTHER__">+ Nhập bộ phận khác...</option>';
    lastDeptSignature = signature;

    if (targetVal === '__OTHER__') {
      deptSelect.value = '__OTHER__';
      deptCustom.style.display = 'block';
      deptCustom.required = true;
    } else if (targetVal && depts.includes(targetVal)) {
      deptSelect.value = targetVal;
      deptCustom.style.display = 'none';
      deptCustom.required = false;
    }
  }

  function renderStatusBadge(status) {
    if (status === 'approved') return '<span class="badge badge-approved">✓ Đã duyệt</span>';
    if (status === 'rejected') return '<span class="badge badge-rejected">✕ Từ chối</span>';
    return '<span class="badge badge-pending">⏳ Chờ kho duyệt</span>';
  }

  function renderZaloBadge(r) {
    if (r.status !== 'approved' || !r.zaloStatus) return '';
    const map = {
      sent: { cls: 'badge-zalo', text: 'Zalo: Đã báo Group' },
      simulated: { cls: 'badge-zalo', text: 'Zalo: Mô phỏng' },
      error: { cls: 'badge-rejected', text: 'Zalo: Gửi lỗi' },
      skipped: { cls: 'badge-neutral', text: 'Zalo: Đang tắt' }
    };
    const info = map[r.zaloStatus] || { cls: 'badge-neutral', text: `Zalo: ${r.zaloStatus}` };
    return `<span class="badge ${info.cls}">${DDCStore.escapeHTML(info.text)}</span>`;
  }

  function getRequestItems(r) {
    if (Array.isArray(r.items) && r.items.length) {
      return r.items.map((it) => ({
        gasId: it.gasId,
        fullQty: Number(it.fullQty != null ? it.fullQty : it.quantity || 0),
        emptyReturn: Number(it.emptyReturn || 0)
      }));
    }
    return [{ gasId: r.gasId, fullQty: Number(r.quantity || 0), emptyReturn: Number(r.emptyReturn || 0) }];
  }

  function renderRecentRequests() {
    // STRICTLY WORKER-ONLY: loại bỏ hoàn toàn phiếu của thủ kho / NCC
    const workerReqs = (state.requests || []).filter((r) => r && r.requestType !== 'supplier');
    const myPhone = normalizePhone(phoneInput.value || loadSavedProfile().phone || '');
    const myName = (nameInput.value || loadSavedProfile().name || '').trim().toLowerCase();
    const q = (document.getElementById('history-search').value || '').trim().toLowerCase();

    const filtered = workerReqs.filter((r) => {
      if (historyScope === 'mine') {
        const rPhone = normalizePhone(r.phone || '');
        const rName = String(r.requesterName || '').trim().toLowerCase();
        if (myPhone) {
          if (rPhone !== myPhone && (!myName || rName !== myName)) return false;
        } else if (myName) {
          if (rName !== myName) return false;
        }
      }
      if (!q) return true;
      const itemsText = getRequestItems(r)
        .map((it) => DDCStore.getGasById(state, it.gasId).name)
        .join(' ');
      const hay = `${r.id} ${r.requesterName} ${r.phone || ''} ${r.department} ${itemsText} ${r.exchangeLabel || ''} ${r.voucherNo || ''}`.toLowerCase();
      return hay.includes(q);
    });

    let totalFull = 0;
    let totalEmpty = 0;
    for (const r of filtered) {
      if (r.status === 'rejected') continue;
      for (const it of getRequestItems(r)) {
        totalFull += Number(it.fullQty || 0);
        totalEmpty += Number(it.emptyReturn || 0);
      }
    }
    const diff = totalFull - totalEmpty;
    document.getElementById('recon-count').textContent = filtered.length;
    document.getElementById('recon-full').textContent = totalFull;
    document.getElementById('recon-empty').textContent = totalEmpty;
    const diffEl = document.getElementById('recon-diff');
    diffEl.textContent = diff > 0 ? `+${diff}` : `${diff}`;
    diffEl.style.color = diff === 0 ? 'var(--ok)' : diff > 0 ? 'var(--warn)' : 'var(--ddc-blue)';

    if (!filtered.length) {
      recentContainer.innerHTML =
        `<div class="empty-state"><strong>Chưa có lịch sử phù hợp</strong>${historyScope === 'mine' ? 'Nhập SĐT hoặc gửi yêu cầu đầu tiên để đối chiếu lịch sử của bạn.' : 'Chưa có yêu cầu đổi trả khí nào.'}</div>`;
      return;
    }

    recentContainer.innerHTML = filtered.slice(0, 30)
      .map((r) => {
        const items = getRequestItems(r);
        const detailLines = items
          .map((it) => {
            const g = DDCStore.getGasById(state, it.gasId);
            return `• <strong>${DDCStore.escapeHTML(g.name)}</strong>: Lấy <strong>${it.fullQty}</strong> ${DDCStore.escapeHTML(g.unit || 'chai')} · Trả <strong>${it.emptyReturn}</strong> vỏ`;
          })
          .join('<br/>');

        const exchangeBadge = r.exchangeLabel
          ? `<span class="badge badge-neutral">${DDCStore.escapeHTML(r.exchangeLabel)}</span>`
          : '';
        const voucherBadge =
          r.exchangeType !== 'return_only'
            ? r.voucherNo
              ? `<span class="badge badge-approved">Phiếu YC: ${DDCStore.escapeHTML(r.voucherNo)}</span>`
              : '<span class="badge badge-pending">Chưa có số phiếu YC</span>'
            : '';

        const photos = Array.isArray(r.photos) ? r.photos : [];
        const photosHtml = photos.length
          ? `<div class="photo-preview-grid" style="margin-top:6px;">${photos
              .map(
                (src, idx) =>
                  `<div class="photo-thumb" style="width:54px;height:54px;"><img src="${DDCStore.escapeHTML(DDCStore.getPhotoThumbUrl(src))}" data-full-src="${DDCStore.escapeHTML(src)}" alt="Ảnh ${idx + 1}" class="history-photo-img" /></div>`
              )
              .join('')}</div>`
          : r.photosExpired
          ? '<div class="req-item-sub"><em>(Ảnh minh chứng đã tự động xóa sau 7 ngày)</em></div>'
          : '';

        return `
          <div class="req-item">
            <div class="req-item-top">
              <span class="req-item-main">
                ${DDCStore.escapeHTML(r.id)} · ${DDCStore.escapeHTML(r.requesterName)}
                ${r.phone ? `<span class="text-muted" style="font-weight:500;"> (${DDCStore.escapeHTML(r.phone)})</span>` : ''}
              </span>
              <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                ${renderStatusBadge(r.status)}
                ${exchangeBadge}
                ${voucherBadge}
                ${renderZaloBadge(r)}
              </div>
            </div>
            <div class="req-item-sub">Bộ phận: <strong>${DDCStore.escapeHTML(r.department)}</strong></div>
            <div class="req-item-sub tabular">${detailLines}</div>
            <div class="req-item-sub">
              Lúc ${DDCStore.escapeHTML(r.requestTime || '')} ngày ${DDCStore.escapeHTML(DDCStore.formatDateVN(r.requestDate))}
              ${r.transactionId ? ` · Mã kho: <strong>${DDCStore.escapeHTML(r.transactionId)}</strong>` : ''}
              ${r.note ? ` · Ghi chú: ${DDCStore.escapeHTML(r.note)}` : ''}
            </div>
            ${r.status === 'rejected' && r.rejectReason ? `<div class="req-item-sub" style="color:var(--danger);">Lý do từ chối: ${DDCStore.escapeHTML(r.rejectReason)}</div>` : ''}
            ${photosHtml}
          </div>
        `;
      })
      .join('');

    recentContainer.querySelectorAll('.history-photo-img').forEach((img) => {
      img.addEventListener('click', () => openLightbox(img.src));
    });
  }

  async function refresh() {
    if (isRefreshing) return null;
    isRefreshing = true;
    try {
      const res = await DDCStore.loadDB();
      state = res.state;
      if (res.storageMode === 'sheets') {
        syncBadge.textContent = '● Google Sheets';
        syncBadge.className = 'badge badge-approved';
      } else if (res.storageMode === 'sheets_offline') {
        syncBadge.textContent = '● Mất kết nối Sheet';
        syncBadge.className = 'badge badge-rejected';
      } else if (res.serverConnected) {
        syncBadge.textContent = '● Đã kết nối kho';
        syncBadge.className = 'badge badge-approved';
      } else {
        syncBadge.textContent = '● Đồng bộ trực tiếp';
        syncBadge.className = 'badge badge-zalo';
      }
      renderDepartments();
      renderWorkerRows(false);
      renderRecentRequests();
      return res;
    } finally {
      isRefreshing = false;
    }
  }

  /* ================= EVENTS ================= */
  deptSelect.addEventListener('change', () => {
    if (deptSelect.value === '__OTHER__') {
      deptCustom.style.display = 'block';
      deptCustom.required = true;
      deptCustom.focus();
    } else {
      deptCustom.style.display = 'none';
      deptCustom.required = false;
    }
  });

  document.querySelectorAll('#history-scope-pills button').forEach((btn) => {
    btn.addEventListener('click', () => {
      historyScope = btn.dataset.scope;
      document.querySelectorAll('#history-scope-pills button').forEach((b) => {
        b.className = b.dataset.scope === historyScope ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
      });
      renderRecentRequests();
    });
  });

  document.getElementById('history-search').addEventListener('input', renderRecentRequests);
  phoneInput.addEventListener('input', () => { if (historyScope === 'mine') renderRecentRequests(); });

  document.getElementById('btn-refresh').addEventListener('click', async () => {
    const res = await refresh();
    if (res && res.storageMode === 'sheets_offline') {
      DDCStore.showToast('Không thể đồng bộ Google Sheets (đang mất kết nối).', 'error');
    } else if (res) {
      DDCStore.showToast('Đã cập nhật trạng thái mới nhất.', 'success');
    }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (isSubmitting) return;

    const requesterName = nameInput.value.trim();
    const phone = normalizePhone(phoneInput.value);
    const department = deptSelect.value === '__OTHER__' ? deptCustom.value.trim() : deptSelect.value.trim();
    const note = noteInput.value.trim();

    if (!requesterName) return DDCStore.showToast('Vui lòng nhập họ và tên người đổi khí.', 'error');
    if (!isValidPhone(phone)) return DDCStore.showToast('Vui lòng nhập số điện thoại hợp lệ (10–11 số).', 'error');
    if (!department) return DDCStore.showToast('Vui lòng chọn hoặc nhập bộ phận.', 'error');

    // Merge duplicate gas rows cleanly and preserve per-line voucher choices
    const mergedMap = new Map();
    const globalVoucherNo = voucherNoInput.value.trim().toUpperCase();
    for (const r of workerRows) {
      if (!r.gasId) continue;
      const f = Math.min(500, Math.max(0, parseInt(r.fullQty, 10) || 0));
      const e = Math.min(500, Math.max(0, parseInt(r.emptyReturn, 10) || 0));
      if (f === 0 && e === 0) continue;
      const vMode = f === 0 ? 'none' : (r.voucherMode || (globalVoucherNo ? 'new' : 'none'));
      const vQty = vMode === 'new' ? Math.max(1, parseInt(r.voucherQty, 10) || f) : 0;
      const vNo = vMode === 'new' ? ((r.voucherNo || globalVoucherNo || '').trim().toUpperCase()) : (vMode !== 'none' ? vMode : '');
      if (mergedMap.has(r.gasId)) {
        const cur = mergedMap.get(r.gasId);
        cur.fullQty += f;
        cur.emptyReturn += e;
        if (vMode === 'new') cur.voucherQty = (cur.voucherQty || 0) + vQty;
      } else {
        mergedMap.set(r.gasId, {
          gasId: r.gasId,
          fullQty: f,
          emptyReturn: e,
          voucherMode: vMode,
          voucherQty: vQty,
          voucherNo: vNo
        });
      }
    }
    const validItems = Array.from(mergedMap.values());
    if (!validItems.length) {
      return DDCStore.showToast('Vui lòng nhập ít nhất 1 loại khí có số lượng lấy mới hoặc trả vỏ > 0.', 'error');
    }

    const detected = detectExchangeInfoFromRows(validItems);
    const isReturnOnly = detected.code === 'return_only';
    const voucherNo = isReturnOnly ? '' : voucherNoInput.value.trim();
    const preCreatedCb = document.getElementById('req-precreated-voucher');
    const isPreCreatedVoucher = !isReturnOnly && Boolean(preCreatedCb && preCreatedCb.checked);

    isSubmitting = true;
    submitBtn.disabled = true;
    const origText = submitBtn.textContent;
    submitBtn.textContent = 'Đang gửi yêu cầu...';

    try {
      let finalPhotos = [];
      if (evidencePhotos.length > 0) {
        submitBtn.textContent = `Đang tải ${evidencePhotos.length} ảnh lên Google Drive...`;
        const upRes = await DDCStore.uploadPhotosToDrive(evidencePhotos, 'CN', (done, total) => {
          submitBtn.textContent = `Đang tải ảnh lên Drive (${done}/${total})...`;
        });
        if (!upRes.ok) {
          DDCStore.showToast(
            `Lỗi tải ảnh lên Google Drive: ${upRes.error}. Hãy kiểm tra quyền Drive trên Apps Script.`,
            'error'
          );
          return;
        }
        finalPhotos = upRes.urls || [];
      }

      submitBtn.textContent = 'Đang lưu yêu cầu...';
      const latest = await DDCStore.loadDB();
      state = latest.state;

      if (deptSelect.value === '__OTHER__' && !state.departments.includes(department)) {
        state.departments.push(department);
      }

      const nowIso = new Date().toISOString();
      const newReq = {
        id: DDCStore.nextId('DN', state.requests || []),
        requestType: 'production',
        requesterName,
        phone,
        department,
        gasId: validItems[0].gasId,
        quantity: detected.totalFull,
        emptyReturn: detected.totalEmpty,
        items: validItems,
        exchangeType: detected.code,
        exchangeLabel: validItems.length > 1 ? `${detected.label} (${validItems.length} loại)` : detected.label,
        hasVoucher: isReturnOnly ? null : Boolean(voucherNo),
        voucherNo,
        isPreCreatedVoucher,
        photos: finalPhotos,
        photosSavedAt: finalPhotos.length ? nowIso : null,
        note,
        status: 'pending',
        createdAt: nowIso,
        requestDate: DDCStore.todayISO(),
        requestTime: DDCStore.nowTimeHM(),
        approvedAt: null,
        approvedBy: null,
        rejectReason: null,
        transactionId: null,
        zaloStatus: null
      };

      state.requests = [newReq, ...(state.requests || [])];
      const saveRes = await DDCStore.saveDB(state, 'new_request');
      if (!saveRes.ok) {
        DDCStore.showToast(
          `Không lưu được lên Google Sheets: ${saveRes.error || 'Đang mất kết nối'}. Vui lòng thử lại.`,
          'error'
        );
        return;
      }

      saveProfile(requesterName, phone, department);

      successBanner.style.display = 'block';
      successBanner.innerHTML = `
        <strong>Đã gửi yêu cầu ${DDCStore.escapeHTML(newReq.id)} thành công!</strong><br/>
        Loại: <strong>${DDCStore.escapeHTML(newReq.exchangeLabel)}</strong> ·
        Tổng lấy: <strong>${detected.totalFull}</strong> đầy · Trả: <strong>${detected.totalEmpty}</strong> vỏ
        ${newReq.photos.length ? ` · Đính kèm <strong>${newReq.photos.length} ảnh</strong>` : ''}.
      `;

      evidencePhotos = [];
      renderPhotoPreviews();
      noteInput.value = '';
      voucherNoInput.value = '';
      if (preCreatedCb) preCreatedCb.checked = false;
      workerRows = state.gases[0] ? [{ gasId: state.gases[0].id, fullQty: 1, emptyReturn: 1 }] : [];
      renderWorkerRows(true);

      DDCStore.showToast(`Đã gửi đề nghị ${newReq.id} tới kho khí!`, 'success');
      await refresh();
    } finally {
      isSubmitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });

  const profile = loadSavedProfile();
  if (profile.name) nameInput.value = profile.name;
  if (profile.phone) phoneInput.value = profile.phone;

  DDCStore.onSync(refresh);
  refresh();
  setInterval(refresh, 4000);
})();
