(function () {
  const authStatus = document.createElement('div');
  authStatus.setAttribute('role', 'status');
  authStatus.setAttribute('aria-live', 'polite');
  authStatus.textContent = 'ログイン状態を確認しています…';
  authStatus.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:10000',
    'display:grid',
    'place-items:center',
    'padding:24px',
    'background:#f3f6fb',
    'color:#263445',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Hiragino Sans","Noto Sans JP",sans-serif',
    'font-size:16px',
    'font-weight:600',
    'line-height:1.5',
    'text-align:center'
  ].join(';');
  document.body.appendChild(authStatus);

  const backgroundNodes = Array.from(document.body.children).filter(el => el !== authStatus && el.tagName !== 'SCRIPT');
  backgroundNodes.forEach(el => {
    el.setAttribute('aria-hidden', 'true');
    if ('inert' in el) el.inert = true;
  });

  function restoreBackground() {
    backgroundNodes.forEach(el => {
      el.removeAttribute('aria-hidden');
      if ('inert' in el) el.inert = false;
    });
  }

  function redirectToLogin(noticeMessage) {
    window.clearTimeout(slowTimer);
    sessionStorage.setItem('kosamura_login_notice', noticeMessage);
    authStatus.textContent = 'ログイン画面へ移動しています…';
    const accountUrl = accountPageUrl();
    const next = window.location.pathname + window.location.search + window.location.hash;
    accountUrl.searchParams.set('next', next);
    window.setTimeout(() => {
      window.location.replace(accountUrl.href);
    }, 250);
  }

  const slowTimer = window.setTimeout(() => {
    if (!authStatus.isConnected) return;
    authStatus.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:12px;max-width:360px;';
    const msg = document.createElement('div');
    msg.textContent = 'ログイン状態の確認に時間がかかっています…';
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;justify-content:center;';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.textContent = '再読み込み';
    retryBtn.style.cssText = 'padding:8px 18px;border:none;border-radius:6px;background:#1769d2;color:#fff;font:600 14px/1.4 sans-serif;cursor:pointer;';
    retryBtn.addEventListener('click', () => window.location.reload());
    const loginBtn = document.createElement('button');
    loginBtn.type = 'button';
    loginBtn.textContent = 'ログイン画面へ';
    loginBtn.style.cssText = 'padding:8px 16px;border:1px solid #c8d2e0;border-radius:6px;background:#fff;color:#263445;font:600 14px/1.4 sans-serif;cursor:pointer;';
    loginBtn.addEventListener('click', () => redirectToLogin('ログイン状態を確認できませんでした。再度ログインしてください。'));
    actions.appendChild(retryBtn);
    actions.appendChild(loginBtn);
    wrapper.appendChild(msg);
    wrapper.appendChild(actions);
    authStatus.appendChild(wrapper);
  }, 8000);

  const authScript = document.currentScript ||
    document.querySelector('script[src*="assets/js/auth.js"]');
  const authScriptUrl = authScript
    ? new URL(authScript.src, window.location.href)
    : new URL('assets/js/auth.js', window.location.href);

  function appPageUrl(page) {
    const marker = '/assets/js/auth.js';
    const markerIndex = authScriptUrl.pathname.lastIndexOf(marker);
    if (authScriptUrl.protocol !== 'file:' && markerIndex >= 0) {
      const appRoot = authScriptUrl.pathname.slice(0, markerIndex);
      return new URL(appRoot + '/' + page, authScriptUrl.origin);
    }
    return new URL('../../' + page, authScriptUrl);
  }

  function accountPageUrl() {
    return appPageUrl('pages/account.html');
  }

  async function showAuthenticatedPage(profile, usedCache) {
    localStorage.setItem('kosamura_user_profile', JSON.stringify(profile));
    window.kosamuraCurrentUser = profile;
    const rewardState = {
      timer: profile.timer !== undefined ? profile.timer : Number(localStorage.getItem('freeModeEnd') || 0),
      ticket: profile.ticket !== undefined ? profile.ticket : Number(localStorage.getItem('viewTickets') || 0)
    };
    if (window.kosamuraAPI && typeof window.kosamuraAPI._syncLocalReward === 'function') {
      window.kosamuraAPI._syncLocalReward(rewardState);
    } else {
      localStorage.setItem('freeModeEnd', String(Math.max(0, Math.floor(Number(rewardState.timer) || 0))));
      localStorage.setItem('viewTickets', String(Math.max(0, Math.floor(Number(rewardState.ticket) || 0))));
    }
    if (typeof window.setRewardState === 'function') {
      window.setRewardState(rewardState);
    }
    if (usedCache && window.kosamuraAPI && typeof window.kosamuraAPI.getRewardStatus === 'function') {
      window.kosamuraAPI.getRewardStatus().catch(err => {
        const msg = String(err && err.message || '');
        if (/ログイン|有効期限|停止/.test(msg)) {
          if (typeof window.kosamuraAPI.clearLocalSession === 'function') {
            window.kosamuraAPI.clearLocalSession();
          }
          redirectToLogin(/停止/.test(msg) ? msg : 'ログインの有効期限が切れました。再度ログインしてください。');
          return;
        }
        console.warn('報酬ステータスの同期に失敗しました:', err);
      });
    }
    if (window.location.pathname.endsWith('/admin/password-generator.html') &&
        !(await window.kosamuraAPI.verifyAdminSession())) {
      window.location.replace(new URL('../admin/admin.html', accountPageUrl()).href);
      return;
    }
    revealAuthenticatedPage(profile);
  }

  function revealAuthenticatedPage(profile) {
    window.clearTimeout(slowTimer);
    restoreBackground();
    const main = document.getElementById('main-content');
    if (main) main.style.display = '';
    authStatus.remove();
    window.dispatchEvent(new CustomEvent('kosamura:authenticated', {
      detail: { profile: profile }
    }));
  }

  async function requireLogin() {
    if (!window.kosamuraAPI) throw new Error('APIクライアントを読み込めません');
    const sessionToken = window.kosamuraAPI.sessionToken;
    const expiresAt = Number(localStorage.getItem('kosamura_session_expires_at'));
    let profile = null;
    let usedCache = false;
    if (sessionToken && Number.isFinite(expiresAt) && expiresAt > Date.now()) {
      try {
        const cachedProfile = JSON.parse(
          localStorage.getItem('kosamura_user_profile') || 'null'
        );
        if (cachedProfile && typeof cachedProfile.email === 'string') {
          profile = cachedProfile;
          usedCache = true;
        }
      } catch (error) {
        profile = null;
      }
    }
    if (!profile) {
      const result = await window.kosamuraAPI.verifySession();
      if (!result.profile) throw new Error('ログイン情報を確認できません');
      profile = result.profile;
      const verifiedExpiry = Date.parse(result.expiresAt);
      if (Number.isFinite(verifiedExpiry)) {
        localStorage.setItem('kosamura_session_expires_at', String(verifiedExpiry));
      }
    }
    await showAuthenticatedPage(profile, usedCache);
  }

  requireLogin().catch(error => {
    const message = String(error && error.message || '');
    redirectToLogin(
      /停止/.test(message)
        ? message
        : 'ログイン状態を確認できませんでした。再度ログインしてください。'
    );
  });
})();