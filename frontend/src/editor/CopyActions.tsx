import { Check, ChevronDown, Copy, ExternalLink, RotateCw } from 'lucide-react'
import { Button, Dropdown, Tooltip } from 'lark-design'
import type { EditorController, EditorState } from './controller'

// 顶栏的页面动作（红线 4）：重试上传、复制全文，复制成功后给去后台粘贴的入口（红线 8：只复制、不跳转，后台由人点开）。
export function CopyActions({ ctl, state, channel }: { ctl: EditorController; state: EditorState; channel: 'mp' | 'ft' }) {
  const chrome = state.chrome!
  const { tone, label } = chrome.copy
  const copied = tone === 'success' || tone === 'warning'
  // 没排好稿、或规则还没经服务端确认（取中、失败、只有本机缓存）时锁住复制
  const locked = chrome.view !== 'article' || state.rule.state !== 'resolved'
  const copyButton = (
    <Button
      variant="filled"
      color={tone === 'danger' || tone === 'warning' ? 'danger' : 'primary'}
      icon={copied ? <Check /> : <Copy />}
      loading={chrome.copying || tone === 'pending'}
      disabled={locked}
      onClick={ctl.copy}
    >
      {label}
    </Button>
  )
  return (
    <>
      {chrome.retry.visible && (
        <Button variant="outlined" icon={<RotateCw />} loading={chrome.retry.busy} onClick={ctl.retryUpload}>
          重试上传
        </Button>
      )}
      {copied &&
        state.pasteTargets.map(target => (
          <Button key={target.url} variant="outlined" icon={<ExternalLink />} iconPosition="end" href={target.url} target="_blank">
            {target.label}
          </Button>
        ))}
      {channel === 'ft' ? (
        <>
          {copyButton}
          {/* 下拉要接按钮的 ref，提示挂在外面一层 */}
          <Tooltip title="更多复制方式">
            <span className="ed-copy-more">
              <Dropdown menu={{ items: [{ key: 'html', label: '复制 HTML' }], onClick: () => ctl.copyHtml() }} placement="bottomRight" trigger="click">
                <Button variant="outlined" shape="square" icon={<ChevronDown />} disabled={locked} aria-label="更多复制方式" />
              </Dropdown>
            </span>
          </Tooltip>
        </>
      ) : (
        copyButton
      )}
    </>
  )
}
