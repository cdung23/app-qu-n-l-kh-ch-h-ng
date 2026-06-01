# TikTok Live Leads Finder 🚀

Ứng dụng hỗ trợ Chuyên gia tư vấn chứng khoán tự động cào câu hỏi, lọc mã cổ phiếu thời gian thực từ nhiều phòng livestream TikTok và đồng bộ hóa trực tiếp lên Google Sheets kèm phân tích từ AI.

## 🌟 Tính năng nổi bật
* **Quét đa phòng (Multi-Room):** Quét đồng thời nhiều livestream đối thủ song song.
* **Bộ lọc mã cổ phiếu (Ticker Filter):** Tự động lọc và nhận diện 129+ mã chứng khoán Việt Nam.
* **Đồng bộ Google Sheets Webhook:** Đẩy dữ liệu thời gian thực trực tuyến lên Google Sheet định dạng đẹp.
* **Chống spam tin nhắn:** Bộ lọc chặn trùng lặp tin nhắn của cùng một khách hàng trong vòng 5 phút.
* **Tư vấn gợi ý từ AI Gemini:** Tự động tạo câu trả lời theo đúng phong cách chuyên gia chứng khoán SSI.

## ⚙️ Hướng dẫn cài đặt & Cấu hình

1. Cài đặt các thư viện cần thiết:
   ```bash
   npm install
   ```
2. Tạo file `.env` tại thư mục gốc và cấu hình các thông số sau (xem chi tiết tại [.env.example](.env.example)):
   ```env
   PORT=3000
   GOOGLE_SHEET_WEBHOOK_URL=link_web_app_apps_script_cua_ban
   GEMINI_API_KEY=api_key_gemini_cua_ban
   ```

## 🚀 Cách chạy ứng dụng
```bash
node index.js
```
Mở trình duyệt truy cập: **[http://localhost:3000](http://localhost:3000)** để sử dụng giao diện Dashboard.
