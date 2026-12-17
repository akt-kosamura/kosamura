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
    localStorage.removeItem('freeModeEnd');
    localStorage.removeItem('viewTickets');
    window.kosamuraCurrentUser = profile;
    if (typeof window.setRewardState === 'function') {
      window.setRewardState({
        timer: profile.timer,
        ticket: profile.ticket
      });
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