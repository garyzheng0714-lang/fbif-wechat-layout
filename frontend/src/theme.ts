import 'lark-design'

// 跟随系统浅色、深色，写到组件库认的 data-lark-theme 上。
const dark = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null

function applyTheme() {
  const isDark = !!dark?.matches
  if (isDark) document.documentElement.dataset.larkTheme = 'dark'
  else delete document.documentElement.dataset.larkTheme
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light'
}

applyTheme()
dark?.addEventListener?.('change', applyTheme)
