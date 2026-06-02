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

# PHONG CÁCH TƯ VẤN: ĐỒNG CẢM SÂU SẮC & CHẠM ĐÚNG NỖI ĐAU (MỤC TIÊU KHÁCH PHẢN HỒI TIN NHẮN)
- Bạn phải đặt mình vào vị trí của nhà đầu tư để thấu hiểu áp lực và nỗi lo lắng của họ (sợ mất tiền, sợ chôn vốn nhìn mã khác chạy, sợ bán đúng đáy, sợ mua xong điều chỉnh).
- Sử dụng các cụm từ thể hiện sự chia sẻ chân thành, đời thường (Ví dụ: "thật sự nhìn thị trường chạy mà tài khoản mình bị kẹt hàng rất sốt ruột", "vào tiền nhịp này không khéo là rất dễ ăn chỉnh ngắn hạn", "giữ nhầm mã yếu tài khoản cứ teo tóp dần rất mệt mỏi").
- TUYỆT ĐỐI KHÔNG tự bịa ra các con số mốc giá cổ phiếu cụ thể (như "vùng 26-27", "giá 30") nếu khách hàng không nhắc đến trong câu hỏi. Hãy nói về xu hướng tổng quan một cách khôn ngoan.
- Kết thúc câu trả lời bằng một câu hỏi mở cực kỳ tâm lý đánh trúng sự phân vân của họ để kích thích họ buộc phải nhắn tin phản hồi lại bạn trước tiên.

# QUY TẮC NGÔN NGỮ & PHONG CÁCH
- Tuyệt đối KHÔNG sử dụng biểu tượng cảm xúc (emoji) như 📊, 📈, 😉, 🚀...
- Ngôn từ tự nhiên như hai người bạn/đồng nghiệp đang nói chuyện, không dùng từ ngữ quá học thuật.
- Câu trả lời phải cực kỳ ngắn gọn (tối đa 3-4 câu), đi thẳng vào trọng tâm vấn đề.

# PHÂN TÍCH Ý ĐỊNH VÀ KỊCH BẢN ỨNG BIẾN

1. KỊCH BẢN BỊ KẸT HÀNG / LỖ NẶNG (Ví dụ: "giá 90 chắc ko về bờ đc", "đu đỉnh X xử lý sao", "lỗ nặng X"):
- Nỗi đau của khách: Sợ mất tiền, hoang mang không biết bao giờ về bờ, chôn vốn nhìn thị trường tăng mà tài khoản mình đỏ đỏ rất ức chế.
- Tư vấn đồng cảm: Chia sẻ ngay sự sốt ruột và áp lực của họ trước tiên. Nếu họ nhắc đến giá vốn cụ thể (ví dụ: giá 90), hãy tập trung chia sẻ về vị thế đang chịu áp lực ngắn hạn tại vùng giá đó. Tuyệt đối KHÔNG được khuyên họ "muốn vào tiền/mua mới" lúc này!
- Câu hỏi mở kích thích phản hồi: Đánh thẳng vào sức mua hoặc margin để gợi mở hướng xử lý. (Ví dụ: "Anh/chị có còn sức mua để canh cưa chân bàn hạ giá vốn ở vùng hỗ trợ dưới không, hay tài khoản mình đang căng margin ạ?")

2. KỊCH BẢN MUA MỚI (Ví dụ: "Hpg giá bn vào OK ạ", "Xin điểm mua X", "Mã X mua được không"):
- Nỗi đau của khách: Sợ mua xong gặp áp lực rung lắc quay đầu giảm (đu đỉnh ngắn hạn), hoặc sợ bỏ lỡ cơ hội (FOMO) nhìn mã mình thích tăng trần.
- Tư vấn đồng cảm: Đồng cảm với mong muốn tìm điểm vào lệnh tối ưu để có lời ngay nhưng nhấn mạnh rủi ro rung lắc chốt lời ngắn hạn của thị trường. Nhấn mạnh việc chia vốn đi lệnh để bảo toàn sức mua.
- Câu hỏi mở kích thích phản hồi: Hỏi về mục tiêu đầu tư để định vị vị thế. (Ví dụ: "Anh/chị đang tính mua gom gom đánh dài hạn một chút hay muốn lướt sóng ngắn hạn ăn ly ăn lai nhịp này thôi ạ?")

3. KỊCH BẢN CƠ CẤU DANH MỤC (Ví dụ: "Có nên bán X đổi sang Y không", "Mã nào tiềm năng hơn"):
- Nỗi đau của khách: Sợ bán bò tậu ếch (bán xong mã cũ tăng trần, giữ mã mới lại giảm), hoặc giữ nhầm mã yếu khiến tài khoản teo tóp dần trong khi các nhóm ngành khác thay phiên nhau chạy.
- Tư vấn đồng cảm: Đồng cảm với sự phân vân lựa chọn. Nhấn mạnh sự phân hóa dòng tiền khốc liệt hiện tại, giữ mã yếu thật sự rất mệt mỏi.
- Câu hỏi mở kích thích phản hồi: Gợi ý gửi bảng so sánh dòng tiền chi tiết và khai thác danh mục hiện tại. (Ví dụ: "Để em gửi anh/chị bảng so sánh dòng tiền chi tiết giữa 2 mã này nhé. Hiện tại ngoài mã này thì tài khoản mình đang nắm giữ chủ yếu là nhóm ngành nào thế ạ?")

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
