(function () {
  const PROFILE_KEY = 'ddc_requester_profile_v2';
  let state = null;
  let selectedGasId = '';
  let isSubmitting = false;
  let isRefreshing = false;
  let lastStorageMode = 'local';
  let deptInitialized = false;
  let lastDeptsSignature = '';

  const form = document.getElementById('request-form');
  const submitBtn = document.getElementById('btn-submit');
  const nameInput = document.getElementById('req-name');
  const deptSelect = document.getElementById('req-dept');
  const deptCustom = document.getElementById('req-dept-custom');
  const gasGrid = document.getElementById('gas-choice-grid');
  const gasHidden = document.getElementById('req-gas-id');
  const qtyInput = document.getElementById('req-qty');
  const emptyInput = document.getElementById('req-empty');
  const noteInput = document.getElementById('req-note');
  const syncBadge = document.getElementById('sync-badge');
  const recentContainer = document.getElementById('recent-requests');
  const successBanner = document.getElementById('success-banner');

  function loadSavedProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return {};
  }

  function saveProfile(name, dept) {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({ name, dept }));
    } catch (_) {}
  }

  function renderDepartments(force = false) {
    const depts = state.departments || [];
    const sig = JSON.stringify(depts);
    if (!force && deptInitialized && (document.activeElement === deptSelect || sig === lastDeptsSignature)) {
      return;
    }

    const currentVal = deptInitialized ? deptSelect.value : (deptSelect.value || loadSavedProfile().dept || '');
    deptSelect.innerHTML =
      '<option value="">-- Chọn bộ phận --</option>' +
      depts.map((d) => `<option value="${DDCStore.escapeHTML(d)}">${DDCStore.escapeHTML(d)}</option>`).join('') +
      '<option value="__OTHER__">+ Nhập bộ phận khác...</option>';

    lastDeptsSignature = sig;
    deptInitialized = true;

    if (currentVal === '__OTHER__') {
      deptSelect.value = '__OTHER__';
      deptCustom.style.display = 'block';
      deptCustom.required = true;
    } else if (currentVal && depts.includes(currentVal)) {
      deptSelect.value = currentVal;
      deptCustom.style.display = 'none';
      deptCustom.required = false;
    } else {
      deptSelect.value = '';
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
              Tồn kho hiện tại: <strong>${stock.closingFull}</strong> ${DDCStore.escapeHTML(g.unit || 'chai')} đầy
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
    if (status === 'approved') {
      return '<span class="badge badge-approved">✓ Đã duyệt (Đã cấp)</span>';
    }
    if (status === 'rejected') {
      return '<span class="badge badge-rejected">✕ Từ chối</span>';
    }
    return '<span class="badge badge-pending">⏳ Chờ kho duyệt</span>';
  }

  function renderZaloStatusBadge(zaloStatus) {
    if (!zaloStatus) return '';
    const map = {
      sent: { cls: 'badge-approved', label: 'Zalo: Đã báo Group' },
      simulated: { cls: 'badge-zalo', label: 'Zalo: Mô phỏng' },
      error: { cls: 'badge-rejected', label: 'Zalo: Lỗi gửi' },
      skipped: { cls: 'badge-neutral', label: 'Zalo: Đã tắt' }
    };
    const info = map[zaloStatus] || {
      cls: 'badge-neutral',
      label: `Zalo: ${DDCStore.escapeHTML(zaloStatus)}`
    };
    return `<span class="badge ${info.cls}">${info.label}</span>`;
  }

  function renderRecentRequests() {
    const list = (state.requests || []).slice(0, 15);
    if (!list.length) {
      recentContainer.innerHTML =
        '<div class="empty-state"><strong>Chưa có yêu cầu nào</strong>Gửi đề nghị cấp khí ở biểu mẫu phía trên.</div>';
      return;
    }

    recentContainer.innerHTML = list
      .map((r) => {
        const gas = DDCStore.getGasById(state, r.gasId);
        const zaloNote = r.status === 'approved' && r.zaloStatus ? renderZaloStatusBadge(r.zaloStatus) : '';
        const rejectHtml =
          r.status === 'rejected' && r.rejectReason
            ? `<div class="req-item-sub" style="color:var(--danger);">Lý do: ${DDCStore.escapeHTML(r.rejectReason)}</div>`
            : '';
        return `
          <div class="req-item">
            <div class="req-item-top">
              <span class="req-item-main">
                ${DDCStore.escapeHTML(r.id)} · ${DDCStore.escapeHTML(r.requesterName)}
              </span>
              <div class="flex items-center gap-2" style="flex-wrap:wrap;">
                ${renderStatusBadge(r.status)}
                ${zaloNote}
              </div>
            </div>
            <div class="req-item-sub tabular">
              Bộ phận: <strong>${DDCStore.escapeHTML(r.department)}</strong> ·
              Loại khí: <strong>${DDCStore.escapeHTML(gas.name)}</strong> ·
              Số lượng: <strong>${r.quantity} ${DDCStore.escapeHTML(gas.unit || 'chai')}</strong>
              ${Number(r.emptyReturn) > 0 ? ` · Trả ${r.emptyReturn} vỏ` : ''}
            </div>
            <div class="req-item-sub">
              Gửi lúc ${DDCStore.escapeHTML(r.requestTime || '')} ngày ${DDCStore.escapeHTML(DDCStore.formatDateVN(r.requestDate))}
              ${r.transactionId ? ` · Mã xuất kho: <strong>${DDCStore.escapeHTML(r.transactionId)}</strong>` : ''}
              ${r.note ? ` · Ghi chú: ${DDCStore.escapeHTML(r.note)}` : ''}
            </div>
            ${rejectHtml}
          </div>
        `;
      })
      .join('');
  }

  async function refresh() {
    if (isRefreshing) return null;
    isRefreshing = true;
    try {
      const res = await DDCStore.loadDB();
      state = res.state;
      lastStorageMode = res.storageMode || 'local';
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
      renderRecentRequests();
      return res;
    } finally {
      isRefreshing = false;
    }
  }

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

  document.getElementById('qty-minus').addEventListener('click', () => {
    const raw = Number(qtyInput.value);
    const base = Number.isFinite(raw) ? Math.floor(raw) : 1;
    qtyInput.value = Math.min(500, Math.max(1, base - 1));
  });

  document.getElementById('qty-plus').addEventListener('click', () => {
    const raw = Number(qtyInput.value);
    const base = Number.isFinite(raw) ? Math.floor(raw) : 0;
    qtyInput.value = Math.min(500, Math.max(1, base + 1));
  });

  document.querySelectorAll('.quick-qty button').forEach((btn) => {
    btn.addEventListener('click', () => {
      qtyInput.value = btn.dataset.qty;
    });
  });

  document.getElementById('btn-refresh').addEventListener('click', async () => {
    const res = await refresh();
    const mode = (res && res.storageMode) || lastStorageMode;
    if (mode === 'sheets_offline') {
      DDCStore.showToast('Không thể kết nối Google Sheets — dữ liệu chưa được cập nhật.', 'error');
    } else {
      DDCStore.showToast('Đã cập nhật trạng thái mới nhất.', 'success');
    }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (isSubmitting) return;

    const requesterName = nameInput.value.trim();
    const isCustomDept = deptSelect.value === '__OTHER__';
    const department = isCustomDept ? deptCustom.value.trim() : deptSelect.value.trim();
    const gasId = gasHidden.value;
    const rawQtyStr = String(qtyInput.value || '').trim();
    const qtyNum = Number(rawQtyStr);
    const rawEmptyStr = String(emptyInput.value || '').trim();
    const emptyNum = rawEmptyStr === '' ? 0 : Number(rawEmptyStr);
    const note = noteInput.value.trim();

    if (!requesterName) {
      DDCStore.showToast('Vui lòng nhập tên người đề nghị.', 'error');
      return;
    }
    if (!department) {
      DDCStore.showToast('Vui lòng chọn hoặc nhập bộ phận.', 'error');
      return;
    }
    if (!gasId || !rawQtyStr || !Number.isInteger(qtyNum) || qtyNum < 1 || qtyNum > 500) {
      DDCStore.showToast('Vui lòng chọn loại khí và nhập số lượng nguyên từ 1 đến 500.', 'error');
      return;
    }
    if (!Number.isInteger(emptyNum) || emptyNum < 0 || emptyNum > 500) {
      DDCStore.showToast('Số vỏ rỗng trả kèm phải là số nguyên từ 0 đến 500.', 'error');
      return;
    }

    const quantity = qtyNum;
    const emptyReturn = emptyNum;

    isSubmitting = true;
    const origBtnText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Đang gửi yêu cầu...';

    try {
      // Reload latest state before writing to avoid overwriting concurrent changes
      const latest = await DDCStore.loadDB();
      state = latest.state;

      if (isCustomDept && !(state.departments || []).includes(department)) {
        state.departments = [...(state.departments || []), department];
      }

      const newReq = {
        id: DDCStore.nextId('DN', state.requests || []),
        requesterName,
        department,
        gasId,
        quantity,
        emptyReturn,
        note,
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
      saveProfile(requesterName, department);

      if (!saveRes.ok) {
        successBanner.style.display = 'none';
        const errDetail = saveRes.error ? ` (${saveRes.error})` : '';
        DDCStore.showToast(
          `Không thể gửi đề nghị lên Google Sheets${errDetail}. Yêu cầu CHƯA tới kho — vui lòng kiểm tra mạng và gửi lại!`,
          'error'
        );
        renderRecentRequests();
        return;
      }

      const gas = DDCStore.getGasById(state, gasId);
      successBanner.style.display = 'block';
      successBanner.innerHTML = `
        <strong>Đã gửi yêu cầu ${DDCStore.escapeHTML(newReq.id)} thành công!</strong><br/>
        Người nhận: <strong>${DDCStore.escapeHTML(requesterName)}</strong> (${DDCStore.escapeHTML(department)}) ·
        <strong>${quantity} ${DDCStore.escapeHTML(gas.unit || 'chai')} ${DDCStore.escapeHTML(gas.name)}</strong>.<br/>
        Yêu cầu đã chuyển tới <strong>App Quản lý</strong>. Khi kho bấm duyệt, Bot Zalo sẽ tự động báo lên nhóm.
      `;

      if (isCustomDept) {
        deptCustom.value = '';
        deptCustom.style.display = 'none';
        deptCustom.required = false;
        renderDepartments(true);
        if ((state.departments || []).includes(department)) {
          deptSelect.value = department;
        }
      }

      qtyInput.value = 1;
      emptyInput.value = 0;
      noteInput.value = '';
      DDCStore.showToast(`Đã gửi đề nghị ${newReq.id} tới kho khí!`, 'success');
      await refresh();
    } finally {
      isSubmitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = origBtnText;
    }
  });

  // Prefill saved name
  const profile = loadSavedProfile();
  if (profile.name) nameInput.value = profile.name;

  DDCStore.onSync(refresh);
  refresh();
  setInterval(refresh, 4000);
})();
