async function test() {
    console.log('📡 Đang gửi request giả lập tới Render Webhook...');
    try {
        const response = await fetch('https://tiktok-live-advisor.onrender.com/telegram-webhook', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                update_id: 123456,
                message: {
                    message_id: 7777,
                    from: { id: 8936927867, is_bot: false, first_name: 'User Test' },
                    chat: { id: 8936927867, type: 'private' },
                    text: 'https://www.tiktok.com/@test_user_99'
                }
            })
        });
        console.log('Status Code:', response.status);
        const text = await response.text();
        console.log('Phản hồi từ Server:', text);
    } catch (e) {
        console.error('Lỗi kết nối tới Render:', e.message);
    }
}
test();
