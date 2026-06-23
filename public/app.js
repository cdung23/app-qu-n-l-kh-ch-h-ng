const socket = io();

// Các phần tử DOM chính
const connectBtn = document.getElementById('connectBtn');
const targetUsername = document.getElementById('targetUsername');
const roomsContainer = document.getElementById('roomsContainer');
const leadsCount = document.getElementById('leadsCount');
const leadsList = document.getElementById('leadsList');
const noSelection = document.getElementById('noSelection');
const detailPanel = document.getElementById('detailPanel');

// Chi tiết Lead
const detName = document.getElementById('detName');
const detId = document.getElementById('detId');
const detProfileLink = document.getElementById('detProfileLink');
const detSource = document.getElementById('detSource');
const detQuestion = document.getElementById('detQuestion');
const detTickerBadge = document.getElementById('detTickerBadge');
const aiStatus = document.getElementById('aiStatus');
const aiContent = document.getElementById('aiContent');
const copyBanner = document.getElementById('copyBanner');
const btnCopyAnswer = document.getElementById('btnCopyAnswer');
const btnOpenTiktok = document.getElementById('btnOpenTiktok');
const btnAutoSend = document.getElementById('btnAutoSend');

// Danh sách lưu trữ Leads và Trạng thái Phòng
let leads = [];
let selectedLeadId = null;

// Lắng nghe danh sách phòng đang quét từ server
socket.on('roomsStatus', (data) => {
    const activeRooms = data.rooms || [];
    renderRooms(activeRooms);
});

// Hàm hiển thị danh sách phòng đang quét lên Header
function renderRooms(rooms) {
    roomsContainer.innerHTML = '';
    
    if (rooms.length === 0) {
        roomsContainer.innerHTML = '<span class="no-rooms-msg">Chưa quét phòng live nào</span>';
        return;
    }

    rooms.forEach(room => {
        const tag = document.createElement('div');
        tag.className = 'room-tag';
        tag.innerHTML = `
            <div class="pulse-dot"></div>
            <span>@${room}</span>
            <i class="fa-solid fa-xmark close-btn" onclick="disconnectRoom('${room}')" title="Dừng quét phòng này"></i>
        `;
        roomsContainer.appendChild(tag);
    });
}

// Hàm gửi yêu cầu dừng quét 1 phòng
window.disconnectRoom = function(room) {
    socket.emit('disconnectLive', { username: room });
};

// Lắng nghe khi quét được câu hỏi mới
socket.on('newLead', (lead) => {
    // Thêm lead vào đầu danh sách
    leads.unshift(lead);
    updateLeadsCount();
    renderLeadCard(lead, true);
    
    // Phát âm thanh thông báo nhẹ
    playNotificationSound();
});

// Lắng nghe câu trả lời AI từ server
socket.on('aiAdvice', (data) => {
    const lead = leads.find(l => l.id === data.leadId);
    if (lead) {
        lead.aiAdvice = data.advice;
    }
    
    if (selectedLeadId === data.leadId) {
        showAiAdvice(data.advice);
    }
});

// Lắng nghe sự kiện trạng thái lead thay đổi (từ Web hoặc Telegram)
socket.on('leadStatusUpdated', (data) => {
    const lead = leads.find(l => l.id === data.leadId);
    if (lead) {
        lead.status = data.status;
    }
    updateLeadCardStatus(data.leadId, data.status);
    
    if (selectedLeadId === data.leadId) {
        btnOpenTiktok.innerHTML = `<i class="fa-brands fa-tiktok"></i> Copy & Chat nhanh (Đã nhắn)`;
        btnOpenTiktok.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)'; // Màu cam/vàng chỉ thị đã nhắn
        
        btnAutoSend.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Gửi tự động (Đã nhắn)`;
        btnAutoSend.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)';
    }
});

// Xử lý sự kiện nhấn nút "Thêm phòng quét"
connectBtn.addEventListener('click', () => {
    const username = targetUsername.value.trim().replace('@', '');
    
    if (!username) {
        showToast('Vui lòng nhập tên kênh TikTok!');
        return;
    }

    socket.emit('connectLive', { username });
    targetUsername.value = ''; // Xóa sạch ô nhập sau khi gửi
    showToast(`Đang gửi yêu cầu quét @${username}...`);
});

// Bắt sự kiện khi nhấn Enter trong ô nhập
targetUsername.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
        connectBtn.click();
    }
});

// Cập nhật số lượng leads
function updateLeadsCount() {
    leadsCount.innerText = leads.length;
}

// Vẽ thẻ Lead lên sidebar
function renderLeadCard(lead, atStart = false) {
    const card = document.createElement('div');
    card.className = 'lead-card new';
    card.id = `card-${lead.id}`;
    card.setAttribute('onclick', `selectLead('${lead.id}')`);
    
    let scoreClass = 'warm';
    let scoreText = 'ẤM';
    const upperScore = (lead.leadScore || '').toUpperCase();
    if (upperScore === 'HOT' || upperScore === 'NÓNG') {
        scoreClass = 'hot';
        scoreText = 'NÓNG';
    } else if (upperScore === 'COLD' || upperScore === 'LẠNH') {
        scoreClass = 'cold';
        scoreText = 'LẠNH';
    }
    
    const scoreBadgeHtml = lead.leadScore 
        ? `<span class="score-badge badge-${scoreClass}">${scoreText}</span>` 
        : '';
        
    const statusBadgeHtml = lead.status && lead.status !== 'Chưa nhắn KH'
        ? `<span class="status-badge" style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.3); color: #fbbf24; font-size: 10px; padding: 2px 6px; border-radius: 4px; font-weight: 600;">${lead.status}</span>`
        : '';

    card.innerHTML = `
        <div class="lead-header">
            <div class="user-info">
                <span class="user-name">${lead.nickname}</span>
                <span class="user-id">@${lead.uniqueId}</span>
            </div>
            <div class="lead-meta" style="display: flex; flex-direction: column; align-items: flex-end; gap: 4px;">
                <div style="display: flex; gap: 4px; align-items: center;">
                    ${statusBadgeHtml}
                    ${scoreBadgeHtml}
                    <span class="ticker-badge">${lead.ticker}</span>
                </div>
                <span class="timestamp">${lead.timeOnly}</span>
            </div>
        </div>
        <div class="lead-room-source">
            <i class="fa-solid fa-satellite-dish"></i> Nguồn cào: @${lead.room}
        </div>
        <div class="lead-comment">${lead.comment}</div>
    `;

    if (atStart && leadsList.firstChild) {
        leadsList.insertBefore(card, leadsList.firstChild);
    } else {
        leadsList.appendChild(card);
    }

    setTimeout(() => {
        card.classList.remove('new');
    }, 5000);
}

// Cập nhật trạng thái thẻ Lead trên sidebar
function updateLeadCardStatus(leadId, status) {
    const card = document.getElementById(`card-${leadId}`);
    if (!card) return;
    
    const lead = leads.find(l => l.id === leadId);
    if (!lead) return;
    
    let scoreClass = 'warm';
    let scoreText = 'ẤM';
    const upperScore = (lead.leadScore || '').toUpperCase();
    if (upperScore === 'HOT' || upperScore === 'NÓNG') {
        scoreClass = 'hot';
        scoreText = 'NÓNG';
    } else if (upperScore === 'COLD' || upperScore === 'LẠNH') {
        scoreClass = 'cold';
        scoreText = 'LẠNH';
    }
    
    const scoreBadgeHtml = lead.leadScore 
        ? `<span class="score-badge badge-${scoreClass}">${scoreText}</span>` 
        : '';
        
    const statusBadgeHtml = status && status !== 'Chưa nhắn KH'
        ? `<span class="status-badge" style="background: rgba(245, 158, 11, 0.15); border: 1px solid rgba(245, 158, 11, 0.3); color: #fbbf24; font-size: 10px; padding: 2px 6px; border-radius: 4px; font-weight: 600;">${status}</span>`
        : '';

    const leadMeta = card.querySelector('.lead-meta');
    if (leadMeta) {
        leadMeta.innerHTML = `
            <div style="display: flex; gap: 4px; align-items: center;">
                ${statusBadgeHtml}
                ${scoreBadgeHtml}
                <span class="ticker-badge">${lead.ticker}</span>
            </div>
            <span class="timestamp">${lead.timeOnly}</span>
        `;
    }
}

// Chọn lead để hiển thị chi tiết
window.selectLead = function(id) {
    selectedLeadId = id;
    
    document.querySelectorAll('.lead-card').forEach(c => c.classList.remove('active'));
    const activeCard = document.getElementById(`card-${id}`);
    if (activeCard) activeCard.classList.add('active');

    const lead = leads.find(l => l.id === id);
    if (!lead) return;

    noSelection.style.display = 'none';
    detailPanel.style.display = 'flex';

    detName.innerText = lead.nickname;
    detId.innerText = `@${lead.uniqueId}`;
    detProfileLink.href = `https://www.tiktok.com/@${lead.uniqueId}`;
    detSource.innerText = `Kênh live quét: @${lead.room}`;
    detQuestion.innerText = lead.comment;
    detTickerBadge.innerText = lead.ticker;

    // Hiển thị badge độ nóng chi tiết
    const detHotBadge = document.getElementById('detHotBadge');
    if (detHotBadge) {
        if (lead.leadScore) {
            let scoreClass = 'warm';
            let scoreText = 'ẤM';
            const upperScore = lead.leadScore.toUpperCase();
            if (upperScore === 'HOT' || upperScore === 'NÓNG') {
                scoreClass = 'hot';
                scoreText = 'NÓNG';
            } else if (upperScore === 'COLD' || upperScore === 'LẠNH') {
                scoreClass = 'cold';
                scoreText = 'LẠNH';
            }
            detHotBadge.innerText = scoreText;
            detHotBadge.className = `score-badge badge-${scoreClass}`;
            detHotBadge.style.display = 'inline-flex';
        } else {
            detHotBadge.style.display = 'none';
        }
    }

    // Thiết lập trạng thái nút chat
    if (lead.status === 'Đã nhắn KH') {
        btnOpenTiktok.innerHTML = `<i class="fa-brands fa-tiktok"></i> Copy & Chat nhanh (Đã nhắn)`;
        btnOpenTiktok.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)';
        btnAutoSend.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Gửi tự động (Đã nhắn)`;
        btnAutoSend.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)';
    } else {
        btnOpenTiktok.innerHTML = `<i class="fa-brands fa-tiktok"></i> Copy & Chat nhanh`;
        btnOpenTiktok.style.background = 'linear-gradient(135deg, #10b981 0%, #059669 100%)';
        btnAutoSend.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Gửi tự động (Extension)`;
        btnAutoSend.style.background = 'linear-gradient(135deg, #8b5cf6 0%, #6d28d9 100%)';
    }

    // Gắn sự kiện Gửi tự động qua Extension
    btnAutoSend.onclick = () => {
        const adviceText = lead.aiAdvice || `Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. Em thấy anh/chị đang quan tâm mã ${lead.ticker}...`;
        
        // Phát một custom event để content script của extension bắt được
        const event = new CustomEvent('tiktok_auto_send_event', {
            detail: {
                uniqueId: lead.uniqueId,
                message: adviceText
            }
        });
        document.dispatchEvent(event);
        
        // Gọi API cập nhật trạng thái lên Sheets luôn
        fetch(`/api/leads/${lead.id}/status`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ status: 'Đã nhắn KH' })
        })
        .then(res => res.json())
        .then(data => {
            if (data.success) {
                lead.status = 'Đã nhắn KH';
                updateLeadCardStatus(lead.id, 'Đã nhắn KH');
                btnOpenTiktok.innerHTML = `<i class="fa-brands fa-tiktok"></i> Copy & Chat nhanh (Đã nhắn)`;
                btnOpenTiktok.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)';
                btnAutoSend.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Gửi tự động (Đã nhắn)`;
                btnAutoSend.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)';
            }
        })
        .catch(err => {
            console.error('Lỗi cập nhật trạng thái:', err);
        });
    };

    // Gắn sự kiện Copy & Chat nhanh
    btnOpenTiktok.onclick = () => {
        const adviceText = lead.aiAdvice || `Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. Em thấy anh/chị đang quan tâm mã ${lead.ticker}...`;
        
        // Copy vào Clipboard
        navigator.clipboard.writeText(adviceText).then(() => {
            showToast('Đã copy tư vấn & mở TikTok chat!');
        }).catch(err => {
            console.error('Không thể copy:', err);
        });

        // Mở TikTok
        window.open(`https://www.tiktok.com/@${lead.uniqueId}`, '_blank');

        // Gọi API cập nhật trạng thái lên Sheets
        fetch(`/api/leads/${lead.id}/status`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ status: 'Đã nhắn KH' })
        })
        .then(res => res.json())
        .then(data => {
            if (data.success) {
                lead.status = 'Đã nhắn KH';
                updateLeadCardStatus(lead.id, 'Đã nhắn KH');
                btnOpenTiktok.innerHTML = `<i class="fa-brands fa-tiktok"></i> Copy & Chat nhanh (Đã nhắn)`;
                btnOpenTiktok.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)';
                btnAutoSend.innerHTML = `<i class="fa-solid fa-paper-plane"></i> Gửi tự động (Đã nhắn)`;
                btnAutoSend.style.background = 'linear-gradient(135deg, #d97706 0%, #b45309 100%)';
            }
        })
        .catch(err => {
            console.error('Lỗi cập nhật trạng thái:', err);
        });
    };

    if (lead.aiAdvice) {
        showAiAdvice(lead.aiAdvice);
    } else {
        aiStatus.style.display = 'flex';
        aiContent.style.display = 'none';
        copyBanner.style.display = 'none';
        socket.emit('requestAiAdvice', { leadId: lead.id });
    }
};



function showAiAdvice(advice) {
    aiStatus.style.display = 'none';
    aiContent.style.display = 'block';
    aiContent.innerText = advice;
    copyBanner.style.display = 'flex';
}

btnCopyAnswer.addEventListener('click', () => {
    const text = aiContent.innerText;
    navigator.clipboard.writeText(text).then(() => {
        showToast('Đã copy gợi ý tư vấn vào Clipboard!');
    }).catch(err => {
        console.error('Không thể copy:', err);
    });
});

function showToast(msg) {
    const toast = document.getElementById('toast');
    const toastMsg = document.getElementById('toastMsg');
    toastMsg.innerText = msg;
    toast.classList.add('show');
    
    setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

function playNotificationSound() {
    try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const oscillator = audioCtx.createOscillator();
        const gainNode = audioCtx.createGain();
        
        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(587.33, audioCtx.currentTime); // D5 note
        oscillator.frequency.setValueAtTime(880.00, audioCtx.currentTime + 0.08); // A5 note
        
        gainNode.gain.setValueAtTime(0.08, audioCtx.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.25);
        
        oscillator.start();
        oscillator.stop(audioCtx.currentTime + 0.25);
    } catch (e) {
        console.warn('Không thể phát âm thanh thông báo:', e.message);
    }
}
