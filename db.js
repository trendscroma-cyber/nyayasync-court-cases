const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'court_cases.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS advocates (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    whatsapp TEXT DEFAULT '',
    email TEXT DEFAULT '',
    court TEXT DEFAULT '',
    specialization TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    updated_by TEXT DEFAULT 'System',
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cases (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    case_number TEXT NOT NULL,
    title TEXT NOT NULL,
    court_name TEXT DEFAULT '',
    case_type TEXT DEFAULT 'Civil',
    stage TEXT DEFAULT 'Hearing',
    status TEXT DEFAULT 'Pending',
    next_date TEXT DEFAULT '',
    prev_date TEXT DEFAULT '',
    advocate_id TEXT DEFAULT '',
    advocate_name TEXT DEFAULT '',
    client_name TEXT DEFAULT '',
    opposite_party TEXT DEFAULT '',
    file_ref TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    updated_by TEXT DEFAULT 'System',
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    details TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_cases_workspace ON cases(workspace_id);
  CREATE INDEX IF NOT EXISTS idx_advocates_workspace ON advocates(workspace_id);
  CREATE INDEX IF NOT EXISTS idx_activity_workspace ON activity_log(workspace_id);
`);

function makeId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function formatDateOffset(daysOffset) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

function ensureWorkspace(roomId) {
  const cleanId = (roomId || 'NYAYA-MAIN').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'NYAYA-MAIN';
  const existing = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(cleanId);
  if (existing) return existing;

  const ts = nowIso();
  db.prepare('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)').run(
    cleanId,
    cleanId === 'NYAYA-MAIN' ? 'Main Legal Chamber' : `Shared Room ${cleanId}`,
    ts
  );

  // Seed initial sample data only for NYAYA-MAIN so first-time users can explore immediately
  if (cleanId === 'NYAYA-MAIN') {
    const adv1 = makeId('adv');
    const adv2 = makeId('adv');
    const adv3 = makeId('adv');

    const insertAdv = db.prepare(`
      INSERT INTO advocates (id, workspace_id, name, phone, whatsapp, email, court, specialization, notes, updated_by, updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertAdv.run(adv1, cleanId, 'Adv. Rajesh Sharma', '+919811223344', '919811223344', 'rajesh.sharma@rediffmail.com', 'District Court, Saket', 'Civil & Property', 'Senior counsel for property & recovery matters', 'System', ts, ts);
    insertAdv.run(adv2, cleanId, 'Adv. Priya Verma', '+919876543210', '919876543210', 'priya.verma@rediffmail.com', 'High Court', 'Writ & Constitutional', 'Handles High Court appeals & stay applications', 'System', ts, ts);
    insertAdv.run(adv3, cleanId, 'Adv. Amitabh Tiwari', '+919910011223', '919910011223', 'amitabh.tiwari@rediffmail.com', 'Sessions Court', 'Criminal & Bail', 'Available 10 AM - 6 PM at Chamber 204', 'System', ts, ts);

    const insertCase = db.prepare(`
      INSERT INTO cases (id, workspace_id, case_number, title, court_name, case_type, stage, status, next_date, prev_date, advocate_id, advocate_name, client_name, opposite_party, file_ref, notes, updated_by, updated_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertCase.run(
      makeId('case'), cleanId, 'CS/1042/2026', 'Ramesh Kumar vs. Suresh Gupta',
      'District Judge - Hall 12', 'Civil', 'Arguments', 'Pending',
      formatDateOffset(0), formatDateOffset(-14), adv1, 'Adv. Rajesh Sharma',
      'Ramesh Kumar', 'Suresh Gupta', 'Rack-A / File-12',
      'Final arguments on property possession. Carry original registry.', 'System', ts, ts
    );
    insertCase.run(
      makeId('case'), cleanId, 'WP(C)/4418/2026', 'Meera Devi vs. Municipal Corp.',
      'High Court - Court No. 5', 'Writ', 'Notice / Reply', 'Pending',
      formatDateOffset(2), formatDateOffset(-21), adv2, 'Adv. Priya Verma',
      'Meera Devi', 'Municipal Corporation', 'Rack-B / File-04',
      'Counter affidavit to be filed before next date.', 'System', ts, ts
    );
    insertCase.run(
      makeId('case'), cleanId, 'CR/882/2026', 'State vs. Vikram Singh',
      'CJM Court - Room 3', 'Criminal', 'Evidence', 'Pending',
      formatDateOffset(2), formatDateOffset(-7), adv3, 'Adv. Amitabh Tiwari',
      'Vikram Singh', 'State', 'Rack-C / File-19',
      'PW-2 cross examination scheduled.', 'System', ts, ts
    );
    insertCase.run(
      makeId('case'), cleanId, 'FA/219/2025', 'Apex Traders vs. Malhotra Enterprises',
      'Commercial Court - Hall 2', 'Commercial', 'Orders', 'Disposed',
      formatDateOffset(-5), formatDateOffset(-30), adv1, 'Adv. Rajesh Sharma',
      'Apex Traders', 'Malhotra Enterprises', 'Archive / Box-3',
      'Decreed in favour of plaintiff.', 'System', ts, ts
    );

    db.prepare('INSERT INTO activity_log (workspace_id, actor, action, details, created_at) VALUES (?, ?, ?, ?, ?)').run(
      cleanId, 'System', 'Workspace Initialized', 'Sample court cases and advocate directory loaded. Import your Excel sheet anytime!', ts
    );
  }

  return db.prepare('SELECT * FROM workspaces WHERE id = ?').get(cleanId);
}

function logActivity(workspaceId, actor, action, details) {
  db.prepare('INSERT INTO activity_log (workspace_id, actor, action, details, created_at) VALUES (?, ?, ?, ?, ?)').run(
    workspaceId,
    actor || 'User',
    action,
    details,
    nowIso()
  );
  // Keep latest 60 activity entries per workspace
  db.prepare(`
    DELETE FROM activity_log
    WHERE workspace_id = ? AND id NOT IN (
      SELECT id FROM activity_log WHERE workspace_id = ? ORDER BY id DESC LIMIT 60
    )
  `).run(workspaceId, workspaceId);
}

module.exports = {
  db,
  makeId,
  nowIso,
  ensureWorkspace,
  logActivity,
};
