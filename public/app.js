(() => {
  const urlParams = new URLSearchParams(window.location.search);
  const initialRoom = (urlParams.get('room') || localStorage.getItem('nyaya_room') || 'NYAYA-MAIN').toUpperCase();

  const state = {
    room: initialRoom,
    userName: localStorage.getItem('nyaya_user') || 'Advocate / User',
    cases: [],
    advocates: [],
    activity: [],
    currentView: 'dashboard',
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(), // 0-indexed
    selectedDate: new Date().toISOString().slice(0, 10),
    reportMonth: new Date().toISOString().slice(0, 7),
    eventSource: null,
    parsedExcel: null,
  };

  localStorage.setItem('nyaya_room', state.room);

  // ---------- Helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function todayStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function formatDisplayDate(iso) {
    if (!iso) return 'No date';
    const d = new Date(`${iso}T00:00:00`);
    if (isNaN(d)) return iso;
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function showToast(msg) {
    const box = $('#toast-container');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function cleanPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return '';
    return digits.length === 10 ? `91${digits}` : digits;
  }

  function openModal(id) {
    $(`#${id}`).classList.add('open');
  }

  function closeModal(id) {
    $(`#${id}`).classList.remove('open');
  }

  function getAdvocateForCase(c) {
    if (c.advocate_id) {
      const byId = state.advocates.find((a) => a.id === c.advocate_id);
      if (byId) return byId;
    }
    if (c.advocate_name) {
      return state.advocates.find((a) => a.name.toLowerCase() === c.advocate_name.toLowerCase());
    }
    return null;
  }

  function statusBadgeClass(status) {
    const s = (status || '').toLowerCase();
    if (s === 'disposed') return 'badge-disposed';
    if (s === 'stayed') return 'badge-stayed';
    return 'badge-pending';
  }

  function openRediffmail(email, subject = '') {
    if (!email) {
      showToast('No email address saved for this advocate.');
      return;
    }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(email).catch(() => {});
    }
    showToast(`Copied ${email} — opening Rediffmail...`);
    const mailtoUrl = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}`;
    // Open Rediffmail webmail in new tab; user can paste email directly or use mailto
    window.open('https://mail.rediff.com/cgi-bin/login.cgi', '_blank', 'noopener');
    // Also trigger mailto if user has a mail handler configured
    const a = document.createElement('a');
    a.href = mailtoUrl;
    a.style.display = 'none';
    document.body.appendChild(a);
    setTimeout(() => a.remove(), 500);
  }

  // ---------- Sync & API ----------
  function saveLocalCache() {
    try {
      localStorage.setItem(`nyaya_cache_${state.room}`, JSON.stringify({
        cases: state.cases,
        advocates: state.advocates,
        activity: state.activity,
      }));
    } catch {}
  }

  function loadLocalCache() {
    try {
      const raw = localStorage.getItem(`nyaya_cache_${state.room}`);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      state.cases = parsed.cases || [];
      state.advocates = parsed.advocates || [];
      state.activity = parsed.activity || [];
      renderAll();
    } catch {}
  }

  async function fetchSnapshot(silent = false) {
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(state.room)}/sync`);
      if (!res.ok) throw new Error('Sync failed');
      const data = await res.json();
      applySnapshot(data);
      setSyncStatus(true);
    } catch (err) {
      setSyncStatus(false);
      if (!silent) showToast('Offline mode: showing cached data');
    }
  }

  function applySnapshot(data) {
    state.cases = data.cases || [];
    state.advocates = data.advocates || [];
    state.activity = data.activity || [];
    saveLocalCache();
    renderAll();
  }

  function setSyncStatus(online) {
    const dot = $('#sync-dot');
    const txt = $('#sync-status-text');
    if (online) {
      dot.classList.remove('offline');
      txt.textContent = 'Live Sync Active';
    } else {
      dot.classList.add('offline');
      txt.textContent = 'Reconnecting...';
    }
  }

  function connectSSE() {
    if (state.eventSource) {
      state.eventSource.close();
    }
    const es = new EventSource(`/api/workspaces/${encodeURIComponent(state.room)}/events`);
    state.eventSource = es;

    es.addEventListener('connected', () => setSyncStatus(true));
    es.addEventListener('sync', (ev) => {
      try {
        const info = JSON.parse(ev.data);
        fetchSnapshot(true);
        if (info.actor && info.actor !== state.userName) {
          showToast(`Synced update from ${info.actor}`);
        }
      } catch {
        fetchSnapshot(true);
      }
    });
    es.onerror = () => setSyncStatus(false);
  }

  function switchRoom(newRoom) {
    const clean = (newRoom || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!clean) return showToast('Enter a valid Room Code');
    state.room = clean;
    localStorage.setItem('nyaya_room', clean);
    const url = new URL(window.location.href);
    url.searchParams.set('room', clean);
    window.history.replaceState({}, '', url.toString());
    updateRoomUI();
    loadLocalCache();
    fetchSnapshot();
    connectSSE();
    showToast(`Switched to room ${clean}`);
  }

  function updateRoomUI() {
    $('#display-room-code').textContent = state.room;
    $('#mobile-room-pill').textContent = `Room: ${state.room}`;
    $('#share-modal-room').textContent = state.room;
    $('#user-display-name').value = state.userName;
    $('#activity-user-badge').textContent = state.userName;
  }

  // ---------- Navigation ----------
  function switchView(view) {
    state.currentView = view;
    $$('.view').forEach((v) => v.classList.remove('active'));
    $(`#view-${view}`).classList.add('active');

    $$('.nav-item, .bottom-nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });

    const titles = {
      dashboard: 'Dashboard',
      cases: 'Court Cases',
      calendar: 'Case Calendar',
      advocates: 'Advocate Directory',
      monthly: 'Monthly Report',
    };
    $('#page-title').textContent = titles[view] || 'NyayaSync';
    renderAll();
  }

  // ---------- Rendering ----------
  function renderAll() {
    updateRoomUI();
    renderDashboard();
    renderCases();
    renderCalendar();
    renderAdvocates();
    renderMonthlyReport();
  }

  function renderCaseQuickActions(c) {
    const adv = getAdvocateForCase(c);
    const phone = adv?.phone || '';
    const wa = cleanPhone(adv?.whatsapp || phone);
    const email = adv?.email || '';
    const msgText = encodeURIComponent(`Namaste ${adv?.name || ''}, reminder regarding case ${c.case_number} (${c.title}) on ${formatDisplayDate(c.next_date)}.`);

    return `
      <div class="case-actions" onclick="event.stopPropagation()">
        <button class="btn btn-secondary btn-sm" onclick="window.__editCase('${c.id}')">✏️ Edit</button>
        ${phone ? `<a class="btn btn-call btn-sm" href="tel:${esc(phone)}">📞 Call</a>` : ''}
        ${wa ? `<a class="btn btn-whatsapp btn-sm" href="https://wa.me/${esc(wa)}?text=${msgText}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}
        ${email ? `<button class="btn btn-rediff btn-sm" onclick="window.__rediff('${esc(email)}', '${esc(c.case_number + ' - ' + c.title)}')">✉️ Rediffmail</button>` : ''}
      </div>
    `;
  }

  function renderCaseCard(c) {
    const adv = getAdvocateForCase(c);
    const advPhone = adv?.phone ? ` (${adv.phone})` : '';
    return `
      <article class="case-card" onclick="window.__viewCase('${c.id}')">
        <div class="case-card-top">
          <div>
            <div class="case-num">${esc(c.case_number)} • ${esc(c.case_type || 'Civil')}</div>
            <h3 class="case-title">${esc(c.title)}</h3>
          </div>
          <span class="badge ${statusBadgeClass(c.status)}">${esc(c.status || 'Pending')}</span>
        </div>
        <div class="case-meta-grid">
          <div><strong>Next Date:</strong> ${esc(formatDisplayDate(c.next_date))}</div>
          <div><strong>Stage:</strong> ${esc(c.stage || '—')}</div>
          <div><strong>Court:</strong> ${esc(c.court_name || '—')}</div>
          <div><strong>Advocate:</strong> ${esc(c.advocate_name || '—')}${esc(advPhone)}</div>
          ${c.file_ref ? `<div><strong>File Ref:</strong> ${esc(c.file_ref)}</div>` : ''}
          ${c.prev_date ? `<div><strong>Prev Date:</strong> ${esc(formatDisplayDate(c.prev_date))}</div>` : ''}
        </div>
        ${c.notes ? `<div class="case-notes">${esc(c.notes)}</div>` : ''}
        ${renderCaseQuickActions(c)}
      </article>
    `;
  }

  function renderDashboard() {
    const today = todayStr();
    const weekLater = new Date();
    weekLater.setDate(weekLater.getDate() + 7);
    const weekStr = weekLater.toISOString().slice(0, 10);

    const total = state.cases.length;
    const pending = state.cases.filter((c) => (c.status || '').toLowerCase() !== 'disposed').length;
    const todayCount = state.cases.filter((c) => c.next_date === today).length;
    const weekCount = state.cases.filter((c) => c.next_date && c.next_date >= today && c.next_date <= weekStr).length;

    $('#kpi-total').textContent = total;
    $('#kpi-total-meta').textContent = `${total - pending} disposed • ${state.advocates.length} advocates`;
    $('#kpi-pending').textContent = pending;
    $('#kpi-today').textContent = todayCount;
    $('#kpi-today-date').textContent = formatDisplayDate(today);
    $('#kpi-week').textContent = weekCount;

    const upcoming = state.cases
      .filter((c) => c.next_date && c.next_date >= today && (c.status || '').toLowerCase() !== 'disposed')
      .sort((a, b) => a.next_date.localeCompare(b.next_date))
      .slice(0, 6);

    const upBox = $('#dashboard-upcoming-list');
    if (upcoming.length === 0) {
      upBox.innerHTML = `<div class="empty-state">No upcoming hearings scheduled. Click <strong>+ Add Case</strong> or import your Excel sheet!</div>`;
    } else {
      upBox.innerHTML = upcoming.map(renderCaseCard).join('');
    }

    const actBox = $('#dashboard-activity-list');
    if (state.activity.length === 0) {
      actBox.innerHTML = `<div class="empty-state">No sync activity yet.</div>`;
    } else {
      actBox.innerHTML = state.activity.map((a) => `
        <div class="activity-item">
          <div><span class="activity-actor">${esc(a.actor)}</span> • ${esc(a.action)}</div>
          <div class="helper-text">${esc(a.details)}</div>
          <div class="activity-time">${new Date(a.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}</div>
        </div>
      `).join('');
    }
  }

  function renderCases() {
    const q = ($('#cases-search').value || '').toLowerCase().trim();
    const statusF = $('#cases-status-filter').value;
    const typeF = $('#cases-type-filter').value;

    const filtered = state.cases.filter((c) => {
      if (statusF !== 'ALL' && (c.status || 'Pending') !== statusF) return false;
      if (typeF !== 'ALL' && (c.case_type || 'Civil') !== typeF) return false;
      if (!q) return true;
      const hay = `${c.case_number} ${c.title} ${c.court_name} ${c.advocate_name} ${c.file_ref} ${c.client_name} ${c.opposite_party} ${c.notes}`.toLowerCase();
      return hay.includes(q);
    });

    const box = $('#cases-list');
    if (filtered.length === 0) {
      box.innerHTML = `<div class="panel empty-state">No matching court cases found.</div>`;
      return;
    }
    box.innerHTML = filtered.map(renderCaseCard).join('');
  }

  function renderCalendar() {
    const y = state.calYear;
    const m = state.calMonth;
    const firstDay = new Date(y, m, 1);
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const startWeekday = firstDay.getDay();

    const monthPrefix = `${y}-${String(m + 1).padStart(2, '0')}`;
    const monthLabel = firstDay.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    $('#calendar-month-label').textContent = monthLabel;

    // Count cases per date
    const countsByDate = new Map();
    let monthTotal = 0;
    for (const c of state.cases) {
      if (!c.next_date) continue;
      if (!countsByDate.has(c.next_date)) countsByDate.set(c.next_date, []);
      countsByDate.get(c.next_date).push(c);
      if (c.next_date.startsWith(monthPrefix)) monthTotal++;
    }
    $('#calendar-month-total').textContent = `${monthTotal} hearing${monthTotal === 1 ? '' : 's'}`;

    const today = todayStr();
    const cells = [];
    for (let i = 0; i < startWeekday; i++) {
      cells.push(`<div class="cal-day empty"></div>`);
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${monthPrefix}-${String(day).padStart(2, '0')}`;
      const list = countsByDate.get(iso) || [];
      const classes = ['cal-day'];
      if (iso === today) classes.push('today');
      if (iso === state.selectedDate) classes.push('selected');

      cells.push(`
        <div class="${classes.join(' ')}" data-date="${iso}" role="button" tabindex="0">
          <span class="cal-day-num">${day}</span>
          ${list.length > 0 ? `<span class="cal-count-badge">${list.length} case${list.length > 1 ? 's' : ''}</span>` : ''}
        </div>
      `);
    }

    const grid = $('#calendar-grid');
    grid.innerHTML = cells.join('');
    grid.querySelectorAll('.cal-day[data-date]').forEach((el) => {
      el.addEventListener('click', () => {
        state.selectedDate = el.dataset.date;
        renderCalendar();
      });
    });

    // Selected date details
    $('#selected-date-heading').textContent = `Cases on ${formatDisplayDate(state.selectedDate)}`;
    const dayCases = countsByDate.get(state.selectedDate) || [];
    const detailBox = $('#selected-date-cases');
    if (dayCases.length === 0) {
      detailBox.innerHTML = `<div class="empty-state">No hearings scheduled on ${formatDisplayDate(state.selectedDate)}.</div>`;
    } else {
      detailBox.innerHTML = dayCases.map(renderCaseCard).join('');
    }
  }

  function renderAdvocates() {
    const q = ($('#advocates-search').value || '').toLowerCase().trim();
    const filtered = state.advocates.filter((a) => {
      if (!q) return true;
      return `${a.name} ${a.phone} ${a.email} ${a.court} ${a.specialization}`.toLowerCase().includes(q);
    });

    const box = $('#advocates-list');
    if (filtered.length === 0) {
      box.innerHTML = `<div class="panel empty-state">No advocates found. Click <strong>+ Add Advocate</strong> to add one.</div>`;
      return;
    }

    box.innerHTML = filtered.map((a) => {
      const wa = cleanPhone(a.whatsapp || a.phone);
      const caseCount = state.cases.filter((c) => c.advocate_id === a.id || (c.advocate_name && c.advocate_name.toLowerCase() === a.name.toLowerCase())).length;
      return `
        <article class="adv-card">
          <div class="adv-header">
            <div>
              <div class="adv-name">${esc(a.name)}</div>
              <div class="adv-spec">${esc(a.specialization || 'Advocate')} • <span class="badge badge-primary">${caseCount} case${caseCount === 1 ? '' : 's'}</span></div>
            </div>
            <button class="btn btn-ghost btn-sm" onclick="window.__editAdvocate('${a.id}')">✏️ Edit</button>
          </div>
          <div class="adv-info">
            <div><strong>Phone:</strong> ${esc(a.phone || '—')}</div>
            <div><strong>Court:</strong> ${esc(a.court || '—')}</div>
            <div><strong>Email:</strong> ${esc(a.email || '—')}</div>
            ${a.notes ? `<div class="helper-text">${esc(a.notes)}</div>` : ''}
          </div>
          <div class="adv-actions">
            ${a.phone ? `<a class="btn btn-call btn-sm" href="tel:${esc(a.phone)}">📞 Call</a>` : `<span class="btn btn-ghost btn-sm">No Phone</span>`}
            ${wa ? `<a class="btn btn-whatsapp btn-sm" href="https://wa.me/${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : `<span class="btn btn-ghost btn-sm">No WA</span>`}
            ${a.email ? `<button class="btn btn-rediff btn-sm" onclick="window.__rediff('${esc(a.email)}', 'Court Case Inquiry')">✉️ Rediff</button>` : `<span class="btn btn-ghost btn-sm">No Email</span>`}
          </div>
        </article>
      `;
    }).join('');
  }

  function renderMonthlyReport() {
    const monthInput = $('#report-month');
    if (!monthInput.value) monthInput.value = state.reportMonth;
    const ym = monthInput.value;
    const statusFilter = $('#report-status-filter').value;

    const [y, m] = ym.split('-').map(Number);
    const monthLabel = new Date(y, (m || 1) - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    $('#report-title').textContent = monthLabel;
    $('#report-subtitle').textContent = `Workspace: ${state.room} • Printed on ${new Date().toLocaleDateString('en-IN')}`;

    const rows = state.cases
      .filter((c) => c.next_date && c.next_date.startsWith(ym))
      .filter((c) => statusFilter === 'ALL' || (c.status || 'Pending') === statusFilter)
      .sort((a, b) => a.next_date.localeCompare(b.next_date));

    const pendingCount = rows.filter((c) => (c.status || '').toLowerCase() !== 'disposed').length;
    $('#report-stats').innerHTML = `
      <span class="badge badge-primary">Total: ${rows.length}</span>
      <span class="badge badge-pending">Pending: ${pendingCount}</span>
      <span class="badge badge-disposed">Disposed: ${rows.length - pendingCount}</span>
    `;

    const tbody = $('#report-table-body');
    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No cases scheduled in ${esc(monthLabel)}.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map((c) => `
      <tr>
        <td><strong>${esc(formatDisplayDate(c.next_date))}</strong></td>
        <td>
          <div><strong>${esc(c.case_number)}</strong></div>
          <div>${esc(c.title)}</div>
        </td>
        <td>
          <div>${esc(c.court_name || '—')}</div>
          <small class="helper-text">${esc(c.case_type || 'Civil')}</small>
        </td>
        <td>
          <div>${esc(c.stage || '—')}</div>
          <span class="badge ${statusBadgeClass(c.status)}">${esc(c.status || 'Pending')}</span>
        </td>
        <td>${esc(c.advocate_name || '—')}</td>
        <td>
          ${c.file_ref ? `<div><strong>${esc(c.file_ref)}</strong></div>` : ''}
          <small>${esc(c.notes || '')}</small>
        </td>
      </tr>
    `).join('');
  }

  // ---------- Case Modal ----------
  function populateAdvocateDropdown(selectedId = '') {
    const sel = $('#case-advocate-select');
    sel.innerHTML = `<option value="">-- Select Advocate --</option>` +
      state.advocates.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.phone || 'No phone')})</option>`).join('');
    sel.value = selectedId || '';
  }

  function openCaseModal(caseObj = null, defaultDate = '') {
    $('#form-case').reset();
    populateAdvocateDropdown(caseObj?.advocate_id || '');
    if (caseObj) {
      $('#modal-case-title').textContent = 'Edit Court Case';
      $('#case-id').value = caseObj.id;
      $('#case-number').value = caseObj.case_number || '';
      $('#case-type').value = caseObj.case_type || 'Civil';
      $('#case-title').value = caseObj.title || '';
      $('#case-court').value = caseObj.court_name || '';
      $('#case-file-ref').value = caseObj.file_ref || '';
      $('#case-next-date').value = caseObj.next_date || '';
      $('#case-prev-date').value = caseObj.prev_date || '';
      $('#case-stage').value = caseObj.stage || '';
      $('#case-status').value = caseObj.status || 'Pending';
      const linkedAdv = getAdvocateForCase(caseObj);
      $('#case-advocate-name').value = caseObj.advocate_name || linkedAdv?.name || '';
      $('#case-advocate-phone').value = linkedAdv?.phone || '';
      $('#case-advocate-email').value = linkedAdv?.email || '';
      $('#case-client').value = caseObj.client_name || '';
      $('#case-opposite').value = caseObj.opposite_party || '';
      $('#case-notes').value = caseObj.notes || '';
      $('#btn-delete-case').classList.remove('hidden');
    } else {
      $('#modal-case-title').textContent = 'Add Court Case';
      $('#case-id').value = '';
      $('#case-next-date').value = defaultDate || '';
      $('#btn-delete-case').classList.add('hidden');
    }
    openModal('modal-case');
  }

  $('#case-advocate-select').addEventListener('change', (e) => {
    const adv = state.advocates.find((a) => a.id === e.target.value);
    if (adv) {
      $('#case-advocate-name').value = adv.name;
      $('#case-advocate-phone').value = adv.phone || '';
      $('#case-advocate-email').value = adv.email || '';
    }
  });

  $('#form-case').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('#case-id').value;
    const payload = {
      case_number: $('#case-number').value,
      case_type: $('#case-type').value,
      title: $('#case-title').value,
      court_name: $('#case-court').value,
      file_ref: $('#case-file-ref').value,
      next_date: $('#case-next-date').value,
      prev_date: $('#case-prev-date').value,
      stage: $('#case-stage').value,
      status: $('#case-status').value,
      advocate_id: $('#case-advocate-select').value,
      advocate_name: $('#case-advocate-name').value,
      advocate_phone: $('#case-advocate-phone').value,
      advocate_email: $('#case-advocate-email').value,
      client_name: $('#case-client').value,
      opposite_party: $('#case-opposite').value,
      notes: $('#case-notes').value,
      updated_by: state.userName,
    };

    const url = id
      ? `/api/workspaces/${encodeURIComponent(state.room)}/cases/${encodeURIComponent(id)}`
      : `/api/workspaces/${encodeURIComponent(state.room)}/cases`;
    try {
      const res = await fetch(url, {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || 'Failed to save case');
      applySnapshot(data.snapshot);
      closeModal('modal-case');
      showToast(id ? 'Case updated & synced!' : 'Case added & synced!');
    } catch (err) {
      showToast(`Error saving case: ${err.message}`);
    }
  });

  $('#btn-delete-case').addEventListener('click', async () => {
    const id = $('#case-id').value;
    if (!id || !confirm('Delete this court case from the shared workspace?')) return;
    const res = await fetch(`/api/workspaces/${encodeURIComponent(state.room)}/cases/${encodeURIComponent(id)}?actor=${encodeURIComponent(state.userName)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (res.ok) {
      applySnapshot(data.snapshot);
      closeModal('modal-case');
      showToast('Case deleted');
    }
  });

  // ---------- Advocate Modal ----------
  function openAdvocateModal(adv = null) {
    $('#form-advocate').reset();
    if (adv) {
      $('#modal-advocate-title').textContent = 'Edit Advocate';
      $('#adv-id').value = adv.id;
      $('#adv-name').value = adv.name || '';
      $('#adv-phone').value = adv.phone || '';
      $('#adv-whatsapp').value = adv.whatsapp || '';
      $('#adv-email').value = adv.email || '';
      $('#adv-court').value = adv.court || '';
      $('#adv-spec').value = adv.specialization || '';
      $('#adv-notes').value = adv.notes || '';
      $('#btn-delete-adv').classList.remove('hidden');
    } else {
      $('#modal-advocate-title').textContent = 'Add Advocate';
      $('#adv-id').value = '';
      $('#btn-delete-adv').classList.add('hidden');
    }
    openModal('modal-advocate');
  }

  $('#form-advocate').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('#adv-id').value;
    const payload = {
      name: $('#adv-name').value,
      phone: $('#adv-phone').value,
      whatsapp: $('#adv-whatsapp').value,
      email: $('#adv-email').value,
      court: $('#adv-court').value,
      specialization: $('#adv-spec').value,
      notes: $('#adv-notes').value,
      updated_by: state.userName,
    };

    const url = id
      ? `/api/workspaces/${encodeURIComponent(state.room)}/advocates/${encodeURIComponent(id)}`
      : `/api/workspaces/${encodeURIComponent(state.room)}/advocates`;
    const res = await fetch(url, {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) return showToast(data.error || 'Failed to save advocate');
    applySnapshot(data.snapshot);
    closeModal('modal-advocate');
    showToast(id ? 'Advocate updated!' : 'Advocate added!');
  });

  $('#btn-delete-adv').addEventListener('click', async () => {
    const id = $('#adv-id').value;
    if (!id || !confirm('Remove this advocate from directory?')) return;
    const res = await fetch(`/api/workspaces/${encodeURIComponent(state.room)}/advocates/${encodeURIComponent(id)}?actor=${encodeURIComponent(state.userName)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (res.ok) {
      applySnapshot(data.snapshot);
      closeModal('modal-advocate');
      showToast('Advocate removed');
    }
  });

  // ---------- Excel / CSV Import ----------
  const TARGET_FIELDS = [
    { key: 'case_number', label: 'Case Number', hints: ['case no', 'case_number', 'number', 'file no'] },
    { key: 'title', label: 'Case Title / Parties', hints: ['title', 'parties', 'case name', 'name', 'vs'] },
    { key: 'court_name', label: 'Court Name', hints: ['court', 'hall', 'judge', 'bench'] },
    { key: 'next_date', label: 'Next Hearing Date', hints: ['next', 'date', 'hearing'] },
    { key: 'case_type', label: 'Case Type', hints: ['type', 'category'] },
    { key: 'stage', label: 'Stage', hints: ['stage', 'purpose'] },
    { key: 'status', label: 'Status', hints: ['status', 'state'] },
    { key: 'advocate_name', label: 'Advocate Name', hints: ['advocate', 'lawyer', 'counsel'] },
    { key: 'advocate_phone', label: 'Advocate Phone', hints: ['phone', 'mobile', 'contact'] },
    { key: 'file_ref', label: 'File / Rack Ref', hints: ['file', 'rack', 'ref'] },
    { key: 'notes', label: 'Notes / Remarks', hints: ['note', 'remark', 'order', 'detail'] },
  ];

  $('#excel-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = String(reader.result).split(',')[1];
      const res = await fetch('/api/parse-excel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64 }),
      });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || 'Could not read Excel file');
      state.parsedExcel = data;
      renderExcelMapping(data);
    };
    reader.readAsDataURL(file);
  });

  function renderExcelMapping(data) {
    $('#import-mapping-section').classList.remove('hidden');
    $('#btn-confirm-import').classList.remove('hidden');
    $('#import-file-summary').innerHTML = `<strong>Sheet:</strong> ${esc(data.sheetName)} • <strong>${data.rows.length}</strong> rows found`;

    const grid = $('#import-mapping-grid');
    grid.innerHTML = TARGET_FIELDS.map((f) => {
      const guessed = data.headers.find((h) => f.hints.some((hint) => h.toLowerCase().includes(hint))) || '';
      const opts = [`<option value="">-- Ignore --</option>`]
        .concat(data.headers.map((h) => `<option value="${esc(h)}" ${h === guessed ? 'selected' : ''}>${esc(h)}</option>`))
        .join('');
      return `
        <div class="form-field">
          <label>${esc(f.label)}</label>
          <select data-map-field="${f.key}">${opts}</select>
        </div>
      `;
    }).join('');

    const previewRows = data.rows.slice(0, 4);
    $('#import-preview-box').innerHTML = `
      <table class="report-table">
        <thead><tr>${data.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
        <tbody>${previewRows.map((r) => `<tr>${data.headers.map((h) => `<td>${esc(r[h])}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    `;
  }

  $('#btn-confirm-import').addEventListener('click', async () => {
    if (!state.parsedExcel) return;
    const mapping = {};
    $$('[data-map-field]').forEach((sel) => {
      if (sel.value) mapping[sel.dataset.mapField] = sel.value;
    });

    const casesPayload = state.parsedExcel.rows.map((row) => {
      const obj = {};
      for (const [targetKey, colName] of Object.entries(mapping)) {
        obj[targetKey] = row[colName] || '';
      }
      return obj;
    });

    const res = await fetch(`/api/workspaces/${encodeURIComponent(state.room)}/cases/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cases: casesPayload, actor: state.userName }),
    });
    const data = await res.json();
    if (!res.ok) return showToast(data.error || 'Import failed');
    applySnapshot(data.snapshot);
    closeModal('modal-import');
    showToast(`Imported ${data.importedCount} cases!`);
  });

  // ---------- Share & Monthly Report Actions ----------
  function getShareUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set('room', state.room);
    return url.toString();
  }

  $('#btn-save-username').addEventListener('click', () => {
    const name = $('#user-display-name').value.trim() || 'User';
    state.userName = name;
    localStorage.setItem('nyaya_user', name);
    updateRoomUI();
    showToast(`Saved name as "${name}"`);
  });

  $('#btn-copy-share-link').addEventListener('click', async () => {
    const link = getShareUrl();
    try {
      await navigator.clipboard.writeText(link);
      showToast('Share link copied! Send it to your friend.');
    } catch {
      prompt('Copy this link to share with your friend:', link);
    }
  });

  $('#btn-whatsapp-share-link').addEventListener('click', () => {
    const link = getShareUrl();
    const text = encodeURIComponent(`Join our shared Court Case Diary (Room: ${state.room}) so we both stay synced:\n${link}`);
    window.open(`https://wa.me/?text=${text}`, '_blank', 'noopener');
  });

  $('#btn-join-room').addEventListener('click', () => {
    switchRoom($('#join-room-input').value);
    closeModal('modal-share');
  });

  $('#btn-create-new-room').addEventListener('click', async () => {
    const res = await fetch('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor: state.userName }),
    });
    const data = await res.json();
    if (res.ok && data.workspace) {
      switchRoom(data.workspace.id);
      closeModal('modal-share');
    }
  });

  $('#btn-print-report').addEventListener('click', () => window.print());

  $('#btn-share-report').addEventListener('click', async () => {
    const ym = $('#report-month').value || state.reportMonth;
    const rows = state.cases
      .filter((c) => c.next_date && c.next_date.startsWith(ym))
      .sort((a, b) => a.next_date.localeCompare(b.next_date));

    const lines = rows.map((c, idx) =>
      `${idx + 1}. ${formatDisplayDate(c.next_date)} | ${c.case_number} - ${c.title} | ${c.court_name || ''} | ${c.advocate_name || ''} [${c.status}]`
    );
    const summaryText = `Court Case Report (${$('#report-title').textContent})\nRoom: ${state.room}\nTotal Cases: ${rows.length}\n\n${lines.join('\n') || 'No cases in this month.'}`;

    if (navigator.share) {
      try {
        await navigator.share({ title: `Court Case Report - ${$('#report-title').textContent}`, text: summaryText });
        return;
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(summaryText);
      showToast('Monthly report summary copied! Paste in WhatsApp or Email.');
    } catch {
      window.open(`https://wa.me/?text=${encodeURIComponent(summaryText)}`, '_blank', 'noopener');
    }
  });

  // ---------- Global Event Bindings ----------
  $$('.nav-item, .bottom-nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  $$('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });
  $$('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  $('#btn-add-case-top').addEventListener('click', () => openCaseModal());
  $('#btn-quick-add-case').addEventListener('click', () => openCaseModal());
  $('#btn-add-case-toolbar').addEventListener('click', () => openCaseModal());
  $('#btn-add-case-on-date').addEventListener('click', () => openCaseModal(null, state.selectedDate));
  $('#btn-add-advocate').addEventListener('click', () => openAdvocateModal());
  $('#btn-quick-add-adv').addEventListener('click', () => openAdvocateModal());
  $('#btn-open-import').addEventListener('click', () => openModal('modal-import'));
  $('#btn-quick-import').addEventListener('click', () => openModal('modal-import'));
  $('#btn-open-share').addEventListener('click', () => openModal('modal-share'));
  $('#btn-open-share-sidebar').addEventListener('click', () => openModal('modal-share'));
  $('#btn-export-excel').addEventListener('click', () => {
    window.location.href = `/api/workspaces/${encodeURIComponent(state.room)}/export-excel`;
  });

  $('#cases-search').addEventListener('input', renderCases);
  $('#cases-status-filter').addEventListener('change', renderCases);
  $('#cases-type-filter').addEventListener('change', renderCases);
  $('#advocates-search').addEventListener('input', renderAdvocates);
  $('#report-month').addEventListener('change', renderMonthlyReport);
  $('#report-status-filter').addEventListener('change', renderMonthlyReport);

  $('#cal-prev').addEventListener('click', () => {
    state.calMonth--;
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
    renderCalendar();
  });
  $('#cal-next').addEventListener('click', () => {
    state.calMonth++;
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
    renderCalendar();
  });
  $('#cal-today').addEventListener('click', () => {
    const now = new Date();
    state.calYear = now.getFullYear();
    state.calMonth = now.getMonth();
    state.selectedDate = todayStr();
    renderCalendar();
  });

  // Close modals when clicking outside the dialog
  $$('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.remove('open');
    });
  });

  // Expose inline action handlers
  window.__viewCase = (id) => {
    const c = state.cases.find((x) => x.id === id);
    if (!c) return;
    const adv = getAdvocateForCase(c);
    const phone = adv?.phone || '';
    const wa = cleanPhone(adv?.whatsapp || phone);
    const email = adv?.email || '';
    const msgText = encodeURIComponent(`Namaste ${adv?.name || ''}, reminder regarding case ${c.case_number} (${c.title}) on ${formatDisplayDate(c.next_date)}.`);

    $('#detail-case-num').textContent = `${c.case_number} • ${c.case_type || 'Civil'} • ${c.status || 'Pending'}`;
    $('#detail-case-title').textContent = c.title;
    $('#detail-case-body').innerHTML = `
      <div class="detail-grid">
        <div class="detail-item">
          <div class="detail-label">Next Hearing Date</div>
          <div class="detail-value">${esc(formatDisplayDate(c.next_date))}</div>
        </div>
        <div class="detail-item">
          <div class="detail-label">Previous Date</div>
          <div class="detail-value">${esc(c.prev_date ? formatDisplayDate(c.prev_date) : '—')}</div>
        </div>
        <div class="detail-item">
          <div class="detail-label">Court / Hall</div>
          <div class="detail-value">${esc(c.court_name || '—')}</div>
        </div>
        <div class="detail-item">
          <div class="detail-label">Stage / Case Detail</div>
          <div class="detail-value">${esc(c.stage || '—')}</div>
        </div>
        <div class="detail-item">
          <div class="detail-label">Assigned Advocate</div>
          <div class="detail-value">${esc(c.advocate_name || '—')}</div>
        </div>
        <div class="detail-item">
          <div class="detail-label">Advocate Phone</div>
          <div class="detail-value">${esc(phone || 'Not saved')}</div>
        </div>
        ${c.file_ref ? `<div class="detail-item"><div class="detail-label">Depot / File Ref</div><div class="detail-value">${esc(c.file_ref)}</div></div>` : ''}
        ${email ? `<div class="detail-item"><div class="detail-label">Advocate Email</div><div class="detail-value">${esc(email)}</div></div>` : ''}
        ${c.notes ? `<div class="detail-item full"><div class="detail-label">Remarks / Order Notes</div><div class="detail-value">${esc(c.notes)}</div></div>` : ''}
      </div>
    `;
    $('#detail-case-footer').innerHTML = `
      ${phone ? `<a class="btn btn-call btn-sm" href="tel:${esc(phone)}">📞 Call Advocate</a>` : ''}
      ${wa ? `<a class="btn btn-whatsapp btn-sm" href="https://wa.me/${esc(wa)}?text=${msgText}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}
      ${email ? `<button class="btn btn-rediff btn-sm" onclick="window.__rediff('${esc(email)}', '${esc(c.case_number + ' - ' + c.title)}')">✉️ Rediffmail</button>` : ''}
      <div class="spacer"></div>
      <button class="btn btn-primary btn-sm" onclick="document.getElementById('modal-case-detail').classList.remove('open'); window.__editCase('${c.id}')">✏️ Edit Case</button>
    `;
    openModal('modal-case-detail');
  };

  window.__editCase = (id) => {
    const c = state.cases.find((x) => x.id === id);
    if (c) openCaseModal(c);
  };
  window.__editAdvocate = (id) => {
    const a = state.advocates.find((x) => x.id === id);
    if (a) openAdvocateModal(a);
  };
  window.__rediff = openRediffmail;

  // Initialize
  loadLocalCache();
  fetchSnapshot();
  connectSSE();
  setInterval(() => fetchSnapshot(true), 8000);
})();
