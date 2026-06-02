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
                    action: 'append',
                    timeStr: rowData[0],
                    room: rowData[1],
                    nickname: rowData[2],
                    uniqueId: rowData[3],
                    profileLink: rowData[4],
                    ticker: rowData[5],
                    comment: rowData[6],
                    advice: rowData[7],
                    status: rowData[7],     // Tương thích ngược: Apps Script cũ lấy status làm cột 8
                    leadStatus: rowData[8] // Apps Script mới lấy leadStatus làm cột 9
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
            range: 'Sheet1!A:I', // Quét đến cột I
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

/**
 * Cập nhật trạng thái của lead trên Google Sheets thành "Đã nhắn KH"
 */
export async function updateGoogleSheetStatus(uniqueId, ticker, status) {
    const webhookUrl = process.env.GOOGLE_SHEET_WEBHOOK_URL;

    if (webhookUrl) {
        try {
            const response = await fetch(webhookUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    action: 'updateStatus',
                    uniqueId,
                    ticker,
                    status
                })
            });
            const text = await response.text();
            console.log(`🚀 [Google Sheets Webhook] Yêu cầu cập nhật trạng thái cho @${uniqueId} (${ticker}) -> ${status}. Phản hồi: ${text}`);
            return true;
        } catch (error) {
            console.error('❌ Lỗi cập nhật trạng thái qua Google Sheets Webhook:', error.message);
            return false;
        }
    }

    if (!sheets || !spreadsheetId) {
        return false;
    }

    try {
        // Đọc dữ liệu từ Sheet để tìm dòng cần sửa
        const response = await sheets.spreadsheets.values.get({
            spreadsheetId,
            range: 'Sheet1!A:I',
        });
        const rows = response.data.values;
        if (!rows || rows.length === 0) {
            console.log('ℹ️ Không tìm thấy dòng nào trên Google Sheet.');
            return false;
        }

        // Tìm dòng khớp (Duyệt ngược từ cuối để lấy dòng mới nhất)
        let targetRowIndex = -1;
        for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i];
            // Cột D (index 3) là uniqueId (TikTok ID), Cột F (index 5) là ticker
            if (row[3] === uniqueId && row[5] === ticker) {
                targetRowIndex = i + 1; // Google Sheets là 1-indexed
                break;
            }
        }

        if (targetRowIndex !== -1) {
            // Cập nhật cột I (cột thứ 9)
            await sheets.spreadsheets.values.update({
                spreadsheetId,
                range: `Sheet1!I${targetRowIndex}`,
                valueInputOption: 'USER_ENTERED',
                requestBody: {
                    values: [[status]]
                }
            });
            console.log(`🚀 [Google Sheets API] Đã cập nhật trạng thái dòng ${targetRowIndex} cho @${uniqueId} (${ticker}) -> ${status}`);
            return true;
        } else {
            console.log(`⚠️ Không tìm thấy dòng khớp với @${uniqueId} và mã ${ticker} trên Google Sheet.`);
            return false;
        }
    } catch (error) {
        console.error('❌ Lỗi cập nhật trạng thái trên Google Sheets API:', error.message);
        return false;
    }
}

