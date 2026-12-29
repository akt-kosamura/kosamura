class KosamuraAPI {
  constructor(baseURL = null) {
    const meta = typeof document !== 'undefined'
      ? document.querySelector('meta[name="kosamura-api-base"]')
      : null;
    this.baseURL = baseURL ||
      (typeof window !== 'undefined' && window.KOSAMURA_API_BASE_URL) ||
      (meta && meta.content) ||
      'https://script.google.com/macros/s/AKfycbzS-uZ4c1OMBcCSq38G1Vx7a04BO3R7n7SLRJNVGSRS4AcjuYlDPSzTYDhMbpVebAnJ/exec';
    this._dataCache = null;
    this._dataCacheAt = 0;
    this._rewardStatusInFlight = null;
  }

  get sessionToken() {
    return localStorage.getItem('kosamura_session_token') || '';
  }

  get adminToken() {
    return localStorage.getItem('kosamura_admin_token') || '';
  }

  async _post(functionName, fields = {}, options = {}) {
    const body = new FormData();
    body.append('function', functionName);
    if (options.auth !== false && this.sessionToken) {
      body.append('sessionToken', this.sessionToken);
    }
    if (options.adminToken) body.append('adminToken', this.adminToken);
    Object.keys(fields).forEach(key => {
      const value = fields[key];
      body.append(key, value !== null && typeof value === 'object'
        ? JSON.stringify(value)
        : String(value === undefined || value === null ? '' : value));
    });

    const response = await fetch(this.baseURL, { method: 'POST', body });
    let result;
    try {
      result = await response.json();
    } catch (error) {
      throw new Error('サーバーから正しい応答を受け取れませんでした');
    }
    if (!response.ok || result.error) {
      throw new Error(result.error || `通信に失敗しました (${response.status})`);
    }
    return result;
  }

  async requestRegistration(email) {
    return this._post('requestRegistration', { email }, { auth: false });
  }

  async completeRegistration(details) {
    const result = await this._post('completeRegistration', details, { auth: false });
    this._clearVoteState();
    return result;
  }

  async requestPasswordReset(email) {
    return this._post('requestPasswordReset', { email }, { auth: false });
  }

  async completePasswordReset(token, password) {
    const result = await this._post(
      'completePasswordReset',
      { token, password },
      { auth: false }
    );
    this.clearLocalSession();
    return result;
  }

  async login(email, password, clientInfo = {}) {
    const result = await this._post('login', {
      email,
      password,
      clientIp: clientInfo.publicIP || clientInfo.ip || '',
      userAgent: clientInfo.userAgent || ''
    }, { auth: false });
    this._clearVoteState();
    return result;
  }

  _clearVoteState() {
    for (let index = localStorage.length - 1; index >= 0; index--) {
      const key = localStorage.key(index);
      if (key && key.indexOf('vote_') === 0) localStorage.removeItem(key);
    }
  }

  async verifySession() {
    if (!this.sessionToken) throw new Error('ログインが必要です');
    return this._post('verifySession');
  }

  async logout() {
    let logoutError;
    try {
      if (this.sessionToken && this.adminToken) {
        try {
          await this._post('adminLogout', {}, { adminToken: true });
        } catch (error) {
          logoutError = error;
        }
      }
      if (this.sessionToken) {
        try {
          await this._post('logout');
        } catch (error) {
          logoutError = logoutError || error;
        }
      }
    } finally {
      this.clearLocalSession();
    }
    if (logoutError) throw logoutError;
  }

  async getData() {
    const response = await this._post('getData', {}, { adminToken: true });
    if (!Array.isArray(response.result)) throw new Error('投稿データの形式が正しくありません');
    this._dataCache = response.result;
    this._dataCacheAt = Date.now();
    return response.result;
  }

  async getDataCached(maxAgeMs = 3 * 60 * 1000) {
    if (this._dataCache && Date.now() - this._dataCacheAt < maxAgeMs) {
      return this._dataCache;
    }
    return this.getData();
  }

  invalidateDataCache() {
    this._dataCache = null;
    this._dataCacheAt = 0;
  }

  async getStats() {
    const response = await this._post('getStats');
    if (!response.result) throw new Error('統計情報を取得できませんでした');
    return response.result;
  }

  async updateMyProfile(profileData) {
    const response = await this._post('updateMyProfile', { profileData });
    if (!response.profile) throw new Error('プロフィールを更新できませんでした');
    localStorage.setItem('kosamura_user_profile', JSON.stringify(response.profile));
    return response.profile;
  }

  async getMyPosts() {
    const response = await this._post('getMyPosts');
    if (!Array.isArray(response.result)) throw new Error('自分の投稿を取得できませんでした');
    return response.result;
  }

  async changeMyPassword(currentPassword, newPassword) {
    const response = await this._post('changeMyPassword', { currentPassword, newPassword });
    return response;
  }

  async deleteMyAccount(password) {
    const response = await this._post('deleteMyAccount', { password });
    if (response.success !== true) throw new Error('アカウントを削除できませんでした');
    this.clearLocalSession();
    return response;
  }

  clearLocalSession() {
    localStorage.removeItem('kosamura_session_token');
    localStorage.removeItem('kosamura_session_expires_at');
    localStorage.removeItem('kosamura_user_profile');
    localStorage.removeItem('kosamura_admin_token');
    localStorage.removeItem('admin_auth');
    this._clearLocalReward();
    if (typeof this._clearVoteState === 'function') this._clearVoteState();
  }

  async adminListUsers() {
    const response = await this._post('adminListUsers', {}, { adminToken: true });
    if (!Array.isArray(response.result)) throw new Error('ユーザー一覧を取得できませんでした');
    return response.result;
  }

  async adminGetLogs(logType) {
    const response = await this._post('adminGetLogs', { logType }, { adminToken: true });
    return response.result || { headers: [], rows: [] };
  }

  async adminSetUserPenalty(email, penaltyData) {
    return this._post('adminSetUserPenalty', { email, penaltyData }, { adminToken: true });
  }

  async uploadFileAndRecord(
    grade, year, type, subject, stream, contentType, fileFormat, comment,
    filename, base64, deviceInfo, editDeletePassword = ''
  ) {
    const result = await this._post('uploadFileAndRecord', {
      grade: grade || '',
      year: year || '',
      type: type || '',
      subject: subject || '',
      stream: stream || '',
      contentType: contentType || '',
      fileFormat: fileFormat || '',
      comment: comment || '',
      filename: filename || '',
      editDeletePassword: editDeletePassword == null ? '' : String(editDeletePassword),
      deviceInfo: deviceInfo || {},
      base64: base64 || ''
    });
    const postId = Number(result.id);
    if (!Number.isSafeInteger(postId) || postId < 1) {
      throw new Error('アップロードした投稿IDを取得できませんでした');
    }
    this.invalidateDataCache();
    return {
      id: postId,
      rewardToken: result.rewardToken ? String(result.rewardToken) : ''
    };
  }

  async _countAction(action, id) {
    const response = await this._post(action, { id });
    if (typeof response.result !== 'number') throw new Error('評価を更新できませんでした');
    return response.result;
  }

  like(id) { return this._countAction('like', id); }
  unlike(id) { return this._countAction('unlike', id); }
  bad(id) { return this._countAction('bad', id); }
  unbad(id) { return this._countAction('unbad', id); }

  async checkAdminPassword(password) {
    const response = await this._post('adminLogin', { password });
    if (!response.adminToken) throw new Error('管理者ログインに失敗しました');
    localStorage.setItem('kosamura_admin_token', response.adminToken);
    localStorage.setItem('admin_auth', 'ok');
    return true;
  }

  async verifyAdminSession() {
    if (!this.adminToken) return false;
    try {
      const response = await this._post('verifyAdminSession', {}, { adminToken: true });
      if (!response.isAdmin) this.adminLogoutLocal();
      return response.isAdmin === true;
    } catch (error) {
      this.adminLogoutLocal();
      return false;
    }
  }

  async adminLogout() {
    try {
      if (this.sessionToken && this.adminToken) {
        await this._post('adminLogout', {}, { adminToken: true });
      }
    } finally {
      this.adminLogoutLocal();
    }
  }

  adminLogoutLocal() {
    localStorage.removeItem('kosamura_admin_token');
    localStorage.removeItem('admin_auth');
  }

  async deletePost(id, editDeletePassword = '') {
    const response = await this._post('deletePost', {
      id,
      editDeletePassword: editDeletePassword == null ? '' : String(editDeletePassword)
    }, { adminToken: true });
    if (response.success !== true) throw new Error('投稿が見つからないか、削除権限がありません');
    this.invalidateDataCache();
    return response;
  }

  async updatePost(postData, editDeletePassword = '') {
    const response = await this._post('updatePost', {
      postData,
      editDeletePassword: editDeletePassword == null ? '' : String(editDeletePassword)
    }, { adminToken: true });
    if (response.result !== 'ok') throw new Error(response.result || '更新に失敗しました');
    this.invalidateDataCache();
    return response.result;
  }

  async deletePostsBulk(ids) {
    const response = await this._post('deletePostsBulk', {
      ids
    }, { adminToken: true });
    if (response.success !== true) throw new Error('一括削除に失敗しました');
    this.invalidateDataCache();
    return response;
  }

  async incrementAccessCount() {
    const lastAccessKey = 'kosamura_last_access';
    const now = Date.now();
    const lastAccess = Number(localStorage.getItem(lastAccessKey) || 0);
    if (lastAccess && now - lastAccess < 3 * 60 * 60 * 1000) return 0;
    const response = await this._post('incrementAccessCount', {
      userAgent: navigator.userAgent,
      clientTimestamp: String(now)
    });
    const count = Number(response.result && response.result.accessCount);
    if (count > 0) localStorage.setItem(lastAccessKey, String(now));
    return count;
  }

  async getTemporaryAccessToken(fileId) {
    const response = await this._post('getTemporaryAccessToken', { fileId });
    if (!response.token) throw new Error('アクセストークンを取得できませんでした');
    return response.token;
  }

  async accessFileWithToken(fileId, token) {
    const result = await this._post('accessFileWithToken', { fileId, token });
    if (!result.data) {
      throw new Error('ファイルを取得できませんでした');
    }
    return result;
  }

  _normalizeReward(raw) {
    return {
      timer: Math.max(0, Math.floor(Number(raw && raw.timer) || 0)),
      ticket: Math.max(0, Math.floor(Number(raw && raw.ticket) || 0))
    };
  }

  _syncLocalReward(reward) {
    const normalized = this._normalizeReward(reward);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('freeModeEnd', String(normalized.timer));
      localStorage.setItem('viewTickets', String(normalized.ticket));
      try {
        const rawProfile = localStorage.getItem('kosamura_user_profile');
        if (rawProfile) {
          const profile = JSON.parse(rawProfile);
          if (profile && typeof profile === 'object') {
            profile.timer = normalized.timer;
            profile.ticket = normalized.ticket;
            localStorage.setItem('kosamura_user_profile', JSON.stringify(profile));
          }
        }
      } catch (e) {}
    }
    if (typeof window !== 'undefined' && typeof window.updateFreeModeStatus === 'function') {
      try { window.updateFreeModeStatus(normalized); } catch (e) {}
    }
    return normalized;
  }

  _clearLocalReward() {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('freeModeEnd');
      localStorage.removeItem('viewTickets');
    }
    if (typeof window !== 'undefined' && typeof window.updateFreeModeStatus === 'function') {
      try { window.updateFreeModeStatus({ timer: 0, ticket: 0 }); } catch (e) {}
    }
  }

  async getRewardStatus() {
    if (!this.sessionToken) {
      return this._syncLocalReward({ timer: 0, ticket: 0 });
    }
    if (this._rewardStatusInFlight) {
      return this._rewardStatusInFlight;
    }
    this._rewardStatusInFlight = this._post('getRewardStatus')
      .then(response => this._syncLocalReward(response.result || {}))
      .finally(() => {
        this._rewardStatusInFlight = null;
      });
    return this._rewardStatusInFlight;
  }

  async addUserReward(rewardToken, hours = 0, tickets = 0) {
    const response = await this._post('addUserReward', {
      rewardToken: rewardToken || '',
      hours: Number(hours) || 0,
      tickets: Math.floor(Number(tickets) || 0)
    });
    return this._syncLocalReward(response.result || {});
  }

  async consumeTicket() {
    const response = await this._post('consumeTicket');
    const res = response.result || {};
    this._syncLocalReward(res);
    return res;
  }

  _showPopupBlockedPrompt(fileId, options) {
    const existing = document.getElementById('kosamura-popup-fallback');
    if (existing) existing.remove();
    const prevFocus = document.activeElement;
    const overlay = document.createElement('div');
    overlay.id = 'kosamura-popup-fallback';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'kosamura-popup-title');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:16px;';
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:10px;max-width:380px;width:100%;padding:20px;box-shadow:0 8px 24px rgba(0,0,0,0.2);text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Hiragino Sans','Noto Sans JP',sans-serif;">
        <div id="kosamura-popup-title" style="font-size:16px;font-weight:bold;color:#222;margin-bottom:8px;">ポップアップがブロックされました</div>
        <p style="font-size:14px;color:#555;margin:0 0 14px;line-height:1.5;">新しいタブを自動で開けませんでした。下のボタンからファイルを開いてください。</p>
        <p data-role="error" style="display:none;font-size:13px;color:#b42318;background:#fff5f5;border:1px solid #f1c0bc;border-radius:6px;padding:8px 10px;margin:0 0 12px;"></p>
        <div style="display:flex;gap:10px;justify-content:center;">
          <button type="button" data-action="open" style="padding:10px 18px;border:none;border-radius:6px;background:#1769d2;color:#fff;font-size:14px;font-weight:bold;cursor:pointer;">ファイルを開く</button>
          <button type="button" data-action="close" style="padding:10px 16px;border:1px solid #ccc;border-radius:6px;background:#f8f9fa;color:#333;font-size:14px;cursor:pointer;">閉じる</button>
        </div>
      </div>`;
    const openBtn = overlay.querySelector('[data-action="open"]');
    const closeBtn = overlay.querySelector('[data-action="close"]');
    const errEl = overlay.querySelector('[data-role="error"]');
    const close = () => {
      document.removeEventListener('keydown', onKeydown);
      overlay.remove();
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (e) {}
      }
    };
    const onKeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Tab') {
        const focusables = [openBtn, closeBtn];
        const idx = focusables.indexOf(document.activeElement);
        if (e.shiftKey && (idx <= 0)) {
          e.preventDefault();
          focusables[focusables.length - 1].focus();
        } else if (!e.shiftKey && (idx === focusables.length - 1)) {
          e.preventDefault();
          focusables[0].focus();
        }
      }
    };
    document.addEventListener('keydown', onKeydown);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    closeBtn.addEventListener('click', close);
    openBtn.addEventListener('click', () => {
      errEl.style.display = 'none';
      this.openFileInNewTab(fileId, options)
        .then(() => close())
        .catch(err => {
          errEl.textContent = err && err.message ? err.message : 'ファイルを開けませんでした';
          errEl.style.display = 'block';
        });
    });
    document.body.appendChild(overlay);
    openBtn.focus();
  }

  async openFileInNewTab(fileId, options = {}) {
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      this._showPopupBlockedPrompt(fileId, options);
      return;
    }
    try {
      if (popup.document) {
        popup.document.write(`<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ファイルを読み込み中 - 秋高考査村</title>
  <style>
    :root { color-scheme: light dark; }
    body {
      margin: 0;
      padding: 24px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", "Noto Sans JP", sans-serif;
      background-color: #f8f9fa;
      color: #263445;
      text-align: center;
    }
    @media (prefers-color-scheme: dark) {
      body { background-color: #161b22; color: #e6edf3; }
      .sub { color: #9eaab8; }
      .spinner { border-color: #30363d; border-top-color: #58a6ff; }
    }
    .spinner {
      width: 40px;
      height: 40px;
      border: 4px solid #e0e0e0;
      border-top: 4px solid #1769d2;
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
      margin-bottom: 16px;
    }
    @keyframes spin {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    .message {
      font-size: 16px;
      font-weight: 700;
      margin-bottom: 8px;
    }
    .sub {
      font-size: 13px;
      color: #5f6c7b;
    }
  </style>
</head>
<body>
  <div class="spinner" aria-hidden="true"></div>
  <div class="message" role="status" aria-live="polite">問題サーバと通信中…</div>
  <div class="sub">しばらくお待ちください。</div>
</body>
</html>`);
        popup.document.close();
      }
    } catch (e) {
      // Ignore if document.write fails
    }
    popup.opener = null;
    try {
      const token = await this.getTemporaryAccessToken(fileId);
      const result = await this.accessFileWithToken(fileId, token);
      const contentType = result.contentType || 'application/octet-stream';
      const res = await fetch(`data:${contentType};base64,${result.data}`);
      const blob = await res.blob();
      if (options && options.consumeTicket) {
        await this.consumeTicket();
      }
      const blobUrl = URL.createObjectURL(blob);
      popup.location.replace(blobUrl);
      const revokeTimer = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(revokeTimer);
          URL.revokeObjectURL(blobUrl);
        }
      }, 5000);
    } catch (error) {
      if (popup && !popup.closed) {
        try {
          if (popup.document) {
            const msg = String(error && error.message ? error.message : 'ファイルを読み込めませんでした')
              .replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
            popup.document.body.innerHTML = `
              <div style="max-width:420px;padding:20px;border-radius:10px;border:1px solid #e7c3c0;background:#fffafa;color:#b42318;">
                <div style="font-weight:700;font-size:16px;margin-bottom:8px;">読み込みに失敗しました</div>
                <div style="font-size:14px;margin-bottom:16px;line-height:1.5;">${msg}</div>
                <button type="button" onclick="window.close()" style="padding:8px 18px;border:none;border-radius:6px;background:#1769d2;color:#fff;font-size:14px;font-weight:600;cursor:pointer;">閉じる</button>
              </div>`;
            return;
          }
        } catch (e) {}
        popup.close();
      }
      throw error;
    }
  }
}

window.kosamuraAPI = new KosamuraAPI();

window.google = {
  script: {
    run: {
      getData: () => window.kosamuraAPI.getData(),
      uploadFileAndRecord: (...args) => window.kosamuraAPI.uploadFileAndRecord(...args),
      like: id => window.kosamuraAPI.like(id),
      unlike: id => window.kosamuraAPI.unlike(id),
      bad: id => window.kosamuraAPI.bad(id),
      unbad: id => window.kosamuraAPI.unbad(id),
      deletePost: id => window.kosamuraAPI.deletePost(id),
      updatePost: data => window.kosamuraAPI.updatePost(data),
      deletePostsBulk: ids => window.kosamuraAPI.deletePostsBulk(ids),
      getStats: () => window.kosamuraAPI.getStats(),
      incrementAccessCount: () => window.kosamuraAPI.incrementAccessCount()
    }
  }
};
