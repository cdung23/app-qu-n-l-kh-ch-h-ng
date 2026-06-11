/**
 * GOOGLE APPS SCRIPT WEB WEBHOOK FOR TIKTOK LIVE ADVISOR (BẢN HOÀN CHỈNH TỰ ĐỘNG CHUYỂN SHEET 2 CHIỀU)
 * Hướng dẫn sử dụng:
 * 1. Mở file Google Sheet của bạn.
 * 2. Chọn Tiện ích mở rộng (Extensions) > Apps Script.
 * 3. Dán đè toàn bộ đoạn code dưới đây vào file Code.gs.
 * 4. Nhấn nút Save (Lưu - Ctrl + S).
 * 5. Chọn Triển khai (Deploy) > Quản lý các bản triển khai (Manage deployments).
 * 6. Chọn bản triển khai Web App hiện tại, nhấn Chỉnh sửa (bút chì), ở mục Phiên bản chọn "Phiên bản mới", nhấn Triển khai (Deploy).
 */

// Tên các trang tính phụ dùng để lưu trữ
var SENT_SHEET_NAME = "Đã nhắn KH";        // Tên Sheet chứa khách đã nhắn
var REP_SHEET_NAME = "Khách rep tin nhắn";   // Tên Sheet chứa khách đã trả lời tin nhắn

/**
 * 1. WEBHOOK TIẾP NHẬN YÊU CẦU TỪ SERVER NODE.JS (BOT TELEGRAM & WEB DASHBOARD)
 */
function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    
    // Tự động lấy Sheet đầu tiên (ở ngoài cùng bên trái) làm Sheet chính chứa Lead
    var mainSheet = ss.getSheets()[0];
    
    // Các tùy chọn Dropdown cho cột Trạng thái (Đã cập nhật trạng thái mới)
    var dropdownValues = ["Chưa nhắn KH", "Đã nhắn KH", "Khách rep tin nhắn", "Không quan tâm"];
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(dropdownValues, true)
      .setAllowInvalid(false)
      .build();
    
    if (data.action === 'append') {
      var lastRow = mainSheet.getLastRow() + 1;
      
      // Ghi các cột dữ liệu từ A đến H (Cột 1 đến 8)
      mainSheet.getRange(lastRow, 1).setValue(data.timeStr);
      mainSheet.getRange(lastRow, 2).setValue(data.room);
      mainSheet.getRange(lastRow, 3).setValue(data.nickname);
      mainSheet.getRange(lastRow, 4).setValue(data.uniqueId);
      mainSheet.getRange(lastRow, 5).setValue(data.profileLink);
      mainSheet.getRange(lastRow, 6).setValue(data.ticker);
      mainSheet.getRange(lastRow, 7).setValue(data.comment);
      mainSheet.getRange(lastRow, 8).setValue(data.advice);
      
      // Cột 9: Trạng thái tư vấn mặc định là "Chưa nhắn KH"
      var statusValue = data.leadStatus || data.status || "Chưa nhắn KH";
      var statusCell = mainSheet.getRange(lastRow, 9);
      statusCell.setValue(statusValue);
      
      // Áp dụng Dropdown
      statusCell.setDataValidation(rule);
      statusCell.setHorizontalAlignment("center");
      statusCell.setBackground("#fce8e6").setFontColor("#c5221f").setFontWeight("bold");
      
      return ContentService.createTextOutput("Append Success");
    } 
    
    if (data.action === 'updateStatus') {
      var uniqueId = data.uniqueId;
      var ticker = data.ticker;
      var status = data.status;
      
      var lastRow = mainSheet.getLastRow();
      if (lastRow < 2) {
        return ContentService.createTextOutput("Sheet is empty");
      }
      
      var dataRange = mainSheet.getRange(1, 1, lastRow, 9).getValues();
      
      // Tìm dòng khớp (Quét từ dưới lên để lấy dòng mới nhất)
      for (var i = lastRow - 1; i >= 0; i--) {
        if (dataRange[i][3] === uniqueId && dataRange[i][5] === ticker) {
          var targetRow = i + 1;
          
          // Kiểm tra nếu trạng thái mới yêu cầu chuyển sang Sheet phụ tương ứng
          if (status === 'Đã nhắn KH' || status === 'Khách rep tin nhắn') {
            var targetSheetName = (status === 'Đã nhắn KH') ? SENT_SHEET_NAME : REP_SHEET_NAME;
            var bgColor = (status === 'Đã nhắn KH') ? "#e8f0fe" : "#e6f4ea"; // Xanh dương nhạt vs Xanh lá nhạt
            var txtColor = (status === 'Đã nhắn KH') ? "#1a73e8" : "#137333"; // Xanh dương đậm vs Xanh lá đậm
            
            var targetSheet = ss.getSheetByName(targetSheetName);
            if (!targetSheet) {
              targetSheet = ss.insertSheet(targetSheetName);
              // Sao chép dòng tiêu đề
              var headers = mainSheet.getRange(1, 1, 1, 9).getValues();
              targetSheet.getRange(1, 1, 1, 9).setValues(headers);
              targetSheet.getRange(1, 1, 1, 9).setFontWeight("bold").setBackground("#f1f3f4").setHorizontalAlignment("center");
            }
            
            // Lấy toàn bộ dữ liệu dòng hiện tại và cập nhật trạng thái mới
            var rowValues = mainSheet.getRange(targetRow, 1, 1, 9).getValues();
            rowValues[0][8] = status;
            
            // Chèn dòng dữ liệu vào Sheet đích
            var targetLastRow = targetSheet.getLastRow() + 1;
            targetSheet.getRange(targetLastRow, 1, 1, 9).setValues(rowValues);
            
            // Định dạng ô trạng thái ở Sheet mới
            var statusCellInTarget = targetSheet.getRange(targetLastRow, 9);
            statusCellInTarget.setDataValidation(rule)
              .setHorizontalAlignment("center")
              .setBackground(bgColor)
              .setFontColor(txtColor)
              .setFontWeight("bold");
            
            // Xóa dòng tại Sheet chính
            mainSheet.deleteRow(targetRow);
            
            return ContentService.createTextOutput("Move Success to " + targetSheetName);
          } else {
            // Đối với các trạng thái khác (Không quan tâm, Chưa nhắn KH), cập nhật trực tiếp tại chỗ trên Sheet hiện tại
            var statusCell = mainSheet.getRange(targetRow, 9);
            statusCell.setValue(status);
            statusCell.setDataValidation(rule);
            
            if (status === 'Không quan tâm') {
              statusCell.setBackground("#f1f3f4").setFontColor("#5f6368").setFontWeight("normal");
            } else {
              statusCell.setBackground("#fce8e6").setFontColor("#c5221f").setFontWeight("bold");
            }
            return ContentService.createTextOutput("Update Success");
          }
        }
      }
      return ContentService.createTextOutput("Lead not found");
    }
  } catch (err) {
    return ContentService.createTextOutput("Error: " + err.message);
  }
}

/**
 * 2. TỰ ĐỘNG CHẠY KHI ANH/CHỊ SỬA TRẠNG THÁI BẰNG TAY TRỰC TIẾP TRÊN TRANG TÍNH GOOGLE SHEETS (HỖ TRỢ 2 CHIỀU)
 */
function onEdit(e) {
  try {
    var range = e.range;
    var sheet = range.getSheet();
    var sheetName = sheet.getName();
    
    // Chỉ kích hoạt nếu sửa dữ liệu tại cột số 9 (Cột Trạng thái)
    if (range.getColumn() === 9) {
      var row = range.getRow();
      if (row < 2) return; // Bỏ qua dòng tiêu đề dòng 1
      
      var status = range.getValue();
      
      var dropdownValues = ["Chưa nhắn KH", "Đã nhắn KH", "Khách rep tin nhắn", "Không quan tâm"];
      var rule = SpreadsheetApp.newDataValidation()
        .requireValueInList(dropdownValues, true)
        .setAllowInvalid(false)
        .build();
        
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var mainSheet = ss.getSheets()[0]; // Lấy Sheet đầu tiên làm Sheet chính chứa dữ liệu nguồn
      
      // --- TRƯỜNG HỢP A: SỬA TRÊN SHEET CHÍNH (Chuyển xuôi sang Sheet phụ) ---
      if (sheetName !== SENT_SHEET_NAME && sheetName !== REP_SHEET_NAME) {
        if (status === 'Đã nhắn KH' || status === 'Khách rep tin nhắn') {
          var targetSheetName = (status === 'Đã nhắn KH') ? SENT_SHEET_NAME : REP_SHEET_NAME;
          var bgColor = (status === 'Đã nhắn KH') ? "#e8f0fe" : "#e6f4ea"; // Xanh dương nhạt vs Xanh lá nhạt
          var txtColor = (status === 'Đã nhắn KH') ? "#1a73e8" : "#137333"; // Xanh dương đậm vs Xanh lá đậm
          
          var targetSheet = ss.getSheetByName(targetSheetName);
          if (!targetSheet) {
            targetSheet = ss.insertSheet(targetSheetName);
            // Sao chép dòng tiêu đề
            var headers = sheet.getRange(1, 1, 1, 9).getValues();
            targetSheet.getRange(1, 1, 1, 9).setValues(headers);
            targetSheet.getRange(1, 1, 1, 9).setFontWeight("bold").setBackground("#f1f3f4").setHorizontalAlignment("center");
          }
          
          // Lấy toàn bộ dữ liệu dòng hiện tại
          var rowValues = sheet.getRange(row, 1, 1, 9).getValues();
          
          // Ghi vào dòng cuối của sheet phụ đích
          var targetLastRow = targetSheet.getLastRow() + 1;
          targetSheet.getRange(targetLastRow, 1, 1, 9).setValues(rowValues);
          
          // Cấu hình Dropdown và màu sắc tại sheet mới
          var statusCellInTarget = targetSheet.getRange(targetLastRow, 9);
          statusCellInTarget.setDataValidation(rule)
            .setHorizontalAlignment("center")
            .setBackground(bgColor)
            .setFontColor(txtColor)
            .setFontWeight("bold");
          
          // Xóa dòng tại Sheet đang chỉnh sửa
          sheet.deleteRow(row);
        } else {
          // Các trạng thái khác sửa tại chỗ trên Sheet chính
          if (status === 'Không quan tâm') {
            range.setBackground("#f1f3f4").setFontColor("#5f6368").setFontWeight("normal");
          } else {
            range.setBackground("#fce8e6").setFontColor("#c5221f").setFontWeight("bold");
          }
        }
      }
      
      // --- TRƯỜNG HỢP B: ANH/CHỊ SỬA TRÊN SHEET PHỤ (Bấm nhầm và muốn chuyển ngược về Sheet chính) ---
      else if (sheetName === SENT_SHEET_NAME || sheetName === REP_SHEET_NAME) {
        // Nếu chuyển về lại "Chưa nhắn KH" hoặc "Không quan tâm" -> Di chuyển ngược lại Sheet chính
        if (status === 'Chưa nhắn KH' || status === 'Không quan tâm') {
          var rowValues = sheet.getRange(row, 1, 1, 9).getValues();
          
          // Ghi ngược lại Sheet chính
          var mainLastRow = mainSheet.getLastRow() + 1;
          mainSheet.getRange(mainLastRow, 1, 1, 9).setValues(rowValues);
          
          // Cấu hình Dropdown và tô màu cho dòng khi quay lại Sheet chính
          var mainStatusCell = mainSheet.getRange(mainLastRow, 9);
          mainStatusCell.setDataValidation(rule).setHorizontalAlignment("center");
          
          if (status === 'Không quan tâm') {
            mainStatusCell.setBackground("#f1f3f4").setFontColor("#5f6368").setFontWeight("normal");
          } else {
            mainStatusCell.setBackground("#fce8e6").setFontColor("#c5221f").setFontWeight("bold");
          }
          
          // Xóa dòng này ở Sheet phụ hiện tại
          sheet.deleteRow(row);
        }
        // Nếu chuyển đổi chéo giữa 2 sheet phụ (Ví dụ: Từ "Đã nhắn KH" sang "Khách rep tin nhắn")
        else if (status === 'Đã nhắn KH' || status === 'Khách rep tin nhắn') {
          var targetSheetName = (status === 'Đã nhắn KH') ? SENT_SHEET_NAME : REP_SHEET_NAME;
          
          if (sheetName !== targetSheetName) {
            var bgColor = (status === 'Đã nhắn KH') ? "#e8f0fe" : "#e6f4ea";
            var txtColor = (status === 'Đã nhắn KH') ? "#1a73e8" : "#137333";
            
            var targetSheet = ss.getSheetByName(targetSheetName);
            if (!targetSheet) {
              targetSheet = ss.insertSheet(targetSheetName);
              var headers = sheet.getRange(1, 1, 1, 9).getValues();
              targetSheet.getRange(1, 1, 1, 9).setValues(headers);
              targetSheet.getRange(1, 1, 1, 9).setFontWeight("bold").setBackground("#f1f3f4").setHorizontalAlignment("center");
            }
            
            var rowValues = sheet.getRange(row, 1, 1, 9).getValues();
            var targetLastRow = targetSheet.getLastRow() + 1;
            targetSheet.getRange(targetLastRow, 1, 1, 9).setValues(rowValues);
            
            var statusCellInTarget = targetSheet.getRange(targetLastRow, 9);
            statusCellInTarget.setDataValidation(rule)
              .setHorizontalAlignment("center")
              .setBackground(bgColor)
              .setFontColor(txtColor)
              .setFontWeight("bold");
              
            sheet.deleteRow(row);
          }
        }
      }
    }
  } catch (err) {
    Logger.log("Error in onEdit trigger: " + err.message);
  }
}

/**
 * 3. HÀM PHỤ CHẠY 1 LẦN: ÁP DỤNG DROPDOWN CHO TOÀN BỘ CỘT I DỮ LIỆU CŨ TRÊN SHEET CHÍNH
 */
function applyValidationToExistingRows() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  
  var dropdownValues = ["Chưa nhắn KH", "Đã nhắn KH", "Khách rep tin nhắn", "Không quan tâm"];
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(dropdownValues, true)
    .setAllowInvalid(false)
    .build();
    
  var range = sheet.getRange(2, 9, lastRow - 1, 1);
  range.setDataValidation(rule);
  range.setHorizontalAlignment("center");
  
  // Tự động tô màu tương ứng cho cột Trạng thái để đồng bộ
  var values = range.getValues();
  for (var i = 0; i < values.length; i++) {
    var val = values[i][0];
    var cell = range.getCell(i + 1, 1);
    if (val === 'Chưa nhắn KH') {
      cell.setBackground("#fce8e6").setFontColor("#c5221f").setFontWeight("bold");
    } else if (val === 'Đã nhắn KH') {
      cell.setBackground("#e8f0fe").setFontColor("#1a73e8").setFontWeight("bold");
    } else if (val === 'Khách rep tin nhắn') {
      cell.setBackground("#e6f4ea").setFontColor("#137333").setFontWeight("bold");
    } else if (val === 'Không quan tâm') {
      cell.setBackground("#f1f3f4").setFontColor("#5f6368").setFontWeight("normal");
    }
  }
}

/**
 * 4. HÀM PHỤ CHẠY 1 LẦN: DI CHUYỂN HÀNG LOẠT KHÁCH HÀNG ĐÃ NHẮN / ĐÃ REP HIỆN TẠI SANG SHEET MỚI
 */
function archiveExistingSentAndRepLeads() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  // Tự động lấy Sheet đầu tiên (ở ngoài cùng bên trái) làm Sheet chính chứa dữ liệu nguồn
  var mainSheet = ss.getSheets()[0];
  var lastRow = mainSheet.getLastRow();
  if (lastRow < 2) return;
  
  var dropdownValues = ["Chưa nhắn KH", "Đã nhắn KH", "Khách rep tin nhắn", "Không quan tâm"];
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(dropdownValues, true)
    .setAllowInvalid(false)
    .build();
    
  var dataRange = mainSheet.getRange(1, 1, lastRow, 9).getValues();
  
  var movedCount = 0;
  for (var i = lastRow - 1; i >= 1; i--) {
    var status = dataRange[i][8];
    
    if (status === 'Đã nhắn KH' || status === 'Khách rep tin nhắn') {
      var targetSheetName = (status === 'Đã nhắn KH') ? SENT_SHEET_NAME : REP_SHEET_NAME;
      var bgColor = (status === 'Đã nhắn KH') ? "#e8f0fe" : "#e6f4ea";
      var txtColor = (status === 'Đã nhắn KH') ? "#1a73e8" : "#137333";
      
      var targetSheet = ss.getSheetByName(targetSheetName);
      if (!targetSheet) {
        targetSheet = ss.insertSheet(targetSheetName);
        var headers = mainSheet.getRange(1, 1, 1, 9).getValues();
        targetSheet.getRange(1, 1, 1, 9).setValues(headers);
        targetSheet.getRange(1, 1, 1, 9).setFontWeight("bold").setBackground("#f1f3f4").setHorizontalAlignment("center");
      }
      
      var rowValues = mainSheet.getRange(i + 1, 1, 1, 9).getValues();
      var targetLastRow = targetSheet.getLastRow() + 1;
      targetSheet.getRange(targetLastRow, 1, 1, 9).setValues(rowValues);
      
      var statusCellInTarget = targetSheet.getRange(targetLastRow, 9);
      statusCellInTarget.setDataValidation(rule)
        .setHorizontalAlignment("center")
        .setBackground(bgColor)
        .setFontColor(txtColor)
        .setFontWeight("bold");
        
      mainSheet.deleteRow(i + 1);
      movedCount++;
    }
  }
}
