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
    const isActive = !link.external && link.path === currentPage;
    const target = link.external
      ? ' target="_blank" rel="noopener noreferrer"'
      : '';
    return `<li><a href="${url}"${target}${isActive ? ' class="active" aria-current="page"' : ''}><i class="fa-solid ${link.icon}" aria-hidden="true"></i> ${link.label}</a></li>`;
  }).join('');

  header.innerHTML = `
    <div class="header-inner">
      <div class="header-title">
        <div class="site-title">秋高考査村</div>
        <div class="site-subtitle">過去問共有サイト</div>
      </div>
      <div id="freeModeStatus" class="free-mode-status"></div>
      <button type="button" id="navToggleBtn" class="nav-toggle-btn" aria-label="メニューを開く" aria-expanded="false" aria-controls="site-nav">
        <span></span><span></span><span></span>
      </button>
      <nav id="site-nav" aria-label="メインナビゲーション">
        <ul>${navItems}</ul>
      </nav>
    </div>`;

  const navToggleBtn = document.getElementById('navToggleBtn');
  const siteNav = document.getElementById('site-nav');
  if (navToggleBtn && siteNav) {
    const closeNav = () => {
      siteNav.classList.remove('open');
      navToggleBtn.classList.remove('active');
      navToggleBtn.setAttribute('aria-expanded', 'false');
      navToggleBtn.setAttribute('aria-label', 'メニューを開く');
    };
    navToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !siteNav.classList.contains('open');
      siteNav.classList.toggle('open', willOpen);
      navToggleBtn.classList.toggle('active', willOpen);
      navToggleBtn.setAttribute('aria-expanded', String(willOpen));
      navToggleBtn.setAttribute('aria-label', willOpen ? 'メニューを閉じる' : 'メニューを開く');
      syncHeaderOffsets();
    });
    siteNav.addEventListener('click', (e) => {
      if (e.target.closest('a')) closeNav();
    });
    document.addEventListener('click', (e) => {
      if (!header.contains(e.target)) closeNav();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeNav();
    });
  }

  function readRewardSnapshot() {
    let timer = parseInt(localStorage.getItem('freeModeEnd') || '0', 10) || 0;
    let ticket = parseInt(localStorage.getItem('viewTickets') || '0', 10) || 0;
    try {
      const rawProfile = localStorage.getItem('kosamura_user_profile');
      if (rawProfile) {
        const profile = JSON.parse(rawProfile);
        if (profile && typeof profile === 'object') {
          if (profile.timer !== undefined) {
            timer = Math.max(0, Math.floor(Number(profile.timer) || 0));
          }
          if (profile.ticket !== undefined) {
            ticket = Math.max(0, Math.floor(Number(profile.ticket) || 0));
          }
        }
      }
    } catch (e) {}
    return { timer: Math.max(0, timer), ticket: Math.max(0, ticket) };
  }

  let cachedReward = readRewardSnapshot();
  let lastRenderedKey = '';
  let rewardTimerId = null;

  function clearRewardTimer() {
    if (rewardTimerId !== null) {
      window.clearTimeout(rewardTimerId);
      rewardTimerId = null;
    }
  }

  function scheduleRewardTick(remaining) {
    clearRewardTimer();
    if (remaining <= 0) return;
    // 1分未満は1秒更新、1分以上は次の分境界に合わせて省力更新（最大60秒）
    let delay;
    if (remaining <= 60 * 1000) {
      delay = 1000;
    } else {
      const remIntoMinute = remaining % (60 * 1000);
      delay = Math.min(60 * 1000, Math.max(1000, remIntoMinute + 50));
    }
    rewardTimerId = window.setTimeout(() => {
      renderFreeModeStatus(false);
    }, delay);
  }

  function renderFreeModeStatus(refreshFromStorage, nextReward) {
    if (nextReward && typeof nextReward === 'object') {
      cachedReward = {
        timer: Math.max(0, Math.floor(Number(nextReward.timer) || 0)),
        ticket: Math.max(0, Math.floor(Number(nextReward.ticket) || 0))
      };
    } else if (refreshFromStorage) {
      cachedReward = readRewardSnapshot();
    }

    const status = document.getElementById('freeModeStatus');
    const remaining = Math.max(0, cachedReward.timer - Date.now());
    if (!status) {
      scheduleRewardTick(remaining);
      return;
    }

    const tickets = cachedReward.ticket;
    if (remaining <= 0 && tickets <= 0) {
      const key = 'ad';
      if (lastRenderedKey !== key) {
        lastRenderedKey = key;
        status.textContent = '問題アップで待ち時間ゼロ';
        status.className = 'free-mode-status ad';
      }
      clearRewardTimer();
      return;
    }

    let timeText = '0分';
    if (remaining > 0) {
      if (remaining < 60 * 1000) {
        timeText = `${Math.ceil(remaining / 1000)}秒`;
      } else {
        const totalMinutes = Math.floor(remaining / (60 * 1000));
        timeText = `${totalMinutes}分`;
      }
    }
    const key = `free:${timeText}:${tickets}`;
    if (lastRenderedKey !== key) {
      lastRenderedKey = key;
      status.innerHTML = `フリー <i class="fa-solid fa-clock" style="margin:0 6px; color:#28a745"></i><span style="margin-left:1px;">${timeText}</span> <span style="margin-left:8px;"><i class="fa-solid fa-ticket" style="color:#28a745"></i> ${tickets}</span>`;
      status.className = 'free-mode-status free';
    }
    scheduleRewardTick(remaining);
  }

  window.getRewardState = function () {
    return { timer: cachedReward.timer, ticket: cachedReward.ticket };
  };

  window.setRewardState = function (nextReward) {
    renderFreeModeStatus(false, nextReward);
  };

  window.isInFreeMode = function () {
    const freeModeEnd = cachedReward.timer;
    if (!freeModeEnd) return false;
    return Date.now() < freeModeEnd;
  };

  window.updateFreeModeStatus = function (nextReward) {
    renderFreeModeStatus(!nextReward, nextReward);
  };

  window.addEventListener('storage', (e) => {
    if (e.key === 'freeModeEnd' || e.key === 'viewTickets' || e.key === 'kosamura_user_profile') {
      renderFreeModeStatus(true);
    }
  });

  renderFreeModeStatus(false);

  function syncHeaderOffsets() {
    const h = header.offsetHeight || 0;
    document.documentElement.style.setProperty('--header-height', `${h}px`);
    const ann = document.getElementById('announcement-bar');
    if (ann) {
      ann.style.top = `${h}px`;
      const ah = ann.offsetHeight || 0;
      document.documentElement.style.setProperty('--announcement-height', `${ah}px`);
    } else {
      document.documentElement.style.setProperty('--announcement-height', '0px');
    }
  }
  syncHeaderOffsets();
  window.addEventListener('resize', syncHeaderOffsets);
  window.addEventListener('load', syncHeaderOffsets);

  function syncServerRewardOnLoad() {
    const token = localStorage.getItem('kosamura_session_token');
    if (!token) return;
    const trySync = () => {
      // auth.js が読み込まれているページでは auth.js 側で1回のみ同期する
      if (window.__kosamuraAuthManagesRewardSync || window.__kosamuraRewardSyncedOnLoad) {
        return true;
      }
      if (window.kosamuraAPI && typeof window.kosamuraAPI.getRewardStatus === 'function') {
        window.__kosamuraRewardSyncedOnLoad = true;
        window.kosamuraAPI.getRewardStatus().catch(() => {});
        return true;
      }
      return false;
    };
    if (!trySync()) {
      window.addEventListener('DOMContentLoaded', trySync, { once: true });
      window.addEventListener('load', trySync, { once: true });
    }
  }
  syncServerRewardOnLoad();
})();
