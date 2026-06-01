import { google } from 'googleapis';
import dotenv from 'dotenv';

dotenv.config();

// Cấu hình xác thực JWT
const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
const privateKey = process.env.GOOGLE_PRIVATE_KEY;
const spreadsheetId = process.env.GOOGLE_SHEET_ID;

let auth = null;
let sheets = null;

const webhookUrl = process.env.GOOGLE_SHEET_WEBHOOK_URL;

if (webhookUrl) {
    console.log('🔗 Đã thiết lập cấu hình đồng bộ Google Sheets qua Webhook URL.');
} else if (email && privateKey && spreadsheetId) {
    try {
        // Thay thế ký tự xuống dòng trong Private Key
        const formattedKey = privateKey.replace(/\\n/g, '\n');
        
        auth = new google.auth.JWT(
            email,
            null,
            formattedKey,
            ['https://www.googleapis.com/auth/spreadsheets']
        );
        
        sheets = google.sheets({ version: 'v4', auth });
        console.log('🛡️ Đã thiết lập cấu hình xác thực Google Sheets API.');
    } catch (e) {
        console.error('❌ Thiết lập xác thực Google Sheets thất bại:', e.message);
    }
} else {
    console.log('ℹ️ Google Sheets chưa được cấu hình trong file .env. Hệ thống sẽ tạm thời chỉ lưu file CSV cục bộ.');
}

/**
 * Ghi đè hoặc thêm hàng mới vào Google Sheet
 * @param {Array} rowData - [Thời gian, Kênh Live, Tên Khách Hàng, TikTok ID, Link Profile, Mã Cổ Phiếu, Câu Hỏi, Trạng thái]
 */
export async function appendToGoogleSheet(rowData) {
    const webhookUrl = process.env.GOOGLE_SHEET_WEBHOOK_URL;

    // Cách 1: Sử dụng Google Apps Script Webhook (Dễ cấu hình nhất cho người dùng)
    if (webhookUrl) {
        try {
            const response = await fetch(webhookUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    timeStr: rowData[0],
                    room: rowData[1],
                    nickname: rowData[2],
                    uniqueId: rowData[3],
                    profileLink: rowData[4],
                    ticker: rowData[5],
                    comment: rowData[6],
                    status: rowData[7]
                })
            });
            const text = await response.text();
            console.log(`🚀 [Google Sheets Webhook] Đã đẩy câu hỏi lên Sheets. Phản hồi: ${text}`);
            return true;
        } catch (error) {
            console.error('❌ Lỗi đẩy dữ liệu qua Google Sheets Webhook:', error.message);
            return false;
        }
    }

    // Cách 2: Sử dụng Google Sheets API (Yêu cầu tài khoản Service Account)
    if (!sheets || !spreadsheetId) {
        return false;
    }

    try {
        await sheets.spreadsheets.values.append({
            spreadsheetId,
            range: 'Sheet1!A:H',
            valueInputOption: 'USER_ENTERED',
            requestBody: {
                values: [rowData]
            }
        });
        console.log(`🚀 [Google Sheets API] Đã đẩy câu hỏi của @${rowData[3]} (${rowData[5]}) lên Sheets.`);
        return true;
    } catch (error) {
        console.error('❌ Lỗi đẩy dữ liệu lên Google Sheets API:', error.message);
        return false;
    }
}
