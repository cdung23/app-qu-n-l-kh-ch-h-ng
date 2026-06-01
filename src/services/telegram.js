import dotenv from 'dotenv';

dotenv.config();

/**
 * Gửi thông báo lead mới về điện thoại qua Telegram Bot
 * @param {Object} leadData - { nickname, uniqueId, room, comment, ticker, profileLink, timeStr }
 * @param {string} advice - Nhận định gợi ý từ AI
 */
export async function sendTelegramAlert(leadData, advice) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;

    if (!token || !chatId) {
        console.log('ℹ️ Telegram Bot chưa được cấu hình. Bỏ qua gửi thông báo về điện thoại.');
        return false;
    }

    // Soạn tin nhắn định dạng HTML chuyên nghiệp, dễ đọc
    const message = `🔔 <b>PHÁT HIỆN KHÁCH TIỀN NĂNG</b>
━━━━━━━━━━━━━━━━━━
📺 <b>Phòng quét:</b> @${leadData.room}
👤 <b>Khách hàng:</b> ${leadData.nickname}
🆔 <b>TikTok ID:</b> @${leadData.uniqueId}
📈 <b>Mã quan tâm:</b> #${leadData.ticker.toUpperCase()}
💬 <b>Câu hỏi:</b> "<i>${leadData.comment}</i>"

🤖 <b>GỢI Ý TỪ DŨNG SSI:</b>
${advice}

━━━━━━━━━━━━━━━━━━
💬 <a href="https://www.tiktok.com/@${leadData.uniqueId}"><b>[NHẤN VÀO ĐÂY ĐỂ VÀO CHAT TIKTOK]</b></a>`;

    try {
        const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                chat_id: chatId,
                text: message,
                parse_mode: 'HTML',
                disable_web_page_preview: true // Không hiển thị ảnh preview link TikTok để tin nhắn gọn gàng
            })
        });

        const data = await response.json();
        if (data.ok) {
            console.log(`🚀 [Telegram] Đã gửi thông báo lead của @${leadData.uniqueId} thành công.`);
            return true;
        } else {
            console.error('❌ Lỗi phản hồi từ Telegram API:', data.description);
            return false;
        }
    } catch (error) {
        console.error('❌ Lỗi gửi tin nhắn qua Telegram:', error.message);
        return false;
    }
}
