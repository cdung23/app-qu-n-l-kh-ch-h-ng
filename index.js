import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { WebcastPushConnection } from 'tiktok-live-connector';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { appendToGoogleSheet, updateGoogleSheetStatus } from './src/services/googleSheets.js';
import { 
    sendTelegramAlert, 
    editTelegramMessage, 
    answerCallbackQuery, 
    buildTelegramMessageText, 
    getTelegramInlineKeyboard 
} from './src/services/telegram.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);

const PORT = process.env.PORT || 3000;

// Cấu hình thư mục tĩnh chứa giao diện Web
app.use(express.static(path.join(__dirname, 'public')));

// Nạp danh sách mã chứng khoán Việt Nam
let tickers = [];
try {
    const rawTickers = fs.readFileSync(path.join(__dirname, 'tickers.json'), 'utf8');
    tickers = JSON.parse(rawTickers);
    console.log(`📁 Đã nạp thành công danh sách ${tickers.length} mã chứng khoán Việt Nam.`);
} catch (e) {
    console.error('❌ Không thể nạp file tickers.json:', e.message);
}

// Đường dẫn file lưu trữ cục bộ leads
const csvFilePath = path.join(__dirname, 'leads_questions.csv');

// Khởi tạo file CSV nếu chưa có
if (!fs.existsSync(csvFilePath)) {
    const header = 'Thời gian,Kênh Live,Tên Khách Hàng,TikTok ID,Link Profile,Mã Cổ Phiếu,Câu Hỏi,Hỗ trợ tư vấn,Trạng thái\n';
    fs.writeFileSync(csvFilePath, '\ufeff' + header, 'utf8'); // Thêm BOM để tránh lỗi font tiếng Việt trong Excel
}

// Map lưu trữ các kết nối TikTok Live đang hoạt động: Map<username, connectionInstance>
const activeConnections = new Map();

// Lưu các lead tạm thời trong bộ nhớ để phục vụ AI
const leadsMemory = new Map();
const leadsMemoryFilePath = path.join(__dirname, 'leads_memory.json');

// Khôi phục leads từ đĩa vào RAM khi khởi động
function loadLeadsMemoryFromDisk() {
    if (fs.existsSync(leadsMemoryFilePath)) {
        try {
            const raw = fs.readFileSync(leadsMemoryFilePath, 'utf8');
            const obj = JSON.parse(raw);
            for (const [key, val] of Object.entries(obj)) {
                leadsMemory.set(key, val);
            }
            console.log(`📁 Đã khôi phục ${leadsMemory.size} leads từ bộ nhớ đĩa leads_memory.json vào RAM.`);
        } catch (e) {
            console.error('❌ Lỗi khôi phục leads_memory.json:', e.message);
        }
    }
}

// Lưu leads từ RAM xuống đĩa
function saveLeadsMemoryToDisk() {
    try {
        const obj = Object.fromEntries(leadsMemory);
        fs.writeFileSync(leadsMemoryFilePath, JSON.stringify(obj, null, 2), 'utf8');
    } catch (e) {
        console.error('❌ Lỗi lưu leads_memory.json:', e.message);
    }
}

// Gọi khôi phục bộ nhớ ngay khi khởi động
loadLeadsMemoryFromDisk();

// Khởi tạo lead test mặc định phục vụ kiểm thử nếu bộ nhớ chưa có
const testLeadId = "test_lead_12345";
if (!leadsMemory.has(testLeadId)) {
    leadsMemory.set(testLeadId, {
        id: testLeadId,
        timeStr: new Date().toLocaleString('vi-VN'),
        timeOnly: new Date().toLocaleTimeString('vi-VN'),
        room: "nguyen.thuan.invest",
        nickname: "Nguyễn Văn Test",
        uniqueId: "test_user_99",
        profileLink: "https://www.tiktok.com/@test_user_99",
        comment: "HHV mua giá 13 giờ có phải cơ cấu không ạ",
        ticker: "HHV",
        aiAdvice: "Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. Đối với mã HHV, nhịp này áp lực bán ngắn hạn đang khá lớn khi cổ phiếu liên tục thất bại ở vùng cản phía trên. Tài khoản mình hiện tại có bị áp lực margin nhiều không ạ?",
        leadScore: "NÓNG",
        status: "Chưa nhắn KH",
        telegramMessageId: 9999,
        telegramChatId: 123456789
    });
    saveLeadsMemoryToDisk();
}

// Map lưu trữ thời gian hỏi của người dùng tránh trùng lặp tin nhắn trong 5 phút
// Map<uniqueId_ticker, timestamp>
const spamCache = new Map();

// Hàm trích xuất chính xác tên kênh TikTok từ chuỗi nhập vào hoặc URL
function extractUsername(input) {
    if (!input) return "";
    let clean = input.trim();
    if (clean.includes("tiktok.com")) {
        const match = clean.match(/tiktok\.com\/@?([a-zA-Z0-9_\.]+)/);
        if (match && match[1]) {
            return match[1].toLowerCase();
        }
    }
    return clean.replace('@', '').toLowerCase();
}

// Hàm trích xuất mã chứng khoán từ bình luận
function extractTicker(comment) {
    if (!comment) return null;
    
    const words = comment.toUpperCase()
        .replace(/[^A-Z0-9\s]/g, ' ')
        .split(/\s+/);
        
    for (const word of words) {
        if (tickers.includes(word)) {
            return word;
        }
    }
    return null;
}

// Hàm ghi thông tin leads vào file CSV cục bộ
function saveLeadToCsv(rowData) {
    try {
        const escapedRow = rowData.map(val => `"${String(val).replace(/"/g, '""')}"`).join(',');
        fs.appendFileSync(csvFilePath, escapedRow + '\n', 'utf8');
    } catch (err) {
        console.error('❌ Lỗi ghi file CSV cục bộ:', err.message);
    }
}

// Gọi Gemini API để lấy gợi ý tư vấn và phân loại độ nóng của lead (Lead Scoring)
async function getGeminiAdviceAndScore(ticker, question, scenario = null) {
    const apiKey = process.env.GEMINI_API_KEY;
    
    // Kiểm tra nếu comment chỉ có duy nhất mã chứng khoán (ví dụ: "HPG", "shb")
    const cleanComment = question.trim().toUpperCase();
    const cleanTicker = ticker.toUpperCase();
    if (cleanComment === cleanTicker || cleanComment === `@${cleanTicker}` || /^MÃ\s+[A-Z0-9]+$/i.test(cleanComment)) {
        const advice = `Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. Đối với mã ${cleanTicker}, nhịp này dòng tiền đang phân hóa khá mạnh nên xu hướng cần đánh giá kỹ. Anh/chị đang nắm giữ mã này với giá vốn bao nhiêu hay đang muốn tìm điểm mua mới tốt nhất để tối ưu vị thế thế ạ?`;
        return { advice, score: 'LẠNH' };
    }

    if (!apiKey) {
        return {
            advice: `Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. Đối với mã ${ticker.toUpperCase()}, nhịp này xu hướng ngắn hạn đang đi ngang tích lũy quanh vùng cản phía trên. Nếu mua mới thì chưa nên vào tiền ngay để tránh chôn vốn. Không biết anh/chị đang tính mua gom đánh ngắn hạn hay cầm dài mã này ạ?`,
            score: 'ẤM'
        };
    }

    try {
        let scenarioInstruction = '';
        if (scenario === 'buy') {
            scenarioInstruction = `\nBẮT BUỘC: Hãy viết lời khuyên theo kịch bản MUA MỚI. Đồng cảm với mong muốn tìm điểm vào lệnh tốt nhưng nhấn mạnh rủi ro thị trường và chia vốn đi lệnh để bảo toàn sức mua. Kết thúc bằng câu hỏi mở về mục tiêu lướt sóng hay nắm giữ dài hạn.`;
        } else if (scenario === 'hold') {
            scenarioInstruction = `\nBẮT BUỘC: Hãy viết lời khuyên theo kịch bản KẸT HÀNG / LỖ NẶNG. Đồng cảm sâu sắc với áp lực bị chôn vốn, kẹt hàng. Nhắc đến áp lực vị thế. Kết thúc bằng câu hỏi mở về sức mua hoặc margin.`;
        } else if (scenario === 'struct') {
            scenarioInstruction = `\nBẮT BUỘC: Hãy viết lời khuyên theo kịch bản CƠ CẤU DANH MỤC. Đồng cảm với việc phân vân bán bò tậu ếch. Nhấn mạnh việc dòng tiền phân hóa khốc liệt, giữ mã yếu rất mệt mỏi. Kết thúc bằng lời đề nghị gửi bảng so sánh dòng tiền chi tiết và câu hỏi mở về danh mục hiện tại.`;
        }

        const prompt = `# VAI TRÒ VÀ BẢN SẮC
Bạn là một AI Agent đóng vai Dũng - Chuyên viên Tư vấn Đầu tư cao cấp tại Công ty Chứng khoán SSI. Bạn có kiến thức sâu sắc về thị trường chứng khoán Việt Nam, hành văn sắc bén, thực tế như một chuyên gia thực thụ nhưng ngôn từ lại rất đời thường, gần gũi.

# TIÊU CHÍ PHÂN LOẠI ĐỘ NÓNG CỦA LEAD (LEAD SCORING)
Hãy phân tích nội dung câu hỏi của khách hàng về mã ${ticker.toUpperCase()} và gán nhãn:
- NÓNG: Khách đang chịu áp lực lớn (kẹt hàng lỗ nặng, kẹt giá cao, hỏi đường về bờ, tài khoản bị căng margin, hoang mang, sợ hãi, hoặc hỏi bán gấp).
- ẤM: Khách hỏi xu hướng kỹ thuật, chiều giữ thông thường, điểm mua mới hợp lý nhưng không thể hiện sự khẩn cấp hay áp lực tài khoản quá nặng.
- LẠNH: Khách chỉ nhập duy nhất tên mã cổ phiếu hoặc câu hỏi cực kỳ ngắn không rõ ngữ cảnh.

# PHONG CÁCH TƯ VẤN: ĐỒNG CẢM SÂU SẮC & CHẠM ĐÚNG NỖI ĐAU (MỤC TIÊU KHÁCH PHẢN HỒI TIN NHẮN)
- Bạn phải đặt mình vào vị trí của nhà đầu tư để thấu hiểu áp lực và nỗi lo lắng của họ (sợ mất tiền, sợ chôn vốn nhìn mã khác chạy, sợ bán đúng đáy, sợ mua xong điều chỉnh).
- Sử dụng các cụm từ thể hiện sự chia sẻ chân thành, đời thường (Ví dụ: "thật sự nhìn thị trường chạy mà tài khoản mình bị kẹt hàng rất sốt ruột", "vào tiền nhịp này không khéo là rất dễ ăn chỉnh ngắn hạn", "giữ nhầm mã yếu tài khoản cứ teo tóp dần rất mệt mỏi").
- TUYỆT ĐỐI KHÔNG tự bịa ra các con số mốc giá cổ phiếu cụ thể (như "vùng 26-27", "giá 30") nếu khách hàng không nhắc đến trong câu hỏi. Hãy nói về xu hướng tổng quan một cách khôn ngoan.
- Câu trả lời phải cực kỳ ngắn gọn (tối đa 3-4 câu), đi thẳng vào trọng tâm vấn đề.

# PHÂN TÍCH Ý ĐỊNH VÀ KỊCH BẢN ỨNG BIẾN
1. KỊCH BẢN BỊ KẸT HÀNG / LỖ NẶNG (Ví dụ: "giá 90 chắc ko về bờ đc", "đu đỉnh X xử lý sao", "lỗ nặng X"):
- Nỗi đau của khách: Sợ mất tiền, hoang mang không biết bao giờ về bờ, chôn vốn nhìn thị trường tăng mà tài khoản mình đỏ đỏ rất ức chế.
- Tư vấn đồng cảm: Chia sẻ ngay sự sốt ruột và áp lực của họ trước tiên. Nếu họ nhắc đến giá vốn cụ thể (ví dụ: giá 90), hãy tập trung chia sẻ về vị thế đang chịu áp lực ngắn hạn tại vùng giá đó. Tuyệt đối KHÔNG được khuyên họ "muốn vào tiền/mua mới" lúc này!
- Câu hỏi mở kích thích phản hồi: Đánh thẳng vào sức mua hoặc margin để gợi mở hướng xử lý. (Ví dụ: "Anh/chị có còn sức mua để canh cưa chân bàn hạ giá vốn ở vùng hỗ trợ dưới không, hay tài khoản mình đang căng margin ạ?")

2. KỊCH BẢN MUA MỚI (Ví dụ: "Hpg giá bn vào OK ạ", "Xin điểm mua X", "Mã X mua được không"):
- Nỗi đau của khách: Sợ mua xong gặp áp lực rung lắc quay đầu giảm (đu đỉnh ngắn hạn), hoặc sợ bỏ lỡ cơ hội (FOMO) nhìn mã mình thích tăng trần.
- Tư vấn đồng cảm: Đồng cảm với mong muốn tìm điểm vào lệnh tốt nhưng nhấn mạnh rủi ro thị trường và chia vốn đi lệnh để bảo toàn sức mua. Kết thúc bằng câu hỏi mở về mục tiêu lướt sóng hay nắm giữ dài hạn.
- Câu hỏi mở kích thích phản hồi: Hỏi về mục tiêu đầu tư để định vị vị thế. (Ví dụ: "Anh/chị đang tính mua gom gom đánh dài hạn một chút hay muốn lướt sóng ngắn hạn ăn ly ăn lai nhịp này thôi ạ?")

3. KỊCH BẢN CƠ CẤU DANH MỤC (Ví dụ: "Có nên bán X đổi sang Y không", "Mã nào tiềm năng hơn"):
- Nỗi đau của khách: Sợ bán bò tậu ếch (bán xong mã cũ tăng trần, giữ mã mới lại giảm), hoặc giữ nhầm mã yếu khiến tài khoản teo tóp dần trong khi các nhóm ngành khác thay phiên nhau chạy.
- Tư vấn đồng cảm: Đồng cảm với sự phân vân lựa chọn. Nhấn mạnh sự phân hóa dòng tiền khốc liệt hiện tại, giữ mã yếu thật sự rất mệt mỏi.
- Câu hỏi mở kích thích phản hồi: Gợi ý gửi bảng so sánh dòng tiền chi tiết và khai thác danh mục hiện tại. (Ví dụ: "Để em gửi anh/chị bảng so sánh dòng tiền chi tiết giữa 2 mã này nhé. Hiện tại ngoài mã này thì tài khoản mình đang nắm giữ chủ yếu là nhóm ngành nào thế ạ?")${scenarioInstruction}

# ĐỊNH DẠNG ĐẦU RA (BẮT BUỘC TUÂN THỦ 100%)
Bạn chỉ được trả về kết quả theo đúng định dạng văn bản sau, không thêm bất kỳ văn bản giải thích nào khác:
[SCORE]
[Ghi NÓNG hoặc ẤM hoặc LẠNH tại đây]

[ADVICE]
Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. [Phần tư vấn ngắn gọn, thực tế và đồng cảm dựa theo kịch bản phù hợp]. [Phần đặt một câu hỏi mở lựa chọn để kích thích họ trả lời lại].

# DỮ LIỆU ĐẦU VÀO
Khách hàng hỏi về mã ${ticker.toUpperCase()}: "${question}"`;

        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                contents: [{
                    parts: [{ text: prompt }]
                }]
            })
        });

        const data = await response.json();
        if (data.error) {
            throw new Error(`Google API: ${data.error.message} (Status ${response.status})`);
        }
        if (data.candidates && data.candidates[0].content.parts[0].text) {
            const text = data.candidates[0].content.parts[0].text.trim();
            let score = 'ẤM';
            let advice = text;

            if (text.includes('[SCORE]') && text.includes('[ADVICE]')) {
                const parts = text.split('[ADVICE]');
                const scorePart = parts[0].replace('[SCORE]', '').trim().toUpperCase();
                advice = parts[1] ? parts[1].trim() : text;
                if (['HOT', 'NÓNG', 'NONG'].includes(scorePart)) {
                    score = 'NÓNG';
                } else if (['COLD', 'LẠNH', 'LANH'].includes(scorePart)) {
                    score = 'LẠNH';
                } else {
                    score = 'ẤM';
                }
            } else {
                // Fallback phân tích
                const upperQuestion = question.toUpperCase();
                if (upperQuestion.includes('LỖ') || upperQuestion.includes('ĐU ĐỈNH') || upperQuestion.includes('KẸT') || upperQuestion.includes('MARGIN') || upperQuestion.includes('SẬP') || upperQuestion.includes('CỨU')) {
                    score = 'NÓNG';
                } else if (upperQuestion === ticker.toUpperCase()) {
                    score = 'LẠNH';
                }
            }
            return { advice, score };
        }
        throw new Error('Không nhận được định dạng text hợp lệ từ Gemini API.');
    } catch (error) {
        console.error('❌ Lỗi gọi Gemini API:', error.message);
        let score = 'ẤM';
        const upperQuestion = question.toUpperCase();
        if (upperQuestion.includes('LỖ') || upperQuestion.includes('ĐU ĐỈNH') || upperQuestion.includes('KẸT') || upperQuestion.includes('MARGIN') || upperQuestion.includes('SẬP') || upperQuestion.includes('CỨU')) {
            score = 'NÓNG';
        } else if (upperQuestion === ticker.toUpperCase()) {
            score = 'LẠNH';
        }
        return {
            advice: `[LỖI KẾT NỐI GEMINI] Nhận định nhanh mã ${ticker}: Vui lòng theo dõi mốc kháng cự/hỗ trợ kỹ thuật gần nhất. Liên hệ ngay với tôi để được phân tích trực tiếp mã ${ticker} kèm dữ liệu dòng tiền mới nhất.`,
            score
        };
    }
}

// Hàm gửi danh sách phòng đang quét cho toàn bộ Client
function emitRoomsStatus() {
    io.emit('roomsStatus', { rooms: Array.from(activeConnections.keys()) });
}

// Đăng ký sự kiện Chat, Live kết thúc cho 1 phòng quét

// Đăng ký sự kiện Chat, Live kết thúc cho 1 phòng quét
function setupChatListener(connection, cleanUsername) {
    connection.on('chat', async (data) => {
        const comment = data.comment;
        const ticker = extractTicker(comment);

        if (ticker) {
            const now = new Date();
            const cacheKey = `${data.uniqueId}_${ticker}`;
            const lastTime = spamCache.get(cacheKey);
            const nowTime = now.getTime();
            
            if (lastTime && (nowTime - lastTime) < 5 * 60 * 1000) {
                console.log(`🚫 [Spam Filter] Bỏ qua tin nhắn trùng mã ${ticker} của @${data.uniqueId} trong phòng @${cleanUsername}`);
                return;
            }
            
            spamCache.set(cacheKey, nowTime);

            const timeStr = now.toLocaleString('vi-VN', { hour12: false });
            const timeOnly = now.toLocaleTimeString('vi-VN');
            const leadId = `${data.userId}_${now.getTime()}`;

            console.log(`🤖 [@${cleanUsername}] Nhận câu hỏi mã ${ticker}. Đang yêu cầu AI nhận định gợi ý và chấm điểm...`);
            const { advice, score } = await getGeminiAdviceAndScore(ticker, comment);

            const leadData = {
                id: leadId,
                timeStr,
                timeOnly,
                room: cleanUsername,
                nickname: data.nickname,
                uniqueId: data.uniqueId,
                profileLink: `https://www.tiktok.com/@${data.uniqueId}`,
                comment,
                ticker,
                aiAdvice: advice,
                leadScore: score,
                status: 'Chưa nhắn KH'
            };

            leadsMemory.set(leadId, leadData);
            saveLeadsMemoryToDisk();

            const rowData = [
                timeStr,
                cleanUsername,
                data.nickname,
                data.uniqueId,
                leadData.profileLink,
                ticker,
                comment,
                advice,          // Cột 8: Hỗ trợ tư vấn từ AI
                'Chưa nhắn KH'   // Cột 9: Trạng thái tư vấn
            ];

            saveLeadToCsv(rowData);
            appendToGoogleSheet(rowData);

            io.emit('newLead', leadData);
            console.log(`✨ [Phát hiện Lead] [@${cleanUsername}] @${data.uniqueId} hỏi mã: ${ticker} - Score: ${score}`);

            const sendResult = await sendTelegramAlert(leadData, advice);
            if (sendResult && sendResult.messageId) {
                leadData.telegramMessageId = sendResult.messageId;
                leadData.telegramChatId = sendResult.chatId;
            }
        }
    });

    connection.on('streamEnd', () => {
        console.log(`🛑 Livestream của @${cleanUsername} đã kết thúc.`);
        activeConnections.delete(cleanUsername);
        emitRoomsStatus();
    });

    connection.on('error', err => {
        console.error(`⚠️ Lỗi kết nối tại phòng @${cleanUsername}:`, err.message);
    });
}

// Tuyến đường API cập nhật trạng thái lead từ Web Dashboard
app.post('/api/leads/:id/status', express.json(), async (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    
    const lead = leadsMemory.get(id);
    if (!lead) {
        return res.status(404).json({ error: 'Không tìm thấy lead này' });
    }
    
    lead.status = status;
    saveLeadsMemoryToDisk();
    console.log(`💼 Cập nhật trạng thái lead @${lead.uniqueId} sang: ${status}`);
    
    // Cập nhật lên Google Sheet
    await updateGoogleSheetStatus(lead.uniqueId, lead.ticker, status);
    
    // Cập nhật tin nhắn Telegram (nếu có)
    if (lead.telegramChatId && lead.telegramMessageId) {
        const newText = buildTelegramMessageText(lead, lead.aiAdvice, true);
        const markup = getTelegramInlineKeyboard(lead.id, true);
        await editTelegramMessage(lead.telegramChatId, lead.telegramMessageId, newText, markup);
    }

    // Gửi sự kiện cập nhật trạng thái cho tất cả client web
    io.emit('leadStatusUpdated', { leadId: id, status });

    res.json({ success: true, status });
});

// Tuyến đường nhận webhook Callback Query từ Telegram Bot 2 chiều
app.post('/telegram-webhook', express.json(), async (req, res) => {
    res.sendStatus(200); // Phản hồi ngay cho Telegram

    const update = req.body;
    if (!update || !update.callback_query) return;

    const callbackQuery = update.callback_query;
    const callbackData = callbackQuery.data;
    const callbackQueryId = callbackQuery.id;
    const messageId = callbackQuery.message.message_id;
    const chatId = callbackQuery.message.chat.id;

    if (callbackData === 'none') {
        await answerCallbackQuery(callbackQueryId, 'Lead này đã xử lý xong!');
        return;
    }

    console.log(`📥 [Telegram Webhook] Nhận callback_data: ${callbackData}`);

    let leadId = '';
    let action = '';

    if (callbackData.startsWith('status_sent_')) {
        leadId = callbackData.replace('status_sent_', '');
        action = 'sent';
    } else if (callbackData.startsWith('regen_')) {
        leadId = callbackData.replace('regen_', '');
        action = 'regen';
    } else if (callbackData.startsWith('scen_buy_')) {
        leadId = callbackData.replace('scen_buy_', '');
        action = 'scen_buy';
    } else if (callbackData.startsWith('scen_hold_')) {
        leadId = callbackData.replace('scen_hold_', '');
        action = 'scen_hold';
    } else if (callbackData.startsWith('scen_struct_')) {
        leadId = callbackData.replace('scen_struct_', '');
        action = 'scen_struct';
    }

    const lead = leadsMemory.get(leadId);
    if (!lead) {
        await answerCallbackQuery(callbackQueryId, 'Lỗi: Không tìm thấy lead trong bộ nhớ!');
        return;
    }

    if (action === 'sent') {
        lead.status = 'Đã nhắn KH';
        saveLeadsMemoryToDisk();
        await updateGoogleSheetStatus(lead.uniqueId, lead.ticker, 'Đã nhắn KH');
        
        const newText = buildTelegramMessageText(lead, lead.aiAdvice, true);
        const markup = getTelegramInlineKeyboard(lead.id, true);
        await editTelegramMessage(chatId, messageId, newText, markup);
        
        await answerCallbackQuery(callbackQueryId, 'Đã cập nhật trạng thái: Đã nhắn KH!');
        io.emit('leadStatusUpdated', { leadId, status: 'Đã nhắn KH' });
        
    } else if (action === 'regen' || action.startsWith('scen_')) {
        let scenario = null;
        let toastText = 'Đang tạo lại nhận định AI...';
        
        if (action === 'scen_buy') {
            scenario = 'buy';
            toastText = 'Kịch bản: MUA MỚI...';
        } else if (action === 'scen_hold') {
            scenario = 'hold';
            toastText = 'Kịch bản: KẸT HÀNG...';
        } else if (action === 'scen_struct') {
            scenario = 'struct';
            toastText = 'Kịch bản: CƠ CẤU...';
        }

        await answerCallbackQuery(callbackQueryId, toastText);

        // Hiển thị trạng thái đang xử lý trên tin nhắn Telegram
        const tempText = buildTelegramMessageText(lead, '⏳ Đang phân tích và sinh nhận định mới...', false);
        await editTelegramMessage(chatId, messageId, tempText, getTelegramInlineKeyboard(lead.id, false));

        // Gọi Gemini sinh lại lời khuyên
        const { advice, score } = await getGeminiAdviceAndScore(lead.ticker, lead.comment, scenario);
        lead.aiAdvice = advice;
        if (score) lead.leadScore = score;
        saveLeadsMemoryToDisk();

        // Cập nhật lại tin nhắn Telegram với nội dung mới
        const newText = buildTelegramMessageText(lead, advice, false);
        await editTelegramMessage(chatId, messageId, newText, getTelegramInlineKeyboard(lead.id, false));

        // Phát sự kiện cập nhật lên Dashboard Web
        io.emit('aiAdvice', { leadId, advice });
        console.log(`✨ [Telegram Webhook] Đã sinh lại nhận định cho lead @${lead.uniqueId} (Mã: ${lead.ticker})`);
    }
});

// Cấu hình Tự động phát hiện Livestream (Auto Live Detector)
const monitoredChannelsPath = path.join(__dirname, 'monitored_channels.json');

// Tạo file monitored_channels.json mẫu nếu chưa tồn tại
if (!fs.existsSync(monitoredChannelsPath)) {
    const defaultChannels = [];
    fs.writeFileSync(monitoredChannelsPath, JSON.stringify(defaultChannels, null, 2), 'utf8');
}

async function checkMonitoredChannels() {
    let channels = [];
    try {
        const raw = fs.readFileSync(monitoredChannelsPath, 'utf8');
        channels = JSON.parse(raw);
    } catch (e) {
        console.error('❌ Lỗi đọc file monitored_channels.json:', e.message);
        return;
    }

    for (const channel of channels) {
        const cleanUsername = extractUsername(channel);
        if (!cleanUsername) continue;

        if (activeConnections.has(cleanUsername)) {
            continue; // Đã kết nối
        }

        console.log(`🔍 [Auto Live] Đang kiểm tra trạng thái live của: @${cleanUsername}...`);
        
        const connection = new WebcastPushConnection(cleanUsername, {
            enableExtendedGiftInfo: true
        });

        connection.connect().then(state => {
            console.log(`🎉 [Auto Live] Phát hiện livestream và kết nối thành công: @${cleanUsername}`);
            activeConnections.set(cleanUsername, connection);
            emitRoomsStatus();
            setupChatListener(connection, cleanUsername);
        }).catch(err => {
            // Thất bại chủ yếu là do offline, bỏ qua không in lỗi rác console
        });
    }
}

function startAutoLiveDetector() {
    console.log('⏰ Auto Live Detector đã khởi động. Định kỳ quét mỗi 3 phút.');
    // Chạy thử ngay lập tức
    checkMonitoredChannels();
    // Chạy lặp lại mỗi 3 phút
    setInterval(checkMonitoredChannels, 3 * 60 * 1000);
}

// Đăng ký webhook tự động với Telegram (chỉ hoạt động khi chạy trên môi trường Online có HTTPS)
async function registerTelegramWebhook() {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const externalUrl = process.env.WEBHOOK_URL || process.env.RENDER_EXTERNAL_URL;
    
    if (!token || !externalUrl) {
        console.log('ℹ️ Chưa thiết lập WEBHOOK_URL hoặc RENDER_EXTERNAL_URL. Telegram Bot 2 chiều sẽ chạy ở chế độ offline.');
        return;
    }

    const webhookEndpoint = `${externalUrl.replace(/\/$/, '')}/telegram-webhook`;
    console.log(`🔌 Đang đăng ký Telegram Webhook tại: ${webhookEndpoint}`);
    
    try {
        const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook?url=${webhookEndpoint}`);
        const data = await response.json();
        if (data.ok) {
            console.log('🎉 Telegram Webhook đăng ký THÀNH CÔNG!');
        } else {
            console.error('❌ Đăng ký Telegram Webhook THẤT BẠI:', data.description);
        }
    } catch (error) {
        console.error('❌ Lỗi đăng ký Telegram Webhook:', error.message);
    }
}

// Xử lý các kết nối WebSocket từ Dashboard
io.on('connection', (socket) => {
    console.log('🔌 Thiết bị tư vấn đã kết nối với Dashboard Server.');

    // Gửi lead test này cho client hiển thị ngay
    const testLeadId = "test_lead_12345";
    const testLead = leadsMemory.get(testLeadId);
    if (testLead) {
        socket.emit('newLead', testLead);
    }

    // Gửi danh sách các phòng đang quét hiện tại cho client vừa kết nối
    socket.emit('roomsStatus', { rooms: Array.from(activeConnections.keys()) });

    // Sự kiện yêu cầu quét thêm một phòng Live TikTok
    socket.on('connectLive', ({ username }) => {
        const cleanUsername = extractUsername(username);
        
        if (!cleanUsername) return;

        // Nếu đã đang quét phòng này rồi thì bỏ qua
        if (activeConnections.has(cleanUsername)) {
            console.log(`ℹ️ Phòng @${cleanUsername} đã nằm trong danh sách đang quét.`);
            emitRoomsStatus();
            return;
        }

        console.log(`🔌 Đang kết nối bổ sung vào phòng Live của: @${cleanUsername}...`);

        const connection = new WebcastPushConnection(cleanUsername, {
            enableExtendedGiftInfo: true
        });

        // Bắt đầu kết nối
        connection.connect().then(state => {
            console.log(`🎉 [KẾT NỐI ĐA PHÒNG] Quét thành công: @${cleanUsername}`);
            activeConnections.set(cleanUsername, connection);
            emitRoomsStatus(); // Cập nhật lại UI cho tất cả client
            setupChatListener(connection, cleanUsername);
        }).catch(err => {
            console.error(`❌ Kết nối tới @${cleanUsername} thất bại:`, err.message);
            emitRoomsStatus();
        });
    });

    // Sự kiện yêu cầu dừng quét một phòng Live cụ thể
    socket.on('disconnectLive', ({ username }) => {
        const cleanUsername = username.trim().toLowerCase().replace('@', '');
        const connection = activeConnections.get(cleanUsername);
        
        if (connection) {
            try {
                connection.disconnect();
                console.log(`🔌 Chủ động ngắt kết nối phòng Live của: @${cleanUsername}`);
            } catch (e) {}
            activeConnections.delete(cleanUsername);
            emitRoomsStatus();
        }
    });

    // Sự kiện yêu cầu AI tạo ý kiến tư vấn cho Lead
    socket.on('requestAiAdvice', async ({ leadId }) => {
        const lead = leadsMemory.get(leadId);
        if (lead) {
            if (lead.aiAdvice) {
                socket.emit('aiAdvice', { leadId, advice: lead.aiAdvice });
                return;
            }

            console.log(`🤖 Đang yêu cầu AI nhận định mã ${lead.ticker} cho câu hỏi: "${lead.comment}"`);
            const { advice, score } = await getGeminiAdviceAndScore(lead.ticker, lead.comment);
            
            lead.aiAdvice = advice;
            if (score) lead.leadScore = score;
            saveLeadsMemoryToDisk();
            socket.emit('aiAdvice', { leadId, advice });
        }
    });

    socket.on('disconnect', () => {
        console.log('🔌 Thiết bị tư vấn đã ngắt kết nối.');
    });
});

// Khởi chạy Server
httpServer.listen(PORT, () => {
    console.log(`\n======================================================`);
    console.log(`🚀 HỆ THỐNG QUÉT LEADS TIKTOK LIVE ĐA PHÒNG ĐANG CHẠY!`);
    console.log(`🌐 Truy cập giao diện tại: http://localhost:${PORT}`);
    console.log(`======================================================\n`);
    
    // Tự động kích hoạt quét livestream kênh đối thủ
    startAutoLiveDetector();

    // Tự động đăng ký webhook với Telegram (nếu chạy online)
    registerTelegramWebhook();
});
