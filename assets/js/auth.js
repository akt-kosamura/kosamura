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
    'font:600 16px/1.5 sans-serif'
  ].join(';');
  document.body.appendChild(authStatus);

  const slowTimer = window.setTimeout(() => {
    if (!authStatus.isConnected) return;
    authStatus.innerHTML = '';
    const msg = document.createElement('div');
    msg.textContent = 'ログイン状態の確認に時間がかかっています…';
    msg.style.marginBottom = '12px';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.textContent = '再読み込み';
    retryBtn.style.cssText = 'padding:8px 18px;border:none;border-radius:6px;background:#2b6cb0;color:#fff;font:600 14px/1.4 sans-serif;cursor:pointer;';
    retryBtn.addEventListener('click', () => window.location.reload());
    authStatus.appendChild(msg);
    authStatus.appendChild(retryBtn);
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
    window.clearTimeout(slowTimer);
    const message = String(error && error.message || '');
    sessionStorage.setItem(
      'kosamura_login_notice',
      /停止/.test(message)
        ? message
        : 'ログイン状態を確認できませんでした。再度ログインしてください。'
    );
    authStatus.textContent = 'ログイン画面へ移動しています…';
    const accountUrl = accountPageUrl();
    const next = window.location.pathname + window.location.search + window.location.hash;
    accountUrl.searchParams.set('next', next);
    window.location.replace(accountUrl.href);
  });
})();