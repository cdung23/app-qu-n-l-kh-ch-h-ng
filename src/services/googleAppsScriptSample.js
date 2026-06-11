/**
 * GOOGLE APPS SCRIPT WEB WEBHOOK FOR TIKTOK LIVE ADVISOR (BẢN HOÀN CHỈNH TỰ ĐỘNG CHUYỂN SHEET)
 * Hướng dẫn sử dụng:
 * 1. Mở file Google Sheet của bạn.
 * 2. Chọn Tiện ích mở rộng (Extensions) > Apps Script.
 * 3. Dán đè toàn bộ đoạn code dưới đây vào file Code.gs.
 * 4. Nhấn nút Save (Lưu - Ctrl + S).
 * 5. Chọn Triển khai (Deploy) > Quản lý các bản triển khai (Manage deployments).
 * 6. Chọn bản triển khai Web App hiện tại, nhấn Chỉnh sửa (bút chì), ở mục Phiên bản chọn "Phiên bản mới", nhấn Triển khai (Deploy).
 */

// Tên các trang tính
var MAIN_SHEET_NAME = "Sheet1";            // Tên Sheet chính chứa khách chưa nhắn
var SENT_SHEET_NAME = "Đã nhắn KH";        // Tên Sheet chứa khách đã nhắn
var REP_SHEET_NAME = "Khách rep tin nhắn";   // Tên Sheet chứa khách đã trả lời tin nhắn

/**
 * 1. WEBHOOK TIẾP NHẬN YÊU CẦU TỪ SERVER NODE.JS (BOT TELEGRAM & WEB DASHBOARD)
 */
function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    
    // Các tùy chọn Dropdown cho cột Trạng thái (Đã cập nhật trạng thái mới)
    var dropdownValues = ["Chưa nhắn KH", "Đã nhắn KH", "Khách rep tin nhắn", "Không quan tâm"];
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(dropdownValues, true)
      .setAllowInvalid(false)
      .build();
    
    if (data.action === 'append') {
      var lastRow = sheet.getLastRow() + 1;
      
      // Ghi các cột dữ liệu từ A đến H (Cột 1 đến 8)
      sheet.getRange(lastRow, 1).setValue(data.timeStr);
      sheet.getRange(lastRow, 2).setValue(data.room);
      sheet.getRange(lastRow, 3).setValue(data.nickname);
      sheet.getRange(lastRow, 4).setValue(data.uniqueId);
      sheet.getRange(lastRow, 5).setValue(data.profileLink);
      sheet.getRange(lastRow, 6).setValue(data.ticker);
      sheet.getRange(lastRow, 7).setValue(data.comment);
      sheet.getRange(lastRow, 8).setValue(data.advice);
      
      // Cột 9: Trạng thái tư vấn mặc định là "Chưa nhắn KH"
      var statusValue = data.leadStatus || data.status || "Chưa nhắn KH";
      var statusCell = sheet.getRange(lastRow, 9);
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
      
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var mainSheet = ss.getSheetByName(MAIN_SHEET_NAME) || ss.getActiveSheet();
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
 * 2. TỰ ĐỘNG CHẠY KHI ANH/CHỊ SỬA TRẠNG THÁI BẰNG TAY TRỰC TIẾP TRÊN TRANG TÍNH GOOGLE SHEETS
 */
function onEdit(e) {
  try {
    var range = e.range;
    var sheet = range.getSheet();
    var sheetName = sheet.getName();
    
    // Chỉ kích hoạt nếu sửa dữ liệu ở Sheet chính (Sheet1) và sửa tại cột số 9 (Cột Trạng thái)
    if (sheetName === MAIN_SHEET_NAME && range.getColumn() === 9) {
      var row = range.getRow();
      if (row < 2) return; // Bỏ qua dòng tiêu đề dòng 1
      
      var status = range.getValue();
      
      var dropdownValues = ["Chưa nhắn KH", "Đã nhắn KH", "Khách rep tin nhắn", "Không quan tâm"];
      var rule = SpreadsheetApp.newDataValidation()
        .requireValueInList(dropdownValues, true)
        .setAllowInvalid(false)
        .build();
        
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      
      // Nếu sửa sang "Đã nhắn KH" hoặc "Khách rep tin nhắn" -> tự động tạo/chuyển sheet phụ và xóa dòng ở sheet chính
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
        
        // Xóa dòng tại Sheet chính (Sheet1)
        sheet.deleteRow(row);
      } else {
        // Đối với các trạng thái khác sửa tại chỗ, tô lại màu sắc
        if (status === 'Không quan tâm') {
          range.setBackground("#f1f3f4").setFontColor("#5f6368").setFontWeight("normal");
        } else {
          range.setBackground("#fce8e6").setFontColor("#c5221f").setFontWeight("bold");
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
  Logger.log("Đã áp dụng thành công Dropdown và định dạng màu sắc cho các dòng cũ.");
}

/**
 * 4. HÀM PHỤ CHẠY 1 LẦN: DI CHUYỂN HÀNG LOẠT KHÁCH HÀNG ĐÃ NHẮN / ĐÃ REP HIỆN TẠI SANG SHEET MỚI
 */
function archiveExistingSentAndRepLeads() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var mainSheet = ss.getSheetByName(MAIN_SHEET_NAME) || ss.getActiveSheet();
  var lastRow = mainSheet.getLastRow();
  if (lastRow < 2) return;
  
  var dropdownValues = ["Chưa nhắn KH", "Đã nhắn KH", "Khách rep tin nhắn", "Không quan tâm"];
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(dropdownValues, true)
    .setAllowInvalid(false)
    .build();
    
  var dataRange = mainSheet.getRange(1, 1, lastRow, 9).getValues();
  
  var movedCount = 0;
  // Duyệt ngược từ dưới lên để khi xóa dòng không bị lệch index
  for (var i = lastRow - 1; i >= 1; i--) {
    var status = dataRange[i][8]; // Cột 9 (index 8)
    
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
  Logger.log("Đã di chuyển xong toàn bộ " + movedCount + " dòng khách cũ sang Sheet phụ tương ứng.");
}
