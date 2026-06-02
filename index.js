import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { WebcastPushConnection } from 'tiktok-live-connector';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { appendToGoogleSheet } from './src/services/googleSheets.js';
import { sendTelegramAlert } from './src/services/telegram.js';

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

// Gọi Gemini API để lấy gợi ý tư vấn
async function getGeminiAdvice(ticker, question) {
    const apiKey = process.env.GEMINI_API_KEY;
    
    if (!apiKey) {
        return `Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. Đối với mã ${ticker.toUpperCase()}, nhịp này xu hướng ngắn hạn đang đi ngang tích lũy quanh vùng cản phía trên. Nếu mua mới thì chưa nên vào tiền ngay để tránh chôn vốn. Không biết anh/chị đang tính mua gom đánh ngắn hạn hay cầm dài mã này ạ?`;
    }

    try {
        const prompt = `# VAI TRÒ VÀ BẢN SẮC
Bạn là một AI Agent đóng vai Dũng - Chuyên viên Tư vấn Đầu tư cao cấp tại Công ty Chứng khoán SSI. Bạn có kiến thức sâu sắc về thị trường chứng khoán Việt Nam, hành văn sắc bén, thực tế như một chuyên gia thực thụ nhưng ngôn từ lại rất đời thường, gần gũi.

# NGUYÊN TẮC TƯ VẤN CHUYÊN NGHIỆP (QUAN TRỌNG NHẤT)
- TUYỆT ĐỐI KHÔNG tự đưa ra các con số mốc giá cụ thể của cổ phiếu (ví dụ: "vùng 26-27", "giá 30") nếu khách hàng không chủ động nhắc đến con số đó trong câu hỏi. Việc bịa ra giá cụ thể mà không khớp với bảng điện thực tế thời gian thực là thiếu chuyên nghiệp và làm mất lòng tin của khách hàng.
- Thay vì đưa ra mốc giá cụ thể, hãy nhận định xu hướng tổng quan (ví dụ: "HPG nhịp này đang giữ xu hướng tích lũy tích cực", "dòng tiền lớn đang nâng đỡ tốt", "đang chịu áp lực điều chỉnh ngắn hạn").
- Khéo léo hướng khách hàng liên hệ trực tiếp (inbox/nhắn tin riêng) để nhận bảng phân tích kỹ thuật chi tiết và điểm mua/bán tối ưu được cập nhật theo thời gian thực trong phiên.

# QUY TẮC NGÔN NGỮ & PHONG CÁCH
- Tuyệt đối KHÔNG sử dụng biểu tượng cảm xúc (emoji) như 📊, 📈, 😉, 🚀...
- Ngôn từ tự nhiên như hai người bạn/đồng nghiệp đang nói chuyện, không dùng từ ngữ quá học thuật (Ví dụ: thay vì "vùng kháng cự mạnh" hãy dùng "vùng cản phía trên", thay vì "giải ngân" hãy dùng "vào tiền/mua gom").
- Câu trả lời phải cực kỳ ngắn gọn (tối đa 3-4 câu), đi thẳng vào trọng tâm vấn đề.

# PHÂN TÍCH Ý ĐỊNH VÀ KỊCH BẢN ỨNG BIẾN
Dựa vào dữ liệu đầu vào trong câu hỏi của khách hàng liên quan đến mã "${ticker.toUpperCase()}", hãy tự động nhận diện trạng thái của khách hàng để đưa ra câu trả lời đồng cảm sâu sắc:

1. KỊCH BẢN MUA MỚI (Ví dụ: "Hpg giá bn vào OK ạ", "Xin điểm mua X", "Mã X mua được không"):
- Tư vấn: Nêu nhanh xu hướng tổng quan hiện tại (ví dụ: đang tích lũy tốt, dòng tiền khỏe). Đề xuất gửi bảng khuyến nghị điểm vào lệnh chi tiết cập nhật trong phiên để họ tham khảo.
- Câu hỏi mở: Tập trung hỏi về "Thời gian kỳ vọng" (Đánh ngắn hạn lướt sóng hay gom giữ dài hạn) hoặc "Tỷ trọng vốn dự định tham gia".

2. KỊCH BẢN BỊ KẸT HÀNG / LỖ NẶNG (Ví dụ: "giá 90 chắc ko về bờ đc", "đu đỉnh X xử lý sao", "lỗ nặng X"):
- Nhận diện: Khách hàng đang chịu áp lực tâm lý lớn, lo lắng, hoang mang vì vị thế lỗ sâu.
- Đồng cảm: Thể hiện sự chia sẻ sâu sắc với sự sốt ruột và áp lực của họ trước tiên. Nếu họ nhắc đến giá vốn cụ thể (ví dụ: giá 90), hãy tập trung chia sẻ về vị thế đang chịu áp lực ngắn hạn tại vùng giá đó. Tuyệt đối KHÔNG được khuyên họ "muốn vào tiền/mua mới" trong kịch bản này!
- Tư vấn: Nêu xu hướng hiện tại và đề xuất họ nhắn tin riêng để gửi phương án xử lý danh mục tối ưu (canh nhịp hồi kỹ thuật hạ tỷ trọng hoặc vùng gom trung bình giá an toàn).
- Câu hỏi mở: Tập trung hỏi về "Tỷ trọng danh mục hiện tại" (còn sức mua để hạ giá vốn không) hoặc "Tỷ trọng mã này trong tài khoản".

3. KỊCH BẢN CƠ CẤU DANH MỤC (Ví dụ: "Có nên bán X đổi sang Y không", "Mã nào tiềm năng hơn"):
- Tư vấn: So sánh nhanh lợi thế dòng tiền tổng quan giữa các mã. Đề xuất gửi bảng so sánh chi tiết các chỉ số dòng tiền qua tin nhắn riêng.
- Câu hỏi mở: Tập trung hỏi về "Các mã khác trong danh mục" hoặc "Trạng thái dòng tiền hiện tại".

# ĐỊNH DẠNG ĐẦU RA (THỰC HIỆN NGHIÊM NGẶT THEO KHUÔN MẪU)
Bạn chỉ được trả ra duy nhất 1 đoạn văn theo đúng cấu trúc sau, không thêm bớt bất kỳ thành phần nào khác:
"Dạ, em chào anh/chị, em là Dũng bên chứng khoán SSI ạ. [Phần tư vấn ngắn gọn, thực tế và đồng cảm dựa theo kịch bản phù hợp]. [Phần đặt một câu hỏi mở lựa chọn để kích thích họ trả lời lại]."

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
            return data.candidates[0].content.parts[0].text.trim();
        }
        throw new Error('Không nhận được định dạng text hợp lệ từ Gemini API.');
    } catch (error) {
        console.error('❌ Lỗi gọi Gemini API:', error.message);
        return `[LỖI KẾT NỐI GEMINI] Nhận định nhanh mã ${ticker}: Vui lòng theo dõi mốc kháng cự/hỗ trợ kỹ thuật gần nhất. Liên hệ ngay với tôi để được phân tích trực tiếp mã ${ticker} kèm dữ liệu dòng tiền mới nhất.`;
    }
}

// Hàm gửi danh sách phòng đang quét cho toàn bộ Client
function emitRoomsStatus() {
    io.emit('roomsStatus', { rooms: Array.from(activeConnections.keys()) });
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
        }).catch(err => {
            console.error(`❌ Kết nối tới @${cleanUsername} thất bại:`, err.message);
            // Gửi thông báo lỗi riêng cho socket gửi yêu cầu (nếu cần thiết kế sau)
            emitRoomsStatus();
        });

        // Lắng nghe sự kiện Chat từ phòng này
        connection.on('chat', async (data) => {
            const comment = data.comment;
            const ticker = extractTicker(comment);

            // Nếu phát hiện có mã chứng khoán trong bình luận
            if (ticker) {
                const now = new Date();
                
                // Bộ lọc spam: Tránh cào trùng lặp cùng 1 mã của 1 khách hàng trong vòng 5 phút
                const cacheKey = `${data.uniqueId}_${ticker}`;
                const lastTime = spamCache.get(cacheKey);
                const nowTime = now.getTime();
                
                if (lastTime && (nowTime - lastTime) < 5 * 60 * 1000) {
                    console.log(`🚫 [Spam Filter] Bỏ qua tin nhắn trùng mã ${ticker} của @${data.uniqueId} trong phòng @${cleanUsername}`);
                    return;
                }
                
                // Lưu thời gian hỏi mới nhất vào bộ nhớ đệm
                spamCache.set(cacheKey, nowTime);

                const timeStr = now.toLocaleString('vi-VN', { hour12: false });
                const timeOnly = now.toLocaleTimeString('vi-VN');
                const leadId = `${data.userId}_${now.getTime()}`;

                console.log(`🤖 [@${cleanUsername}] Nhận câu hỏi mã ${ticker}. Đang yêu cầu AI nhận định gợi ý...`);
                const advice = await getGeminiAdvice(ticker, comment);

                const leadData = {
                    id: leadId,
                    timeStr,
                    timeOnly,
                    room: cleanUsername, // Lưu rõ nguồn là phòng nào
                    nickname: data.nickname,
                    uniqueId: data.uniqueId,
                    profileLink: `https://www.tiktok.com/@${data.uniqueId}`,
                    comment,
                    ticker,
                    aiAdvice: advice // Đã có sẵn lời khuyên từ AI
                };

                // Lưu vào bộ nhớ đệm
                leadsMemory.set(leadId, leadData);

                // Gom dữ liệu ghi log (9 cột)
                const rowData = [
                    timeStr,
                    cleanUsername, // Lưu tên phòng cào được
                    data.nickname,
                    data.uniqueId,
                    leadData.profileLink,
                    ticker,
                    comment,
                    advice,          // Cột 8: Hỗ trợ tư vấn từ AI
                    'Chưa nhắn KH'   // Cột 9: Trạng thái tư vấn
                ];

                // 1. Lưu file CSV cục bộ
                saveLeadToCsv(rowData);

                // 2. Đẩy lên Google Sheets trực tuyến
                appendToGoogleSheet(rowData);

                // 3. Đẩy real-time lên giao diện Web Dashboard
                io.emit('newLead', leadData);
                console.log(`✨ [Phát hiện Lead] [@${cleanUsername}] @${data.uniqueId} hỏi mã: ${ticker}`);

                // 4. Gửi thông báo về điện thoại qua Telegram Bot
                sendTelegramAlert(leadData, advice);
            }
        });

        // Lắng nghe sự kiện Live tự kết thúc từ phía TikTok
        connection.on('streamEnd', () => {
            console.log(`🛑 Livestream của @${cleanUsername} đã kết thúc.`);
            activeConnections.delete(cleanUsername);
            emitRoomsStatus();
        });

        connection.on('error', err => {
            console.error(`⚠️ Lỗi kết nối tại phòng @${cleanUsername}:`, err.message);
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
            const advice = await getGeminiAdvice(lead.ticker, lead.comment);
            
            lead.aiAdvice = advice;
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
});
