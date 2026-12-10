// The build id is only for JS/CSS cache busting. It must not sit in the page
// URL, otherwise people bookmark /mp/fbif?v=<sha> and share a stale stamp.
export function stripBuildVersionSearch(search) {
  const raw = String(search || '');
  const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  if (!params.has('v')) {
    return { changed: false, search: raw.startsWith('?') || raw === '' ? raw : `?${raw}` };
  }
  params.delete('v');
  const next = params.toString();
  return { changed: true, search: next ? `?${next}` : '' };
}

export function stripBuildVersionFromLocation({
  locationRef = globalThis.location,
  historyRef = globalThis.history,
} = {}) {
  if (!locationRef || typeof historyRef?.replaceState !== 'function') return false;
  const stripped = stripBuildVersionSearch(locationRef.search || '');
  if (!stripped.changed) return false;
  historyRef.replaceState(null, '', `${locationRef.pathname || ''}${stripped.search}${locationRef.hash || ''}`);
  return true;
}

export function decideVersionRefresh({ currentBuildId, latestBuildId, isDevBuild, hasUnsavedWork }) {
  if (isDevBuild || !latestBuildId || latestBuildId === currentBuildId) return 'none';
  return hasUnsavedWork ? 'prompt' : 'reload';
}

// 发了新版本：编辑器空着就直接刷新；有稿子就提示（onUpdate(refreshNow)），人点了先存草稿再刷新。
// 只在切回这个标签页、窗口拿到焦点、从往返缓存回来时问一次版本号，不定时轮询。
export function createVersionRefreshController({
  currentBuildId,
  isDevBuild,
  loadVersionInfo,
  hasUnsavedWork,
  onUpdate,
  persistDraft = () => {},
  reload = () => window.location.reload(),
  win = window,
  doc = document,
} = {}) {
  let checkSequence = 0;
  let announcedBuild = '';

  const refreshNow = () => {
    try {
      persistDraft();
    } catch (error) {
      console.warn('[version-refresh] draft capture failed:', error);
    }
    reload();
  };

  async function checkNow() {
    const sequence = ++checkSequence;
    try {
      const latest = await loadVersionInfo();
      if (sequence !== checkSequence) return 'stale';
      const latestBuildId = String(latest?.build || latest?.commit || '');
      const action = decideVersionRefresh({
        currentBuildId,
        latestBuildId,
        isDevBuild,
        hasUnsavedWork: !!hasUnsavedWork(),
      });
      if (action === 'reload') {
        refreshNow();
      } else if (action === 'prompt' && announcedBuild !== latestBuildId) {
        announcedBuild = latestBuildId;
        onUpdate(refreshNow);
      }
      return action;
    } catch {
      return 'error';
    }
  }

  const onFocus = () => { checkNow(); };
  const onVisibility = () => { if (!doc.hidden) checkNow(); };
  const onPageShow = (event) => { if (event.persisted) checkNow(); };

  function start() {
    win.addEventListener('focus', onFocus);
    doc.addEventListener('visibilitychange', onVisibility);
    win.addEventListener('pageshow', onPageShow);
    return controller;
  }

  function stop() {
    win.removeEventListener('focus', onFocus);
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('pageshow', onPageShow);
  }

  const controller = { checkNow, start, stop };
  return controller;
}
