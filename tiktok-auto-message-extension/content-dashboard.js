// Gán thuộc tính báo hiệu Extension đã được cài đặt và kích hoạt thành công trên trang web
document.documentElement.setAttribute('data-tiktok-extension-installed', 'true');
console.log('🎉 [Extension] Đã kích hoạt tiện ích TikTok Auto Message thành công trên trang Dashboard.');

// Lắng nghe Custom Event được gửi từ app.js của Dashboard khi người dùng bấm nút
document.addEventListener('tiktok_auto_send_event', (event) => {
    const { uniqueId, message } = event.detail;
    console.log('📬 [Extension] Nhận yêu cầu gửi tin nhắn tự động cho:', { uniqueId, message });
    
    // Kiểm tra an toàn xem Extension context có bị vô hiệu hóa (invalidated) do reload tiện ích hay không
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        alert('⚠️ Tiện ích (Extension) vừa được cập nhật hoặc tải lại. Vui lòng nhấn F5 (Tải lại trang) Dashboard này để tiếp tục!');
        console.error('❌ [Extension] chrome.storage.local is undefined. Vui lòng F5 lại trang web.');
        return;
    }

    try {
        // Lưu thông tin khách hàng và tin nhắn tư vấn AI vào Chrome Storage Local
        chrome.storage.local.set({
            targetUser: uniqueId.toLowerCase().trim().replace('@', ''),
            message: message,
            status: 'pending_profile'
        }, () => {
            console.log('💾 [Extension] Đã lưu thông tin tư vấn vào storage. Chuẩn bị mở tab TikTok...');
            // Mở tab cá nhân TikTok của khách hàng
            window.open(`https://www.tiktok.com/@${uniqueId}`, '_blank');
        });
    } catch (err) {
        alert('⚠️ Có lỗi kết nối tiện ích xảy ra. Vui lòng nhấn F5 (Tải lại trang) Dashboard!');
        console.error('❌ [Extension] Lỗi lưu storage:', err);
    }
});
