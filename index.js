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
import {
    migrateFromJson,
    createSession,
    closeSession,
    getSessions,
    getActiveSessionForRoom,
    saveLead,
    getLeads,
    getLead,
    updateLeadStatus,
    updateLeadAiAdvice,
    updateLeadTelegram,
    findLeadsByQuery,
    deleteLead,
    saveCareNote,
    getCareNotes,
    getStats
} from './src/database.js';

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

// Đường dẫn file lưu trữ cục bộ leads (CSV backup)
const csvFilePath = path.join(__dirname, 'leads_questions.csv');

// Khởi tạo file CSV nếu chưa có
if (!fs.existsSync(csvFilePath)) {
    const header = 'Thời gian,Kênh Live,Tên Khách Hàng,TikTok ID,Link Profile,Mã Cổ Phiếu,Câu Hỏi,Hỗ trợ tư vấn,Trạng thái\n';
    fs.writeFileSync(csvFilePath, '\ufeff' + header, 'utf8');
}

// ============================================================
// KHỞI TẠO DATABASE & MIGRATION DỮ LIỆU CŨ
// ============================================================
const leadsMemoryFilePath = path.join(__dirname, 'leads_memory.json');
const migrated = migrateFromJson(leadsMemoryFilePath);
if (migrated > 0) {
    console.log(`🔄 [Migration] Dữ liệu cũ đã được chuyển vào SQLite thành công.`);
}

// Map lưu trữ các kết nối TikTok Live đang hoạt động: Map<username, connectionInstance>
const activeConnections = new Map();

// Map theo dõi session_id cho từng phòng đang quét: Map<room, sessionId>
const roomSessions = new Map();

// Map lưu trữ thời gian hỏi của người dùng tránh trùng lặp tin nhắn trong 5 phút
const spamCache = new Map();

// Set lưu trữ uniqueId của người dùng đã có lead trong phiên live hiện tại
const sessionUserLeads = new Set();

// ============================================================
// CÁC HÀM TIỆN ÍCH
// ============================================================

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

// Hàm ghi thông tin leads vào file CSV cục bộ (backup)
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

// ============================================================
// GEMINI AI — Tư vấn & Lead Scoring
// ============================================================
async function getGeminiAdviceAndScore(ticker, question, scenario = null, nickname = '') {
    const apiKey = process.env.GEMINI_API_KEY;
    
    const cleanComment = question.trim().toUpperCase();
    const cleanTicker = ticker.toUpperCase();
    if (cleanComment === cleanTicker || cleanComment === `@${cleanTicker}` || /^MÃ\s+[A-Z0-9]+$/i.test(cleanComment)) {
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
2. Xác nhận lại câu hỏi trước (anh quan tâm con VRE 32 hả) — khách thấy được lắng nghe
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
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        });

        const data = await response.json();
        if (data.error) throw new Error(`Google API: ${data.error.message} (Status ${response.status})`);
        
        if (data.candidates && data.candidates[0].content.parts[0].text) {
            const text = data.candidates[0].content.parts[0].text.trim();
            let score = 'ẤM';
            let advice = text;

            if (text.includes('[SCORE]') && text.includes('[ADVICE]')) {
                const parts = text.split('[ADVICE]');
                const scorePart = parts[0].replace('[SCORE]', '').trim().toUpperCase();
                advice = parts[1] ? parts[1].trim() : text;
                if (['HOT', 'NÓNG', 'NONG'].includes(scorePart)) score = 'NÓNG';
                else if (['COLD', 'LẠNH', 'LANH'].includes(scorePart)) score = 'LẠNH';
                else score = 'ẤM';
            } else {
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

// ============================================================
// GEMINI AI — Tin nhắn chăm sóc Follow-up
// ============================================================
async function getGeminiFollowupMessage(ticker, nickname, scenario, question) {
    const apiKey = process.env.GEMINI_API_KEY;
    const salutation = detectGender(nickname);
    
    if (!apiKey) {
        return `Dạ ${salutation} ơi, con ${ticker.toUpperCase()} nhịp này thị trường đang biến động nhanh quá. ${salutation.charAt(0).toUpperCase() + salutation.slice(1)} dạo này thế nào rồi ạ?`;
    }

    let scenarioInstruction = '';
    if (scenario === 'day3') {
        scenarioInstruction = `KỊCH BẢN DAY 3 - CẬP NHẬT MÃ CỔ PHIẾU:
- Mục tiêu: Chủ động hỏi thăm xem khách hàng dạo này thế nào với mã cổ phiếu ${ticker.toUpperCase()} họ đã hỏi.
- Yêu cầu: Nhắn tin ngắn gọn (tối đa 2-3 câu), cực kỳ tự nhiên. Hỏi thăm xem họ đã mua chưa, hoặc nếu đang cầm thì tài khoản ổn không. KHÔNG được bịa giá cụ thể.
- Ví dụ: "Dạ ${salutation} ơi, con ${ticker.toUpperCase()} dạo này nhịp chạy của nó hơi giằng co. Mình có kịp lên tàu hay vẫn đang quan sát em nó vậy ạ?"`;
    } else if (scenario === 'day5') {
        scenarioInstruction = `KỊCH BẢN DAY 5 - TẶNG NHẬN ĐỊNH NGẮN / BÁO CÁO NGÀNH:
- Mục tiêu: Chứng minh năng lực bằng cách tặng một phân tích định lượng siêu ngắn gọn về nhóm ngành của con ${ticker.toUpperCase()} (Thép, Bất động sản, Chứng khoán, Ngân hàng...).
- Yêu cầu: Đưa ra nhận xét nhanh, mang tính định hướng hoặc thông tin cập nhật (tối đa 3 câu). Không dùng từ ngữ quá kỹ thuật.
- Ví dụ: "Dạ ${salutation} ơi, nay nhóm ngành của con ${ticker.toUpperCase()} đang thu hút dòng tiền khá tốt. Em có làm bảng so sánh định giá nhanh biên lợi nhuận của nó với mấy mã cùng ngành nhịp này. Gửi ${salutation} xem tham khảo hướng đầu tư nhé ạ!"`;
    } else if (scenario === 'day7') {
        scenarioInstruction = `KỊCH BẢN DAY 7 - CHUYỂN KÊNH SANG ZALO:
- Mục tiêu: Khéo léo đề xuất khách kết bạn Zalo hoặc vào nhóm Zalo để nhận biểu đồ kỹ thuật dòng tiền lớn của con ${ticker.toUpperCase()} và danh mục tuần tới.
- Yêu cầu: Nêu rõ lý do TikTok không gửi được ảnh đồ thị kỹ thuật rõ nét và file PDF báo cáo chi tiết. Lời mời tự nhiên, chân thành.
- Ví dụ: "Dạ ${salutation} ơi, con ${ticker.toUpperCase()} này nhịp tới có điểm mua gia tăng rất đẹp dựa trên đồ thị dòng tiền lớn. Khổ nỗi trên TikTok này không gửi ảnh biểu đồ kỹ thuật rõ được, với em có file PDF khuyến nghị danh mục tuần tới nữa. ${salutation.charAt(0).toUpperCase() + salutation.slice(1)} kết bạn Zalo em qua số Zalo hoặc link em gửi mình xem cho rõ nhé ạ!"`;
    }

    const prompt = `# VAI TRÒ
Bạn là Dũng, làm chứng khoán SSI. Khi nhắn tin chăm sóc khách hàng, Dũng nhắn như nhắn tin cho bạn thân — ngắn, tự nhiên, ấm áp, đúng chất người miền Nam Việt Nam. KHÔNG bao giờ nói chuyện kiểu nhân viên tư vấn đọc kịch bản.

# THÔNG TIN KHÁCH HÀNG
- Tên TikTok: "${nickname || 'Không rõ'}"
- Câu hỏi cũ: "${question}"
- Mã cổ phiếu: ${ticker.toUpperCase()}
- Xưng hô phù hợp: "${salutation}"

# PHONG CÁCH
- Dùng từ "con [MÃ]" (ví dụ: con HPG, con VIX, con STB).
- Tối đa 2-3 câu.
- Không chào hỏi kiểu: "Dạ em chào anh/chị", "Chúc anh/chị ngày mới". Hãy đi thẳng vào câu chuyện một cách thân mật, tự nhiên.
- Dùng các từ thân thiện miền Nam: "nè", "nha", "ạ", "nhỉ".

# CHỈ THỊ KỊCH BẢN
${scenarioInstruction}

# ĐẦU RA
Chỉ trả về duy nhất nội dung tin nhắn chăm sóc để gửi cho khách hàng, không thêm bất kỳ văn bản giải thích nào khác.`;

    try {
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        });
        const data = await response.json();
        if (data.candidates && data.candidates[0].content.parts[0].text) {
            return data.candidates[0].content.parts[0].text.trim();
        }
        throw new Error('Lỗi dữ liệu từ Gemini');
    } catch (e) {
        console.error('❌ Lỗi gọi Gemini API cho follow-up:', e.message);
        return `Dạ ${salutation} ơi, con ${ticker.toUpperCase()} dạo này nhịp điệu thị trường đang biến động nhanh quá. ${salutation.charAt(0).toUpperCase() + salutation.slice(1)} rảnh nhắn em để mình xem xu hướng hiện tại của nó nha.`;
    }
}

// ============================================================
// LIVE CONNECTION MANAGEMENT
// ============================================================
function emitRoomsStatus() {
    io.emit('roomsStatus', { rooms: Array.from(activeConnections.keys()) });
}

function setupChatListener(connection, cleanUsername) {
    connection.on('chat', async (data) => {
        if (data.isPrivate) {
            console.log(`🔒 [Private Account Filter] Bỏ qua từ tài khoản riêng tư @${data.uniqueId} trong phòng @${cleanUsername}`);
            return;
        }

        const sessionLeadKey = `${cleanUsername}_${data.uniqueId}`;
        if (sessionUserLeads.has(sessionLeadKey)) {
            console.log(`🚫 [Session Duplicate Filter] Bỏ qua câu hỏi trùng của @${data.uniqueId} trong @${cleanUsername}`);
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
                console.log(`🚫 [Spam Filter] Bỏ qua tin nhắn trùng mã ${ticker} của @${data.uniqueId}`);
                return;
            }
            spamCache.set(cacheKey, nowTime);

            const timeStr = now.toLocaleString('vi-VN', { hour12: false });
            const timeOnly = now.toLocaleTimeString('vi-VN');
            const leadId = `${data.userId}_${now.getTime()}`;

            console.log(`🤖 [@${cleanUsername}] Nhận câu hỏi mã ${ticker}. Đang yêu cầu AI nhận định...`);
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

            // Lấy session_id hiện tại của phòng này
            const sessionId = roomSessions.get(cleanUsername) || null;

            // Lưu vào SQLite
            saveLead(leadData, sessionId);

            // Ghi CSV backup
            const rowData = [timeStr, cleanUsername, data.nickname, data.uniqueId, leadData.profileLink, ticker, comment, advice, 'Chưa nhắn KH'];
            saveLeadToCsv(rowData);
            appendToGoogleSheet(rowData);

            io.emit('newLead', leadData);
            console.log(`✨ [Lead] [@${cleanUsername}] @${data.uniqueId} hỏi mã: ${ticker} - Score: ${score}`);

            sessionUserLeads.add(sessionLeadKey);

            const sendResult = await sendTelegramAlert(leadData, advice);
            if (sendResult && sendResult.messageId) {
                updateLeadTelegram(leadId, sendResult.messageId, sendResult.chatId);
                leadData.telegramMessageId = sendResult.messageId;
                leadData.telegramChatId = sendResult.chatId;
            }
        }
    });

    connection.on('streamEnd', () => {
        console.log(`🛑 Livestream của @${cleanUsername} đã kết thúc.`);
        activeConnections.delete(cleanUsername);
        closeSession(cleanUsername);
        roomSessions.delete(cleanUsername);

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

// ============================================================
// API ROUTES
// ============================================================

// GET /api/leads — Danh sách leads với bộ lọc
app.get('/api/leads', (req, res) => {
    const { status, score, ticker, room, sessionId, search } = req.query;
    const leads = getLeads({ status, score, ticker, room, sessionId, search });
    res.json(leads);
});

// GET /api/sessions — Danh sách phiên live
app.get('/api/sessions', (req, res) => {
    res.json(getSessions());
});

// GET /api/dashboard/stats — Thống kê tổng quan
app.get('/api/dashboard/stats', (req, res) => {
    res.json(getStats());
});

// GET /api/leads/:id/care-notes — Lịch sử chăm sóc của 1 lead
app.get('/api/leads/:id/care-notes', (req, res) => {
    const notes = getCareNotes(req.params.id);
    res.json(notes);
});

// POST /api/leads/:id/followup — Tạo tin nhắn chăm sóc bằng AI
app.post('/api/leads/:id/followup', express.json(), async (req, res) => {
    const { id } = req.params;
    const { scenario } = req.body;
    
    const lead = getLead(id);
    if (!lead) return res.status(404).json({ error: 'Không tìm thấy lead này' });
    
    console.log(`🤖 Đang sinh kịch bản chăm sóc ${scenario} cho lead @${lead.uniqueId} (Mã: ${lead.ticker})`);
    const followupMessage = await getGeminiFollowupMessage(lead.ticker, lead.nickname, scenario, lead.comment);
    
    // Lưu vào lịch sử care_notes
    saveCareNote(id, scenario, followupMessage);
    
    res.json({ success: true, message: followupMessage });
});

// POST /api/leads/:id/status — Cập nhật trạng thái lead
app.post('/api/leads/:id/status', express.json(), async (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    
    const lead = getLead(id);
    if (!lead) return res.status(404).json({ error: 'Không tìm thấy lead này' });
    
    updateLeadStatus(id, status);
    console.log(`💼 Cập nhật trạng thái lead @${lead.uniqueId} sang: ${status}`);
    
    await updateGoogleSheetStatus(lead.uniqueId, lead.ticker, status);
    
    if (lead.telegramChatId && lead.telegramMessageId) {
        const updatedLead = getLead(id);
        const newText = buildTelegramMessageText(updatedLead, updatedLead.aiAdvice, true);
        const markup = getTelegramInlineKeyboard(updatedLead.id, true);
        await editTelegramMessage(lead.telegramChatId, lead.telegramMessageId, newText, markup);
    }

    io.emit('leadStatusUpdated', { leadId: id, status });
    res.json({ success: true, status });
});

// DELETE /api/leads/:id — Xóa lead
app.delete('/api/leads/:id', express.json(), (req, res) => {
    const { id } = req.params;
    const result = deleteLead(id);
    if (result.changes === 0) return res.status(404).json({ error: 'Không tìm thấy lead' });
    io.emit('leadDeleted', { leadId: id });
    res.json({ success: true });
});

// POST /telegram-webhook — Nhận webhook từ Telegram Bot
app.post('/telegram-webhook', express.json(), async (req, res) => {
    res.sendStatus(200);
    const update = req.body;
    if (!update) return;

    // Xử lý tin nhắn văn bản
    if (update.message && update.message.text) {
        const text = update.message.text.trim();
        const chatId = update.message.chat.id;
        const cleanQuery = extractUsername(text);
        
        const matchingLeads = findLeadsByQuery(cleanQuery);
        
        if (matchingLeads.length === 0) {
            await sendTelegramTextMessage(chatId, `❌ Không tìm thấy khách hàng nào có tên hoặc ID TikTok là "${text}" trong dữ liệu gần đây.`);
            return;
        }
        
        const targetLead = matchingLeads[0];
        const status = 'Khách rep tin nhắn';
        
        updateLeadStatus(targetLead.id, status);
        console.log(`💼 [Telegram Text] Cập nhật trạng thái lead @${targetLead.uniqueId} sang: ${status}`);
        
        const sheetUpdated = await updateGoogleSheetStatus(targetLead.uniqueId, targetLead.ticker, status);
        io.emit('leadStatusUpdated', { leadId: targetLead.id, status });
        
        if (targetLead.telegramChatId && targetLead.telegramMessageId) {
            const newText = buildTelegramMessageText(targetLead, targetLead.aiAdvice, true);
            const markup = getTelegramInlineKeyboard(targetLead.id, true);
            await editTelegramMessage(targetLead.telegramChatId, targetLead.telegramMessageId, newText, markup);
        }
        
        if (sheetUpdated) {
            await sendTelegramTextMessage(chatId, `✅ Đã cập nhật trạng thái khách hàng @${targetLead.uniqueId} (${targetLead.nickname}) sang "Khách rep tin nhắn" thành công!`);
        } else {
            await sendTelegramTextMessage(chatId, `⚠️ Đã cập nhật trạng thái khách hàng @${targetLead.uniqueId} sang "Khách rep tin nhắn", nhưng gặp sự cố đồng bộ lên Google Sheet.`);
        }
        return;
    }

    // Xử lý Callback Query (nút bấm Telegram)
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

    const lead = getLead(leadId);
    if (!lead) {
        await answerCallbackQuery(callbackQueryId, 'Lỗi: Không tìm thấy lead trong bộ nhớ!');
        return;
    }

    if (action === 'sent') {
        updateLeadStatus(leadId, 'Đã nhắn KH');
        await updateGoogleSheetStatus(lead.uniqueId, lead.ticker, 'Đã nhắn KH');
        
        const updatedLead = getLead(leadId);
        const newText = buildTelegramMessageText(updatedLead, updatedLead.aiAdvice, true);
        const markup = getTelegramInlineKeyboard(updatedLead.id, true);
        await editTelegramMessage(chatId, messageId, newText, markup);
        await answerCallbackQuery(callbackQueryId, 'Đã cập nhật trạng thái: Đã nhắn KH!');
        io.emit('leadStatusUpdated', { leadId, status: 'Đã nhắn KH' });
        
    } else if (action === 'regen' || action.startsWith('scen_')) {
        let scenario = null;
        let toastText = 'Đang tạo lại nhận định AI...';
        
        if (action === 'scen_buy') { scenario = 'buy'; toastText = 'Kịch bản: MUA MỚI...'; }
        else if (action === 'scen_hold') { scenario = 'hold'; toastText = 'Kịch bản: KẸT HÀNG...'; }
        else if (action === 'scen_struct') { scenario = 'struct'; toastText = 'Kịch bản: CƠ CẤU...'; }

        await answerCallbackQuery(callbackQueryId, toastText);

        const tempText = buildTelegramMessageText(lead, '⏳ Đang phân tích và sinh nhận định mới...', false);
        await editTelegramMessage(chatId, messageId, tempText, getTelegramInlineKeyboard(lead.id, false));

        const { advice, score } = await getGeminiAdviceAndScore(lead.ticker, lead.comment, scenario, lead.nickname);
        updateLeadAiAdvice(leadId, advice, score);

        const updatedLead = getLead(leadId);
        const newText = buildTelegramMessageText(updatedLead, advice, false);
        await editTelegramMessage(chatId, messageId, newText, getTelegramInlineKeyboard(updatedLead.id, false));

        io.emit('aiAdvice', { leadId, advice });
        console.log(`✨ [Telegram Webhook] Đã sinh lại nhận định cho lead @${lead.uniqueId} (Mã: ${lead.ticker})`);
    }
});

// ============================================================
// AUTO LIVE DETECTOR
// ============================================================
const monitoredChannelsPath = path.join(__dirname, 'monitored_channels.json');

if (!fs.existsSync(monitoredChannelsPath)) {
    fs.writeFileSync(monitoredChannelsPath, JSON.stringify([], null, 2), 'utf8');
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
        if (!cleanUsername || activeConnections.has(cleanUsername)) continue;

        console.log(`🔍 [Auto Live] Đang kiểm tra trạng thái live của: @${cleanUsername}...`);
        
        const connection = new WebcastPushConnection(cleanUsername, { enableExtendedGiftInfo: true });
        connection.connect().then(state => {
            console.log(`🎉 [Auto Live] Phát hiện livestream và kết nối thành công: @${cleanUsername}`);
            const sessionId = createSession(cleanUsername);
            roomSessions.set(cleanUsername, sessionId);
            activeConnections.set(cleanUsername, connection);
            emitRoomsStatus();
            setupChatListener(connection, cleanUsername);
        }).catch(err => {
            // Offline, bỏ qua
        });
    }
}

function startAutoLiveDetector() {
    console.log('⏰ Auto Live Detector đã khởi động. Định kỳ quét mỗi 3 phút.');
    checkMonitoredChannels();
    setInterval(checkMonitoredChannels, 3 * 60 * 1000);
}

// ============================================================
// TELEGRAM WEBHOOK REGISTRATION
// ============================================================
async function registerTelegramWebhook() {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const externalUrl = process.env.WEBHOOK_URL || process.env.RENDER_EXTERNAL_URL;
    
    if (!token || !externalUrl) {
        console.log('ℹ️ Chưa thiết lập WEBHOOK_URL. Telegram Bot sẽ chạy ở chế độ offline.');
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

// ============================================================
// SOCKET.IO — REALTIME EVENTS
// ============================================================
io.on('connection', (socket) => {
    console.log('🔌 Thiết bị tư vấn đã kết nối với Dashboard Server.');
    socket.emit('roomsStatus', { rooms: Array.from(activeConnections.keys()) });

    // Thêm phòng quét mới
    socket.on('connectLive', ({ username }) => {
        const cleanUsername = extractUsername(username);
        if (!cleanUsername) return;

        if (activeConnections.has(cleanUsername)) {
            console.log(`ℹ️ Phòng @${cleanUsername} đã nằm trong danh sách đang quét.`);
            emitRoomsStatus();
            return;
        }

        console.log(`🔌 Đang kết nối bổ sung vào phòng Live của: @${cleanUsername}...`);
        const connection = new WebcastPushConnection(cleanUsername, { enableExtendedGiftInfo: true });

        connection.connect().then(state => {
            console.log(`🎉 [KẾT NỐI ĐA PHÒNG] Quét thành công: @${cleanUsername}`);
            const sessionId = createSession(cleanUsername);
            roomSessions.set(cleanUsername, sessionId);
            activeConnections.set(cleanUsername, connection);
            emitRoomsStatus();
            setupChatListener(connection, cleanUsername);
        }).catch(err => {
            console.error(`❌ Kết nối tới @${cleanUsername} thất bại:`, err.message);
            emitRoomsStatus();
        });
    });

    // Dừng quét 1 phòng
    socket.on('disconnectLive', ({ username }) => {
        const cleanUsername = username.trim().toLowerCase().replace('@', '');
        const connection = activeConnections.get(cleanUsername);
        if (connection) {
            try { connection.disconnect(); } catch (e) {}
            activeConnections.delete(cleanUsername);
            closeSession(cleanUsername);
            roomSessions.delete(cleanUsername);
            emitRoomsStatus();
            console.log(`🔌 Chủ động ngắt kết nối phòng Live của: @${cleanUsername}`);
        }
    });

    // Yêu cầu AI tạo ý kiến tư vấn cho Lead
    socket.on('requestAiAdvice', async ({ leadId }) => {
        const lead = getLead(leadId);
        if (lead) {
            if (lead.aiAdvice) {
                socket.emit('aiAdvice', { leadId, advice: lead.aiAdvice });
                return;
            }
            console.log(`🤖 Đang yêu cầu AI nhận định mã ${lead.ticker} cho câu hỏi: "${lead.comment}"`);
            const { advice, score } = await getGeminiAdviceAndScore(lead.ticker, lead.comment, null, lead.nickname);
            updateLeadAiAdvice(leadId, advice, score);
            socket.emit('aiAdvice', { leadId, advice });
        }
    });

    socket.on('disconnect', () => {
        console.log('🔌 Thiết bị tư vấn đã ngắt kết nối.');
    });
});

// ============================================================
// KHỞI CHẠY SERVER
// ============================================================
httpServer.listen(PORT, () => {
    console.log(`\n======================================================`);
    console.log(`🚀 TIKTOK LIVE ADVISOR — PHIÊN BẢN CHUYÊN NGHIỆP`);
    console.log(`🌐 Truy cập giao diện tại: http://localhost:${PORT}`);
    console.log(`🗄️  Dữ liệu lưu tại: data/tiktok_advisor.db`);
    console.log(`======================================================\n`);
    
    startAutoLiveDetector();
    registerTelegramWebhook();
});
