// Clipboard copy — tries modern Clipboard API first, falls back to execCommand.
// copyText 复制一段纯文字（HTML 源码、链接、提示词），编辑器内核和界面共用这一份。

export async function copyByClipboardApi(html, plainText) {
  if (!(navigator.clipboard && typeof ClipboardItem !== 'undefined')) return false;
  await navigator.clipboard.write([new ClipboardItem({
    'text/html': new Blob([html], { type: 'text/html' }),
    'text/plain': new Blob([plainText], { type: 'text/plain' }),
  })]);
  return true;
}

export async function copyByClipboardEvent(html, plainText) {
  const handler = function(e) {
    e.clipboardData.setData('text/html', html);
    e.clipboardData.setData('text/plain', plainText);
    e.preventDefault();
  };
  document.addEventListener('copy', handler, true);
  const temp = document.createElement('div');
  temp.style.position = 'fixed';
  temp.style.left = '-99999px';
  temp.style.top = '0';
  temp.innerHTML = html;
  document.body.appendChild(temp);
  try {
    const range = document.createRange();
    range.selectNodeContents(temp);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const ok = document.execCommand('copy');
    sel.removeAllRanges();
    return !!ok;
  } finally {
    document.body.removeChild(temp);
    document.removeEventListener('copy', handler, true);
  }
}

export async function copyText(text) {
  // HTML 源码可能很长。部分 WebView 的 navigator.clipboard.writeText()
  // 会一直 pending，导致菜单不收起且没有反馈。先使用用户点击手势内可同步
  // 完成的 selection copy；只有浏览器拒绝该路径时才调用现代 API，并给它
  // 明确超时，避免复制入口永久卡住。
  const previousFocus = document.activeElement;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
  if (ok) return true;

  try {
    if (navigator.clipboard) {
      return await Promise.race([
        navigator.clipboard.writeText(text).then(() => true, () => false),
        new Promise(resolve => setTimeout(() => resolve(false), 1200)),
      ]);
    }
  } catch {}
  return false;
}
