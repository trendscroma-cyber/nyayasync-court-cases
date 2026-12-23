const express = require('express');
const path = require('path');
const XLSX = require('xlsx');
const { db, makeId, nowIso, ensureWorkspace, logActivity } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// In-memory SSE clients per workspace for instant two-way sync across phones
const sseClients = new Map();

function broadcastRoom(roomId, eventType, payload = {}) {
  const clients = sseClients.get(roomId);
  if (!clients || clients.size === 0) return;
  const data = JSON.stringify({ type: eventType, ...payload, serverTime: nowIso() });
  for (const res of clients) {
    try {
      res.write(`event: sync\ndata: ${data}\n\n`);
    } catch {
      clients.delete(res);
    }
  }
}

function getWorkspaceSnapshot(roomId) {
  const ws = ensureWorkspace(roomId);
  const cases = db.prepare("SELECT * FROM cases WHERE workspace_id = ? ORDER BY CASE WHEN next_date = '' THEN 1 ELSE 0 END, next_date ASC, updated_at DESC").all(ws.id);
  const advocates = db.prepare('SELECT * FROM advocates WHERE workspace_id = ? ORDER BY name ASC').all(ws.id);
  const activity = db.prepare('SELECT * FROM activity_log WHERE workspace_id = ? ORDER BY id DESC LIMIT 30').all(ws.id);
  return {
    workspace: ws,
    cases,
    advocates,
    activity,
    serverTime: nowIso(),
  };
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: nowIso() });
});

// SSE endpoint for real-time sync
app.get('/api/workspaces/:room/events', (req, res) => {
  const ws = ensureWorkspace(req.params.room);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ room: ws.id, serverTime: nowIso() })}\n\n`);

  if (!sseClients.has(ws.id)) {
    sseClients.set(ws.id, new Set());
  }
  sseClients.get(ws.id).add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping\n\n`);
    } catch {
      clearInterval(heartbeat);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    const set = sseClients.get(ws.id);
    if (set) {
      set.delete(res);
      if (set.size === 0) sseClients.delete(ws.id);
    }
  });
});

// Full sync snapshot
app.get('/api/workspaces/:room/sync', (req, res) => {
  try {
    const snapshot = getWorkspaceSnapshot(req.params.room);
    res.json(snapshot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a new shared workspace code
app.post('/api/workspaces', (req, res) => {
  const code = `NYAYA-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const ws = ensureWorkspace(code);
  const actor = (req.body?.actor || 'Owner').trim();
  logActivity(ws.id, actor, 'Created Shared Room', `Shared room ${ws.id} created`);
  res.status(201).json(getWorkspaceSnapshot(ws.id));
});

function upsertAdvocateFromCase(workspaceId, body, actor, ts) {
  const advId = (body.advocate_id || '').trim();
  const advName = (body.advocate_name || '').trim();
  const rawPhone = (body.advocate_phone || '').trim();
  const rawEmail = (body.advocate_email || '').trim();
  const digits = rawPhone.replace(/\D/g, '');
  const wa = digits.length === 10 ? `91${digits}` : digits;
  const formattedPhone = digits.length === 10 ? `+91${digits}` : rawPhone;

  if (advId) {
    const existingAdv = db.prepare('SELECT * FROM advocates WHERE id = ? AND workspace_id = ?').get(advId, workspaceId);
    if (existingAdv) {
      if (rawPhone || rawEmail) {
        db.prepare('UPDATE advocates SET phone = ?, whatsapp = ?, email = ?, updated_by = ?, updated_at = ? WHERE id = ? AND workspace_id = ?').run(
          formattedPhone || existingAdv.phone,
          wa || existingAdv.whatsapp,
          rawEmail || existingAdv.email,
          actor,
          ts,
          advId,
          workspaceId
        );
      }
      return { id: existingAdv.id, name: advName || existingAdv.name };
    }
  }

  if (!advName) return { id: '', name: '' };

  const byName = db.prepare('SELECT * FROM advocates WHERE workspace_id = ? AND LOWER(name) = LOWER(?)').get(workspaceId, advName);
  if (byName) {
    if (rawPhone || rawEmail) {
      db.prepare('UPDATE advocates SET phone = ?, whatsapp = ?, email = ?, updated_by = ?, updated_at = ? WHERE id = ? AND workspace_id = ?').run(
        formattedPhone || byName.phone,
        wa || byName.whatsapp,
        rawEmail || byName.email,
        actor,
        ts,
        byName.id,
        workspaceId
      );
    }
    return { id: byName.id, name: byName.name };
  }

  const newAdvId = makeId('adv');
  db.prepare(`
    INSERT INTO advocates (id, workspace_id, name, phone, whatsapp, email, court, specialization, notes, updated_by, updated_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(newAdvId, workspaceId, advName, formattedPhone, wa, rawEmail, (body.court_name || '').trim(), 'Panel Advocate', '', actor, ts, ts);
  return { id: newAdvId, name: advName };
}

// Add case
app.post('/api/workspaces/:room/cases', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const b = req.body || {};
    if (!b.case_number && !b.title) {
      return res.status(400).json({ error: 'Case number or title is required' });
    }
    const id = makeId('case');
    const ts = nowIso();
    const actor = (b.updated_by || 'User').trim();
    const adv = upsertAdvocateFromCase(ws.id, b, actor, ts);

    db.prepare(`
      INSERT INTO cases (
        id, workspace_id, case_number, title, court_name, case_type, stage, status,
        next_date, prev_date, advocate_id, advocate_name, client_name, opposite_party,
        file_ref, notes, updated_by, updated_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      ws.id,
      (b.case_number || '').trim() || 'UNNUMBERED',
      (b.title || '').trim() || 'Untitled Case',
      (b.court_name || '').trim(),
      (b.case_type || 'Civil').trim(),
      (b.stage || 'Hearing').trim(),
      (b.status || 'Pending').trim(),
      (b.next_date || '').trim(),
      (b.prev_date || '').trim(),
      adv.id,
      adv.name,
      (b.client_name || '').trim(),
      (b.opposite_party || '').trim(),
      (b.file_ref || '').trim(),
      (b.notes || '').trim(),
      actor,
      ts,
      ts
    );

    logActivity(ws.id, actor, 'Added Case', `${b.case_number || ''} ${b.title || ''}`.trim());
    const created = db.prepare('SELECT * FROM cases WHERE id = ?').get(id);
    broadcastRoom(ws.id, 'case_added', { id, actor });
    res.status(201).json({ case: created, snapshot: getWorkspaceSnapshot(ws.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Edit case
app.put('/api/workspaces/:room/cases/:id', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const existing = db.prepare('SELECT * FROM cases WHERE id = ? AND workspace_id = ?').get(req.params.id, ws.id);
    if (!existing) return res.status(404).json({ error: 'Case not found' });

    const b = req.body || {};
    const ts = nowIso();
    const actor = (b.updated_by || 'User').trim();
    const adv = upsertAdvocateFromCase(ws.id, {
      advocate_id: b.advocate_id ?? existing.advocate_id,
      advocate_name: b.advocate_name ?? existing.advocate_name,
      advocate_phone: b.advocate_phone,
      advocate_email: b.advocate_email,
      court_name: b.court_name ?? existing.court_name,
    }, actor, ts);

    db.prepare(`
      UPDATE cases SET
        case_number = ?, title = ?, court_name = ?, case_type = ?, stage = ?, status = ?,
        next_date = ?, prev_date = ?, advocate_id = ?, advocate_name = ?,
        client_name = ?, opposite_party = ?, file_ref = ?, notes = ?,
        updated_by = ?, updated_at = ?
      WHERE id = ? AND workspace_id = ?
    `).run(
      (b.case_number ?? existing.case_number).trim(),
      (b.title ?? existing.title).trim(),
      (b.court_name ?? existing.court_name).trim(),
      (b.case_type ?? existing.case_type).trim(),
      (b.stage ?? existing.stage).trim(),
      (b.status ?? existing.status).trim(),
      (b.next_date ?? existing.next_date).trim(),
      (b.prev_date ?? existing.prev_date).trim(),
      adv.id,
      adv.name,
      (b.client_name ?? existing.client_name).trim(),
      (b.opposite_party ?? existing.opposite_party).trim(),
      (b.file_ref ?? existing.file_ref).trim(),
      (b.notes ?? existing.notes).trim(),
      actor,
      ts,
      req.params.id,
      ws.id
    );

    logActivity(ws.id, actor, 'Edited Case', `${b.case_number ?? existing.case_number} (${b.status ?? existing.status})`);
    const updated = db.prepare('SELECT * FROM cases WHERE id = ?').get(req.params.id);
    broadcastRoom(ws.id, 'case_updated', { id: req.params.id, actor });
    res.json({ case: updated, snapshot: getWorkspaceSnapshot(ws.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete case
app.delete('/api/workspaces/:room/cases/:id', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const existing = db.prepare('SELECT * FROM cases WHERE id = ? AND workspace_id = ?').get(req.params.id, ws.id);
    if (!existing) return res.status(404).json({ error: 'Case not found' });

    const actor = (req.query.actor || 'User').trim();
    db.prepare('DELETE FROM cases WHERE id = ? AND workspace_id = ?').run(req.params.id, ws.id);
    logActivity(ws.id, actor, 'Deleted Case', `${existing.case_number} ${existing.title}`);
    broadcastRoom(ws.id, 'case_deleted', { id: req.params.id, actor });
    res.json({ ok: true, snapshot: getWorkspaceSnapshot(ws.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Bulk import cases (and optionally create advocates if not found)
app.post('/api/workspaces/:room/cases/import', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const items = Array.isArray(req.body?.cases) ? req.body.cases : [];
    const actor = (req.body?.actor || 'User').trim();
    if (items.length === 0) return res.status(400).json({ error: 'No cases provided for import' });

    const ts = nowIso();
    const existingAdvs = db.prepare('SELECT * FROM advocates WHERE workspace_id = ?').all(ws.id);
    const advByName = new Map(existingAdvs.map((a) => [a.name.toLowerCase(), a]));

    const insertAdv = db.prepare(`
      INSERT INTO advocates (id, workspace_id, name, phone, whatsapp, email, court, specialization, notes, updated_by, updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertCase = db.prepare(`
      INSERT INTO cases (
        id, workspace_id, case_number, title, court_name, case_type, stage, status,
        next_date, prev_date, advocate_id, advocate_name, client_name, opposite_party,
        file_ref, notes, updated_by, updated_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let importedCount = 0;
    for (const item of items) {
      const caseNum = String(item.case_number || '').trim();
      const title = String(item.title || '').trim();
      if (!caseNum && !title) continue;

      let advId = '';
      const advName = String(item.advocate_name || '').trim();
      const advPhone = String(item.advocate_phone || '').trim();
      if (advName) {
        const found = advByName.get(advName.toLowerCase());
        if (found) {
          advId = found.id;
        } else {
          advId = makeId('adv');
          const cleanDigits = advPhone.replace(/\D/g, '');
          const wa = cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits;
          insertAdv.run(advId, ws.id, advName, advPhone, wa, String(item.advocate_email || '').trim(), String(item.court_name || '').trim(), '', 'Imported from Excel', actor, ts, ts);
          advByName.set(advName.toLowerCase(), { id: advId, name: advName });
        }
      }

      insertCase.run(
        makeId('case'),
        ws.id,
        caseNum || `CASE-${importedCount + 1}`,
        title || caseNum,
        String(item.court_name || '').trim(),
        String(item.case_type || 'Civil').trim(),
        String(item.stage || 'Hearing').trim(),
        String(item.status || 'Pending').trim(),
        String(item.next_date || '').trim(),
        String(item.prev_date || '').trim(),
        advId,
        advName,
        String(item.client_name || '').trim(),
        String(item.opposite_party || '').trim(),
        String(item.file_ref || '').trim(),
        String(item.notes || '').trim(),
        actor,
        ts,
        ts
      );
      importedCount++;
    }

    logActivity(ws.id, actor, 'Imported Excel', `Imported ${importedCount} cases from spreadsheet`);
    broadcastRoom(ws.id, 'bulk_import', { importedCount, actor });
    res.json({ importedCount, snapshot: getWorkspaceSnapshot(ws.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add advocate
app.post('/api/workspaces/:room/advocates', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Advocate name is required' });

    const id = makeId('adv');
    const ts = nowIso();
    const actor = (b.updated_by || 'User').trim();
    const rawPhone = (b.phone || '').trim();
    const rawWa = (b.whatsapp || rawPhone).replace(/\D/g, '');
    const wa = rawWa.length === 10 ? `91${rawWa}` : rawWa;

    db.prepare(`
      INSERT INTO advocates (id, workspace_id, name, phone, whatsapp, email, court, specialization, notes, updated_by, updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, ws.id, b.name.trim(), rawPhone, wa,
      (b.email || '').trim(), (b.court || '').trim(),
      (b.specialization || '').trim(), (b.notes || '').trim(),
      actor, ts, ts
    );

    logActivity(ws.id, actor, 'Added Advocate', b.name.trim());
    const created = db.prepare('SELECT * FROM advocates WHERE id = ?').get(id);
    broadcastRoom(ws.id, 'advocate_added', { id, actor });
    res.status(201).json({ advocate: created, snapshot: getWorkspaceSnapshot(ws.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Edit advocate
app.put('/api/workspaces/:room/advocates/:id', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const existing = db.prepare('SELECT * FROM advocates WHERE id = ? AND workspace_id = ?').get(req.params.id, ws.id);
    if (!existing) return res.status(404).json({ error: 'Advocate not found' });

    const b = req.body || {};
    const ts = nowIso();
    const actor = (b.updated_by || 'User').trim();
    const rawPhone = (b.phone ?? existing.phone).trim();
    const rawWa = (b.whatsapp ?? existing.whatsapp ?? rawPhone).replace(/\D/g, '');
    const wa = rawWa.length === 10 ? `91${rawWa}` : rawWa;

    db.prepare(`
      UPDATE advocates SET
        name = ?, phone = ?, whatsapp = ?, email = ?, court = ?, specialization = ?, notes = ?,
        updated_by = ?, updated_at = ?
      WHERE id = ? AND workspace_id = ?
    `).run(
      (b.name ?? existing.name).trim(),
      rawPhone,
      wa,
      (b.email ?? existing.email).trim(),
      (b.court ?? existing.court).trim(),
      (b.specialization ?? existing.specialization).trim(),
      (b.notes ?? existing.notes).trim(),
      actor,
      ts,
      req.params.id,
      ws.id
    );

    logActivity(ws.id, actor, 'Edited Advocate', (b.name ?? existing.name).trim());
    const updated = db.prepare('SELECT * FROM advocates WHERE id = ?').get(req.params.id);
    broadcastRoom(ws.id, 'advocate_updated', { id: req.params.id, actor });
    res.json({ advocate: updated, snapshot: getWorkspaceSnapshot(ws.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete advocate
app.delete('/api/workspaces/:room/advocates/:id', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const existing = db.prepare('SELECT * FROM advocates WHERE id = ? AND workspace_id = ?').get(req.params.id, ws.id);
    if (!existing) return res.status(404).json({ error: 'Advocate not found' });

    const actor = (req.query.actor || 'User').trim();
    db.prepare('DELETE FROM advocates WHERE id = ? AND workspace_id = ?').run(req.params.id, ws.id);
    logActivity(ws.id, actor, 'Deleted Advocate', existing.name);
    broadcastRoom(ws.id, 'advocate_deleted', { id: req.params.id, actor });
    res.json({ ok: true, snapshot: getWorkspaceSnapshot(ws.id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Parse uploaded Excel/CSV file (base64 payload)
app.post('/api/parse-excel', (req, res) => {
  try {
    const { base64 } = req.body || {};
    if (!base64) return res.status(400).json({ error: 'No file data provided' });
    const buffer = Buffer.from(base64, 'base64');
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return res.status(400).json({ error: 'Empty workbook' });

    const sheet = workbook.Sheets[firstSheetName];
    const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    // Find actual header row (contains 'case' or has >= 3 non-empty cells)
    let headerIdx = aoa.findIndex((r) => r.some((c) => String(c).toLowerCase().includes('case no')));
    if (headerIdx === -1) {
      headerIdx = aoa.findIndex((r) => r.filter((c) => String(c).trim() !== '').length >= 3);
    }
    if (headerIdx === -1) headerIdx = 0;

    const rawHeaders = (aoa[headerIdx] || []).map((h, i) => String(h || '').trim() || `Column_${i + 1}`);
    const formattedRows = [];
    for (const row of aoa.slice(headerIdx + 1)) {
      if (!row.some((c) => String(c).trim() !== '')) continue;
      const out = {};
      rawHeaders.forEach((h, idx) => {
        const v = row[idx];
        if (v instanceof Date && !isNaN(v)) {
          const shifted = new Date(v.getTime() + 12 * 3600 * 1000);
          out[h] = shifted.toISOString().slice(0, 10);
        } else {
          out[h] = String(v ?? '').replace(/\.0$/, '').trim();
        }
      });
      formattedRows.push(out);
    }

    res.json({ sheetName: firstSheetName, headers: rawHeaders, rows: formattedRows });
  } catch (err) {
    res.status(400).json({ error: `Could not parse spreadsheet: ${err.message}` });
  }
});

// Export workspace cases as .xlsx download
app.get('/api/workspaces/:room/export-excel', (req, res) => {
  try {
    const ws = ensureWorkspace(req.params.room);
    const cases = db.prepare('SELECT case_number, title, court_name, case_type, stage, status, next_date, prev_date, advocate_name, client_name, opposite_party, file_ref, notes FROM cases WHERE workspace_id = ? ORDER BY next_date ASC').all(ws.id);
    const worksheet = XLSX.utils.json_to_sheet(cases);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'CourtCases');
    const buf = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Disposition', `attachment; filename="court-cases-${ws.id}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`NyayaSync Court Case Server running on http://localhost:${PORT}`);
});
