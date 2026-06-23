console.log('🤖 [Extension] TikTok Content Script đã được kích hoạt trên trang:', window.location.href);

// Hàm phụ trợ chờ đợi phần tử xuất hiện trong DOM
function waitForElement(selectorFn, callback, maxTries = 30, interval = 500) {
    let tries = 0;
    const timer = setInterval(() => {
        const el = selectorFn();
        if (el) {
            clearInterval(timer);
            callback(el);
        } else {
            tries++;
            if (tries >= maxTries) {
                clearInterval(timer);
                console.log('⏳ [Extension] Hết thời gian chờ phần tử DOM.');
            }
        }
    }, interval);
}

// Lấy thông tin từ Storage và thực hiện xử lý
chrome.storage.local.get(['targetUser', 'message', 'status'], (data) => {
    console.log('💾 [Extension] Dữ liệu đọc được từ storage:', data);

    if (!data.targetUser || !data.message || !data.status) {
        console.log('ℹ️ [Extension] Không có yêu cầu gửi tin nhắn nào đang chờ xử lý.');
        return;
    }

    const currentUrl = window.location.href.toLowerCase();
    const pathname = window.location.pathname.toLowerCase();
    
    // BƯỚC 1: Đang ở trang Profile cá nhân của khách hàng
    if (data.status === 'pending_profile') {
        const profilePath = `/@${data.targetUser}`;
        console.log(`👤 [Extension] Yêu cầu gửi tin nhắn đang ở trạng thái pending_profile. Target: @${data.targetUser}`);
        
        if (pathname.includes(profilePath)) {
            console.log(`🎯 [Extension] Đã khớp trang cá nhân của @${data.targetUser}. Tiến hành tìm nút Nhắn tin...`);
            
            const getChatButton = () => {
                // 1. Thử tìm bằng data-e2e selector đặc trưng của TikTok
                let btn = document.querySelector('[data-e2e="user-chat"]') || 
                          document.querySelector('[data-e2e="chat-icon"]') ||
                          document.querySelector('[data-e2e="message-btn"]');
                if (btn) {
                    console.log('👉 [Extension] Tìm thấy nút Nhắn tin qua data-e2e selector.');
                    return btn;
                }

                // 2. Dự phòng 1: Tìm tất cả thẻ button chứa chữ liên quan (Ưu tiên cao vì nút bấm chuẩn là button)
                const buttons = document.querySelectorAll('button');
                for (const b of buttons) {
                    const text = b.innerText ? b.innerText.toLowerCase().trim() : '';
                    if (text.includes('tin nhắn') || text.includes('nhắn tin') || text.includes('message') || text.includes('chat')) {
                        console.log('👉 [Extension] Tìm thấy nút Nhắn tin qua thẻ button chứa chữ:', text);
                        return b;
                    }
                }

                // 3. Dự phòng 2: Tìm theo text chính xác trong các thẻ div, a (Trường hợp TikTok custom nút bằng thẻ khác)
                const elements = document.querySelectorAll('div[role="button"], a, div');
                for (const el of elements) {
                    const text = el.innerText ? el.innerText.toLowerCase().trim() : '';
                    if (text === 'tin nhắn' || text === 'nhắn tin' || text === 'message' || text === 'chat') {
                        console.log('👉 [Extension] Tìm thấy nút Nhắn tin qua thẻ div/a chứa chữ chính xác:', text);
                        return el;
                    }
                }
                return null;
            };

            waitForElement(getChatButton, (btn) => {
                console.log('🎯 [Extension] Chuẩn bị click vào nút Nhắn tin và chuyển trạng thái sang pending_chat...');
                
                // Cập nhật trạng thái sang "pending_chat" trước khi click chuyển trang để tránh race-condition
                chrome.storage.local.set({ status: 'pending_chat' }, () => {
                    btn.click();
                });
            }, 20, 500); // Thử tìm trong 10 giây
        } else {
            console.log(`⚠️ [Extension] Path hiện tại (${pathname}) không khớp với path khách hàng (${profilePath}).`);
        }
    }
    
    // BƯỚC 2: Đang ở trang chat Messages của TikTok
    else if (data.status === 'pending_chat') {
        console.log('💬 [Extension] Trạng thái gửi tin nhắn: pending_chat. Kiểm tra URL trang chat...');
        
        if (currentUrl.includes('tiktok.com/messages')) {
            console.log('🎯 [Extension] Đã ở trang Chat Messages. Đang chờ ô nhập liệu xuất hiện...');

            const getChatInput = () => {
                return document.querySelector('div[contenteditable="true"]') ||
                       document.querySelector('div[role="textbox"]');
            };

            waitForElement(getChatInput, (inputEl) => {
                console.log('✍️ [Extension] Đã tìm thấy ô nhập tin nhắn chat. Chuẩn bị điền tin nhắn...');

                setTimeout(() => {
                    inputEl.focus();
                    
                    // Điền nội dung tin nhắn tư vấn AI vào
                    inputEl.innerText = data.message;
                    
                    // Dispatch sự kiện "input" để React/Vue của TikTok cập nhật state
                    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                    
                    console.log('✅ [Extension] Đã điền tin nhắn tư vấn thành công.');

                    // --- CHẾ ĐỘ BÁN TỰ ĐỘNG ---
                    inputEl.focus();
                    
                    // Xóa thông tin tạm trong storage để kết thúc chu kỳ gửi
                    chrome.storage.local.remove(['targetUser', 'message', 'status'], () => {
                        console.log('🧹 [Extension] Đã dọn dẹp storage. Sẵn sàng cho lead tiếp theo.');
                    });

                }, 1000); // Đợi 1 giây để ô chat ổn định
            }, 30, 500); // Thử tìm trong 15 giây
        } else {
            console.log('⚠️ [Extension] URL hiện tại không phải là trang chat Messages của TikTok.');
        }
    }
});
