console.log('🤖 [Extension] TikTok Content Script đã được khởi tạo!');

// Biến cờ ngăn chặn việc thực thi nhiều lần cùng lúc
let isProcessingProfile = false;
let isProcessingChat = false;
let mainInterval = null;

// Hàm tìm nút Nhắn tin chính xác trên trang cá nhân của khách hàng
function getChatButton(targetUser) {
    console.log('🔍 [Extension] Đang tìm kiếm nút Nhắn tin...');

    // 1. Thử tìm bằng data-e2e selector đặc trưng của TikTok
    let btn = document.querySelector('[data-e2e="user-chat"]') || 
              document.querySelector('[data-e2e="chat-icon"]') ||
              document.querySelector('[data-e2e="message-btn"]');
    
    if (btn) {
        console.log('👉 [Extension] Tìm thấy nút Nhắn tin qua data-e2e selector:', btn);
        return btn;
    }

    // 2. Tìm tất cả các thẻ button chứa chính xác từ khóa (để loại trừ hoàn toàn thẻ link menu a ở sidebar)
    const buttons = document.querySelectorAll('button');
    for (const b of buttons) {
        // Loại trừ nút ở sidebar để tuyệt đối an toàn
        if (b.closest('aside') || b.closest('[data-e2e="sidebar"]') || b.closest('[class*="sidebar"]')) {
            continue;
        }
        
        const text = b.innerText ? b.innerText.toLowerCase().trim() : '';
        if (text === 'tin nhắn' || text === 'nhắn tin' || text === 'message' || text === 'chat') {
            console.log('👉 [Extension] Tìm thấy nút Nhắn tin qua thẻ button chứa chữ:', text);
            return b;
        }
    }

    // 3. Dự phòng 2: Tìm div có vai trò là button chứa chính xác từ khóa
    const divButtons = document.querySelectorAll('div[role="button"]');
    for (const d of divButtons) {
        if (d.closest('aside') || d.closest('[data-e2e="sidebar"]') || d.closest('[class*="sidebar"]')) {
            continue;
        }
        
        const text = d.innerText ? d.innerText.toLowerCase().trim() : '';
        if (text === 'tin nhắn' || text === 'nhắn tin' || text === 'message' || text === 'chat') {
            console.log('👉 [Extension] Tìm thấy nút Nhắn tin dự phòng qua thẻ div[role="button"]:', text);
            return d;
        }
    }
    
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
        // Kiểm tra xem context của Extension có còn hiệu lực không
        if (!chrome.runtime || !chrome.runtime.id) {
            if (mainInterval) {
                clearInterval(mainInterval);
            }
            return;
        }

        chrome.storage.local.get(['targetUser', 'message', 'status'], (data) => {
            if (chrome.runtime.lastError) {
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
                    const btn = getChatButton(data.targetUser);
                    if (btn) {
                        isProcessingProfile = true;
                        console.log('🎯 [Extension] Chuẩn bị click vào nút Nhắn tin trên trang cá nhân...');
                        
                        // Cập nhật trạng thái trong storage sang pending_chat
                        chrome.storage.local.set({ status: 'pending_chat' }, () => {
                            // TikTok bọc nút Nhắn tin trong thẻ <a> có href="/@username" (trùng link Avatar/Story).
                            // Khi giả lập click bằng JS, trình duyệt có thể kích hoạt hành vi mặc định của thẻ <a> gây mở Story/Video.
                            // Giải pháp: Xóa tạm thời href của thẻ <a> cha trước khi click để chặn tuyệt đối việc mở video/story.
                            const aParent = btn.closest('a');
                            let originalHref = '';
                            if (aParent) {
                                originalHref = aParent.getAttribute('href');
                                aParent.removeAttribute('href');
                                console.log('🧹 [Extension] Đã tạm thời xóa href của thẻ a cha để tránh mở Story/Video:', originalHref);
                            }

                            // Thực hiện click vào nút Nhắn tin thực tế
                            btn.click();
                            
                            // Khôi phục lại href của thẻ <a> sau 1 giây
                            if (aParent && originalHref) {
                                setTimeout(() => {
                                    aParent.setAttribute('href', originalHref);
                                    isProcessingProfile = false;
                                    console.log('🔄 [Extension] Đã khôi phục href của thẻ a cha.');
                                }, 1000);
                            } else {
                                setTimeout(() => { isProcessingProfile = false; }, 3000);
                            }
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
                            
                            // Sử dụng document.execCommand để chèn văn bản kích hoạt React state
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
        if (mainInterval) {
            clearInterval(mainInterval);
        }
    }
}

// Chạy kiểm tra ngay khi load script
checkStorageAndExecute();

// Chạy định kỳ mỗi 1 giây để tự động bắt kịp thay đổi URL do chuyển trang nội bộ (SPA) của TikTok
mainInterval = setInterval(checkStorageAndExecute, 1000);
