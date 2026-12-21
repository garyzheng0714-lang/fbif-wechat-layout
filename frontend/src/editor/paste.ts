import type { Channel, EditorKernel, ImportLink } from './kernel'

// 粘贴：往导入框里粘（红线 32 粘贴即排版），和复制好以后去哪个后台粘。
// 编辑器粘贴时依次：clipboardImport 读剪贴板 → valueAfterPaste 算粘完的全文 → linksAfterPaste 算框里的链接 →
// 内核 submitImportValue 提交（单个网址抓原文、飞书文档走飞书导入、别的当正文排）。

type ClipboardKernel = Pick<EditorKernel, 'extractClipboardLinks' | 'extractClipboardListItems' | 'withListMarkers'>

/** 剪贴板里的字和链接：纯文字里补回列表的圆点、序号（浏览器只把它们留在 text/html 的 <li> 里）；链接只从 text/html 的 <a> 取。 */
export function clipboardImport(k: ClipboardKernel, data: Pick<DataTransfer, 'getData'> | null | undefined): { text: string; links: ImportLink[] } {
  if (!data || typeof data.getData !== 'function') return { text: '', links: [] }
  const text = data.getData('text') || data.getData('text/plain') || ''
  const html = data.getData('text/html') || ''
  return {
    text: text && /<li\b/i.test(html) ? k.withListMarkers(text, k.extractClipboardListItems(html)) : text,
    links: /<a\b/i.test(html) ? k.extractClipboardLinks(html) : [],
  }
}

/** paste 事件触发时框里还是粘贴前的字：按光标选区算出粘完的全文，按它提交，不等浏览器插完。 */
export function valueAfterPaste(current: string, selectionStart: number | null | undefined, selectionEnd: number | null | undefined, pasted: string): string {
  const text = String(current || '')
  const insert = String(pasted || '')
  if (!Number.isInteger(selectionStart) || !Number.isInteger(selectionEnd)) return text + insert
  const start = Math.max(0, Math.min(selectionStart as number, text.length))
  const end = Math.max(start, Math.min(selectionEnd as number, text.length))
  return text.slice(0, start) + insert + text.slice(end)
}

/** 框里的链接：整框换掉就重记，追加粘贴接在后面。 */
export function linksAfterPaste(next: string, pasted: string, previousLinks: ImportLink[], pastedLinks: ImportLink[]): ImportLink[] {
  return String(next || '').trim() === String(pasted || '').trim() ? pastedLinks.slice() : (previousLinks || []).concat(pastedLinks)
}

// 复制后的「去后台粘贴」入口：复制成功后顶栏复制键旁出现。
// 两个后台是「粘贴目标入口」——应用基础设施地址、几乎不变，按用户 2026-06-02 裁定写死，
// 不进规则后台（区别于页脚/正则/颜色等排版规则数据）。
const PASTE_BACKENDS = {
  weixin: { label: '公众号后台', url: 'https://mp.weixin.qq.com/' },
  foodtalks: { label: '管理后台', url: 'https://admin-we.foodtalks.cn/#/wel/index' },
}

/** FoodTalks 管理后台入口地址（单一真相源，供顶栏与复制成功提示条共用）。 */
export const FOODTALKS_ADMIN_URL = PASTE_BACKENDS.foodtalks.url

/** 渠道 → [主目标, 次目标]：本渠道文章该粘去的后台在前，另一个也给到。 */
export function pasteTargetsForChannel(channel: Channel): { label: string; url: string }[] {
  return channel === 'ft' ? [PASTE_BACKENDS.foodtalks, PASTE_BACKENDS.weixin] : [PASTE_BACKENDS.weixin, PASTE_BACKENDS.foodtalks]
}
