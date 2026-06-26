/**
 * database.js — Lớp lưu trữ SQLite cho TikTok Live Advisor
 * Thay thế leads_memory.json bằng cơ sở dữ liệu quan hệ bền vững.
 */

import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(path.join(dataDir, 'tiktok_advisor.db'));

// Tối ưu hiệu suất SQLite
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('synchronous = NORMAL');

// ============================================================
// KHỞI TẠO SCHEMA
// ============================================================
db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        room        TEXT NOT NULL,
        started_at  TEXT NOT NULL DEFAULT (strftime('%d/%m/%Y %H:%M:%S', 'now', 'localtime')),
        ended_at    TEXT,
        lead_count  INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS leads (
        id                  TEXT PRIMARY KEY,
        session_id          INTEGER,
        time_str            TEXT,
        time_only           TEXT,
        room                TEXT,
        nickname            TEXT,
        unique_id           TEXT,
        profile_link        TEXT,
        comment             TEXT,
        ticker              TEXT,
        ai_advice           TEXT,
        lead_score          TEXT,
        status              TEXT DEFAULT 'Chưa nhắn KH',
        telegram_message_id TEXT,
        telegram_chat_id    TEXT,
        created_at          TEXT DEFAULT (strftime('%d/%m/%Y %H:%M:%S', 'now', 'localtime')),
        FOREIGN KEY (session_id) REFERENCES sessions(id)
    );

    CREATE TABLE IF NOT EXISTS care_notes (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        lead_id   TEXT NOT NULL,
        scenario  TEXT,
        message   TEXT,
        sent_at   TEXT DEFAULT (strftime('%d/%m/%Y %H:%M:%S', 'now', 'localtime')),
        FOREIGN KEY (lead_id) REFERENCES leads(id)
    );

    CREATE INDEX IF NOT EXISTS idx_leads_room ON leads(room);
    CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
    CREATE INDEX IF NOT EXISTS idx_leads_session ON leads(session_id);
    CREATE INDEX IF NOT EXISTS idx_leads_ticker ON leads(ticker);
    CREATE INDEX IF NOT EXISTS idx_care_lead ON care_notes(lead_id);
`);

// ============================================================
// MIGRATION: Nhập dữ liệu từ leads_memory.json cũ
// ============================================================
export function migrateFromJson(jsonPath) {
    if (!fs.existsSync(jsonPath)) return 0;
    try {
        const raw = fs.readFileSync(jsonPath, 'utf8');
        const obj = JSON.parse(raw);
        const entries = Object.entries(obj);
        if (entries.length === 0) return 0;

        const existingCount = db.prepare('SELECT COUNT(*) as c FROM leads').get().c;
        if (existingCount > 0) {
            console.log(`ℹ️ [Migration] DB đã có ${existingCount} leads, bỏ qua import.`);
            return 0;
        }

        const insert = db.prepare(`
            INSERT OR IGNORE INTO leads
            (id, time_str, time_only, room, nickname, unique_id, profile_link, comment, ticker, ai_advice, lead_score, status, telegram_message_id, telegram_chat_id)
            VALUES (@id, @time_str, @time_only, @room, @nickname, @unique_id, @profile_link, @comment, @ticker, @ai_advice, @lead_score, @status, @telegram_message_id, @telegram_chat_id)
        `);

        const importAll = db.transaction((items) => {
            for (const [, lead] of items) {
                insert.run({
                    id: lead.id,
                    time_str: lead.timeStr || '',
                    time_only: lead.timeOnly || '',
                    room: lead.room || '',
                    nickname: lead.nickname || '',
                    unique_id: lead.uniqueId || '',
                    profile_link: lead.profileLink || '',
                    comment: lead.comment || '',
                    ticker: lead.ticker || '',
                    ai_advice: lead.aiAdvice || '',
                    lead_score: lead.leadScore || '',
                    status: lead.status || 'Chưa nhắn KH',
                    telegram_message_id: lead.telegramMessageId ? String(lead.telegramMessageId) : null,
                    telegram_chat_id: lead.telegramChatId ? String(lead.telegramChatId) : null
                });
            }
        });

        importAll(entries);
        console.log(`✅ [Migration] Đã nhập ${entries.length} leads từ leads_memory.json vào SQLite thành công!`);
        return entries.length;
    } catch (e) {
        console.error('❌ [Migration] Lỗi import từ JSON:', e.message);
        return 0;
    }
}

// ============================================================
// SESSIONS
// ============================================================
export function createSession(room) {
    const result = db.prepare(`
        INSERT INTO sessions (room) VALUES (?)
    `).run(room);
    return result.lastInsertRowid;
}

export function closeSession(room) {
    db.prepare(`
        UPDATE sessions
        SET ended_at = strftime('%d/%m/%Y %H:%M:%S', 'now', 'localtime'),
            lead_count = (SELECT COUNT(*) FROM leads WHERE session_id = sessions.id)
        WHERE room = ? AND ended_at IS NULL
    `).run(room);
}

export function getSessions() {
    return db.prepare(`
        SELECT s.id, s.room, s.started_at, s.ended_at,
               COUNT(l.id) as lead_count
        FROM sessions s
        LEFT JOIN leads l ON l.session_id = s.id
        GROUP BY s.id
        ORDER BY s.id DESC
        LIMIT 100
    `).all();
}

export function getActiveSessionForRoom(room) {
    return db.prepare(`
        SELECT id FROM sessions WHERE room = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1
    `).get(room);
}

// ============================================================
// LEADS — CRUD
// ============================================================
export function saveLead(leadData, sessionId = null) {
    return db.prepare(`
        INSERT OR REPLACE INTO leads
        (id, session_id, time_str, time_only, room, nickname, unique_id, profile_link, comment, ticker, ai_advice, lead_score, status, telegram_message_id, telegram_chat_id)
        VALUES (@id, @session_id, @time_str, @time_only, @room, @nickname, @unique_id, @profile_link, @comment, @ticker, @ai_advice, @lead_score, @status, @telegram_message_id, @telegram_chat_id)
    `).run({
        id: leadData.id,
        session_id: sessionId,
        time_str: leadData.timeStr || '',
        time_only: leadData.timeOnly || '',
        room: leadData.room || '',
        nickname: leadData.nickname || '',
        unique_id: leadData.uniqueId || '',
        profile_link: leadData.profileLink || '',
        comment: leadData.comment || '',
        ticker: leadData.ticker || '',
        ai_advice: leadData.aiAdvice || '',
        lead_score: leadData.leadScore || '',
        status: leadData.status || 'Chưa nhắn KH',
        telegram_message_id: leadData.telegramMessageId ? String(leadData.telegramMessageId) : null,
        telegram_chat_id: leadData.telegramChatId ? String(leadData.telegramChatId) : null
    });
}

export function getLeads({ status, score, ticker, room, sessionId, search, limit = 1000 } = {}) {
    let query = 'SELECT * FROM leads WHERE 1=1';
    const params = [];

    if (status && status !== 'all') {
        query += ' AND status = ?';
        params.push(status);
    }
    if (score && score !== 'all') {
        query += ' AND lead_score = ?';
        params.push(score);
    }
    if (ticker) {
        query += ' AND ticker = ?';
        params.push(ticker);
    }
    if (room) {
        query += ' AND room = ?';
        params.push(room);
    }
    if (sessionId) {
        query += ' AND session_id = ?';
        params.push(sessionId);
    }
    if (search) {
        query += ' AND (LOWER(nickname) LIKE ? OR LOWER(unique_id) LIKE ? OR comment LIKE ?)';
        const s = `%${search.toLowerCase()}%`;
        params.push(s, s, s);
    }

    query += ' ORDER BY rowid DESC LIMIT ?';
    params.push(limit);

    return db.prepare(query).all(...params).map(rowToLead);
}

export function getLead(id) {
    const row = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
    return row ? rowToLead(row) : null;
}

export function updateLeadStatus(id, status) {
    return db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(status, id);
}

export function updateLeadAiAdvice(id, aiAdvice, leadScore) {
    return db.prepare('UPDATE leads SET ai_advice = ?, lead_score = ? WHERE id = ?').run(aiAdvice, leadScore || '', id);
}

export function updateLeadTelegram(id, telegramMessageId, telegramChatId) {
    return db.prepare('UPDATE leads SET telegram_message_id = ?, telegram_chat_id = ? WHERE id = ?')
        .run(String(telegramMessageId), String(telegramChatId), id);
}

export function findLeadsByQuery(query) {
    const s = `%${query.toLowerCase()}%`;
    return db.prepare(`
        SELECT * FROM leads
        WHERE LOWER(nickname) LIKE ? OR LOWER(unique_id) = ?
        ORDER BY rowid DESC
    `).all(s, query.toLowerCase()).map(rowToLead);
}

export function deleteLead(id) {
    db.prepare('DELETE FROM care_notes WHERE lead_id = ?').run(id);
    return db.prepare('DELETE FROM leads WHERE id = ?').run(id);
}

// ============================================================
// CARE NOTES — Lịch sử chăm sóc
// ============================================================
export function saveCareNote(leadId, scenario, message) {
    return db.prepare(`
        INSERT INTO care_notes (lead_id, scenario, message)
        VALUES (?, ?, ?)
    `).run(leadId, scenario, message);
}

export function getCareNotes(leadId) {
    return db.prepare(`
        SELECT * FROM care_notes WHERE lead_id = ? ORDER BY id DESC
    `).all(leadId);
}

// ============================================================
// THỐNG KÊ DASHBOARD
// ============================================================
export function getStats() {
    const total = db.prepare('SELECT COUNT(*) as c FROM leads').get().c;
    const today = db.prepare(`
        SELECT COUNT(*) as c FROM leads
        WHERE time_str LIKE ?
    `).get(`${new Date().toLocaleDateString('vi-VN')}%`).c;
    const byStatus = db.prepare('SELECT status, COUNT(*) as c FROM leads GROUP BY status ORDER BY c DESC').all();
    const byScore = db.prepare('SELECT lead_score, COUNT(*) as c FROM leads GROUP BY lead_score ORDER BY c DESC').all();
    const topTickers = db.prepare('SELECT ticker, COUNT(*) as c FROM leads GROUP BY ticker ORDER BY c DESC LIMIT 8').all();
    const totalSessions = db.prepare('SELECT COUNT(*) as c FROM sessions').get().c;
    const pendingMsg = db.prepare(`SELECT COUNT(*) as c FROM leads WHERE status = 'Chưa nhắn KH'`).get().c;
    const repliedByCustomer = db.prepare(`SELECT COUNT(*) as c FROM leads WHERE status = 'Khách rep tin nhắn'`).get().c;
    
    return { total, today, byStatus, byScore, topTickers, totalSessions, pendingMsg, repliedByCustomer };
}

// ============================================================
// HELPER
// ============================================================
function rowToLead(row) {
    return {
        id: row.id,
        sessionId: row.session_id,
        timeStr: row.time_str,
        timeOnly: row.time_only,
        room: row.room,
        nickname: row.nickname,
        uniqueId: row.unique_id,
        profileLink: row.profile_link,
        comment: row.comment,
        ticker: row.ticker,
        aiAdvice: row.ai_advice,
        leadScore: row.lead_score,
        status: row.status,
        telegramMessageId: row.telegram_message_id,
        telegramChatId: row.telegram_chat_id,
        createdAt: row.created_at
    };
}

export default db;
