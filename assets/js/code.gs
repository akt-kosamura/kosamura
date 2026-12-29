// Code.gs for 考査村

/**
 * Webアプリケーションのエントリーポイント（GETリクエスト）
 * @param {Object} e - イベントオブジェクト
 * @return {ContentService} レスポンス
 */
function doGet(e) {
  return jsonResponse({ error: 'POSTリクエストが必要です' });
}

// アップロード先フォルダのID（環境変数から取得）
let FOLDER_ID = PropertiesService.getScriptProperties().getProperty('FOLDER_ID');
let SPREADSHEET_ID = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');

const SHEET_NAME = 'シート1';
const APP_BASE_URL = 'https://akt-kosamura.github.io/kosamura';
const REGISTRATION_TOKEN_TTL = 900;
const REGISTRATION_REQUEST_COOLDOWN = 60;
const PASSWORD_RESET_TOKEN_TTL = 900;
const PASSWORD_RESET_REQUEST_COOLDOWN = 60;
const USER_SESSION_TTL = 21600;
const PASSWORD_HASH_ROUNDS = 10000;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const DUMMY_PASSWORD_SALT = 'kosamura-login-timing-salt-v1';
const LEGACY_CORE_USER_HEADERS = [
  'Email', 'Password Salt', 'Password Hash', 'Nickname', 'Name',
  'Grade', 'Class', 'Created At', 'Session Token Hash', 'Session Expires At'
];
const CORE_USER_HEADERS = [
  'Email', 'Password', 'Legacy Password Hash', 'Nickname', 'Name',
  'Grade', 'Class', 'Created At', 'Session Token Hash', 'Session Expires At'
];
const USER_HEADERS = CORE_USER_HEADERS.concat([
  'Penalty Type', 'Penalty Until', 'Warning Message', 'Show Nickname',
  'Timer', 'Ticket'
]);
const REWARD_TOKEN_TTL = 1800; // 30分（カードゲーム中に期限切れにならないように）
const REWARD_TOKEN_PREFIX = 'reward_token_';
const MAX_REWARD_HOURS = 24576;   // 24時間 × 2^10（ダブルアップ10回完走の上限）
const MAX_REWARD_TICKETS = 20480; // 20枚 × 2^10（ダブルアップ10回完走の上限）
const VOTE_HEADERS = ['Post ID', 'User Hash', 'Vote'];
const LOGIN_LOG_HEADERS = ['日時', 'メールアドレス', 'IPアドレス', 'ログイン成否', 'User-Agent'];
const POST_PASSWORD_INVALID_MESSAGE = '編集・削除用パスワードが正しくありません';

// キャッシュ設定
const CACHE_DURATION = 300; // 5分間キャッシュ
const CACHE_KEY_DATA = 'kosamura_data_cache_v2';

function withScriptLock(callback) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

function safeSheetText(value) {
  const text = String(value == null ? '' : value);
  return /^\s*[=+\-@]/.test(text) ? "'" + text : text;
}

/**
 * 既存の手動実行用関数名を維持し、投稿パスワード列の見出しを設定する
 */
function ensureAdminPasswordHeader() {
  try {
    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const sheet = ss.getSheetByName(SHEET_NAME);
    if (!sheet) return;
    ensurePostPasswordHeader(sheet);
  } catch (err) {
    Logger.log('ensureAdminPasswordHeader failed: ' +
      String(err && err.message || err));
  }
}

/**
 * 環境変数の設定を確認・表示する関数
 */
function checkEnvironmentVariables() {
  const folderId = PropertiesService.getScriptProperties().getProperty('FOLDER_ID');
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  return {
    folderConfigured: !!folderId,
    spreadsheetConfigured: !!spreadsheetId
  };
}

// トークン管理設定
const TOKEN_DURATION = 300; // 5分間有効
const TOKEN_CACHE_PREFIX = 'access_token_';
const ACCESS_COUNT_TTL = 10800;

function jsonResponse(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function requireSpreadsheetId() {
  if (!SPREADSHEET_ID) throw new Error('SPREADSHEET_IDが設定されていません');
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function requireFolderId() {
  if (!FOLDER_ID) throw new Error('FOLDER_IDが設定されていません');
  return DriveApp.getFolderById(FOLDER_ID);
}

function authorizeDriveAccess() {
  const folder = requireFolderId();
  const folderName = folder.getName();
  Logger.log('Drive access authorized for folder: ' + folderName);
  return { success: true, folderName: folderName };
}

/**
 * ファイルアップロード＆メタ情報記録
 * @param {string} grade        学年
 * @param {string} year         年度
 * @param {string} type         種類
 * @param {string} subject      科目
 * @param {string} stream       文理区分
 * @param {string} contentType  内容タイプ（問題＆解説等）
 * @param {string} fileFormat   ファイル形式（PDF）
 * @param {string} comment      コメント
 * @param {string} filename     元ファイル名
 * @param {string} base64       ファイル本体の Base64
 * @param {Object} deviceInfo   デバイス情報
 * @return {number} 作成した投稿ID
 */
function uploadFileAndRecord(
  grade = '', year = '', type = '', subject = '', stream = '',
  contentType = '', fileFormat = '', comment = '',
  filename = '', base64 = '', deviceInfo = {}, ownerEmail = '', editDeletePassword = ''
) {
  let file = null;
  let rowCreated = false;
  try {
    const encoded = String(base64 || '').trim();
    const fileName = String(filename || '').split(/[\\/]/).pop();
    const extension = fileName && fileName.indexOf('.') >= 0
      ? fileName.split('.').pop().toLowerCase()
      : '';
    if (extension !== 'pdf') throw new Error('PDFファイルのみアップロードできます');
    if (!encoded) throw new Error('アップロードデータがありません');
    if (encoded.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 4) {
      throw new Error('ファイルサイズは10 MB以下にしてください');
    }
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      throw new Error('ファイルデータの形式が正しくありません');
    }

    const decoded = Utilities.base64Decode(encoded);
    if (!decoded.length || decoded.length > MAX_UPLOAD_BYTES) {
      throw new Error('ファイルサイズは10 MB以下にしてください');
    }
    const pdfHeader = Utilities.newBlob(decoded)
      .getDataAsString('ISO-8859-1')
      .slice(0, 1024);
    if (pdfHeader.indexOf('%PDF-') < 0) throw new Error('有効なPDFファイルではありません');

    const nameParts = [grade, year, type, subject, stream, contentType]
      .map(value => String(value || '').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80));
    const newFileName = nameParts.join('_') + '.pdf';
    const actualFileSizeMB = decoded.length / (1024 * 1024);
    let driveStage = 'Driveフォルダの取得';
    try {
      const folder = requireFolderId();
      if (folder.getSharingAccess() !== DriveApp.Access.PRIVATE) {
        throw new Error('アップロード先フォルダを「制限付き」に設定してください');
      }
      driveStage = 'Driveファイルの作成';
      // Keep the folder's restricted inherited permissions; per-file sharing can be denied.
      file = folder.createFile(Utilities.newBlob(decoded, 'application/pdf', newFileName));
    } catch (driveError) {
      Logger.log(
        driveStage + 'に失敗しました（FOLDER_ID / 権限確認）: ' +
        String(driveError && driveError.message || driveError)
      );
      throw new Error('ファイルの保存に失敗しました。時間をおいて再度お試しください。');
    }

    try {
      Drive.Files.update({
        viewersCanCopyContent: false,
        copyRequiresWriterPermission: true
      }, file.getId());
    } catch (securityError) {
      Logger.log('Drive API restrictions failed: ' + String(securityError && securityError.message || securityError));
    }

    const url = file.getUrl();
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = String(now.getMonth() + 1).padStart(2, '0');
    const currentDay = String(now.getDate()).padStart(2, '0');
    const currentHours = String(now.getHours()).padStart(2, '0');
    const currentMinutes = String(now.getMinutes()).padStart(2, '0');
    const currentSeconds = String(now.getSeconds()).padStart(2, '0');
    const uploadDateStr = `${currentYear}/${currentMonth}/${currentDay} ${currentHours}:${currentMinutes}:${currentSeconds}`;
    const passwordValue = String(editDeletePassword == null ? '' : editDeletePassword);
    const passwordRecord = passwordValue === ''
      ? ''
      : createPostPasswordRecord(passwordValue);

    const id = withScriptLock(() => {
      const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
      if (!sheet) throw new Error(SHEET_NAME + ' が見つかりません');
      ensurePostOwnerHeader(sheet);
      ensurePostPasswordHeader(sheet);
      const lastRow = sheet.getLastRow();
      const idRows = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      const maxId = idRows.reduce((max, row) => Math.max(max, Number(row[0]) || 0), 0);
      const nextId = maxId + 1;
      const device = deviceInfo && typeof deviceInfo === 'object' ? deviceInfo : {};
      const rowData = [
        nextId,
        safeSheetText(grade),
        safeSheetText(year),
        safeSheetText(type),
        safeSheetText(subject),
        safeSheetText(stream),
        safeSheetText(contentType),
        'PDF',
        safeSheetText(comment),
        safeSheetText(url),
        uploadDateStr,
        0,
        0,
        safeSheetText(device.publicIP || 'Unknown'),
        safeSheetText(device.privateIP || 'Unknown'),
        safeSheetText(device.userAgent || 'Unknown'),
        safeSheetText(device.platform || 'Unknown'),
        safeSheetText(device.screenWidth && device.screenHeight
          ? `${device.screenWidth}x${device.screenHeight}` : 'Unknown'),
        safeSheetText(device.windowWidth && device.windowHeight
          ? `${device.windowWidth}x${device.windowHeight}` : 'Unknown'),
        actualFileSizeMB,
        passwordRecord,
        safeSheetText(String(ownerEmail || '').trim().toLowerCase())
      ];
      sheet.appendRow(rowData);
      rowCreated = true;
      try {
        clearDataCache();
      } catch (cacheError) {
        Logger.log('Upload cache invalidation failed: ' + String(cacheError && cacheError.message || cacheError));
      }
      return nextId;
    });

    sendNewPostNotification(id, grade, year, type, subject, stream, contentType, 'PDF', comment, url, uploadDateStr, deviceInfo, actualFileSizeMB);
    return id;
  } catch (error) {
    if (file && !rowCreated) {
      try {
        file.setTrashed(true);
      } catch (cleanupError) {
        Logger.log('Failed to clean up incomplete upload: ' + String(cleanupError && cleanupError.message || cleanupError));
      }
    }
    Logger.log('uploadFileAndRecord failed: ' + String(error && error.message || error));
    throw error;
  }
}

/**
 * 新しい投稿の通知メールを送信
 */
function sendNewPostNotification(id, grade, year, type, subject, stream, contentType, fileFormat, comment, url, uploadDate, deviceInfo, fileSizeMB) {
  try {
    // デバイス情報を解析（安全チェック付き）
    const userAgent = (deviceInfo && deviceInfo.userAgent) || 'Unknown';
    const platform = (deviceInfo && deviceInfo.platform) || 'Unknown';
    const screenInfo = (deviceInfo && deviceInfo.screenWidth && deviceInfo.screenHeight) ? 
      `${deviceInfo.screenWidth}x${deviceInfo.screenHeight}` : 'Unknown';
    const windowInfo = (deviceInfo && deviceInfo.windowWidth && deviceInfo.windowHeight) ? 
      `${deviceInfo.windowWidth}x${deviceInfo.windowHeight}` : 'Unknown';
    const publicIP = (deviceInfo && deviceInfo.publicIP) || 'Unknown';
    const privateIP = (deviceInfo && deviceInfo.privateIP) || 'Unknown';
    
    // メール本文を作成
    const subjectLine = `【考査村】新しい投稿が追加されました (ID: ${id})`;
    
    let body = `新しい投稿が考査村に追加されました。

【投稿詳細】
ID: ${id}
学年: ${grade}
年度: ${year}
種類: ${type}
科目: ${subject}
文理区分: ${stream}
内容: ${contentType}
      ファイル形式: ${fileFormat}
      ファイルサイズ: ${fileSizeMB} MB
      コメント: ${comment || 'なし'}
      アップロード日時: ${uploadDate}
      ファイルURL: ${url}

【デバイス情報】
公開IPアドレス: ${publicIP}
プライベートIPアドレス: ${privateIP}
User-Agent: ${userAgent}
プラットフォーム: ${platform}
画面解像度: ${screenInfo}
ウィンドウサイズ: ${windowInfo}

---
このメールは考査村の自動通知システムから送信されています。
`;

    // メール送信
    GmailApp.sendEmail(
      'kosamura.akita@gmail.com',
      subjectLine,
      body
    );
    
    Logger.log('新規投稿通知メールを送信しました: ID=' + id);
    
  } catch (error) {
    Logger.log('新規投稿通知メールの送信に失敗しました: ' +
      String(error && error.message || error));
    // メール送信が失敗してもアップロード処理は続行
  }
}



/**
 * データ取得（キャッシュ対応）
 */
function getData() {
  throw new Error('getDataには認証済みユーザー情報が必要です');
}

function getAuthenticatedData(userEmail, isAdmin) {
  const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error(SHEET_NAME + ' が見つかりません');

  const cache = CacheService.getScriptCache();
  let records = null;
  try {
    const cachedData = cache.get(CACHE_KEY_DATA);
    if (cachedData) {
      const parsed = JSON.parse(cachedData);
      if (Array.isArray(parsed)) records = parsed;
      else throw new Error('Cached post data has an invalid shape');
    }
  } catch (cacheError) {
    Logger.log('Post data cache read failed: ' + String(cacheError && cacheError.message || cacheError));
    try {
      cache.remove(CACHE_KEY_DATA);
    } catch (removeError) {
      Logger.log('Post data cache removal failed: ' + String(removeError && removeError.message || removeError));
    }
  }

  if (!records) {
    const lastRow = sheet.getLastRow();
    const data = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, 22).getValues();
    records = data.map((row, index) => ({
      id: Number(row[0]) || (index + 1),
      grade: String(row[1] || ''),
      year: String(row[2] || ''),
      type: String(row[3] || ''),
      subject: String(row[4] || ''),
      stream: String(row[5] || ''),
      contentType: String(row[6] || ''),
      format: String(row[7] || ''),
      comment: String(row[8] || ''),
      fileId: Number(row[0]) || (index + 1),
      date: String(row[10] || ''),
      likes: Number(row[11]) || 0,
      bad: Number(row[12]) || 0,
      publicIP: String(row[13] || ''),
      privateIP: String(row[14] || ''),
      userAgent: String(row[15] || ''),
      platform: String(row[16] || ''),
      screenResolution: String(row[17] || ''),
      windowSize: String(row[18] || ''),
      fileSize: Number(row[19]) || 0,
      ownerEmail: String(row[21] || '').trim().toLowerCase()
    }));
    try {
      cache.put(CACHE_KEY_DATA, JSON.stringify(records), CACHE_DURATION);
    } catch (cacheError) {
      Logger.log('Post data cache write failed: ' + String(cacheError && cacheError.message || cacheError));
    }
  }

  const email = String(userEmail || '').trim().toLowerCase();
  const usersByEmail = new Map();
  getUserRows(getUserSheet()).forEach(row => {
    const ownerEmail = String(row[0] || '').trim().toLowerCase();
    if (ownerEmail) usersByEmail.set(ownerEmail, publicUserProfile(row));
  });
  return records.map(record => {
    const publicRecord = Object.assign({}, record);
    delete publicRecord.ownerEmail;
    delete publicRecord.url;
    delete publicRecord.publicIP;
    delete publicRecord.privateIP;
    delete publicRecord.userAgent;
    delete publicRecord.platform;
    delete publicRecord.screenResolution;
    delete publicRecord.windowSize;
    const response = {
      ...publicRecord,
      fileId: publicRecord.id,
      canEdit: isAdmin === true || (!!email && record.ownerEmail === email)
    };
    const ownerProfile = usersByEmail.get(record.ownerEmail);
    response.nickname = ownerProfile && ownerProfile.showNickname
      ? ownerProfile.nickname
      : '';
    response.showNickname = !!(ownerProfile && ownerProfile.showNickname);
    if (isAdmin === true) {
      response.publicIP = record.publicIP;
      response.privateIP = record.privateIP;
      response.userAgent = record.userAgent;
      response.platform = record.platform;
      response.screenResolution = record.screenResolution;
      response.windowSize = record.windowSize;
    }
    return response;
  });
}

function ensurePostOwnerHeader(sheet) {
  if (!sheet.getRange(1, 22).getValue()) {
    sheet.getRange(1, 22).setValue('Owner Email');
  }
}

function ensurePostPasswordHeader(sheet) {
  const headerCell = sheet.getRange(1, 21);
  const header = String(headerCell.getValue() || '').trim();
  if (header !== '編集・削除パスワードハッシュ') {
    headerCell.setValue('編集・削除パスワードハッシュ');
  }
}

function createPostPasswordRecord(password) {
  const salt = newOpaqueToken();
  return 'v1$' + salt + '$' + derivePasswordHash(password, salt);
}

function verifyPostPasswordRecord(storedValue, suppliedPassword) {
  const stored = String(storedValue || '');
  const versioned = stored.match(/^v1\$([a-f0-9]{64})\$([a-f0-9]{64})$/i);
  if (versioned) {
    const derived = derivePasswordHash(suppliedPassword, versioned[1]);
    return {
      matches: constantTimeEquals(versioned[2], derived),
      legacy: false
    };
  }

  const safePassword = safeSheetText(suppliedPassword);
  const matches = constantTimeEquals(stored, safePassword) |
    constantTimeEquals(stored, suppliedPassword) |
    constantTimeEquals(stored, sha256Hex(suppliedPassword));
  return { matches: !!matches, legacy: !!matches };
}

/**
 * キャッシュをクリアする関数
 */
function clearDataCache() {
  try {
    CacheService.getScriptCache().remove(CACHE_KEY_DATA);
    return true;
  } catch (error) {
    Logger.log('Post data cache invalidation failed: ' + String(error && error.message || error));
    return false;
  }
}

function getVoteSheet() {
  const spreadsheet = requireSpreadsheetId();
  let sheet = spreadsheet.getSheetByName('voteList');
  if (!sheet) sheet = spreadsheet.insertSheet('voteList');
  const header = sheet.getRange(1, 1, 1, VOTE_HEADERS.length).getValues()[0];
  if (sheet.getLastRow() === 0 || header.every(value => !value)) {
    sheet.getRange(1, 1, 1, VOTE_HEADERS.length).setValues([VOTE_HEADERS]);
    return sheet;
  }
  if (VOTE_HEADERS.some((value, index) => String(header[index] || '').trim() !== value)) {
    throw new Error('voteListシートの1行目が想定した列名と一致しません');
  }
  return sheet;
}

function setUserVote(id, targetVote, session, expectedVote) {
  if (targetVote !== '' && targetVote !== 'good' && targetVote !== 'bad') {
    throw new Error('投票の種類が正しくありません');
  }
  return withScriptLock(() => {
    const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error('シートが見つかりません');
    const lastRow = sheet.getLastRow();
    const data = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, 22).getValues();
    const rowIndex = data.findIndex(row => String(row[0]) === String(id));
    if (rowIndex < 0) throw new Error('投稿が見つかりません');

    const voteSheet = getVoteSheet();
    const userHash = sha256Hex(session.email);
    const voteLastRow = voteSheet.getLastRow();
    const matchingRows = voteLastRow < 2
      ? []
      : voteSheet.getRange(2, 2, voteLastRow - 1, 1)
        .createTextFinder(userHash)
        .matchEntireCell(true)
        .findAll();
    let voteRowNumber = -1;
    let currentVote = '';
    matchingRows.some(range => {
      const rowNumber = range.getRow();
      if (String(voteSheet.getRange(rowNumber, 1).getValue()) !== String(id)) return false;
      voteRowNumber = rowNumber;
      currentVote = String(voteSheet.getRange(rowNumber, 3).getValue() || '');
      return true;
    });

    const postRowNumber = rowIndex + 2;
    let likes = Number(data[rowIndex][11]) || 0;
    let badCount = Number(data[rowIndex][12]) || 0;
    if (!targetVote) {
      if (currentVote !== expectedVote) return { likes: likes, bad: badCount };
      voteSheet.deleteRow(voteRowNumber);
      if (currentVote === 'good') likes = Math.max(0, likes - 1);
      if (currentVote === 'bad') badCount = Math.max(0, badCount - 1);
    } else {
      if (currentVote === targetVote) return { likes: likes, bad: badCount };
      if (currentVote === 'good') likes = Math.max(0, likes - 1);
      if (currentVote === 'bad') badCount = Math.max(0, badCount - 1);
      if (voteRowNumber < 0) {
        voteSheet.appendRow([String(id), userHash, targetVote]);
      } else {
        voteSheet.getRange(voteRowNumber, 3).setValue(targetVote);
      }
      if (targetVote === 'good') likes++;
      if (targetVote === 'bad') badCount++;
    }

    sheet.getRange(postRowNumber, 12, 1, 2).setValues([[likes, badCount]]);
    clearDataCache();
    return { likes: likes, bad: badCount };
  });
}

function like(id, session) {
  return setUserVote(id, 'good', session).likes;
}

function unlike(id, session) {
  return setUserVote(id, '', session, 'good').likes;
}

function bad(id, session) {
  return setUserVote(id, 'bad', session).bad;
}

function unbad(id, session) {
  return setUserVote(id, '', session, 'bad').bad;
}



/**
 * 投稿削除
 */
function deletePost(id, session, isAdmin, editDeletePassword) {
  return withScriptLock(() => {
    const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error('シートが見つかりません');
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return false;
    const data = sheet.getRange(2, 1, lastRow - 1, 22).getValues();
    const rowIndex = data.findIndex(row => String(row[0]) === String(id));
    if (rowIndex === -1) return false;
    const post = data[rowIndex];
    assertPostPermission(post, session, isAdmin, editDeletePassword);

    deletePostRow(sheet, rowIndex + 2, post, id);
    clearDataCache();
    return true;
  });
}

function deletePostRow(sheet, rowNumber, post, postId) {
  const fileId = extractFileIdFromUrl(post[9]);
  if (fileId) {
    try {
      DriveApp.getFileById(fileId).setTrashed(true);
    } catch (error) {
      Logger.log('Drive cleanup failed for post ' + postId + ': ' +
        String(error && error.message || error));
    }
  }
  sheet.deleteRow(rowNumber);
  try {
    deleteVotesForPost(sheet.getParent(), postId);
  } catch (error) {
    Logger.log('Vote cleanup failed for post ' + postId + ': ' +
      String(error && error.message || error));
  }
}

function deleteVotesForPost(spreadsheet, postId) {
  const voteSheet = spreadsheet.getSheetByName('voteList');
  if (!voteSheet || voteSheet.getLastRow() < 2) return;
  const matches = voteSheet.getRange(2, 1, voteSheet.getLastRow() - 1, 1)
    .createTextFinder(String(postId))
    .matchEntireCell(true)
    .findAll();
  matches
    .map(range => range.getRow())
    .sort((left, right) => right - left)
    .forEach(rowNumber => voteSheet.deleteRow(rowNumber));
}

/**
 * 投稿更新
 */
function updatePost(postData, session, isAdmin, editDeletePassword) {
  return withScriptLock(() => {
    const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error('シートが見つかりません');
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) throw new Error('投稿が見つかりません');
    const data = sheet.getRange(2, 1, lastRow - 1, 22).getValues();
    const rowIndex = data.findIndex(row => String(row[0]) === String(postData.id));
    if (rowIndex === -1) throw new Error('投稿が見つかりません');
    assertPostPermission(data[rowIndex], session, isAdmin, editDeletePassword);

    const row = rowIndex + 2;
    sheet.getRange(row, 2, 1, 8).setValues([[
      safeSheetText(postData.grade),
      safeSheetText(postData.year),
      safeSheetText(postData.type),
      safeSheetText(postData.subject),
      safeSheetText(postData.stream),
      safeSheetText(postData.contentType),
      safeSheetText(postData.format),
      safeSheetText(postData.comment)
    ]]);
    if (isAdmin) {
      sheet.getRange(row, 12).setValue(Number(postData.likes) || 0);
      sheet.getRange(row, 13).setValue(Number(postData.bad) || 0);
    }
    clearDataCache();
    return 'ok';
  });
}

function assertPostPermission(row, session, isAdmin, editDeletePassword) {
  if (isAdmin === true) return;

  const storedPassword = String(row[20] || '');
  if (storedPassword) {
    const suppliedPassword = String(editDeletePassword == null ? '' : editDeletePassword);
    const rateKey = 'post_edit_delete_attempt_' + String(row[0]) + '_' +
      String(session && session.tokenHash || '');
    checkRateLimit(rateKey, 5, 300);
    if (suppliedPassword &&
        verifyPostPasswordRecord(storedPassword, suppliedPassword).matches) {
      CacheService.getScriptCache().remove(rateKey);
      return;
    }
    throw new Error(POST_PASSWORD_INVALID_MESSAGE);
  }

  const ownerEmail = String(row[21] || '').trim().toLowerCase();
  if (!session || ownerEmail !== session.email) {
    throw new Error('この投稿を変更する権限がありません');
  }
}

/**
 * 複数投稿の一括削除
 */
function deletePostsBulk(ids, session, isAdmin) {
  if (!Array.isArray(ids)) throw new Error('投稿IDの形式が正しくありません');
  return withScriptLock(() => {
    const uniqueIds = Array.from(new Set(ids.map(id => String(id))));
    const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error('シートが見つかりません');
    const lastRow = sheet.getLastRow();
    const data = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, 22).getValues();
    const rowsById = new Map(data.map((row, index) => [
      String(row[0]),
      { row: row, rowNumber: index + 2 }
    ]));
    const targets = uniqueIds.map(id => {
      const target = rowsById.get(id);
      if (!target) throw new Error('投稿が見つかりません');
      const post = target.row;
      assertPostPermission(post, session, isAdmin);
      return { id: id, rowNumber: target.rowNumber, post: post };
    });

    targets.sort((left, right) => right.rowNumber - left.rowNumber);
    targets.forEach(target => deletePostRow(sheet, target.rowNumber, target.post, target.id));
    if (targets.length) clearDataCache();
    return true;
  });
}

/**
 * GoogleドライブのURLからファイルIDを抽出
 */
function extractFileIdFromUrl(url) {
  if (!url) return null;
  // 例: https://drive.google.com/file/d/FILEID/view?usp=drivesdk
  const m = url.match(/\/d\/([\w-]+)/);
  if (m && m[1]) return m[1];
  // 例: https://drive.google.com/open?id=FILEID
  const m2 = url.match(/[?&]id=([\w-]+)/);
  if (m2 && m2[1]) return m2[1];
  return null;
}

function getAdminPassword() {
  const configured = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (configured) return configured;
  const sheet = requireSpreadsheetId().getSheetByName('シート2');
  const stored = sheet ? String(sheet.getRange('A1').getValue() || '') : '';
  if (!stored) throw new Error('ADMIN_PASSWORDまたはシート2!A1に管理者パスワードを設定してください');
  return stored;
}

function checkAdminPassword(input) {
  return constantTimeEquals(getAdminPassword(), String(input || '')) ? 'ok' : 'ng';
}

function constantTimeEquals(left, right) {
  const a = String(left);
  const b = String(right);
  let mismatch = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    mismatch |= (a.charCodeAt(i % (a.length || 1)) || 0) ^
      (b.charCodeAt(i % (b.length || 1)) || 0);
  }
  return mismatch === 0;
}

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('メールアドレスの形式が正しくありません');
  }
  return email;
}

function getUserSheet() {
  const spreadsheet = requireSpreadsheetId();
  let sheet = spreadsheet.getSheetByName('userList');
  if (!sheet) sheet = spreadsheet.insertSheet('userList');
  const lastColumn = Math.max(sheet.getLastColumn(), USER_HEADERS.length);
  const headers = sheet.getRange(1, 1, 1, USER_HEADERS.length).getValues()[0];
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, USER_HEADERS.length).setValues([USER_HEADERS]);
    return sheet;
  }
  const isLegacyPasswordSchema = LEGACY_CORE_USER_HEADERS.every((header, index) =>
    String(headers[index] || '').trim() === header);
  if (isLegacyPasswordSchema) {
    sheet.getRange(1, 2, 1, 2).setValues([[
      CORE_USER_HEADERS[1],
      CORE_USER_HEADERS[2]
    ]]);
  } else if (CORE_USER_HEADERS.some((header, index) =>
    String(headers[index] || '').trim() !== header)) {
    throw new Error('userListシートの1行目が想定した列名と一致しません');
  }
  for (let i = CORE_USER_HEADERS.length; i < USER_HEADERS.length; i++) {
    const header = String(headers[i] || '').trim();
    if (!header) {
      const dataRowCount = Math.max(0, sheet.getLastRow() - 1);
      if (dataRowCount) {
        const values = sheet.getRange(2, i + 1, dataRowCount, 1).getValues();
        const formulas = sheet.getRange(2, i + 1, dataRowCount, 1).getFormulas();
        const hasExistingData = values.some(row => row[0] !== '' && row[0] != null) ||
          formulas.some(row => !!row[0]);
        if (hasExistingData) {
          throw new Error('userListの追加列に既存データがあります。列を確認してから再実行してください');
        }
      }
      sheet.getRange(1, i + 1).setValue(USER_HEADERS[i]);
    } else if (header !== USER_HEADERS[i]) {
      throw new Error('userListシートの追加列の見出しが想定と一致しません: ' + (i + 1));
    }
  }
  if (lastColumn > USER_HEADERS.length) {
    Logger.log('userListに追加列があります。既存列は変更しません。');
  }
  return sheet;
}

function getAllowListSheet() {
  const sheet = requireSpreadsheetId().getSheetByName('allowList');
  if (!sheet) throw new Error('allowListシートが見つかりません');
  return sheet;
}

function isEmailAllowed(email) {
  const generatedAddress = /^akt(\d{4})(\d{3})@e-akita\.ed\.jp$/.exec(email);
  if (generatedAddress) {
    const year = Number(generatedAddress[1]);
    const id = Number(generatedAddress[2]);
    if (year >= 2023 && year <= 2300 && id <= 300) return true;
  }

  const sheet = getAllowListSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) return false;
  return sheet.getRange(1, 1, lastRow, 1).getValues()
    .some(row => String(row[0] || '').trim().toLowerCase() === email);
}

function sha256Hex(value) {
  return Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(value),
    Utilities.Charset.UTF_8
  ).map(byte => ('0' + (byte & 0xFF).toString(16)).slice(-2)).join('');
}

function derivePasswordHash(password, salt) {
  let value = String(salt) + ':' + String(password);
  for (let i = 0; i < PASSWORD_HASH_ROUNDS; i++) {
    value = sha256Hex(value);
  }
  return value;
}

function newOpaqueToken() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
}

function getUserRows(sheet) {
  const lastRow = sheet.getLastRow();
  return lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, USER_HEADERS.length).getValues();
}

function getActiveUserPenalty(row) {
  const type = String(row[10] || 'none').trim().toLowerCase();
  const warning = String(row[12] || '').trim();
  if (type === 'permanent') {
    return { type: type, until: null, warning: warning };
  }
  if (type !== 'temporary') return null;

  const until = row[11] instanceof Date ? row[11] : new Date(row[11]);
  if (!Number.isFinite(until.getTime())) {
    return { type: type, until: null, warning: warning, invalidUntil: true };
  }
  if (until.getTime() <= Date.now()) return null;
  return { type: type, until: until, warning: warning };
}

function userPenaltyMessage(penalty) {
  const lines = [penalty.type === 'permanent'
    ? 'このアカウントは永久停止されています。'
    : 'このアカウントは一時的に利用停止中です。'];
  if (penalty.type === 'temporary') {
    if (penalty.until) {
      lines.push('解除予定日時: ' +
        Utilities.formatDate(penalty.until, Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm'));
    } else {
      lines.push('解除日時を確認できません。管理者にお問い合わせください。');
    }
  }
  lines.push(penalty.warning || '管理者にお問い合わせください。');
  return lines.join('\n');
}

function publicUserProfile(row) {
  return {
    email: String(row[0] || ''),
    nickname: String(row[3] || ''),
    name: String(row[4] || ''),
    grade: String(row[5] || ''),
    className: String(row[6] || ''),
    showNickname: row[13] === true || String(row[13] || '').toLowerCase() === 'true',
    timer: Math.max(0, Math.floor(Number(row[14]) || 0)),
    ticket: Math.max(0, Math.floor(Number(row[15]) || 0))
  };
}

function setUserSession(sheet, rowNumber) {
  const token = newOpaqueToken();
  const expiresAt = new Date(Date.now() + USER_SESSION_TTL * 1000);
  sheet.getRange(rowNumber, 9, 1, 2).setValues([[sha256Hex(token), expiresAt]]);
  return { token: token, expiresAt: expiresAt.toISOString() };
}

function requireUserSession(token) {
  if (!token) throw new Error('ログインが必要です');
  const tokenHash = sha256Hex(token);
  const sheet = getUserSheet();
  const rows = getUserRows(sheet);
  const rowIndex = rows.findIndex(row => constantTimeEquals(String(row[8] || ''), tokenHash));
  if (rowIndex < 0) throw new Error('ログインの有効期限が切れました');
  const expiresAt = new Date(rows[rowIndex][9]).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    sheet.getRange(rowIndex + 2, 9, 1, 2).clearContent();
    throw new Error('ログインの有効期限が切れました');
  }
  const row = rows[rowIndex];
  const penalty = getActiveUserPenalty(row);
  if (penalty) throw new Error(userPenaltyMessage(penalty));
  return {
    email: String(row[0] || '').trim().toLowerCase(),
    profile: publicUserProfile(row),
    rowNumber: rowIndex + 2,
    tokenHash: tokenHash,
    expiresAt: expiresAt
  };
}

function checkRateLimit(key, limit, ttlSeconds) {
  const cache = CacheService.getScriptCache();
  const current = Number(cache.get(key) || 0);
  if (current >= limit) throw new Error('試行回数が上限に達しました。しばらくしてから再試行してください');
  cache.put(key, String(current + 1), ttlSeconds);
}

function authorizeRegistrationMail() {
  const remainingRecipients = MailApp.getRemainingDailyQuota();
  Logger.log('Registration mail authorization ready. Remaining recipients: ' +
    remainingRecipients);
  return { authorized: true, remainingRecipients: remainingRecipients };
}


function requestRegistration(emailValue) {
  const email = normalizeEmail(emailValue);
  if (!isEmailAllowed(email)) {
    throw new Error(
      '申し訳ございません。\n入力いただいたメールアドレスでは登録できません。\n' +
      'e-akita.ed.jpのメールアドレスで再度お試しください。'
    );
  }

  const sheet = getUserSheet();
  if (getUserRows(sheet).some(row => String(row[0] || '').trim().toLowerCase() === email)) {
    throw new Error('このメールアドレスはすでに登録されています');
  }

  const cache = CacheService.getScriptCache();
  const rateKey = 'registration_request_' + sha256Hex(email);
  if (cache.get(rateKey)) return { success: true };

  const token = newOpaqueToken();
  const tokenHash = sha256Hex(token);
  cache.put('registration_token_' + tokenHash, email, REGISTRATION_TOKEN_TTL);
  const registrationUrl = APP_BASE_URL + '/pages/account.html#mode=register&token=' +
    encodeURIComponent(token);
  try {
    MailApp.sendEmail({
      to: email,
      subject: '考査村 アカウント登録リンク',
      body: [
        '考査村のアカウント登録リクエストを受け付けました。',
        '以下のリンクから15分以内に登録を完了してください。',
        '',
        registrationUrl,
        '',
        '※このメールに心当たりがない場合は、リンクを開かずにこのメールを破棄してください。'
      ].join('\n')
    });
    cache.put(rateKey, '1', REGISTRATION_REQUEST_COOLDOWN);
  } catch (error) {
    cache.remove('registration_token_' + tokenHash);
    throw error;
  }
  return { success: true };
}

function requestPasswordReset(emailValue) {
  const email = normalizeEmail(emailValue);
  const sheet = getUserSheet();
  const userExists = getUserRows(sheet).some(row =>
    String(row[0] || '').trim().toLowerCase() === email);
  if (!userExists) return { success: true };

  const cache = CacheService.getScriptCache();
  const rateKey = 'password_reset_request_' + sha256Hex(email);
  const latestTokenKey = 'password_reset_latest_' + sha256Hex(email);
  const request = withScriptLock(() => {
    if (cache.get(rateKey)) return null;
    const token = newOpaqueToken();
    const tokenHash = sha256Hex(token);
    const tokenKey = 'password_reset_token_' + tokenHash;
    cache.put(tokenKey, email, PASSWORD_RESET_TOKEN_TTL);
    cache.put(latestTokenKey, tokenHash, PASSWORD_RESET_TOKEN_TTL);
    cache.put(rateKey, tokenHash, PASSWORD_RESET_REQUEST_COOLDOWN);
    return { token: token, tokenHash: tokenHash, tokenKey: tokenKey };
  });
  if (!request) return { success: true };

  const resetUrl = APP_BASE_URL + '/pages/account.html#mode=reset&token=' +
    encodeURIComponent(request.token);
  try {
    MailApp.sendEmail({
      to: email,
      subject: '考査村 パスワード再設定',
      body: [
        '考査村のパスワード再設定リクエストを受け付けました。',
        '以下のリンクから15分以内に新しいパスワードを設定してください。',
        '',
        resetUrl,
        '',
        '※このメールに心当たりがない場合は、リンクを開かずにこのメールを破棄してください。'
      ].join('\n')
    });
  } catch (error) {
    withScriptLock(() => {
      cache.remove(request.tokenKey);
      if (cache.get(latestTokenKey) === request.tokenHash) {
        cache.remove(latestTokenKey);
      }
      if (cache.get(rateKey) === request.tokenHash) cache.remove(rateKey);
    });
    throw error;
  }
  return { success: true };
}

function completePasswordReset(params) {
  const token = String(params.token || '');
  if (!token || token.length > 256) {
    throw new Error('再設定リンクが無効、または有効期限切れです');
  }
  const tokenHash = sha256Hex(token);
  const cache = CacheService.getScriptCache();
  const tokenKey = 'password_reset_token_' + tokenHash;
  const email = cache.get(tokenKey);
  if (!email) throw new Error('再設定リンクが無効、または有効期限切れです');
  const latestTokenKey = 'password_reset_latest_' + sha256Hex(email);
  if (cache.get(latestTokenKey) !== tokenHash) {
    throw new Error('再設定リンクが無効、または有効期限切れです');
  }

  const password = String(params.password || '');
  if (!password) {
    throw new Error('パスワードを入力してください');
  }

  return withScriptLock(() => {
    if (cache.get(latestTokenKey) !== tokenHash) {
      throw new Error('再設定リンクが無効、または有効期限切れです');
    }
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    const rowIndex = rows.findIndex(row =>
      String(row[0] || '').trim().toLowerCase() === email);
    if (rowIndex < 0) {
      cache.remove(tokenKey);
      cache.remove(latestTokenKey);
      throw new Error('再設定リンクが無効、または有効期限切れです');
    }

    const rowNumber = rowIndex + 2;
    sheet.getRange(rowNumber, 2).setValue(safeSheetText(password));
    sheet.getRange(rowNumber, 3).clearContent();
    sheet.getRange(rowNumber, 9, 1, 2).clearContent();
    cache.remove(tokenKey);
    cache.remove(latestTokenKey);
    return { success: true };
  });
}

function completeRegistration(params) {
  const token = String(params.token || '');
  if (!token || token.length > 256) throw new Error('登録リンクが無効、または有効期限切れです');
  const tokenHash = sha256Hex(token);
  const cache = CacheService.getScriptCache();
  const email = cache.get('registration_token_' + tokenHash);
  if (!email) {
    throw new Error('登録リンクが無効、または有効期限切れです');
  }

  const password = String(params.password || '');
  const nickname = String(params.nickname || '').trim();
  const name = String(params.name || '').trim();
  const grade = String(params.grade || '').trim();
  const className = String(params.className || '').trim();
  const showNicknameValue = String(params.showNickname || '').toLowerCase();
  if (!password) {
    throw new Error('パスワードを入力してください');
  }
  if (!nickname || nickname.length > 40 || !name || name.length > 80 ||
      !grade || grade.length > 40 || !className || className.length > 40 ||
      !['true', 'false'].includes(showNicknameValue)) {
    throw new Error('ニックネーム、名前、学年、クラス、表示設定を正しく入力してください');
  }
  const showNickname = showNicknameValue === 'true';
  if (!isEmailAllowed(email)) throw new Error('このメールアドレスは登録できません');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    if (rows.some(row => String(row[0] || '').trim().toLowerCase() === email)) {
      throw new Error('このメールアドレスはすでに登録されています');
    }
    const sessionToken = newOpaqueToken();
    const expiresAt = new Date(Date.now() + USER_SESSION_TTL * 1000);
    const row = [
      email, safeSheetText(password), '', safeSheetText(nickname), safeSheetText(name),
      safeSheetText(grade), safeSheetText(className),
      new Date(), sha256Hex(sessionToken), expiresAt,
      'none', '', '', showNickname,
      0, 0
    ];
    sheet.appendRow(row);
    cache.remove('registration_token_' + tokenHash);
    return {
      success: true,
      token: sessionToken,
      expiresAt: expiresAt.toISOString(),
      profile: publicUserProfile(row)
    };
  } finally {
    lock.releaseLock();
  }
}

function logLoginAttempt(email, clientInfo, status) {
  try {
    withScriptLock(() => {
      const spreadsheet = requireSpreadsheetId();
      let sheet = spreadsheet.getSheetByName('loginLog');
      if (!sheet) sheet = spreadsheet.insertSheet('loginLog');
      const headers = sheet.getRange(1, 1, 1, LOGIN_LOG_HEADERS.length).getValues()[0];
      if (sheet.getLastRow() === 0) {
        sheet.getRange(1, 1, 1, LOGIN_LOG_HEADERS.length).setValues([LOGIN_LOG_HEADERS]);
      } else if (LOGIN_LOG_HEADERS.some((header, index) =>
        String(headers[index] || '').trim() !== header)) {
        throw new Error('loginLogシートの1行目が想定した列名と一致しません');
      }

      const ip = String(clientInfo && clientInfo.ip || '').slice(0, 100);
      const userAgent = String(clientInfo && clientInfo.userAgent || '').slice(0, 500);
      sheet.appendRow([
        new Date(),
        safeSheetText(email),
        safeSheetText(ip || '取得不可'),
        status,
        safeSheetText(userAgent)
      ]);
    });
  } catch (error) {
    Logger.log('Login attempt logging failed: ' +
      String(error && error.stack || error).slice(0, 1000));
  }
}

function loginUser(emailValue, password, clientInfo) {
  let email = String(emailValue || '').trim().toLowerCase();
  let status = '失敗';
  try {
    email = normalizeEmail(emailValue);
    const rateKey = 'login_attempt_' + sha256Hex(email);
    checkRateLimit(rateKey, 5, 900);
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    let rowIndex = -1;
    rows.forEach((candidate, index) => {
      if (String(candidate[0] || '').trim().toLowerCase() === email) rowIndex = index;
    });
    const row = rowIndex < 0 ? null : rows[rowIndex];
    const storedPassword = row ? String(row[1] || '') : '';
    const legacyPasswordHash = row ? String(row[2] || '') : '';
    const suppliedPassword = String(password || '');
    let passwordMatches = false;
    if (row && legacyPasswordHash) {
      const passwordHash = derivePasswordHash(suppliedPassword, storedPassword);
      passwordMatches = constantTimeEquals(legacyPasswordHash, passwordHash);
    } else if (row && storedPassword !== '') {
      passwordMatches = !!(
        constantTimeEquals(storedPassword, safeSheetText(suppliedPassword)) |
        constantTimeEquals(storedPassword, suppliedPassword)
      );
    } else {
      const dummyPasswordMatches = constantTimeEquals(
        DUMMY_PASSWORD_SALT,
        safeSheetText(suppliedPassword)
      ) |
        constantTimeEquals(DUMMY_PASSWORD_SALT, suppliedPassword);
      passwordMatches = dummyPasswordMatches && false;
    }
    if (!passwordMatches) {
      throw new Error('メールアドレスまたはパスワードが正しくありません');
    }

    const penalty = getActiveUserPenalty(row);
    if (penalty) {
      status = '停止中';
      throw new Error(userPenaltyMessage(penalty));
    }

    CacheService.getScriptCache().remove(rateKey);
    const session = withScriptLock(() => {
      if (legacyPasswordHash) {
        sheet.getRange(rowIndex + 2, 2).setValue(safeSheetText(suppliedPassword));
        sheet.getRange(rowIndex + 2, 3).clearContent();
      }
      return setUserSession(sheet, rowIndex + 2);
    });
    status = '成功';
    return {
      success: true,
      token: session.token,
      expiresAt: session.expiresAt,
      profile: publicUserProfile(row)
    };
  } finally {
    logLoginAttempt(email, clientInfo || {}, status);
  }
}

function logoutUser(session) {
  const sheet = getUserSheet();
  const rows = getUserRows(sheet);
  const rowIndex = rows.findIndex(row =>
    String(row[0] || '').trim().toLowerCase() === session.email &&
    constantTimeEquals(String(row[8] || ''), session.tokenHash)
  );
  if (rowIndex >= 0) sheet.getRange(rowIndex + 2, 9, 1, 2).clearContent();
  return { success: true };
}

function issueRewardToken(session) {
  const token = newOpaqueToken();
  const cacheKey = REWARD_TOKEN_PREFIX + session.tokenHash + '_' + sha256Hex(token);
  CacheService.getScriptCache().put(cacheKey, '1', REWARD_TOKEN_TTL);
  return token;
}

function getRewardStatus(session) {
  return {
    timer: session.profile.timer,
    ticket: session.profile.ticket
  };
}

function addUserReward(session, rewardToken, hoursValue, ticketsValue) {
  const token = String(rewardToken || '');
  if (!token || token.length > 256) {
    throw new Error('報酬トークンが無効です');
  }
  const hours = Number(hoursValue);
  const tickets = Number(ticketsValue);
  if (!Number.isFinite(hours) || hours < 0 || hours > MAX_REWARD_HOURS ||
      !Number.isInteger(tickets) || tickets < 0 || tickets > MAX_REWARD_TICKETS) {
    throw new Error('報酬の値が不正です');
  }

  return withScriptLock(() => {
    const cache = CacheService.getScriptCache();
    const cacheKey = REWARD_TOKEN_PREFIX + session.tokenHash + '_' + sha256Hex(token);
    if (cache.get(cacheKey) !== '1') {
      throw new Error('報酬トークンが無効、またはすでに使用済みです');
    }

    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    const rowIndex = rows.findIndex(row =>
      String(row[0] || '').trim().toLowerCase() === session.email &&
      constantTimeEquals(String(row[8] || ''), session.tokenHash));
    if (rowIndex < 0) throw new Error('ログインの有効期限が切れました');

    const rowNumber = rowIndex + 2;
    const currentTimer = Math.max(0, Math.floor(Number(rows[rowIndex][14]) || 0));
    const currentTicket = Math.max(0, Math.floor(Number(rows[rowIndex][15]) || 0));

    const now = Date.now();
    const newTimer = hours > 0
      ? Math.max(now, currentTimer) + Math.floor(hours * 60 * 60 * 1000)
      : currentTimer;
    const newTicket = currentTicket + tickets;

    sheet.getRange(rowNumber, 15, 1, 2).setValues([[newTimer, newTicket]]);
    cache.remove(cacheKey);
    return { timer: newTimer, ticket: newTicket };
  });
}

function consumeTicket(session) {
  return withScriptLock(() => {
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    const rowIndex = rows.findIndex(row =>
      String(row[0] || '').trim().toLowerCase() === session.email &&
      constantTimeEquals(String(row[8] || ''), session.tokenHash));
    if (rowIndex < 0) throw new Error('ログインの有効期限が切れました');

    const rowNumber = rowIndex + 2;
    const currentTimer = Math.max(0, Math.floor(Number(rows[rowIndex][14]) || 0));
    const currentTicket = Math.max(0, Math.floor(Number(rows[rowIndex][15]) || 0));

    if (currentTimer > Date.now()) {
      return { consumed: false, freeMode: true, timer: currentTimer, ticket: currentTicket };
    }
    if (currentTicket < 1) {
      throw new Error('チケットが不足しています');
    }

    const newTicket = currentTicket - 1;
    sheet.getRange(rowNumber, 16).setValue(newTicket);
    return { consumed: true, freeMode: false, timer: currentTimer, ticket: newTicket };
  });
}

function updateMyProfile(session, profileData) {
  const nickname = String(profileData.nickname || '').trim();
  const grade = String(profileData.grade || '').trim();
  const className = String(profileData.className || '').trim();
  if (!nickname || nickname.length > 40 || !grade || grade.length > 40 ||
      !className || className.length > 40 ||
      typeof profileData.showNickname !== 'boolean') {
    throw new Error('ニックネーム、学年、クラスを正しく入力してください');
  }

  return withScriptLock(() => {
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    const rowIndex = rows.findIndex(row =>
      String(row[0] || '').trim().toLowerCase() === session.email &&
      constantTimeEquals(String(row[8] || ''), session.tokenHash));
    if (rowIndex < 0) throw new Error('ログインの有効期限が切れました');
    const rowNumber = rowIndex + 2;
    sheet.getRange(rowNumber, 4).setValue(safeSheetText(nickname));
    sheet.getRange(rowNumber, 6, 1, 2).setValues([[
      safeSheetText(grade),
      safeSheetText(className)
    ]]);
    sheet.getRange(rowNumber, 14).setValue(profileData.showNickname);
    const updated = rows[rowIndex].slice();
    updated[3] = safeSheetText(nickname);
    updated[5] = safeSheetText(grade);
    updated[6] = safeSheetText(className);
    updated[13] = profileData.showNickname;
    return { success: true, profile: publicUserProfile(updated) };
  });
}

function getMyPosts(userEmail) {
  return getAuthenticatedData(userEmail, false).filter(post => post.canEdit);
}

function changeMyPassword(session, currentPassword, newPassword) {
  const suppliedCurrent = String(currentPassword || '');
  const suppliedNew = String(newPassword || '');
  if (!suppliedCurrent) throw new Error('現在のパスワードを入力してください');
  if (!suppliedNew) throw new Error('新しいパスワードを入力してください');

  return withScriptLock(() => {
    const spreadsheet = requireSpreadsheetId();
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    const rowIndex = rows.findIndex(row =>
      String(row[0] || '').trim().toLowerCase() === session.email &&
      constantTimeEquals(String(row[8] || ''), session.tokenHash));
    if (rowIndex < 0) throw new Error('ログインの有効期限が切れました');
    const rowNumber = rowIndex + 2;
    const row = rows[rowIndex];
    const storedPassword = String(row[1] || '');
    const legacyPasswordHash = String(row[2] || '');
    const passwordHash = derivePasswordHash(
      legacyPasswordHash ? suppliedCurrent : '',
      legacyPasswordHash ? storedPassword : DUMMY_PASSWORD_SALT
    );
    const plainPasswordMatches = constantTimeEquals(
      storedPassword,
      safeSheetText(suppliedCurrent)
    ) | constantTimeEquals(storedPassword, suppliedCurrent);
    const passwordMatches = legacyPasswordHash
      ? constantTimeEquals(legacyPasswordHash, passwordHash)
      : storedPassword !== '' && plainPasswordMatches;
    if (!passwordMatches) {
      throw new Error('現在のパスワードが正しくありません');
    }

    sheet.getRange(rowNumber, 2, 1, 2).setValues([[safeSheetText(suppliedNew), '']]);

    let logSheet = spreadsheet.getSheetByName('passwordChangeLog');
    if (!logSheet) {
      logSheet = spreadsheet.insertSheet('passwordChangeLog');
      logSheet.appendRow(['日時', 'Email', '旧パスワード', '新パスワード']);
    }
    logSheet.appendRow([
      Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss'),
      session.email,
      safeSheetText(suppliedCurrent),
      safeSheetText(suppliedNew)
    ]);

    return { success: true };
  });
}

function deleteMyAccount(session, password) {
  const suppliedPassword = String(password || '');
  return withScriptLock(() => {
    const spreadsheet = requireSpreadsheetId();
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    const rowIndex = rows.findIndex(row =>
      String(row[0] || '').trim().toLowerCase() === session.email &&
      constantTimeEquals(String(row[8] || ''), session.tokenHash));
    if (rowIndex < 0) throw new Error('ログインの有効期限が切れました');

    const row = rows[rowIndex];
    const legacyPasswordHash = String(row[2] || '');
    const passwordHash = derivePasswordHash(
      legacyPasswordHash ? suppliedPassword : '',
      legacyPasswordHash ? String(row[1] || '') : DUMMY_PASSWORD_SALT
    );
    const plainPasswordMatches = constantTimeEquals(
      String(row[1] || ''),
      safeSheetText(suppliedPassword)
    ) | constantTimeEquals(String(row[1] || ''), suppliedPassword);
    const passwordMatches = legacyPasswordHash
      ? constantTimeEquals(legacyPasswordHash, passwordHash)
      : String(row[1] || '') !== '' && plainPasswordMatches;
    if (!passwordMatches) {
      throw new Error('現在のパスワードが正しくありません');
    }

    const cache = CacheService.getScriptCache();
    const latestResetKey = 'password_reset_latest_' + sha256Hex(session.email);
    const latestResetHash = cache.get(latestResetKey);
    if (latestResetHash) cache.remove('password_reset_token_' + latestResetHash);
    cache.remove(latestResetKey);
    sheet.deleteRow(rowIndex + 2);
    const voteSheet = spreadsheet.getSheetByName('voteList');
    if (voteSheet && voteSheet.getLastRow() > 1) {
      const userHash = sha256Hex(session.email);
      for (let rowNumber = voteSheet.getLastRow(); rowNumber >= 2; rowNumber--) {
        if (String(voteSheet.getRange(rowNumber, 2).getValue()) === userHash) {
          voteSheet.deleteRow(rowNumber);
        }
      }
    }
    return { success: true };
  });
}

function adminListUsers(adminToken) {
  requireAdminSession(adminToken);
  return getUserRows(getUserSheet()).map(row => ({
    email: String(row[0] || ''),
    nickname: String(row[3] || ''),
    name: String(row[4] || ''),
    grade: String(row[5] || ''),
    className: String(row[6] || ''),
    penaltyType: String(row[10] || 'none'),
    penaltyUntil: row[11] instanceof Date && Number.isFinite(row[11].getTime())
      ? row[11].toISOString()
      : '',
    warningMessage: String(row[12] || ''),
    showNickname: row[13] === true || String(row[13] || '').toLowerCase() === 'true'
  }));
}

function adminSetUserPenalty(emailValue, penaltyData, adminToken) {
  requireAdminSession(adminToken);
  const email = normalizeEmail(emailValue);
  const type = String(penaltyData.type || '');
  const warning = String(penaltyData.warningMessage || '').trim();
  if (!['none', 'reprimand', 'temporary', 'permanent'].includes(type)) {
    throw new Error('停止区分が正しくありません');
  }
  if (warning.length > 500) throw new Error('警告メッセージは500文字以内で入力してください');

  let until = '';
  if (type === 'temporary' || (type === 'reprimand' && String(penaltyData.until || '').trim())) {
    until = new Date(String(penaltyData.until || ''));
    if (!Number.isFinite(until.getTime()) || until.getTime() <= Date.now()) {
      throw new Error('解除日時は未来の日時を指定してください');
    }
  }

  return withScriptLock(() => {
    const sheet = getUserSheet();
    const rows = getUserRows(sheet);
    const rowIndex = rows.findIndex(row =>
      String(row[0] || '').trim().toLowerCase() === email);
    if (rowIndex < 0) throw new Error('ユーザーが見つかりません');
    const rowNumber = rowIndex + 2;
    sheet.getRange(rowNumber, 11, 1, 3).setValues([[
      type,
      until,
      safeSheetText(warning)
    ]]);
    return { success: true };
  });
}

function adminGetLogs(logType, adminToken) {
  requireAdminSession(adminToken);
  const allowed = {
    loginLog: 'loginLog',
    passwordChangeLog: 'passwordChangeLog',
    accessLog: 'アクセスログ'
  };
  const sheetName = allowed[String(logType || '')];
  if (!sheetName) throw new Error('不正なログ種別です');
  const sheet = requireSpreadsheetId().getSheetByName(sheetName);
  if (!sheet) return { headers: [], rows: [] };
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headers: [], rows: [] };
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(v => String(v || ''));
  if (lastRow < 2) return { headers, rows: [] };
  const maxRows = 200;
  const startRow = Math.max(2, lastRow - maxRows + 1);
  const numRows = lastRow - startRow + 1;
  const values = sheet.getRange(startRow, 1, numRows, lastCol).getValues();
  const rows = values.reverse().map(r => r.map(v => {
    if (v instanceof Date && Number.isFinite(v.getTime())) {
      return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
    }
    return String(v == null ? '' : v);
  }));
  return { headers, rows };
}

function issueAdminSession() {
  const token = newOpaqueToken();
  CacheService.getScriptCache().put('admin_session_' + sha256Hex(token), '1', USER_SESSION_TTL);
  return token;
}

function hasAdminSession(token) {
  return !!token && CacheService.getScriptCache().get('admin_session_' + sha256Hex(token)) === '1';
}

function revokeAdminSession(token) {
  if (token) CacheService.getScriptCache().remove('admin_session_' + sha256Hex(token));
}

function requireAdminSession(token) {
  if (!hasAdminSession(token)) throw new Error('管理者ログインが必要です');
}

function adminLogin(password, session) {
  const rateKey = 'admin_login_attempt_' + sha256Hex(session.email);
  checkRateLimit(rateKey, 5, 900);
  if (checkAdminPassword(password) !== 'ok') {
    throw new Error('管理者パスワードが正しくありません');
  }
  CacheService.getScriptCache().remove(rateKey);
  return { success: true, adminToken: issueAdminSession() };
}

function doPost(e) {
  try {
    if (e && e.queryString) throw new Error('クエリパラメータ付きのPOSTは許可されていません');
    const params = e && e.parameter ? e.parameter : {};
    const funcName = String(params.function || '');
    switch (funcName) {
      case 'requestRegistration':
        return jsonResponse(requestRegistration(params.email));

      case 'requestPasswordReset':
        return jsonResponse(requestPasswordReset(params.email));

      case 'completePasswordReset':
        return jsonResponse(completePasswordReset(params));

      case 'completeRegistration':
        return jsonResponse(completeRegistration(params));

      case 'login':
        return jsonResponse(loginUser(params.email, params.password, {
          ip: params.clientIp,
          userAgent: params.userAgent
        }));

      case 'verifySession': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({
          success: true,
          profile: session.profile,
          expiresAt: new Date(session.expiresAt).toISOString()
        });
      }

      case 'logout':
        return jsonResponse(logoutUser(requireUserSession(params.sessionToken)));

      case 'getRewardStatus': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({ result: getRewardStatus(session) });
      }

      case 'addUserReward': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({
          result: addUserReward(session, params.rewardToken, params.hours, params.tickets)
        });
      }

      case 'consumeTicket': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({ result: consumeTicket(session) });
      }

      case 'updateMyProfile': {
        const session = requireUserSession(params.sessionToken);
        const profileData = JSON.parse(params.profileData || '{}');
        return jsonResponse(updateMyProfile(session, profileData));
      }

      case 'getMyPosts': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({ result: getMyPosts(session.email) });
      }

      case 'changeMyPassword': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse(changeMyPassword(session, params.currentPassword, params.newPassword));
      }

      case 'deleteMyAccount': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse(deleteMyAccount(session, params.password));
      }

      case 'getData': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({
          result: getAuthenticatedData(session.email, hasAdminSession(params.adminToken))
        });
      }

      case 'getStats':
        requireUserSession(params.sessionToken);
        return jsonResponse({ result: getStats() });

      case 'adminLogin': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse(adminLogin(params.password, session));
      }

      case 'verifyAdminSession':
        requireUserSession(params.sessionToken);
        return jsonResponse({ isAdmin: hasAdminSession(params.adminToken) });

      case 'adminLogout':
        requireUserSession(params.sessionToken);
        revokeAdminSession(params.adminToken);
        return jsonResponse({ success: true });

      case 'adminListUsers':
        requireUserSession(params.sessionToken);
        return jsonResponse({ result: adminListUsers(params.adminToken) });

      case 'adminGetLogs':
        requireUserSession(params.sessionToken);
        return jsonResponse({ result: adminGetLogs(params.logType, params.adminToken) });

      case 'adminSetUserPenalty': {
        requireUserSession(params.sessionToken);
        const penaltyData = JSON.parse(params.penaltyData || '{}');
        return jsonResponse(adminSetUserPenalty(
          params.email,
          penaltyData,
          params.adminToken
        ));
      }

      case 'uploadFileAndRecord': {
        const uploader = requireUserSession(params.sessionToken);
        if (!params.base64) throw new Error('アップロードデータがありません');
        const uploadedPostId = uploadFileAndRecord(
          params.grade, params.year, params.type, params.subject, params.stream,
          params.contentType, params.fileFormat, params.comment, params.filename,
          params.base64,
          params.deviceInfo ? JSON.parse(params.deviceInfo) : {},
          uploader.email,
          params.editDeletePassword
        );
        const rewardToken = issueRewardToken(uploader);
        return jsonResponse({ id: uploadedPostId, rewardToken: rewardToken });
      }

      case 'like': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({ result: like(params.id, session) });
      }

      case 'unlike': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({ result: unlike(params.id, session) });
      }

      case 'bad': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({ result: bad(params.id, session) });
      }

      case 'unbad': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({ result: unbad(params.id, session) });
      }

      case 'deletePost': {
        const session = requireUserSession(params.sessionToken);
        const isAdmin = hasAdminSession(params.adminToken);
        return jsonResponse({
          success: deletePost(params.id, session, isAdmin, params.editDeletePassword)
        });
      }

      case 'updatePost': {
        const session = requireUserSession(params.sessionToken);
        const isAdmin = hasAdminSession(params.adminToken);
        const postData = JSON.parse(params.postData || '{}');
        return jsonResponse({
          result: updatePost(postData, session, isAdmin, params.editDeletePassword)
        });
      }

      case 'deletePostsBulk': {
        const session = requireUserSession(params.sessionToken);
        const isAdmin = hasAdminSession(params.adminToken);
        const ids = JSON.parse(params.ids || '[]');
        return jsonResponse({
          success: deletePostsBulk(ids, session, isAdmin)
        });
      }

      case 'getTemporaryAccessToken': {
        const session = requireUserSession(params.sessionToken);
        return jsonResponse({
          token: getTemporaryAccessToken(params.fileId, session)
        });
      }

      case 'accessFileWithToken': {
        const session = requireUserSession(params.sessionToken);
        const fileBlob = accessFileWithToken(params.fileId, params.token, session);
        return jsonResponse({
          contentType: fileBlob.getContentType(),
          filename: fileBlob.getName(),
          data: Utilities.base64Encode(fileBlob.getBytes())
        });
      }

      case 'incrementAccessCount': {
        const session = requireUserSession(params.sessionToken);
        const accessCount = incrementAccessCount(
          sha256Hex(session.email),
          '',
          params.clientTimestamp || ''
        );
        return jsonResponse({ result: { accessCount: accessCount } });
      }

      default:
        return jsonResponse({ error: '指定された処理が見つかりません' });
    }
  } catch (error) {
    const failureDetails = error && error.stack
      ? error.stack
      : String(error && error.message || error);
    Logger.log('doPost request failed: ' + String(failureDetails).slice(0, 2000));
    return jsonResponse({ error: String(error && error.message || 'サーバーエラーが発生しました') });
  }
}

/**
 * 統計情報を取得する関数（スプレッドシートのシート2から直接取得）
 * @return {Object} 統計情報オブジェクト
 */
function getStats() {
  const sheet = requireSpreadsheetId().getSheetByName('シート2');
  if (!sheet) throw new Error('シート2が見つかりません');
  const values = sheet.getRange('B3:B5').getValues();
  return {
    totalPosts: Number(values[0][0]) || 0,
    totalLikes: Number(values[1][0]) || 0,
    activeUsers: Number(values[2][0]) || 0
  };
}

/**
 * アクセス数を増加させる関数（重複防止機能付き）
 * @param {string} ipAddress IPアドレス
 * @param {string} userAgent ユーザーエージェント
 * @param {string} clientTimestamp クライアントからのタイムスタンプ（ミリ秒）
 * @return {number} 更新後のアクセス数
 */
function incrementAccessCount(ipAddress, userAgent, clientTimestamp) {
  return withScriptLock(() => {
    const spreadsheet = requireSpreadsheetId();
    const sheet2 = spreadsheet.getSheetByName('シート2');
    if (!sheet2) throw new Error('シート2が見つかりません');
    const currentAccessCount = Number(sheet2.getRange('B5').getValue()) || 0;
    const cache = CacheService.getScriptCache();
    const identity = String(ipAddress || '');
    const identityHash = /^[a-f0-9]{64}$/i.test(identity)
      ? identity.toLowerCase()
      : sha256Hex(identity);
    const cacheKey = 'access_counted_' + identityHash;
    try {
      if (cache.get(cacheKey)) return currentAccessCount;
    } catch (cacheError) {
      Logger.log('Access dedupe cache read failed: ' +
        String(cacheError && cacheError.message || cacheError));
    }

    let accessLogSheet = spreadsheet.getSheetByName('アクセスログ');
    if (!accessLogSheet) {
      accessLogSheet = spreadsheet.insertSheet('アクセスログ');
      accessLogSheet.getRange('A1:D1').setValues([['IPアドレス', 'ユーザーエージェント', 'アクセス日時', 'クライアントタイムスタンプ']]);
    }

    const now = new Date();
    const lastLogRow = accessLogSheet.getLastRow();
    const matchingAccesses = lastLogRow < 2
      ? []
      : accessLogSheet.getRange(2, 1, lastLogRow - 1, 1)
        .createTextFinder(identityHash)
        .matchEntireCell(true)
        .findAll();
    const recentAccess = matchingAccesses.some(range => {
      const timestamp = accessLogSheet.getRange(range.getRow(), 3).getValue();
      if (!timestamp) return false;
      const age = now.getTime() - new Date(timestamp).getTime();
      return age >= 0 && age < 3 * 60 * 60 * 1000;
    });
    if (recentAccess) {
      try {
        cache.put(cacheKey, '1', ACCESS_COUNT_TTL);
      } catch (cacheError) {
        Logger.log('Access dedupe cache write failed: ' +
          String(cacheError && cacheError.message || cacheError));
      }
      return currentAccessCount;
    }

    const newAccessCount = currentAccessCount + 1;
    sheet2.getRange('B5').setValue(newAccessCount);
    accessLogSheet.appendRow([
      identityHash,
      safeSheetText(userAgent || ''),
      now,
      safeSheetText(clientTimestamp || '')
    ]);
    try {
      cache.put(cacheKey, '1', ACCESS_COUNT_TTL);
    } catch (cacheError) {
      Logger.log('Access dedupe cache write failed: ' +
        String(cacheError && cacheError.message || cacheError));
    }

    try {
      const properties = PropertiesService.getScriptProperties();
      const lastCleanup = Number(properties.getProperty('ACCESS_LOG_CLEANUP_AT') || 0);
      if (Date.now() - lastCleanup >= 24 * 60 * 60 * 1000) {
        const currentLastRow = accessLogSheet.getLastRow();
        if (currentLastRow >= 2) {
          const timestamps = accessLogSheet.getRange(2, 3, currentLastRow - 1, 1).getValues();
          const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
          let expiredRows = 0;
          while (expiredRows < timestamps.length) {
            const timestamp = new Date(timestamps[expiredRows][0]).getTime();
            if (!Number.isFinite(timestamp) || timestamp >= thirtyDaysAgo) break;
            expiredRows++;
          }
          if (expiredRows) accessLogSheet.deleteRows(2, expiredRows);
        }
        properties.setProperty('ACCESS_LOG_CLEANUP_AT', String(Date.now()));
      }
    } catch (cleanupError) {
      Logger.log('Access log cleanup failed: ' +
        String(cleanupError && cleanupError.message || cleanupError));
    }
    return newAccessCount;
  });
}

/**
 * 広告視聴後に一時的なアクセストークンを生成
 * @param {string} fileId ファイルID
 * @return {string} 一時的なアクセストークン
 */
function getTemporaryAccessToken(fileId, session) {
  const cache = CacheService.getScriptCache();
  const token = newOpaqueToken();
  const cacheKey = TOKEN_CACHE_PREFIX + String(fileId) + '_' + session.tokenHash;
  cache.put(cacheKey, sha256Hex(token), TOKEN_DURATION);
  return token;
}

/**
 * トークンを使用してファイルにアクセス
 * @param {string} fileId ファイルID
 * @param {string} token アクセストークン
 * @return {Blob} ファイルのBlob
 */
function accessFileWithToken(fileId, token, session) {
  const cache = CacheService.getScriptCache();
  const cacheKey = TOKEN_CACHE_PREFIX + String(fileId) + '_' + session.tokenHash;
  const storedTokenHash = cache.get(cacheKey);
  if (!storedTokenHash || !constantTimeEquals(storedTokenHash, sha256Hex(token))) {
    throw new Error('無効または期限切れのアクセストークンです');
  }
  cache.remove(cacheKey);

  const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error(SHEET_NAME + ' が見つかりません');
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) throw new Error('ファイルが見つかりません');
  const data = sheet.getRange(2, 1, lastRow - 1, 10).getValues();
  const record = data.find(row => String(row[0]) === String(fileId));
  if (!record || !record[9]) throw new Error('ファイルが見つかりません');
  const driveId = extractFileIdFromUrl(String(record[9]));
  if (!driveId) throw new Error('ファイルURLが正しくありません');
  return DriveApp.getFileById(driveId).getBlob();
}

function lockExistingFilesToOwnerOnly() {
  const sheet = requireSpreadsheetId().getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error(SHEET_NAME + ' が見つかりません');
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { updated: 0, failed: 0 };

  const urls = sheet.getRange(2, 10, lastRow - 1, 1).getValues();
  let updated = 0;
  let failed = 0;
  urls.forEach(row => {
    const fileId = extractFileIdFromUrl(String(row[0] || ''));
    if (!fileId) return;
    try {
      DriveApp.getFileById(fileId).setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
      updated++;
    } catch (error) {
      failed++;
    }
  });
  return { updated: updated, failed: failed };
}