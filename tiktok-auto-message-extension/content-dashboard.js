// Báo hiệu Extension đã cài đặt bằng cách hiển thị nút "Gửi tự động (Extension)"
const checkAndShowButton = () => {
    const btnAutoSend = document.getElementById('btnAutoSend');
    if (btnAutoSend) {
        btnAutoSend.style.display = 'inline-flex';
    }
};

// Thực hiện hiển thị nút ngay khi script load
checkAndShowButton();

// Sử dụng MutationObserver để theo dõi sự thay đổi của DOM (nếu Dashboard cập nhật động)
const observer = new MutationObserver(checkAndShowButton);
observer.observe(document.documentElement, { childList: true, subtree: true });

// Lắng nghe Custom Event được gửi từ app.js của Dashboard
document.addEventListener('tiktok_auto_send_event', (event) => {
    const { uniqueId, message } = event.detail;
    console.log('📬 [Extension] Nhận yêu cầu gửi tin nhắn tự động:', { uniqueId, message });
    
    // Lưu thông tin khách hàng và lời khuyên tư vấn vào Chrome Storage Local
    chrome.storage.local.set({
        targetUser: uniqueId.toLowerCase().trim().replace('@', ''),
        message: message,
        status: 'pending_profile'
    }, () => {
        console.log('💾 [Extension] Đã lưu thông tin tư vấn vào storage. Chuẩn bị mở tab TikTok...');
        // Mở tab cá nhân TikTok của khách hàng mới
        window.open(`https://www.tiktok.com/@${uniqueId}`, '_blank');
    });
});
