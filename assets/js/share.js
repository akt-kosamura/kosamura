(function () {
  const SHARE_URL = 'https://akt-kosamura.github.io/kosamura/?openExternalBrowser=1';
  const SHARE_TEXT = '無料で使える過去問共有サイト「秋高考査村」\n考査問題に限らず、テスト問題をアップロード・閲覧できるサービスです。\n\n' + SHARE_URL + '\n\n#考査村 #過去問';

  let copyBtnTimer = null;
  let toastFadeTimer = null;
  let toastHideTimer = null;

  function showShareToast(msg, duration = 1800) {
    const toast = document.getElementById('copyToast');
    if (!toast) return;
    window.clearTimeout(toastFadeTimer);
    window.clearTimeout(toastHideTimer);
    toast.textContent = msg;
    toast.style.display = 'inline-block';
    window.requestAnimationFrame(() => {
      toast.style.opacity = '1';
    });
    toastFadeTimer = window.setTimeout(() => {
      toast.style.opacity = '0';
      toastHideTimer = window.setTimeout(() => {
        toast.style.display = 'none';
      }, 260);
    }, duration);
  }

  async function copyTextWithFallback(element) {
    const text = element ? (element.value || element.textContent || '') : SHARE_URL;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {
        // Fallback below
      }
    }
    if (element && typeof element.select === 'function') {
      try {
        element.focus();
        element.select();
        if (typeof element.setSelectionRange === 'function') {
          element.setSelectionRange(0, text.length);
        }
        if (document.execCommand('copy')) return true;
      } catch (e) {}
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {
      ok = false;
    } finally {
      ta.remove();
    }
    return ok;
  }

  window.copyButton = async function (elementId) {
    const element = document.getElementById(elementId || 'siteUrl');
    const btn = document.getElementById('copyBtn');
    const ok = await copyTextWithFallback(element);
    if (!ok) {
      showShareToast('コピーに失敗しました');
      return;
    }
    showShareToast('コピーしました！');
    if (btn) {
      window.clearTimeout(copyBtnTimer);
      btn.classList.add('copied');
      btn.innerHTML = '<i class="fa-solid fa-check" aria-hidden="true"></i> コピーしました！';
      copyBtnTimer = window.setTimeout(() => {
        btn.classList.remove('copied');
        btn.innerHTML = '<i class="fa-regular fa-copy" aria-hidden="true"></i> コピー';
      }, 1500);
    }
  };

  window.showPrintTemplateModal = function () {
    const modal = document.getElementById('printTemplateModal');
    if (!modal) return;
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    const closeBtn = document.getElementById('printTemplateClose');
    if (closeBtn) closeBtn.focus();
  };

  window.closePrintTemplateModal = function () {
    const modal = document.getElementById('printTemplateModal');
    if (!modal || modal.style.display === 'none') return;
    modal.style.display = 'none';
    document.body.style.overflow = '';
  };

  document.addEventListener('DOMContentLoaded', () => {
    const urlInput = document.getElementById('siteUrl');
    if (urlInput && !urlInput.value) urlInput.value = SHARE_URL;

    const twitterBtn = document.getElementById('twitterBtn');
    if (twitterBtn) {
      twitterBtn.href = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(SHARE_TEXT);
    }

    const shareBtn = document.getElementById('nativeShareBtn');
    if (shareBtn) {
      shareBtn.addEventListener('click', async () => {
        const shareData = {
          title: '秋高考査村',
          text: '無料・匿名で使える過去問共有サイト',
          url: (urlInput && urlInput.value) || SHARE_URL
        };
        if (navigator.share) {
          try {
            await navigator.share(shareData);
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            console.error('共有に失敗しました', err);
            showShareToast('共有に失敗しました');
          }
        } else {
          showShareToast('この端末は共有非対応です。URLをコピーして使ってください', 2200);
        }
      });
    }

    const printCloseBtn = document.getElementById('printTemplateClose');
    const printModal = document.getElementById('printTemplateModal');
    if (printCloseBtn) {
      printCloseBtn.addEventListener('click', window.closePrintTemplateModal);
    }
    if (printModal) {
      printModal.addEventListener('click', (e) => {
        if (e.target === printModal) window.closePrintTemplateModal();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') window.closePrintTemplateModal();
    });
  });
})();
