(function () {
  const header = document.getElementById('site-header');
  const script = document.currentScript;
  if (!header || !script) return;

  const rootUrl = new URL('../../', script.src);
  const links = [
    { path: 'index.html', icon: 'fa-home', label: 'ホーム' },
    { path: 'pages/table.html', icon: 'fa-list-check', label: '考査一覧' },
    { path: 'pages/upload.html', icon: 'fa-upload', label: 'アップロード' },
    { path: 'pages/search.html', icon: 'fa-database', label: '詳細検索' },
    { path: 'pages/share.html', icon: 'fa-share-nodes', label: '共有・拡散' },
    { path: 'pages/mypage.html', icon: 'fa-user', label: 'マイページ' },
    {
      href: 'https://c.kuku.lu/hmc853pz',
      icon: 'fa-comments',
      label: '匿名掲示板',
      external: true
    },
    {
      href: 'https://forms.gle/ZWtQCvecH4eZtTEU7',
      icon: 'fa-envelope',
      label: '報告・問い合わせ',
      external: true
    }
  ];
  const currentPath = window.location.pathname;
  const rootPath = rootUrl.pathname;
  const currentPage = currentPath.indexOf(rootPath) === 0
    ? currentPath.slice(rootPath.length) || 'index.html'
    : '';

  const navItems = links.map(link => {
    const url = link.href || new URL(link.path, rootUrl).href;
    const isActive = !link.external && (
      link.path === currentPage ||
      (currentPage === 'pages/upload_1.html' && link.path === 'pages/upload.html')
    );
    const target = link.external
      ? ' target="_blank" rel="noopener noreferrer"'
      : '';
    return `<li><a href="${url}"${target}${isActive ? ' class="active" aria-current="page"' : ''}><i class="fa-solid ${link.icon}" aria-hidden="true"></i> ${link.label}</a></li>`;
  }).join('');

  header.innerHTML = `
    <div class="header-inner">
      <div class="header-title">
        <div class="site-title">秋高考査村</div>
        <div class="site-subtitle">無料・匿名で使える過去問共有サイト</div>
      </div>
      <div id="freeModeStatus" class="free-mode-status"></div>
      <nav aria-label="メインナビゲーション">
        <ul>${navItems}</ul>
      </nav>
    </div>`;

  window.kosamuraRewardState = { timer: 0, ticket: 0 };

  window.setRewardState = function (state) {
    const timer = Math.max(0, Math.floor(Number(state && state.timer) || 0));
    const ticket = Math.max(0, Math.floor(Number(state && state.ticket) || 0));
    window.kosamuraRewardState = { timer, ticket };

    if (window.kosamuraCurrentUser && typeof window.kosamuraCurrentUser === 'object') {
      window.kosamuraCurrentUser.timer = timer;
      window.kosamuraCurrentUser.ticket = ticket;
    }
    try {
      const cached = JSON.parse(localStorage.getItem('kosamura_user_profile') || 'null');
      if (cached && typeof cached === 'object') {
        cached.timer = timer;
        cached.ticket = ticket;
        localStorage.setItem('kosamura_user_profile', JSON.stringify(cached));
      }
    } catch (e) { /* ignore */ }

    window.updateFreeModeStatus();
  };

  window.getRewardState = function () {
    return Object.assign({}, window.kosamuraRewardState);
  };

  window.isInFreeMode = function () {
    return Date.now() < (Number(window.kosamuraRewardState.timer) || 0);
  };

  window.updateFreeModeStatus = function () {
    const status = document.getElementById('freeModeStatus');
    if (!status) return;

    const tickets = Math.max(0, Math.floor(Number(window.kosamuraRewardState.ticket) || 0));
    const freeModeEnd = Math.max(0, Math.floor(Number(window.kosamuraRewardState.timer) || 0));
    const remaining = Math.max(0, freeModeEnd - Date.now());
    if (remaining <= 0 && tickets <= 0) {
      status.textContent = '問題アップロードで待ち時間ゼロ';
      status.className = 'free-mode-status ad';
      return;
    }

    const hours = Math.floor(remaining / (60 * 60 * 1000));
    const minutes = Math.floor((remaining % (60 * 60 * 1000)) / (60 * 1000));
    const seconds = Math.floor((remaining % (60 * 1000)) / 1000);
    const timeText = `${hours}時間${minutes}分${seconds}秒`;
    status.innerHTML = `フリー <i class="fa-solid fa-clock" style="margin:0 6px; color:#28a745"></i><span style="margin-left:1px;">${timeText}</span> <span style="margin-left:8px;"><i class="fa-solid fa-ticket" style="margin-left:8px; color:#28a745"></i> ${tickets}</span>`;
    status.className = 'free-mode-status free';
  };

  try {
    const cachedProfile = JSON.parse(localStorage.getItem('kosamura_user_profile') || 'null');
    if (cachedProfile && typeof cachedProfile === 'object') {
      window.kosamuraRewardState = {
        timer: Math.max(0, Math.floor(Number(cachedProfile.timer) || 0)),
        ticket: Math.max(0, Math.floor(Number(cachedProfile.ticket) || 0))
      };
    }
  } catch (e) { /* ignore */ }

  window.updateFreeModeStatus();
  window.setInterval(window.updateFreeModeStatus, 1000);
})();