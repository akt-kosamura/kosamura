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

  function appPageUrl(page) {
    const script = document.currentScript ||
      document.querySelector('script[src*="/assets/js/auth.js"]');
    const scriptUrl = new URL(script.src, window.location.href);
    const marker = '/assets/js/auth.js';
    const markerIndex = scriptUrl.pathname.lastIndexOf(marker);
    if (scriptUrl.protocol !== 'file:' && markerIndex >= 0) {
      const appRoot = scriptUrl.pathname.slice(0, markerIndex);
      return new URL(appRoot + '/' + page, scriptUrl.origin);
    }
    return new URL('../../' + page, scriptUrl);
  }

  function accountPageUrl() {
    return appPageUrl('pages/account.html');
  }

  function showSessionControls(profile) {
    const nav = document.querySelector('header nav ul');
    if (!nav || nav.querySelector('[data-session-control]')) return;
    const myPageItem = document.createElement('li');
    myPageItem.dataset.sessionControl = 'true';
    const myPageLink = document.createElement('a');
    myPageLink.href = appPageUrl('pages/mypage.html').href;
    myPageLink.textContent = 'マイページ';
    myPageItem.appendChild(myPageLink);
    nav.appendChild(myPageItem);

    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${profile.nickname || profile.email} · ログアウト`;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await window.kosamuraAPI.logout();
      } finally {
        window.location.replace(accountPageUrl().href);
      }
    });
    item.appendChild(button);
    nav.appendChild(item);
  }

  async function requireLogin() {
    if (!window.kosamuraAPI) throw new Error('APIクライアントを読み込めません');
    const result = await window.kosamuraAPI.verifySession();
    if (!result.profile) throw new Error('ログイン情報を確認できません');
    localStorage.setItem('kosamura_user_profile', JSON.stringify(result.profile));
    window.kosamuraCurrentUser = result.profile;
    if (window.location.pathname.endsWith('/admin/password-generator.html') &&
        !(await window.kosamuraAPI.verifyAdminSession())) {
      window.location.replace(new URL('../admin/admin.html', accountPageUrl()).href);
      return;
    }
    showSessionControls(result.profile);
    const main = document.getElementById('main-content');
    if (main) main.style.display = '';
    authStatus.remove();
    window.dispatchEvent(new CustomEvent('kosamura:authenticated', {
      detail: { profile: result.profile }
    }));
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
