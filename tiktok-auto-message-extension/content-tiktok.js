console.log('🤖 [Extension] TikTok Content Script đã được kích hoạt!');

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

// Xử lý logic chính
chrome.storage.local.get(['targetUser', 'message', 'status'], (data) => {
    if (!data.targetUser || !data.message || !data.status) {
        return; // Không có yêu cầu gửi tin nhắn nào đang chờ
    }

    const currentUrl = window.location.href.toLowerCase();
    console.log('🔍 [Extension] Đang kiểm tra trạng thái gửi tin nhắn:', {
        url: currentUrl,
        targetUser: data.targetUser,
        status: data.status
    });

    // BƯỚC 1: Đang ở trang Profile cá nhân của khách hàng
    if (data.status === 'pending_profile') {
        const profilePath = `/@${data.targetUser}`;
        if (window.location.pathname.toLowerCase().includes(profilePath)) {
            console.log(`👤 [Extension] Đang ở trang cá nhân của @${data.targetUser}. Đang tìm nút Nhắn tin...`);
            
            const getChatButton = () => {
                // 1. Thử tìm bằng data-e2e selector đặc trưng của TikTok
                let btn = document.querySelector('[data-e2e="user-chat"]') || 
                          document.querySelector('[data-e2e="chat-icon"]');
                if (btn) return btn;

                // 2. Dự phòng: Tìm theo nội dung text trong các thẻ button, div, a
                const elements = document.querySelectorAll('button, div, a');
                for (const el of elements) {
                    // Chỉ xem xét các phần tử có độ dài chữ ngắn (đặc trưng của nút bấm)
                    const text = el.innerText ? el.innerText.toLowerCase().trim() : '';
                    if (text === 'tin nhắn' || text === 'nhắn tin' || text === 'message' || text === 'chat') {
                        // Đảm bảo là phần tử nhỏ nhất hoặc gần nhỏ nhất chứa chữ này để click chính xác
                        if (el.children.length === 0 || el.querySelector('*') === null || el.children.length <= 2) {
                            return el;
                        }
                    }
                }
                return null;
            };

            waitForElement(getChatButton, (btn) => {
                console.log('🎯 [Extension] Tìm thấy nút Nhắn tin. Đang chuyển sang hộp chat...');
                
                // Cập nhật trạng thái sang "đang ở trang chat" trước khi click chuyển trang
                chrome.storage.local.set({ status: 'pending_chat' }, () => {
                    btn.click();
                });
            }, 20, 500); // Thử tìm trong 10 giây
        }
    }
    
    // BƯỚC 2: Đang ở trang chat Messages của TikTok
    else if (data.status === 'pending_chat') {
        if (currentUrl.includes('tiktok.com/messages')) {
            console.log('💬 [Extension] Đang ở trang Chat TikTok. Đang chờ khung chat tải xong...');

            const getChatInput = () => {
                // TikTok chat input thường là một div contenteditable
                return document.querySelector('div[contenteditable="true"]') ||
                       document.querySelector('div[role="textbox"]');
            };

            waitForElement(getChatInput, (inputEl) => {
                console.log('✍️ [Extension] Đã tìm thấy ô nhập tin nhắn chat. Đang điền tin nhắn...');

                setTimeout(() => {
                    inputEl.focus();
                    
                    // Điền nội dung tin nhắn tư vấn AI vào
                    inputEl.innerText = data.message;
                    
                    // Dispatch sự kiện "input" để React/Vue của TikTok ghi nhận sự thay đổi dữ liệu
                    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                    
                    console.log('✅ [Extension] Đã điền tin nhắn tư vấn thành công.');

                    // --- CHẾ ĐỘ BÁN TỰ ĐỘNG (MẶC ĐỊNH - AN TOÀN NHẤT) ---
                    // Focus con trỏ chuột vào ô chat để người dùng chủ động kiểm tra và nhấn Enter để gửi
                    inputEl.focus();
                    
                    // Xóa thông tin tạm trong storage để kết thúc chu kỳ gửi
                    chrome.storage.local.remove(['targetUser', 'message', 'status'], () => {
                        console.log('🧹 [Extension] Đã dọn dẹp storage. Sẵn sàng cho lead tiếp theo.');
                    });

                    /*
                    // --- CHẾ ĐỘ TỰ ĐỘNG HOÀN TOÀN (Tùy chọn) ---
                    // Nếu bạn muốn tự động bấm nút gửi luôn mà không cần nhấn Enter, hãy bỏ comment đoạn code dưới đây:
                    
                    setTimeout(() => {
                        const getSendButton = () => {
                            return document.querySelector('button[data-e2e="chat-send"]') ||
                                   document.querySelector('.tiktok-chat-send-btn') || 
                                   document.querySelector('svg[viewBox*="0 0 24 24"]')?.closest('button');
                        };
                        const sendBtn = getSendButton();
                        if (sendBtn) {
                            sendBtn.click();
                            console.log('🚀 [Extension] Đã tự động gửi tin nhắn!');
                        } else {
                            console.log('⚠️ [Extension] Không tìm thấy nút gửi, vui lòng nhấn Enter thủ công.');
                        }
                        
                        // Xóa storage
                        chrome.storage.local.remove(['targetUser', 'message', 'status']);
                    }, 1000);
                    */

                }, 1000); // Đợi 1 giây sau khi tìm thấy để ô chat khởi tạo ổn định
            }, 30, 500); // Thử tìm trong 15 giây
        }
    }
});
