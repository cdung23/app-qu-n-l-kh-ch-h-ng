console.log('🤖 [Extension] TikTok Content Script đã được khởi tạo!');

// Biến cờ ngăn chặn việc thực thi nhiều lần cùng lúc
let isProcessingProfile = false;
let isProcessingChat = false;
let mainInterval = null;

// Hàm kiểm tra xem phần tử có nằm trong thanh menu trái (sidebar) hoặc thanh đầu trang (header) không
function isInsideSidebarOrHeader(el) {
    if (!el) return false;
    return el.closest('aside') || 
           el.closest('[data-e2e="sidebar"]') || 
           el.closest('[class*="sidebar"]') || 
           el.closest('header') || 
           el.closest('[data-e2e="header"]');
}

// Hàm tìm nút Nhắn tin trên trang cá nhân của khách hàng
function getChatButton() {
    console.log('🔍 [Extension] Đang tìm kiếm nút Nhắn tin trên trang cá nhân...');

    // 1. Thử tìm bằng data-e2e selector đặc trưng của TikTok (loại trừ sidebar/header)
    let btn = document.querySelector('[data-e2e="user-chat"]') || 
              document.querySelector('[data-e2e="chat-icon"]') ||
              document.querySelector('[data-e2e="message-btn"]');
    
    if (btn && !isInsideSidebarOrHeader(btn)) {
        console.log('👉 [Extension] Tìm thấy nút Nhắn tin chính xác qua data-e2e selector.');
        return btn;
    }

    // 2. Dự phòng 1: Quét các nút button chứa chữ "tin nhắn", "nhắn tin", "message" (loại trừ sidebar/header)
    const buttons = document.querySelectorAll('button');
    for (const b of buttons) {
        if (isInsideSidebarOrHeader(b)) {
            continue; // Bỏ qua nếu nút nằm ở sidebar hoặc header điều hướng chung
        }
        
        const text = b.innerText ? b.innerText.toLowerCase().trim() : '';
        if (text.includes('tin nhắn') || text.includes('nhắn tin') || text.includes('message') || text.includes('chat')) {
            console.log('👉 [Extension] Tìm thấy nút Nhắn tin chính xác trên profile qua thẻ button chứa chữ:', text);
            return b;
        }
    }

    // 3. Dự phòng 2: Quét các thẻ div, a chứa chữ chính xác (loại trừ sidebar/header)
    const elements = document.querySelectorAll('div[role="button"], a, div');
    for (const el of elements) {
        if (isInsideSidebarOrHeader(el)) {
            continue; // Bỏ qua nếu nằm ở sidebar hoặc header
        }

        const text = el.innerText ? el.innerText.toLowerCase().trim() : '';
        if (text === 'tin nhắn' || text === 'nhắn tin' || text === 'message' || text === 'chat') {
            // Đảm bảo là phần tử nhỏ nhất chứa chữ để click chính xác
            if (el.children.length === 0 || el.querySelector('*') === null || el.children.length <= 2) {
                console.log('👉 [Extension] Tìm thấy nút Nhắn tin chính xác trên profile qua thẻ div/a:', text);
                return el;
            }
        }
    }

    console.log('⚠️ [Extension] Chưa tìm thấy nút Nhắn tin trên trang cá nhân.');
    return null;
}

// Hàm tìm ô nhập tin nhắn trên trang Chat Messages
function getChatInput() {
    return document.querySelector('div[contenteditable="true"]') ||
           document.querySelector('div[role="textbox"]') ||
           document.querySelector('.tiktok-chat-input') ||
           document.querySelector('textarea');
}

// Logic chính kiểm tra storage và thực thi (chạy định kỳ để giải quyết SPA Navigation)
function checkStorageAndExecute() {
    try {
        // Kiểm tra xem context của Extension có còn hiệu lực không (đề phòng trường hợp Extension vừa được reload/update)
        if (!chrome.runtime || !chrome.runtime.id) {
            console.log('🧹 [Extension] Phát hiện tiện ích được cập nhật (Context invalidated). Đang dọn dẹp tiến trình cũ...');
            if (mainInterval) {
                clearInterval(mainInterval);
            }
            return;
        }

        chrome.storage.local.get(['targetUser', 'message', 'status'], (data) => {
            // Kiểm tra lỗi runtime của Chrome API
            if (chrome.runtime.lastError) {
                console.log('🧹 [Extension] API error. Đang dọn dẹp tiến trình...');
                if (mainInterval) clearInterval(mainInterval);
                return;
            }

            if (!data.targetUser || !data.message || !data.status) {
                return; // Không có yêu cầu gửi tin nhắn nào
            }

            const currentUrl = window.location.href.toLowerCase();
            const pathname = window.location.pathname.toLowerCase();

            // BƯỚC 1: Đang ở trang Profile cá nhân của khách hàng
            if (data.status === 'pending_profile' && !isProcessingProfile) {
                const profilePath = `/@${data.targetUser}`;
                
                if (pathname.includes(profilePath)) {
                    const btn = getChatButton();
                    if (btn) {
                        isProcessingProfile = true;
                        console.log('🎯 [Extension] Chuẩn bị click vào nút Nhắn tin trên trang cá nhân của khách hàng...');
                        
                        // Cập nhật trạng thái trong storage sang pending_chat trước khi click
                        chrome.storage.local.set({ status: 'pending_chat' }, () => {
                            btn.click();
                            // Reset cờ sau 3 giây đề phòng click bị lỗi hoặc chuyển trang chậm
                            setTimeout(() => { isProcessingProfile = false; }, 3000);
                        });
                    }
                }
            }
            
            // BƯỚC 2: Đang ở trang chat Messages của TikTok
            else if (data.status === 'pending_chat' && !isProcessingChat) {
                if (currentUrl.includes('tiktok.com/messages')) {
                    const inputEl = getChatInput();
                    
                    if (inputEl) {
                        isProcessingChat = true;
                        console.log('✍️ [Extension] Đã tìm thấy ô nhập tin nhắn chat. Tiến hành điền tin nhắn...');
                        
                        setTimeout(() => {
                            inputEl.focus();
                            
                            // Sử dụng document.execCommand để chèn văn bản
                            document.execCommand('selectAll', false, null);
                            document.execCommand('insertText', false, data.message);
                            
                            console.log('✅ [Extension] Đã điền tin nhắn tư vấn AI vào khung chat thành công!');
                            
                            // Focus lại để sẵn sàng gửi
                            inputEl.focus();

                            // Xóa dữ liệu tạm trong storage để hoàn tất chu kỳ
                            chrome.storage.local.remove(['targetUser', 'message', 'status'], () => {
                                console.log('🧹 [Extension] Đã dọn dẹp storage. Chu trình gửi tin nhắn hoàn tất.');
                                isProcessingChat = false;
                            });
                        }, 800); // Đợi 800ms để ô chat tải ổn định trước khi điền
                    }
                }
            }
        });
    } catch (e) {
        console.log('🧹 [Extension] Bắt được lỗi Context. Dọn dẹp tiến trình...');
        if (mainInterval) {
            clearInterval(mainInterval);
        }
    }
}

// Chạy kiểm tra ngay khi load script
checkStorageAndExecute();

// Chạy định kỳ mỗi 1 giây để tự động bắt kịp thay đổi URL do chuyển trang nội bộ (SPA) của TikTok
mainInterval = setInterval(checkStorageAndExecute, 1000);
