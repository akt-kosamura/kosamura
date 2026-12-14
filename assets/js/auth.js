(function () {
  document.documentElement.style.visibility = 'hidden';

  function accountPageUrl() {
    const script = document.currentScript ||
      document.querySelector('script[src*="/assets/js/auth.js"]');
    return new URL('../../pages/account.html', script.src);
  }

  function showSessionControls(profile) {
    const nav = document.querySelector('header nav ul');
    if (!nav || nav.querySelector('[data-session-control]')) return;
    const item = document.createElement('li');
    item.dataset.sessionControl = 'true';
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
    document.documentElement.style.visibility = '';
    window.dispatchEvent(new CustomEvent('kosamura:authenticated', {
      detail: { profile: result.profile }
    }));
  }

  requireLogin().catch(() => {
    const accountUrl = accountPageUrl();
    const next = window.location.pathname + window.location.search + window.location.hash;
    accountUrl.searchParams.set('next', next);
    window.location.replace(accountUrl.href);
  });
})();
