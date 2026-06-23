console.log('🤖 [Extension] TikTok Content Script đã được khởi tạo!');

// Biến cờ ngăn chặn việc thực thi nhiều lần cùng lúc
let isProcessingProfile = false;
let isProcessingChat = false;
let mainInterval = null;

// Hàm tìm nút Nhắn tin chính xác trên trang cá nhân của khách hàng
function getChatButton(targetUser) {
    const profilePath = `/@${targetUser.toLowerCase().trim()}`;
    
    // 1. Selector tối ưu: Thẻ <a> có href="/@username" chứa nút <button> bên trong
    let btn = document.querySelector(`a[href="${profilePath}"] button`) ||
              document.querySelector(`a[href="${profilePath}"] div[role="button"]`) ||
              document.querySelector(`a[href="${profilePath}"]`);
              
    if (btn) {
        console.log('👉 [Extension] Tìm thấy nút Nhắn tin đích danh qua href profile:', btn);
        return btn;
    }

    // 2. Dự phòng: Tìm kiếm mềm dẻo hơn nếu URL chứa query parameter hoặc viết hoa khác thường
    const allLinks = document.querySelectorAll('a');
    for (const a of allLinks) {
        const href = a.getAttribute('href');
        if (href && href.toLowerCase().includes(profilePath)) {
            const innerBtn = a.querySelector('button') || a.querySelector('div[role="button"]') || a;
            console.log('👉 [Extension] Tìm thấy nút Nhắn tin dự phòng qua href tương đồng:', innerBtn);
            return innerBtn;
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
                        console.log('🎯 [Extension] Chuẩn bị click vào nút Nhắn tin...');
                        
                        // Cập nhật trạng thái trong storage sang pending_chat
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
