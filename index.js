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
    getTelegramInlineKeyboard,
    sendTelegramTextMessage
} from './src/services/telegram.js';

dotenv.config();

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const dataConverter = require('tiktok-live-connector/dist/lib/_legacy/data-converter.js');

const originalSimplifyObject = dataConverter.simplifyObject;
dataConverter.simplifyObject = function(type, originalObject) {
    if (type === 'WebcastChatMessage' && originalObject.user) {
        const isPrivate = originalObject.user.secret === 1 || originalObject.user.secret === true;
        const res = originalSimplifyObject(type, originalObject);
        res.isPrivate = isPrivate;
        return res;
    }
    return originalSimplifyObject(type, originalObject);
};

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

// Map lưu trữ thời gian hỏi của người dùng tránh trùng lặp tin nhắn trong 5 phút
// Map<uniqueId_ticker, timestamp>
const spamCache = new Map();

// Set lưu trữ uniqueId của người dùng đã có lead trong phiên live hiện tại
// Định dạng: `${room}_${uniqueId}`
const sessionUserLeads = new Set();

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

// Phán đoán giới tính từ nickname TikTok
function detectGender(nickname) {
    if (!nickname) return 'anh/chị';
    const name = nickname.toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim();
    const femaleWords = ['chi', 'be', 'ga', 'linh', 'huong', 'mai', 'lan', 'thu', 'ngoc', 'trang', 'hang', 'hoa', 'thuy', 'nhung', 'oanh', 'phuong', 'loan', 'tuyet', 'hanh', 'thao', 'dieu', 'ly', 'na', 'thi', 'vy', 'hien', 'nhi', 'yen', 'my', 'khanh', 'tram', 'ngan', 'quynh', 'hong', 'xuan', 'nu', 'girl', 'co', 'ba', 'ms', 'miss'];
    const maleWords = ['anh', 'ong', 'bac', 'chu', 'trai', 'boy', 'bro', 'man', 'mr', 'sir', 'minh', 'hung', 'tuan', 'nam', 'duc', 'long', 'khoa', 'tai', 'phuc', 'dung', 'cuong', 'manh', 'kien', 'tien', 'quang', 'huy', 'hai', 'viet', 'lam', 'son', 'trung', 'dat', 'quan', 'binh', 'hieu', 'sang', 'phat', 'khang', 'bao', 'thinh', 'nhan'];
    const words = name.split(/\s+/);
    let f = 0, m = 0;
    for (const w of words) {
        if (femaleWords.includes(w)) f++;
        if (maleWords.includes(w)) m++;
    }
    if (f > m) return 'chị';
    if (m > f) return 'anh';
    return 'anh/chị';
}

// Gọi Gemini API để lấy gợi ý tư vấn và phân loại độ nóng của lead (Lead Scoring)
async function getGeminiAdviceAndScore(ticker, question, scenario = null, nickname = '') {
    const apiKey = process.env.GEMINI_API_KEY;
    
    // Kiểm tra nếu comment chỉ có duy nhất mã chứng khoán (ví dụ: "HPG", "shb")
    const cleanComment = question.trim().toUpperCase();
    const cleanTicker = ticker.toUpperCase();
    if (cleanComment === cleanTicker || cleanComment === `@${cleanTicker}` || /^MÃ\s+[A-Z0-9]+$/i.test(cleanComment)) {
        // Phán đoán giới tính cơ bản từ nickname để dùng đúng xưng hô
        const salutation = detectGender(nickname);
        const coldVariants = [
            `Mã ${cleanTicker} nhịp này nhiều ${salutation} đang theo dõi lắm — có người đang kẹt hàng chờ về bờ, có người thì đang chờ điểm vào mới. Không biết phía ${salutation} đang trong tình huống nào ạ?`,
            `${cleanTicker} dạo này biến động khiến không ít nhà đầu tư phân vân. ${salutation.charAt(0).toUpperCase() + salutation.slice(1)} đang cầm mã này rồi hay đang tính mua vào ạ?`,
            `${salutation.charAt(0).toUpperCase() + salutation.slice(1)} quan tâm ${cleanTicker} — mã này gần đây dòng tiền có tín hiệu thú vị đấy. Mình đang nắm giữ hay muốn canh điểm vào mới ạ?`
        ];
        const advice = coldVariants[Math.floor(Math.random() * coldVariants.length)];
        return { advice, score: 'LẠNH' };
    }

    if (!apiKey) {
        const salutation = detectGender(nickname);
        return {
            advice: `Mã ${ticker.toUpperCase()} nhịp này thị trường đang phân hóa mạnh, vào tiền không đúng nhịp rất dễ ăn rung lắc chôn vốn ngắn hạn. ${salutation.charAt(0).toUpperCase() + salutation.slice(1)} đang tính mua mới hay đang giữ sẵn mã này rồi ạ?`,
            score: 'ẤM'
        };
    }

    try {
        let scenarioInstruction = '';
        if (scenario === 'buy') {
            scenarioInstruction = `\nBẮT BUỘC — KỊCH BẢN MUA MỚI: Đồng cảm với FOMO và mong muốn không bỏ lỡ sóng. Nhấn mạnh rằng thị trường hiện tại rất "bẫy" — mua đúng nhịp thì lãi đẹp, mua sai nhịp là chôn vốn ngay. Tuyệt đối không đưa giá cụ thể. Kết thúc bằng câu hỏi khai thác vốn/mục tiêu lợi nhuận — ví dụ: "Anh/chị đang tính để bao nhiêu vốn vào ${ticker.toUpperCase()} ạ, để em tính toán cách chia lệnh an toàn nhất cho mình?"`;
        } else if (scenario === 'hold') {
            scenarioInstruction = `\nBẮT BUỘC — KỊCH BẢN KẸT HÀNG: Đồng cảm MẠNH với cảm giác chôn vốn, nhìn tài khoản đỏ trong khi mã khác chạy rất ức chế. Dùng ngôn ngữ rất gần gũi như "ngồi canh màn hình mà ruột gan cứ nóng", "tài khoản cứ teo từng ngày mà không biết làm gì". Kết thúc bằng câu hỏi về sức chịu đựng vị thế — ví dụ: "Mình đang lỗ khoảng bao nhiêu % rồi ạ, để em xem có cách nào hạ giá vốn hoặc cắt đúng điểm không?"`;
        } else if (scenario === 'struct') {
            scenarioInstruction = `\nBẮT BUỘC — KỊCH BẢN CƠ CẤU: Đồng cảm với nỗi sợ "bán bò tậu ếch" — bán xong mã cũ tăng trần, giữ mã mới lại giảm. Nhấn mạnh dòng tiền thị trường đang luân chuyển rất nhanh, giữ nhầm mã yếu tốn cả thời gian lẫn tiền bạc. Kết thúc bằng đề nghị hỗ trợ phân tích và câu hỏi khai thác danh mục — ví dụ: "Để em phân tích so sánh dòng tiền 2 mã này cho mình nhé. Ngoài ${ticker.toUpperCase()} thì tài khoản mình đang nắm thêm nhóm nào nữa không ạ?"`;
        }

        const prompt = `# VAI TRÒ
Bạn là Dũng, làm chứng khoán SSI. Khi nhắn tin cho khách trong livestream, Dũng nhắn như nhắn tin cho bạn thân — ngắn, tự nhiên, ấm áp, đúng chất người miền Nam Việt Nam. Dũng KHÔNG bao giờ nói chuyện kiểu nhân viên tư vấn đọc kịch bản.

# THÔNG TIN KHÁCH HÀNG
- Tên TikTok: "${nickname || 'Không rõ'}"
- Bình luận: "${question}"
- Mã: ${ticker.toUpperCase()}

# PHÁN ĐOÁN GIỚI TÍNH (BẮT BUỘC)
Dựa vào tên TikTok → dùng "anh" (nam) hoặc "chị" (nữ) hoặc "anh/chị" (không rõ) xuyên suốt.
- Tên nữ: Linh, Hương, Mai, Lan, Thu, Ngọc, Trang, Hằng, Hoa, Thủy, Nhung, Oanh, Phương, Loan, Tuyết, Hạnh, Thảo, Vy, Hiền, Nhi, Yến, Mỹ, Quỳnh, Hồng, Xuân, Trâm, Ngân, Kiều...
- Tên nam: Minh, Hùng, Tuấn, Nam, Đức, Long, Khoa, Tài, Phúc, Dũng, Cường, Mạnh, Kiên, Tiến, Quang, Huy, Hải, Việt, Lâm, Sơn, Trung, Đạt, Quân, Bình, Hiếu, Sang, Khải...

# PHÂN LOẠI ĐỘ NÓNG
- NÓNG: Kẹt hàng, lỗ nặng, căng margin, hoang mang, muốn bán gấp
- ẤM: Hỏi điểm mua, xem xét đầu tư, chưa có áp lực
- LẠNH: Câu hỏi rất ngắn, chưa rõ tình huống

# PHONG CÁCH NHẮN TIN — QUAN TRỌNG NHẤT
Học theo MẪU NÀY (câu "VRE 32 sao ạ" → Dũng trả lời):
✅ ĐÚNG: "Dạ anh quan tâm con VRE 32 hả, hiện tại thị trường chưa thuận, anh đợi thêm thời gian xem sao nhé"
❌ SAI: "VRE ở vùng 32 đang chịu áp lực bán, xu hướng ngắn hạn cần kiên nhẫn. Anh đang nắm giữ hay định giải ngân mới ở vùng này?"

Điểm khác biệt của mẫu ĐÚNG:
1. Dùng **"con [MÃ]"** — rất đời thường, như người trong nghề nói với nhau
2. Xác nhận lại câu hỏi trước ("anh quan tâm con VRE 32 hả") — khách thấy được lắng nghe
3. Đưa ra 1 nhận xét ngắn thật lòng — không né, không dài dòng
4. Kết bằng **lời khuyên nhẹ hoặc để ngỏ** thay vì câu hỏi khai thác — khách TỰ muốn hỏi lại

# QUY TẮC CỨNG
1. **KHÔNG** "Dạ em chào..." hay bất kỳ câu chào nào
2. **TỐI ĐA 2 CÂU** cho câu hỏi ngắn (1–5 từ) | **TỐI ĐA 3 CÂU** cho câu hỏi dài
3. Dùng **"con [MÃ]"** — ví dụ: "con VRE", "con HPG", "con NVL"
4. Kết thúc bằng **lời khuyên/nhận xét nhẹ** HOẶC **1 câu hỏi tự nhiên** (không phải câu hỏi khai thác bán hàng)
5. **KHÔNG** từ lạnh: "vùng tích lũy", "áp lực bán", "xu hướng kỹ thuật", "giải ngân", "vị thế"
6. **KHÔNG** bịa số giá cụ thể

# VÍ DỤ THÊM
- "HPG mua được không" → "Dạ anh hỏi con HPG hả, nhịp này nó đang giằng co chưa rõ hướng, anh chờ thêm vài phiên cho chắc nhé"
- "NVL lỗ nặng quá biết làm sao" → "Ôi con NVL dạo này khó chịu thật, anh đang lỗ khoảng bao nhiêu % rồi để mình xem có hướng nào không?"
- "Có nên bán VIC đổi sang HPG không" → "Dạ chị đang phân vân giữa con VIC với con HPG hả — hai đứa này dòng tiền khác nhau lắm, chị đang cầm VIC ở giá vốn vùng nào vậy ạ?"${scenarioInstruction}

# ĐỊNH DẠNG ĐẦU RA (BẮT BUỘC)
Chỉ trả về đúng format này, không thêm gì khác:
[SCORE]
[NÓNG hoặc ẤM hoặc LẠNH]

[ADVICE]
[Tin nhắn của Dũng — ngắn, ấm, tự nhiên như nhắn bạn bè, dùng "con [MÃ]", tối đa 2-3 câu]

# DỮ LIỆU ĐẦU VÀO
Tên TikTok: "${nickname || 'Không rõ'}"
Bình luận: "${question}"
Mã cổ phiếu: ${ticker.toUpperCase()}`;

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
function setupChatListener(connection, cleanUsername) {
    connection.on('chat', async (data) => {
        // 1. Kiểm tra tài khoản riêng tư (Private Account Filter)
        if (data.isPrivate) {
            console.log(`🔒 [Private Account Filter] Bỏ qua câu hỏi từ tài khoản riêng tư @${data.uniqueId} trong phòng @${cleanUsername}`);
            return;
        }

        // 2. Kiểm tra trùng lặp câu hỏi từ cùng một người dùng trong phiên live (Session User Filter)
        const sessionLeadKey = `${cleanUsername}_${data.uniqueId}`;
        if (sessionUserLeads.has(sessionLeadKey)) {
            console.log(`🚫 [Session Duplicate Filter] Bỏ qua câu hỏi trùng lặp của @${data.uniqueId} trong phòng @${cleanUsername} (Đã thu thập lead trước đó trong phiên live này)`);
            return;
        }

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
            const { advice, score } = await getGeminiAdviceAndScore(ticker, comment, null, data.nickname);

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

            // Thêm người dùng vào danh sách đã có lead trong phiên live hiện tại
            sessionUserLeads.add(sessionLeadKey);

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

        // Dọn dẹp session leads của phòng này để giải phóng bộ nhớ
        for (const key of sessionUserLeads.keys()) {
            if (key.startsWith(`${cleanUsername}_`)) {
                sessionUserLeads.delete(key);
            }
        }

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
    if (!update) return;

    // 1. XỬ LÝ TIN NHẮN VĂN BẢN (Text Message) khi gửi tên hoặc ID TikTok cho Bot
    if (update.message && update.message.text) {
        const text = update.message.text.trim();
        const chatId = update.message.chat.id;
        
        // Tự động nhận diện và trích xuất ID từ Link Profile TikTok, ID @ hoặc Tên khách hàng
        const cleanQuery = extractUsername(text);
        
        // Tìm kiếm khách hàng khớp trong leadsMemory
        const matchingLeads = [];
        for (const [leadId, lead] of leadsMemory.entries()) {
            const nicknameMatch = lead.nickname && lead.nickname.toLowerCase().includes(cleanQuery);
            const uniqueIdMatch = lead.uniqueId && lead.uniqueId.toLowerCase() === cleanQuery;
            if (nicknameMatch || uniqueIdMatch) {
                matchingLeads.push(lead);
            }
        }
        
        if (matchingLeads.length === 0) {
            await sendTelegramTextMessage(chatId, `❌ Không tìm thấy khách hàng nào có tên hoặc ID TikTok là "${text}" trong dữ liệu gần đây.`);
            return;
        }
        
        // Sắp xếp các lead trùng để lấy lead mới nhất lên đầu
        matchingLeads.sort((a, b) => {
            const timeA = parseInt(a.id.split('_')[1]) || 0;
            const timeB = parseInt(b.id.split('_')[1]) || 0;
            return timeB - timeA;
        });
        
        // Cập nhật lead mới nhất tìm được
        const targetLead = matchingLeads[0];
        const status = 'Khách rep tin nhắn';
        
        targetLead.status = status;
        saveLeadsMemoryToDisk();
        
        console.log(`💼 [Telegram Text] Cập nhật trạng thái lead @${targetLead.uniqueId} sang: ${status}`);
        
        // Cập nhật lên Google Sheet
        const sheetUpdated = await updateGoogleSheetStatus(targetLead.uniqueId, targetLead.ticker, status);
        
        // Phát sự kiện cập nhật lên Web Dashboard
        io.emit('leadStatusUpdated', { leadId: targetLead.id, status });
        
        // Cập nhật tin nhắn Telegram cũ của lead đó nếu có
        if (targetLead.telegramChatId && targetLead.telegramMessageId) {
            const newText = buildTelegramMessageText(targetLead, targetLead.aiAdvice, true);
            const markup = getTelegramInlineKeyboard(targetLead.id, true);
            await editTelegramMessage(targetLead.telegramChatId, targetLead.telegramMessageId, newText, markup);
        }
        
        if (sheetUpdated) {
            await sendTelegramTextMessage(chatId, `✅ Đã cập nhật trạng thái khách hàng @${targetLead.uniqueId} (${targetLead.nickname}) sang "Khách rep tin nhắn" và tự động chuyển sang Sheet chăm sóc riêng thành công!`);
        } else {
            await sendTelegramTextMessage(chatId, `⚠️ Đã cập nhật trạng thái khách hàng @${targetLead.uniqueId} sang "Khách rep tin nhắn", nhưng gặp sự cố đồng bộ lên Google Sheet.`);
        }
        return;
    }

    // 2. XỬ LÝ NÚT BẤM (Callback Query)
    if (!update.callback_query) return;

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
        const { advice, score } = await getGeminiAdviceAndScore(lead.ticker, lead.comment, scenario, lead.nickname);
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
            const { advice, score } = await getGeminiAdviceAndScore(lead.ticker, lead.comment, null, lead.nickname);
            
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
