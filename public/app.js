/**
 * app.js — Frontend Logic cho TikTok Live Advisor
 * 3 phân hệ: Thu Thập | Nhắn Tin | Quản Lý
 */

const socket = io();

// ============================================================
// STATE
// ============================================================
let allLeads = [];
let allSessions = [];
let selectedCollectId = null;
let selectedMsgId = null;
let collectFilterStatus = 'all';
let collectFilterSession = '';
let msgFilterMode = 'pending';
let manageView = 'table';
let mgSearch = '';
let mgStatus = '';
let mgScore = '';
let mgSession = '';
let currentTab = 'collect';

// ============================================================
// INIT
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
    initConnectForm();
    initCollectTabs();
    initMsgFilter();
    initManageFilters();
    loadAll();
});

async function loadAll() {
    await Promise.all([loadLeads(), loadSessions(), loadStats()]);
}

// ============================================================
// TAB NAVIGATION
// ============================================================
function switchTab(tab) {
    currentTab = tab;
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    document.getElementById(`panel-${tab}`).classList.add('active');
    document.getElementById(`nav-${tab}`).classList.add('active');

    if (tab === 'manage') {
        renderManageView();
        loadStats();
    } else if (tab === 'message') {
        renderMsgList();
    }
}

// ============================================================
// CONNECT FORM
// ============================================================
function initConnectForm() {
    const btn = document.getElementById('connectBtn');
    const input = document.getElementById('usernameInput');

    btn.addEventListener('click', () => {
        const username = input.value.trim().replace('@', '');
        if (!username) { showToast('Vui lòng nhập tên kênh TikTok!', 'error'); return; }
        socket.emit('connectLive', { username });
        input.value = '';
        showToast(`Đang kết nối @${username}...`, 'info');
    });

    input.addEventListener('keypress', e => { if (e.key === 'Enter') btn.click(); });
}

// ============================================================
// SOCKET EVENTS
// ============================================================
socket.on('roomsStatus', (data) => renderRooms(data.rooms || []));

socket.on('newLead', (lead) => {
    allLeads.unshift(lead);
    renderCollectCard(lead, true);
    updateCollectCount();
    updateNavBadges();
    playPing();
    showToast(`Lead mới: ${lead.nickname} hỏi ${lead.ticker} 🔥`, 'info');
});

socket.on('aiAdvice', (data) => {
    const lead = allLeads.find(l => l.id === data.leadId);
    if (lead) lead.aiAdvice = data.advice;
    if (selectedCollectId === data.leadId) showCollectAiAdvice(data.advice);
    if (selectedMsgId === data.leadId) document.getElementById('md-ai-text').innerText = data.advice;
});

socket.on('leadStatusUpdated', (data) => {
    const lead = allLeads.find(l => l.id === data.leadId);
    if (lead) lead.status = data.status;
    updateLeadCardBadge(data.leadId, data.status);
    updateNavBadges();
    if (currentTab === 'manage') renderManageView();
    if (currentTab === 'message') renderMsgList();
});

socket.on('leadDeleted', (data) => {
    allLeads = allLeads.filter(l => l.id !== data.leadId);
    const card = document.getElementById(`card-${data.leadId}`);
    if (card) card.remove();
    updateCollectCount();
    if (currentTab === 'manage') renderManageView();
});

// ============================================================
// ROOMS
// ============================================================
function renderRooms(rooms) {
    const area = document.getElementById('roomsArea');
    if (rooms.length === 0) {
        area.innerHTML = '<span class="no-room-msg">Chưa có phòng live nào đang quét</span>';
        return;
    }
    area.innerHTML = rooms.map(room => `
        <div class="room-tag">
            <div class="pulse-dot"></div>
            <span>@${room}</span>
            <i class="fa-solid fa-xmark close-btn" onclick="disconnectRoom('${room}')" title="Dừng quét"></i>
        </div>
    `).join('');
}

window.disconnectRoom = (room) => socket.emit('disconnectLive', { username: room });

// ============================================================
// DATA LOADING
// ============================================================
async function loadLeads(params = {}) {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.score) query.set('score', params.score);
    if (params.search) query.set('search', params.search);
    if (params.sessionId) query.set('sessionId', params.sessionId);

    try {
        const res = await fetch(`/api/leads?${query.toString()}`);
        allLeads = await res.json();
        renderCollectList();
        updateCollectCount();
        updateNavBadges();
        if (currentTab === 'manage') renderManageView();
        if (currentTab === 'message') renderMsgList();
    } catch (e) {
        console.error('Lỗi tải leads:', e);
    }
}

async function loadSessions() {
    try {
        const res = await fetch('/api/sessions');
        allSessions = await res.json();
        populateSessionSelects();
    } catch (e) {
        console.error('Lỗi tải sessions:', e);
    }
}

async function loadStats() {
    try {
        const res = await fetch('/api/dashboard/stats');
        const stats = await res.json();
        renderStats(stats);
    } catch (e) {
        console.error('Lỗi tải stats:', e);
    }
}

function populateSessionSelects() {
    const options = allSessions.map(s => {
        const label = s.ended_at
            ? `@${s.room} — ${s.started_at} (${s.lead_count} leads)`
            : `@${s.room} — ${s.started_at} 🟢 LIVE`;
        return `<option value="${s.id}">${label}</option>`;
    }).join('');

    const optBase = '<option value="">Tất cả phiên</option>';
    document.getElementById('sessionFilter').innerHTML = optBase + options;
    document.getElementById('mgSessionFilter').innerHTML = optBase + options;
}

// ============================================================
// STATS
// ============================================================
function renderStats(stats) {
    el('stat-total').innerText = stats.total || 0;
    el('stat-today').innerText = stats.today || 0;
    el('stat-pending').innerText = stats.pendingMsg || 0;
    el('stat-replied').innerText = stats.repliedByCustomer || 0;

    const hotScore = stats.byScore?.find(s => s.lead_score === 'NÓNG');
    el('stat-hot').innerText = hotScore?.c || 0;

    if (stats.topTickers?.length > 0) {
        el('stat-tickers').innerHTML = stats.topTickers.map(t =>
            `<div class="ticker-chip">${t.ticker} <span>${t.c}</span></div>`
        ).join('');
    }
}

// ============================================================
// COLLECT TAB — RENDER
// ============================================================
function initCollectTabs() {
    document.querySelectorAll('#collectTabs .filter-tab').forEach(btn => {
        btn.addEventListener('click', e => {
            document.querySelectorAll('#collectTabs .filter-tab').forEach(b => b.classList.remove('active'));
            e.target.classList.add('active');
            collectFilterStatus = e.target.dataset.status;
            applyCollectFilter();
        });
    });

    document.getElementById('sessionFilter').addEventListener('change', e => {
        collectFilterSession = e.target.value;
        applyCollectFilter();
    });
}

function renderCollectList() {
    const list = document.getElementById('collectList');
    // Remove existing cards
    list.querySelectorAll('.lead-card').forEach(c => c.remove());

    allLeads.forEach(lead => renderCollectCard(lead, false));
    applyCollectFilter();
    updateCollectCount();
}

function renderCollectCard(lead, prepend = false) {
    const list = document.getElementById('collectList');
    const empty = document.getElementById('collectEmpty');
    if (empty) empty.style.display = 'none';

    // Remove existing card if present (to avoid duplicates)
    const existing = document.getElementById(`card-${lead.id}`);
    if (existing) existing.remove();

    const card = document.createElement('div');
    card.className = `lead-card${prepend ? ' new-lead' : ''}`;
    card.id = `card-${lead.id}`;
    card.dataset.status = lead.status || '';
    card.dataset.session = lead.sessionId || '';
    card.onclick = () => selectCollectLead(lead.id);
    card.innerHTML = buildLeadCardHTML(lead);

    if (prepend && list.firstChild) {
        list.insertBefore(card, list.firstChild);
    } else {
        list.appendChild(card);
    }

    if (prepend) setTimeout(() => card.classList.remove('new-lead'), 5000);
}

function buildLeadCardHTML(lead) {
    const scoreClass = getScoreClass(lead.leadScore);
    const scoreText = normalizeScore(lead.leadScore);
    const scoreBadge = lead.leadScore ? `<span class="badge badge-${scoreClass}">${scoreText}</span>` : '';
    const statusBadge = lead.status && lead.status !== 'Chưa nhắn KH'
        ? `<span class="badge badge-status" title="${lead.status}">${lead.status}</span>` : '';

    return `
        <div class="lc-top">
            <div>
                <div class="lc-name">${escHtml(lead.nickname || '—')}</div>
                <div class="lc-id">@${escHtml(lead.uniqueId || '—')}</div>
            </div>
            <div class="lc-badges">
                ${statusBadge}
                ${scoreBadge}
                <span class="badge badge-ticker">${lead.ticker || '—'}</span>
            </div>
        </div>
        <div class="lc-source"><i class="fa-solid fa-satellite-dish"></i> @${escHtml(lead.room || '—')}</div>
        <div class="lc-comment">${escHtml(lead.comment || '—')}</div>
        <div class="lc-time">${lead.timeOnly || lead.timeStr || ''}</div>
    `;
}

function applyCollectFilter() {
    const cards = document.querySelectorAll('#collectList .lead-card');
    let visible = 0;
    cards.forEach(card => {
        const statusOk = collectFilterStatus === 'all' || card.dataset.status === collectFilterStatus;
        const sessionOk = !collectFilterSession || card.dataset.session === collectFilterSession;
        const show = statusOk && sessionOk;
        card.style.display = show ? 'block' : 'none';
        if (show) visible++;
    });
    updateCollectCount(visible);
}

function updateCollectCount(n) {
    const count = n !== undefined ? n : document.querySelectorAll('#collectList .lead-card:not([style*="display: none"])').length;
    el('collectCount').innerText = count;
}

function updateLeadCardBadge(leadId, status) {
    const card = document.getElementById(`card-${leadId}`);
    if (!card) return;
    const lead = allLeads.find(l => l.id === leadId);
    if (!lead) return;
    card.dataset.status = status;
    card.innerHTML = buildLeadCardHTML(lead);
    applyCollectFilter();
}

// ============================================================
// COLLECT TAB — SELECT LEAD
// ============================================================
function selectCollectLead(id) {
    selectedCollectId = id;
    document.querySelectorAll('#collectList .lead-card').forEach(c => c.classList.remove('active'));
    const activeCard = document.getElementById(`card-${id}`);
    if (activeCard) activeCard.classList.add('active');

    const lead = allLeads.find(l => l.id === id);
    if (!lead) return;

    el('collectNoSel').style.display = 'none';
    const panel = el('collectDetail');
    panel.classList.add('visible');

    // Fill detail
    el('cd-name').innerText = lead.nickname || '—';
    el('cd-id').innerText = `@${lead.uniqueId || '—'}`;
    el('cd-profile-link').href = `https://www.tiktok.com/@${lead.uniqueId}`;
    el('cd-source').innerText = `Nguồn: @${lead.room || '—'}`;
    el('cd-question').innerText = lead.comment || '—';
    el('cd-ticker-badge').innerText = lead.ticker || '—';
    el('cd-status-select').value = lead.status || 'Chưa nhắn KH';

    // Score badge
    const scoreBadge = el('cd-score-badge');
    if (lead.leadScore) {
        scoreBadge.innerText = normalizeScore(lead.leadScore);
        scoreBadge.className = `badge badge-${getScoreClass(lead.leadScore)}`;
        scoreBadge.style.display = 'inline-flex';
    } else {
        scoreBadge.style.display = 'none';
    }

    // AI advice
    if (lead.aiAdvice) {
        showCollectAiAdvice(lead.aiAdvice);
    } else {
        el('cd-ai-loading').style.display = 'flex';
        el('cd-ai-text').innerText = '';
        el('cd-copy-row').style.display = 'none';
        socket.emit('requestAiAdvice', { leadId: lead.id });
    }

    // Status change
    el('cd-status-select').onchange = (e) => updateStatus(lead.id, e.target.value);

    // Copy & Chat btn
    el('cd-chat-btn').onclick = () => {
        const text = el('cd-ai-text').innerText || `Dạ, em là Dũng bên SSI. ${lead.comment}`;
        copyToClipboard(text);
        window.open(`https://www.tiktok.com/@${lead.uniqueId}`, '_blank');
        updateStatus(lead.id, 'Đã nhắn KH');
        showToast('Đã copy tư vấn & mở TikTok!');
    };

    // Copy btn
    el('cd-copy-btn').onclick = () => {
        copyToClipboard(el('cd-ai-text').innerText);
        showToast('Đã copy gợi ý!');
    };
}

function showCollectAiAdvice(advice) {
    el('cd-ai-loading').style.display = 'none';
    el('cd-ai-text').innerText = advice;
    el('cd-copy-row').style.display = 'flex';
}

// ============================================================
// MESSAGE TAB
// ============================================================
function initMsgFilter() {
    document.querySelectorAll('[data-mstatus]').forEach(btn => {
        btn.addEventListener('click', e => {
            document.querySelectorAll('[data-mstatus]').forEach(b => b.classList.remove('active'));
            e.target.classList.add('active');
            msgFilterMode = e.target.dataset.mstatus;
            renderMsgList();
        });
    });
}

function getMsgFilteredLeads() {
    if (msgFilterMode === 'pending') {
        return allLeads.filter(l => l.status === 'Chưa nhắn KH' || l.status === 'Đã nhắn KH');
    } else if (msgFilterMode === 'replied') {
        return allLeads.filter(l => l.status === 'Khách rep tin nhắn');
    }
    return allLeads;
}

function renderMsgList() {
    const list = el('msgList');
    list.querySelectorAll('.lead-card').forEach(c => c.remove());

    const filtered = getMsgFilteredLeads();
    el('msgCount').innerText = filtered.length;

    const empty = el('msgEmpty');
    if (filtered.length === 0) {
        empty.style.display = 'flex';
        return;
    }
    empty.style.display = 'none';

    filtered.forEach(lead => {
        const card = document.createElement('div');
        card.className = 'lead-card';
        card.id = `msg-card-${lead.id}`;
        card.dataset.status = lead.status;
        card.onclick = () => selectMsgLead(lead.id);
        if (lead.id === selectedMsgId) card.classList.add('active');
        card.innerHTML = buildLeadCardHTML(lead);
        list.appendChild(card);
    });
}

async function selectMsgLead(id) {
    selectedMsgId = id;
    document.querySelectorAll('#msgList .lead-card').forEach(c => c.classList.remove('active'));
    const activeCard = document.getElementById(`msg-card-${id}`);
    if (activeCard) activeCard.classList.add('active');

    const lead = allLeads.find(l => l.id === id);
    if (!lead) return;

    el('msgNoSel').style.display = 'none';
    const panel = el('msgDetail');
    panel.classList.add('visible');

    // Fill header
    el('md-name').innerText = lead.nickname || '—';
    el('md-id').innerText = `@${lead.uniqueId || '—'}`;
    el('md-profile-link').href = `https://www.tiktok.com/@${lead.uniqueId}`;
    el('md-ticker-display').innerText = lead.ticker || '—';
    el('md-question').innerText = lead.comment || '—';
    el('md-status-select').value = lead.status || 'Chưa nhắn KH';
    el('md-ai-text').innerText = lead.aiAdvice || '';

    // Score badge
    const scoreBadge = el('md-score-badge');
    if (lead.leadScore) {
        scoreBadge.innerText = normalizeScore(lead.leadScore);
        scoreBadge.className = `badge badge-${getScoreClass(lead.leadScore)}`;
        scoreBadge.style.display = 'inline-flex';
    } else {
        scoreBadge.style.display = 'none';
    }

    // Reset followup
    el('md-followup-text').style.display = 'none';
    el('md-followup-text').innerText = '';
    el('md-followup-loading').style.display = 'none';
    el('md-followup-copy').style.display = 'none';

    // Status change
    el('md-status-select').onchange = (e) => updateStatus(lead.id, e.target.value);

    // Copy & Chat
    el('md-chat-btn').onclick = () => {
        const text = lead.aiAdvice || `Dạ, em là Dũng bên SSI. ${lead.comment}`;
        copyToClipboard(text);
        window.open(`https://www.tiktok.com/@${lead.uniqueId}`, '_blank');
        updateStatus(lead.id, 'Đã nhắn KH');
        showToast('Đã copy tư vấn & mở TikTok!');
    };

    // Copy initial
    el('md-copy-initial').onclick = () => {
        copyToClipboard(el('md-ai-text').innerText);
        showToast('Đã copy!');
    };

    // Follow-up buttons
    el('md-btn-day3').onclick = () => requestFollowup(lead, 'day3');
    el('md-btn-day5').onclick = () => requestFollowup(lead, 'day5');
    el('md-btn-day7').onclick = () => requestFollowup(lead, 'day7');

    // Copy followup
    el('md-copy-followup').onclick = () => {
        copyToClipboard(el('md-followup-text').innerText);
        window.open(`https://www.tiktok.com/@${lead.uniqueId}`, '_blank');
        // Auto advance status
        const statusMap = {
            'Chưa nhắn KH': 'Day 3 - Cập nhật mã',
            'Đã nhắn KH': 'Day 3 - Cập nhật mã',
            'Khách rep tin nhắn': 'Day 3 - Cập nhật mã',
            'Day 3 - Cập nhật mã': 'Day 5 - Tặng định giá',
            'Day 5 - Tặng định giá': 'Day 7 - Chuyển Zalo',
            'Day 7 - Chuyển Zalo': 'Đã sang Zalo / Group'
        };
        const nextStatus = statusMap[lead.status] || lead.status;
        updateStatus(lead.id, nextStatus);
        showToast('Đã copy tin chăm sóc & mở TikTok!');
    };

    // Load care history
    loadCareHistory(id);
}

async function requestFollowup(lead, scenario) {
    el('md-followup-loading').style.display = 'flex';
    el('md-followup-text').style.display = 'none';
    el('md-followup-copy').style.display = 'none';

    try {
        const res = await fetch(`/api/leads/${lead.id}/followup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scenario })
        });
        const data = await res.json();
        el('md-followup-loading').style.display = 'none';
        if (data.success) {
            el('md-followup-text').innerText = data.message;
            el('md-followup-text').style.display = 'block';
            el('md-followup-copy').style.display = 'flex';
            // Reload care history
            loadCareHistory(lead.id);
        }
    } catch (e) {
        el('md-followup-loading').style.display = 'none';
        showToast('Lỗi kết nối API!', 'error');
    }
}

async function loadCareHistory(leadId) {
    try {
        const res = await fetch(`/api/leads/${leadId}/care-notes`);
        const notes = await res.json();
        const container = el('md-care-history');

        if (notes.length === 0) {
            container.innerHTML = '<p style="font-size:12px;color:var(--text-3);">Chưa có lịch sử nhắn tin.</p>';
            return;
        }

        const scenarioLabels = {
            day3: 'Day 3 — Cập nhật mã',
            day5: 'Day 5 — Tặng định giá',
            day7: 'Day 7 — Mời Zalo'
        };

        container.innerHTML = notes.map(note => `
            <div class="care-item">
                <div class="care-item-header">
                    <span class="care-scenario-tag">${scenarioLabels[note.scenario] || note.scenario}</span>
                    <span class="care-time">${note.sent_at}</span>
                </div>
                <div class="care-msg">${escHtml(note.message)}</div>
            </div>
        `).join('');
    } catch (e) {
        console.error('Lỗi load care history:', e);
    }
}

// ============================================================
// MANAGE TAB
// ============================================================
function initManageFilters() {
    let searchTimeout;
    el('mgSearchInput').addEventListener('input', e => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(() => {
            mgSearch = e.target.value.trim();
            renderManageView();
        }, 300);
    });
    el('mgStatusFilter').addEventListener('change', e => { mgStatus = e.target.value; renderManageView(); });
    el('mgScoreFilter').addEventListener('change', e => { mgScore = e.target.value; renderManageView(); });
    el('mgSessionFilter').addEventListener('change', e => { mgSession = e.target.value; renderManageView(); });
}

function getManageFilteredLeads() {
    return allLeads.filter(lead => {
        const statusOk = !mgStatus || lead.status === mgStatus;
        const scoreOk = !mgScore || lead.leadScore === mgScore;
        const sessionOk = !mgSession || String(lead.sessionId) === mgSession;
        const searchOk = !mgSearch || [lead.nickname, lead.uniqueId, lead.comment]
            .some(v => v && v.toLowerCase().includes(mgSearch.toLowerCase()));
        return statusOk && scoreOk && sessionOk && searchOk;
    });
}

function setManageView(view) {
    manageView = view;
    el('btn-table-view').classList.toggle('active', view === 'table');
    el('btn-kanban-view').classList.toggle('active', view === 'kanban');
    el('tableView').style.display = view === 'table' ? 'block' : 'none';
    el('kanbanView').classList.toggle('active', view === 'kanban');
    renderManageView();
}

function renderManageView() {
    const filtered = getManageFilteredLeads();
    el('mgResultCount').innerText = `${filtered.length} kết quả`;

    if (manageView === 'table') {
        renderTable(filtered);
    } else {
        renderKanban(filtered);
    }
}

function renderTable(leads) {
    const tbody = el('leadsTableBody');
    if (leads.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-3);padding:40px;">Không có kết quả nào</td></tr>`;
        return;
    }

    tbody.innerHTML = leads.map(lead => {
        const scoreClass = getScoreClass(lead.leadScore);
        const scoreText = normalizeScore(lead.leadScore);
        return `
            <tr>
                <td class="tbl-name">${escHtml(lead.nickname || '—')}</td>
                <td class="tbl-id">
                    <a href="https://www.tiktok.com/@${lead.uniqueId}" target="_blank" style="color:var(--blue);text-decoration:none;">
                        @${escHtml(lead.uniqueId || '—')}
                    </a>
                </td>
                <td><span class="badge badge-ticker">${lead.ticker || '—'}</span></td>
                <td>${lead.leadScore ? `<span class="badge badge-${scoreClass}">${scoreText}</span>` : '—'}</td>
                <td class="tbl-comment" title="${escHtml(lead.comment || '')}">${escHtml(lead.comment || '—')}</td>
                <td>
                    <select class="mini-select" style="width:130px;" onchange="updateStatus('${lead.id}', this.value)">
                        ${buildStatusOptions(lead.status)}
                    </select>
                </td>
                <td class="tbl-time">${lead.timeOnly || ''}<br><span style="font-size:10px;">${lead.room ? `@${lead.room}` : ''}</span></td>
                <td>
                    <div class="tbl-actions">
                        <button class="btn btn-secondary btn-xs" onclick="quickCopyChat('${lead.id}')" title="Copy & Chat">
                            <i class="fa-brands fa-tiktok"></i>
                        </button>
                        <button class="btn btn-danger btn-xs" onclick="confirmDelete('${lead.id}')" title="Xóa">
                            <i class="fa-solid fa-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

const KANBAN_COLUMNS = [
    { key: 'Chưa nhắn KH', label: 'Chưa nhắn', color: 'var(--text-3)', bg: 'rgba(255,255,255,0.05)' },
    { key: 'Đã nhắn KH', label: 'Đã nhắn', color: 'var(--blue)', bg: 'var(--blue-dim)' },
    { key: 'Khách rep tin nhắn', label: 'Khách đã rep', color: 'var(--primary)', bg: 'var(--primary-dim)' },
    { key: 'Day 3 - Cập nhật mã', label: 'Day 3', color: 'var(--orange)', bg: 'var(--orange-dim)' },
    { key: 'Day 5 - Tặng định giá', label: 'Day 5', color: 'var(--purple)', bg: 'var(--purple-dim)' },
    { key: 'Day 7 - Chuyển Zalo', label: 'Day 7', color: '#22d3ee', bg: 'rgba(34,211,238,0.08)' },
    { key: 'Đã sang Zalo / Group', label: '✅ Sang Zalo', color: 'var(--primary)', bg: 'var(--primary-dim)' },
];

function renderKanban(leads) {
    const container = el('kanbanView');
    container.innerHTML = KANBAN_COLUMNS.map(col => {
        const colLeads = leads.filter(l => l.status === col.key);
        return `
            <div class="kanban-col">
                <div class="kanban-header">
                    <span class="kanban-title" style="color:${col.color};">${col.label}</span>
                    <span class="kanban-count" style="background:${col.bg};color:${col.color};">${colLeads.length}</span>
                </div>
                <div class="kanban-cards">
                    ${colLeads.map(lead => `
                        <div class="kanban-card" onclick="quickViewLead('${lead.id}')">
                            <div class="kanban-card-name">${escHtml(lead.nickname || '—')}</div>
                            <div class="kanban-card-id">@${escHtml(lead.uniqueId || '—')}</div>
                            <span class="badge badge-ticker">${lead.ticker || '—'}</span>
                            <div class="kanban-card-time">${lead.timeOnly || ''} · @${lead.room || ''}</div>
                        </div>
                    `).join('')}
                    ${colLeads.length === 0 ? '<p style="font-size:11px;color:var(--text-3);text-align:center;padding:16px;">Trống</p>' : ''}
                </div>
            </div>
        `;
    }).join('');
}

function buildStatusOptions(current) {
    const statuses = [
        'Chưa nhắn KH','Đã nhắn KH','Khách rep tin nhắn',
        'Day 3 - Cập nhật mã','Day 5 - Tặng định giá','Day 7 - Chuyển Zalo',
        'Đã sang Zalo / Group','Không quan tâm'
    ];
    return statuses.map(s => `<option value="${s}" ${s === current ? 'selected' : ''}>${s}</option>`).join('');
}

// ============================================================
// ACTIONS
// ============================================================
async function updateStatus(leadId, status) {
    try {
        const res = await fetch(`/api/leads/${leadId}/status`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status })
        });
        const data = await res.json();
        if (data.success) {
            const lead = allLeads.find(l => l.id === leadId);
            if (lead) lead.status = status;
            updateLeadCardBadge(leadId, status);
            updateNavBadges();
            showToast(`Đã cập nhật: ${status}`);
            if (currentTab === 'manage') renderManageView();
        }
    } catch (e) {
        showToast('Lỗi cập nhật trạng thái!', 'error');
    }
}

window.quickCopyChat = function(id) {
    const lead = allLeads.find(l => l.id === id);
    if (!lead) return;
    const text = lead.aiAdvice || lead.comment;
    copyToClipboard(text);
    window.open(`https://www.tiktok.com/@${lead.uniqueId}`, '_blank');
    updateStatus(id, 'Đã nhắn KH');
    showToast('Đã copy & mở TikTok!');
};

window.quickViewLead = function(id) {
    switchTab('message');
    setTimeout(() => selectMsgLead(id), 100);
};

window.confirmDelete = async function(id) {
    if (!confirm('Bạn có chắc muốn xóa lead này không? Hành động này không thể hoàn tác.')) return;
    try {
        const res = await fetch(`/api/leads/${id}`, { method: 'DELETE' });
        if (res.ok) {
            allLeads = allLeads.filter(l => l.id !== id);
            document.getElementById(`card-${id}`)?.remove();
            renderManageView();
            showToast('Đã xóa lead!');
        }
    } catch (e) {
        showToast('Lỗi xóa lead!', 'error');
    }
};

function exportCSV() {
    const filtered = getManageFilteredLeads();
    if (filtered.length === 0) { showToast('Không có dữ liệu để export!', 'error'); return; }

    const header = 'Thời gian,Kênh Live,Tên KH,TikTok ID,Link Profile,Mã CP,Câu hỏi,Trạng thái,Nhiệt độ\n';
    const rows = filtered.map(l => [
        l.timeStr, l.room, l.nickname, l.uniqueId, l.profileLink, l.ticker, l.comment, l.status, l.leadScore
    ].map(v => `"${String(v||'').replace(/"/g,'""')}"`).join(',')).join('\n');

    const blob = new Blob(['\ufeff' + header + rows], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `leads_${new Date().toLocaleDateString('vi-VN').replace(/\//g,'-')}.csv`;
    a.click();
    showToast(`Đã export ${filtered.length} leads!`);
}

// ============================================================
// BADGES & COUNTS
// ============================================================
function updateNavBadges() {
    const pending = allLeads.filter(l => l.status === 'Chưa nhắn KH').length;
    const replied = allLeads.filter(l => l.status === 'Khách rep tin nhắn').length;
    const total = pending + replied;

    const msgBadge = el('badge-message');
    msgBadge.innerText = total;
    msgBadge.classList.toggle('show', total > 0);

    const collectBadge = el('badge-collect');
    const newToday = allLeads.filter(l => {
        const t = l.timeStr || '';
        return t.includes(new Date().toLocaleDateString('vi-VN'));
    }).length;
    collectBadge.innerText = newToday;
    collectBadge.classList.toggle('show', newToday > 0);
}

// ============================================================
// UTILITIES
// ============================================================
function el(id) { return document.getElementById(id); }

function escHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getScoreClass(score) {
    const s = (score || '').toUpperCase();
    if (s === 'NÓNG' || s === 'HOT') return 'hot';
    if (s === 'LẠNH' || s === 'COLD') return 'cold';
    return 'warm';
}

function normalizeScore(score) {
    const s = (score || '').toUpperCase();
    if (s === 'NÓNG' || s === 'HOT') return 'NÓNG';
    if (s === 'LẠNH' || s === 'COLD') return 'LẠNH';
    return 'ẤM';
}

function copyToClipboard(text) {
    navigator.clipboard.writeText(text).catch(() => {
        const el = document.createElement('textarea');
        el.value = text;
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
    });
}

let toastTimer;
function showToast(msg, type = 'success') {
    const toast = el('toast');
    const toastMsg = el('toastMsg');
    toastMsg.innerText = msg;
    toast.className = `toast ${type}`;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

function playPing() {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(587.33, ctx.currentTime);
        osc.frequency.setValueAtTime(880, ctx.currentTime + 0.08);
        gain.gain.setValueAtTime(0.07, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
        osc.start();
        osc.stop(ctx.currentTime + 0.25);
    } catch (e) {}
}
