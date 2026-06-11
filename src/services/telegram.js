import dotenv from 'dotenv';

dotenv.config();

/**
 * Hàm escape ký tự đặc biệt tránh lỗi parse HTML của Telegram
 */
export function escapeHtml(text) {
    if (!text) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * Xây dựng nội dung tin nhắn HTML gửi Telegram
 */
export function buildTelegramMessageText(leadData, adviceText, isSent = false) {
    const safeNickname = escapeHtml(leadData.nickname);
    const safeComment = escapeHtml(leadData.comment);
    const safeAdvice = escapeHtml(adviceText);
    
    let scoreIcon = '🟡 ẤM';
    if (leadData.leadScore === 'NÓNG' || leadData.leadScore === 'HOT') scoreIcon = '🔴 NÓNG (Ưu tiên cao!)';
    else if (leadData.leadScore === 'LẠNH' || leadData.leadScore === 'COLD') scoreIcon = '🔵 LẠNH';

    const statusLine = isSent 
        ? `\n━━━━━━━━━━━━━━━━━━\n✅ <b>Trạng thái: Đã nhắn khách thành công</b>` 
        : '';

    return `🔔 <b>PHÁT HIỆN KHÁCH TIỀN NĂNG</b> [${scoreIcon}]
━━━━━━━━━━━━━━━━━━
📺 <b>Phòng quét:</b> @${leadData.room}
👤 <b>Khách hàng:</b> ${safeNickname}
🆔 <b>TikTok ID:</b> @${leadData.uniqueId}
📈 <b>Mã quan tâm:</b> #${leadData.ticker.toUpperCase()}
💬 <b>Câu hỏi:</b> "<i>${safeComment}</i>"

🤖 <b>GỢI Ý TỪ DŨNG SSI:</b>
${safeAdvice}${statusLine}

━━━━━━━━━━━━━━━━━━
💬 <a href="https://www.tiktok.com/@${leadData.uniqueId}"><b>[NHẤN VÀO ĐÂY ĐỂ VÀO CHAT TIKTOK]</b></a>`;
}

/**
 * Trả về cấu trúc nút bấm Inline Keyboard dưới tin nhắn Telegram
 */
export function getTelegramInlineKeyboard(leadId, isSent = false) {
    if (isSent) {
        return {
            inline_keyboard: [
                [
                    { text: "✅ Đã nhắn khách thành công", callback_data: "none" }
                ]
            ]
        };
    }
    return {
        inline_keyboard: [
            [
                { text: "🔄 Sinh lại AI", callback_data: `regen_${leadId}` },
                { text: "✅ Đã nhắn khách", callback_data: `status_sent_${leadId}` }
            ],
            [
                { text: "🆕 Mua mới", callback_data: `scen_buy_${leadId}` },
                { text: "📌 Kẹt hàng", callback_data: `scen_hold_${leadId}` },
                { text: "🔄 Cơ cấu", callback_data: `scen_struct_${leadId}` }
            ]
        ]
    };
}

/**
 * Gửi thông báo lead mới về điện thoại qua Telegram Bot kèm Inline Keyboard
 */
export async function sendTelegramAlert(leadData, advice) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;

    if (!token || !chatId) {
        console.log('ℹ️ Telegram Bot chưa được cấu hình. Bỏ qua gửi thông báo về điện thoại.');
        return false;
    }

    const message = buildTelegramMessageText(leadData, advice, false);
    const replyMarkup = getTelegramInlineKeyboard(leadData.id, false);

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
                disable_web_page_preview: true,
                reply_markup: replyMarkup
            })
        });

        const data = await response.json();
        if (data.ok) {
            console.log(`🚀 [Telegram] Đã gửi thông báo lead của @${leadData.uniqueId} thành công.`);
            return { messageId: data.result.message_id, chatId: data.result.chat.id };
        } else {
            console.error('❌ Lỗi phản hồi từ Telegram API:', data.description);
            return false;
        }
    } catch (error) {
        console.error('❌ Lỗi gửi tin nhắn qua Telegram:', error.message);
        return false;
    }
}

/**
 * Sửa tin nhắn đã gửi trên Telegram
 */
export async function editTelegramMessage(chatId, messageId, newText, replyMarkup = null) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token || !chatId || !messageId) return false;

    try {
        const body = {
            chat_id: chatId,
            message_id: messageId,
            text: newText,
            parse_mode: 'HTML',
            disable_web_page_preview: true
        };
        if (replyMarkup) {
            body.reply_markup = replyMarkup;
        }

        const response = await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
        });

        const data = await response.json();
        if (!data.ok) {
            console.error('❌ Lỗi editMessageText từ Telegram API:', data.description);
        }
        return data.ok;
    } catch (error) {
        console.error('❌ Lỗi sửa tin nhắn Telegram:', error.message);
        return false;
    }
}

/**
 * Trả lời Callback Query từ Telegram (để tắt trạng thái "đang tải" trên nút bấm)
 */
export async function answerCallbackQuery(callbackQueryId, text = '') {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token || !callbackQueryId) return false;

    try {
        const response = await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                callback_query_id: callbackQueryId,
                text: text
            })
        });
        const data = await response.json();
        return data.ok;
    } catch (error) {
        console.error('❌ Lỗi phản hồi Callback Query:', error.message);
        return false;
    }
}

/**
 * Gửi tin nhắn văn bản thông thường cho người dùng qua Telegram Bot
 */
export async function sendTelegramTextMessage(chatId, text) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token || !chatId) return false;

    try {
        const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                chat_id: chatId,
                text: text,
                parse_mode: 'HTML'
            })
        });

        const data = await response.json();
        return data.ok;
    } catch (error) {
        console.error('❌ Lỗi gửi tin nhắn văn bản qua Telegram:', error.message);
        return false;
    }
}
