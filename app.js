(function () {
  const PROFILE_KEY = 'ddc_requester_profile_v2';
  const MAX_PHOTOS = 3;

  let state = null;
  let currentMode = 'production'; // production | supplier
  let selectedGasId = '';
  let lastDeptSignature = '';
  let isSubmitting = false;
  let isRefreshing = false;
  let historyScope = 'mine'; // mine | all
  let evidencePhotos = []; // Array of compressed JPEG data URLs
  let supplierRows = []; // Array of { gasId, inQty, emptyReturn }

  const form = document.getElementById('request-form');
  const nameInput = document.getElementById('req-name');
  const phoneInput = document.getElementById('req-phone');
  const deptSelect = document.getElementById('req-dept');
  const deptCustom = document.getElementById('req-dept-custom');
  const gasGrid = document.getElementById('gas-choice-grid');
  const gasHidden = document.getElementById('req-gas-id');
  const qtyInput = document.getElementById('req-qty');
  const emptyInput = document.getElementById('req-empty');
  const voucherWrap = document.getElementById('voucher-status-wrap');
  const voucherNoInput = document.getElementById('req-voucher-no');
  const supNameInput = document.getElementById('sup-name');
  const supPersonInput = document.getElementById('sup-person');
  const supPhoneInput = document.getElementById('sup-phone');
  const supContainer = document.getElementById('supplier-items-container');
  const noteInput = document.getElementById('req-note');
  const submitBtn = document.getElementById('btn-submit');
  const syncBadge = document.getElementById('sync-badge');
  const recentContainer = document.getElementById('recent-requests');
  const successBanner = document.getElementById('success-banner');
  const photoPreviewGrid = document.getElementById('photo-preview-grid');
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

  /* ================= AUTO-DETECT EXCHANGE TYPE & VOUCHER AUTO-HIDE ================= */
  function detectExchangeInfo(fullQty, emptyQty) {
    const f = Math.max(0, parseInt(fullQty, 10) || 0);
    const e = Math.max(0, parseInt(emptyQty, 10) || 0);
    if (f === 0 && e > 0) {
      return {
        code: 'return_only',
        css: 'type-return-only',
        label: 'Chỉ trả vỏ rỗng',
        title: '♻️ Nhận diện: Chỉ trả vỏ rỗng (không lấy khí mới)',
        detail: `Trả ${e} vỏ rỗng · Tự động ẩn mục Phiếu yêu cầu xuất kho`
      };
    }
    if (f > 0 && e === 0) {
      return {
        code: 'new_only',
        css: 'type-new-only',
        label: 'Lấy mới không trả vỏ',
        title: '⬆️ Nhận diện: Lấy khí mới (không trả vỏ)',
        detail: `Cấp ${f} chai đầy · Chưa trả vỏ (chênh lệch +${f} vỏ)`
      };
    }
    if (f > 0 && e === f) {
      return {
        code: 'exchange_1_1',
        css: 'type-exchange',
        label: 'Đổi vỏ 1-1',
        title: '🔄 Nhận diện: Đổi vỏ 1-1 cân bằng',
        detail: `Cấp ${f} chai đầy · Trả ${e} vỏ rỗng`
      };
    }
    if (f > 0 && e > 0) {
      const diff = f - e;
      return {
        code: 'exchange_diff',
        css: 'type-mismatch',
        label: 'Đổi khí lệch vỏ',
        title: '🔄 Nhận diện: Đổi khí có chênh lệch vỏ',
        detail: `Cấp ${f} chai đầy · Trả ${e} vỏ rỗng (chênh ${diff > 0 ? '+' + diff : diff} vỏ)`
      };
    }
    return {
      code: 'invalid',
      css: 'type-new-only',
      label: 'Chưa nhập số lượng',
      title: '⚠️ Vui lòng nhập số lượng lấy mới hoặc trả vỏ > 0',
      detail: 'Ít nhất 1 trong 2 ô phải lớn hơn 0'
    };
  }

  function updateAutoDetectionUI() {
    const info = detectExchangeInfo(qtyInput.value, emptyInput.value);
    const box = document.getElementById('auto-detect-box');
    box.className = `detect-box ${info.css}`;
    document.getElementById('auto-detect-title').textContent = info.title;
    document.getElementById('auto-detect-detail').textContent = info.detail;

    // Requirement #4: Tự động ẩn phần Phiếu yêu cầu xuất kho nếu chỉ trả vỏ không
    const isReturnOnly = info.code === 'return_only';
    voucherWrap.style.display = isReturnOnly ? 'none' : 'flex';
  }

  function updateVoucherOptionUI() {
    const val = (form.querySelector('input[name="hasVoucher"]:checked') || {}).value || 'yes';
    document.getElementById('opt-has-voucher').classList.toggle('selected', val === 'yes');
    document.getElementById('opt-no-voucher').classList.toggle('selected', val === 'no');
    voucherNoInput.style.display = val === 'yes' ? 'block' : 'none';
  }

  /* ================= MODE SWITCH (PRODUCTION vs SUPPLIER) ================= */
  function setMode(mode) {
    currentMode = mode;
    document.querySelectorAll('.mode-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    const isProd = mode === 'production';
    document.getElementById('section-production').style.display = isProd ? 'block' : 'none';
    document.getElementById('section-supplier').style.display = isProd ? 'none' : 'block';

    nameInput.required = isProd;
    phoneInput.required = isProd;
    deptSelect.required = isProd;
    deptCustom.required = isProd && deptSelect.value === '__OTHER__';

    supNameInput.required = !isProd;
    supPersonInput.required = !isProd;
    supPhoneInput.required = !isProd;

    submitBtn.textContent = isProd
      ? 'Gửi yêu cầu đổi / cấp khí về kho'
      : 'Gửi phiếu nhận khí từ Nhà cung cấp';

    if (!isProd && supplierRows.length === 0 && state && state.gases && state.gases.length) {
      supplierRows = [{ gasId: state.gases[0].id, inQty: 10, emptyReturn: 0 }];
      renderSupplierRows();
    }
  }

  document.querySelectorAll('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  /* ================= SUPPLIER MULTI-GAS ROWS ================= */
  function renderSupplierRows() {
    if (!state || !state.gases) return;
    const gases = state.gases;
    if (!supplierRows.length && gases.length) {
      supplierRows.push({ gasId: gases[0].id, inQty: 10, emptyReturn: 0 });
    }
    supContainer.innerHTML = supplierRows
      .map((row, idx) => {
        const options = gases
          .map(
            (g) =>
              `<option value="${DDCStore.escapeHTML(g.id)}" ${g.id === row.gasId ? 'selected' : ''}>${DDCStore.escapeHTML(g.name)} (${DDCStore.escapeHTML(g.unit || 'chai')})</option>`
          )
          .join('');
        return `
          <div class="supplier-item-row" data-row-idx="${idx}">
            <div class="form-group sup-gas-col">
              <label class="form-label">Loại khí #${idx + 1}</label>
              <select class="form-control sup-row-gas">${options}</select>
            </div>
            <div class="form-group">
              <label class="form-label">Nhập mới (đầy)</label>
              <input type="number" min="0" max="2000" value="${row.inQty}" class="form-control tabular sup-row-in" />
            </div>
            <div class="form-group">
              <label class="form-label">Trả vỏ rỗng</label>
              <input type="number" min="0" max="2000" value="${row.emptyReturn}" class="form-control tabular sup-row-empty" />
            </div>
            <div>
              <button type="button" class="btn btn-danger-outline btn-sm sup-row-del" title="Xóa dòng" ${supplierRows.length <= 1 ? 'disabled' : ''}>✕</button>
            </div>
          </div>
        `;
      })
      .join('');

    supContainer.querySelectorAll('.supplier-item-row').forEach((el) => {
      const idx = parseInt(el.dataset.rowIdx, 10);
      el.querySelector('.sup-row-gas').addEventListener('change', (ev) => {
        supplierRows[idx].gasId = ev.target.value;
      });
      el.querySelector('.sup-row-in').addEventListener('input', (ev) => {
        supplierRows[idx].inQty = Math.max(0, parseInt(ev.target.value, 10) || 0);
      });
      el.querySelector('.sup-row-empty').addEventListener('input', (ev) => {
        supplierRows[idx].emptyReturn = Math.max(0, parseInt(ev.target.value, 10) || 0);
      });
      el.querySelector('.sup-row-del').addEventListener('click', () => {
        if (supplierRows.length <= 1) return;
        supplierRows.splice(idx, 1);
        renderSupplierRows();
      });
    });
  }

  document.getElementById('btn-add-sup-row').addEventListener('click', () => {
    const gases = (state && state.gases) || [];
    const used = new Set(supplierRows.map((r) => r.gasId));
    const nextGas = gases.find((g) => !used.has(g.id)) || gases[0];
    supplierRows.push({ gasId: nextGas ? nextGas.id : '', inQty: 0, emptyReturn: 0 });
    renderSupplierRows();
  });

  /* ================= CAMERA / PHOTO COMPRESSION ================= */
  function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('File không phải ảnh hợp lệ.'));
        img.onload = () => {
          const MAX_W = 800;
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
          resolve(canvas.toDataURL('image/jpeg', 0.65));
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

  /* ================= RENDER CATALOGS & HISTORY ================= */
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
      deptCustom.required = currentMode === 'production';
    } else if (targetVal && depts.includes(targetVal)) {
      deptSelect.value = targetVal;
      deptCustom.style.display = 'none';
      deptCustom.required = false;
    }
  }

  function renderGasChoices() {
    const today = DDCStore.todayISO();
    const gases = state.gases || [];
    if (!selectedGasId || !gases.some((g) => g.id === selectedGasId)) {
      selectedGasId = gases[0] ? gases[0].id : '';
    }
    gasHidden.value = selectedGasId;

    gasGrid.innerHTML = gases
      .map((g) => {
        const stock = DDCStore.computeStockOnDate(state, g.id, today);
        const isSelected = g.id === selectedGasId;
        return `
          <div class="gas-choice ${isSelected ? 'selected' : ''}" data-gas-id="${DDCStore.escapeHTML(g.id)}">
            <div class="gas-choice-name">${DDCStore.escapeHTML(g.name)}</div>
            <div class="gas-choice-meta tabular">
              Tồn đầy: <strong>${stock.closingFull}</strong> · Vỏ: <strong>${stock.closingEmpty}</strong> ${DDCStore.escapeHTML(g.unit || 'chai')}
            </div>
          </div>
        `;
      })
      .join('');

    gasGrid.querySelectorAll('.gas-choice').forEach((card) => {
      card.addEventListener('click', () => {
        selectedGasId = card.dataset.gasId;
        gasHidden.value = selectedGasId;
        renderGasChoices();
      });
    });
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

  function renderRecentRequests() {
    const allReqs = state.requests || [];
    const myPhone = normalizePhone(phoneInput.value || loadSavedProfile().phone || '');
    const myName = (nameInput.value || loadSavedProfile().name || '').trim().toLowerCase();
    const q = (document.getElementById('history-search').value || '').trim().toLowerCase();

    const filtered = allReqs.filter((r) => {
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
      const itemsText = Array.isArray(r.items)
        ? r.items.map((it) => DDCStore.getGasById(state, it.gasId).name).join(' ')
        : DDCStore.getGasById(state, r.gasId).name;
      const hay = `${r.id} ${r.requesterName} ${r.phone || ''} ${r.department} ${itemsText} ${r.exchangeLabel || ''} ${r.voucherNo || ''}`.toLowerCase();
      return hay.includes(q);
    });

    // Update personal reconciliation counters
    let totalFull = 0;
    let totalEmpty = 0;
    for (const r of filtered) {
      if (r.status === 'rejected') continue;
      if (r.requestType === 'supplier' && Array.isArray(r.items)) {
        for (const it of r.items) {
          totalFull += Number(it.inQty || 0);
          totalEmpty += Number(it.emptyReturn || 0);
        }
      } else {
        totalFull += Number(r.quantity || 0);
        totalEmpty += Number(r.emptyReturn || 0);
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
        `<div class="empty-state"><strong>Chưa có lịch sử phù hợp</strong>${historyScope === 'mine' ? 'Nhập SĐT hoặc gửi yêu cầu đầu tiên để đối chiếu lịch sử của bạn.' : 'Chưa có yêu cầu nào được gửi.'}</div>`;
      return;
    }

    recentContainer.innerHTML = filtered.slice(0, 30)
      .map((r) => {
        const isSup = r.requestType === 'supplier';
        let detailLines = '';
        if (isSup && Array.isArray(r.items)) {
          detailLines = r.items
            .map((it) => {
              const g = DDCStore.getGasById(state, it.gasId);
              return `• <strong>${DDCStore.escapeHTML(g.name)}</strong>: Nhập <strong>+${it.inQty}</strong> đầy · Trả <strong>${it.emptyReturn}</strong> vỏ`;
            })
            .join('<br/>');
        } else {
          const gas = DDCStore.getGasById(state, r.gasId);
          detailLines = `Bộ phận: <strong>${DDCStore.escapeHTML(r.department)}</strong> · <strong>${DDCStore.escapeHTML(gas.name)}</strong> · Lấy mới: <strong>${r.quantity || 0}</strong> · Trả vỏ: <strong>${r.emptyReturn || 0}</strong>`;
        }

        const exchangeBadge = r.exchangeLabel
          ? `<span class="badge badge-neutral">${DDCStore.escapeHTML(r.exchangeLabel)}</span>`
          : '';
        const voucherBadge =
          !isSup && r.exchangeType !== 'return_only' && r.hasVoucher !== undefined
            ? r.hasVoucher
              ? `<span class="badge badge-approved">Đã có phiếu${r.voucherNo ? ': ' + DDCStore.escapeHTML(r.voucherNo) : ''}</span>`
              : '<span class="badge badge-pending">Chưa có phiếu</span>'
            : '';

        const photos = Array.isArray(r.photos) ? r.photos : [];
        const photosHtml = photos.length
          ? `<div class="photo-preview-grid" style="margin-top:6px;">${photos
              .map(
                (src, idx) =>
                  `<div class="photo-thumb" style="width:54px;height:54px;"><img src="${DDCStore.escapeHTML(src)}" alt="Ảnh ${idx + 1}" class="history-photo-img" /></div>`
              )
              .join('')}</div>`
          : '';

        return `
          <div class="req-item">
            <div class="req-item-top">
              <span class="req-item-main">
                ${DDCStore.escapeHTML(r.id)} · ${isSup ? '🚚 NCC: ' + DDCStore.escapeHTML(r.department) : DDCStore.escapeHTML(r.requesterName)}
                ${r.phone ? `<span class="text-muted" style="font-weight:500;"> (${DDCStore.escapeHTML(r.phone)})</span>` : ''}
              </span>
              <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                ${renderStatusBadge(r.status)}
                ${exchangeBadge}
                ${voucherBadge}
                ${renderZaloBadge(r)}
              </div>
            </div>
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
      renderGasChoices();
      if (currentMode === 'supplier') renderSupplierRows();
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
      deptCustom.required = currentMode === 'production';
      deptCustom.focus();
    } else {
      deptCustom.style.display = 'none';
      deptCustom.required = false;
    }
  });

  function stepInput(inputEl, delta) {
    const cur = parseInt(inputEl.value, 10);
    const next = Math.min(500, Math.max(0, (Number.isFinite(cur) ? cur : 0) + delta));
    inputEl.value = next;
    updateAutoDetectionUI();
  }

  document.getElementById('qty-minus').addEventListener('click', () => stepInput(qtyInput, -1));
  document.getElementById('qty-plus').addEventListener('click', () => stepInput(qtyInput, 1));
  document.getElementById('empty-minus').addEventListener('click', () => stepInput(emptyInput, -1));
  document.getElementById('empty-plus').addEventListener('click', () => stepInput(emptyInput, 1));
  qtyInput.addEventListener('input', updateAutoDetectionUI);
  emptyInput.addEventListener('input', updateAutoDetectionUI);

  document.querySelectorAll('.quick-qty button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.parentElement.dataset.target);
      if (target) {
        target.value = btn.dataset.qty;
        updateAutoDetectionUI();
      }
    });
  });

  form.querySelectorAll('input[name="hasVoucher"]').forEach((r) => {
    r.addEventListener('change', updateVoucherOptionUI);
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

  /* ================= SUBMIT HANDLER ================= */
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (isSubmitting) return;

    const note = noteInput.value.trim();
    let newReqPayload = null;

    if (currentMode === 'production') {
      const requesterName = nameInput.value.trim();
      const phone = normalizePhone(phoneInput.value);
      const department = deptSelect.value === '__OTHER__' ? deptCustom.value.trim() : deptSelect.value.trim();
      const gasId = gasHidden.value;
      const fullQty = parseInt(qtyInput.value, 10) || 0;
      const emptyQty = parseInt(emptyInput.value, 10) || 0;

      if (!requesterName) return DDCStore.showToast('Vui lòng nhập họ và tên người đổi khí.', 'error');
      if (!isValidPhone(phone)) return DDCStore.showToast('Vui lòng nhập số điện thoại hợp lệ (10–11 số).', 'error');
      if (!department) return DDCStore.showToast('Vui lòng chọn hoặc nhập bộ phận.', 'error');
      if (!gasId) return DDCStore.showToast('Vui lòng chọn loại khí.', 'error');
      if (fullQty < 0 || emptyQty < 0 || fullQty > 500 || emptyQty > 500 || (fullQty === 0 && emptyQty === 0)) {
        return DDCStore.showToast('Số lượng lấy mới hoặc trả vỏ phải lớn hơn 0 (tối đa 500).', 'error');
      }

      const detected = detectExchangeInfo(fullQty, emptyQty);
      const isReturnOnly = detected.code === 'return_only';
      const hasVoucherVal = (form.querySelector('input[name="hasVoucher"]:checked') || {}).value === 'yes';

      newReqPayload = {
        requestType: 'production',
        requesterName,
        phone,
        department,
        gasId,
        quantity: fullQty,
        emptyReturn: emptyQty,
        exchangeType: detected.code,
        exchangeLabel: detected.label,
        hasVoucher: isReturnOnly ? null : hasVoucherVal,
        voucherNo: !isReturnOnly && hasVoucherVal ? voucherNoInput.value.trim() : '',
        photos: [...evidencePhotos],
        note
      };
    } else {
      const supName = supNameInput.value.trim();
      const supPerson = supPersonInput.value.trim();
      const supPhone = normalizePhone(supPhoneInput.value);
      if (!supName) return DDCStore.showToast('Vui lòng nhập tên Nhà cung cấp.', 'error');
      if (!supPerson) return DDCStore.showToast('Vui lòng nhập tên người giao / tiếp nhận.', 'error');
      if (!isValidPhone(supPhone)) return DDCStore.showToast('Vui lòng nhập số điện thoại hợp lệ.', 'error');

      const validItems = supplierRows
        .filter((r) => r.gasId && (Number(r.inQty) > 0 || Number(r.emptyReturn) > 0))
        .map((r) => ({
          gasId: r.gasId,
          inQty: Math.max(0, parseInt(r.inQty, 10) || 0),
          emptyReturn: Math.max(0, parseInt(r.emptyReturn, 10) || 0)
        }));
      if (!validItems.length) {
        return DDCStore.showToast('Vui lòng nhập ít nhất 1 loại khí có số lượng nhập mới hoặc trả vỏ > 0.', 'error');
      }

      const totalIn = validItems.reduce((s, x) => s + x.inQty, 0);
      const totalEmpty = validItems.reduce((s, x) => s + x.emptyReturn, 0);

      newReqPayload = {
        requestType: 'supplier',
        requesterName: supPerson,
        phone: supPhone,
        department: supName,
        gasId: validItems[0].gasId,
        quantity: totalIn,
        emptyReturn: totalEmpty,
        items: validItems,
        exchangeType: 'supplier_delivery',
        exchangeLabel: `Nhập NCC (${validItems.length} loại khí)`,
        hasVoucher: null,
        voucherNo: '',
        photos: [...evidencePhotos],
        note
      };
    }

    isSubmitting = true;
    submitBtn.disabled = true;
    const origText = submitBtn.textContent;
    submitBtn.textContent = 'Đang gửi yêu cầu...';

    try {
      const latest = await DDCStore.loadDB();
      state = latest.state;

      if (currentMode === 'production' && deptSelect.value === '__OTHER__' && !state.departments.includes(newReqPayload.department)) {
        state.departments.push(newReqPayload.department);
      }

      const newReq = {
        id: DDCStore.nextId('DN', state.requests || []),
        ...newReqPayload,
        status: 'pending',
        createdAt: new Date().toISOString(),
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

      if (currentMode === 'production') {
        saveProfile(newReq.requesterName, newReq.phone, newReq.department);
      }

      successBanner.style.display = 'block';
      successBanner.innerHTML = `
        <strong>Đã gửi yêu cầu ${DDCStore.escapeHTML(newReq.id)} thành công!</strong><br/>
        Loại: <strong>${DDCStore.escapeHTML(newReq.exchangeLabel)}</strong> ·
        Người gửi: <strong>${DDCStore.escapeHTML(newReq.requesterName)}</strong> (${DDCStore.escapeHTML(newReq.phone)})
        ${newReq.photos.length ? ` · Đã đính kèm <strong>${newReq.photos.length} ảnh minh chứng</strong>` : ''}.
      `;

      // Reset inputs cleanly
      evidencePhotos = [];
      renderPhotoPreviews();
      noteInput.value = '';
      voucherNoInput.value = '';
      if (currentMode === 'production') {
        qtyInput.value = 1;
        emptyInput.value = 1;
        updateAutoDetectionUI();
      } else {
        supplierRows = state.gases[0] ? [{ gasId: state.gases[0].id, inQty: 10, emptyReturn: 0 }] : [];
        renderSupplierRows();
      }

      DDCStore.showToast(`Đã gửi đề nghị ${newReq.id} tới kho khí!`, 'success');
      await refresh();
    } finally {
      isSubmitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });

  // Prefill saved profile
  const profile = loadSavedProfile();
  if (profile.name) nameInput.value = profile.name;
  if (profile.phone) phoneInput.value = profile.phone;

  updateAutoDetectionUI();
  updateVoucherOptionUI();
  DDCStore.onSync(refresh);
  refresh();
  setInterval(refresh, 4000);
})();
