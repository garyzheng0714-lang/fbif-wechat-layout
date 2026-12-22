import { useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { Button, Icons, List, ListEmpty, ListItem, Notice, Textarea, Upload } from 'lark-design'
import type { EditorController, EditorState } from './controller'
import type { FeishuPanel } from './kernel'

// 导入框：粘贴即排版（红线 32），`@` 搜飞书云文档，文件拖进来或点底部内栏上传导入。
// 框里的链接画成蓝色下划线：textarea 画不了局部样式，框后面垫一层排版一模一样的字，有链接时框自己的字透明。
export function Composer({ ctl, state }: { ctl: EditorController; state: EditorState }) {
  const chrome = state.chrome!
  const { text, links } = chrome.input
  const textarea = useRef<HTMLTextAreaElement>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const segments = useMemo(() => (links.length ? ctl.linkSegments(text, links) : []), [ctl, text, links, state.keepsLink])
  const hasLinks = segments.some(segment => segment.href)

  useLayoutEffect(() => {
    const input = textarea.current
    const layer = mirror.current
    if (!hasLinks || !input || !layer) return
    const sync = () => copyLayout(input, layer)
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(input)
    return () => observer.disconnect()
  }, [hasLinks, segments])

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const data = event.clipboardData
    if (data.files.length) {
      event.preventDefault()
      ctl.uploadFiles(Array.from(data.files))
      return
    }
    const input = event.currentTarget
    if (ctl.paste(input.value, input.selectionStart, input.selectionEnd, data)) event.preventDefault()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (ctl.feishuKey(event.key)) {
      event.preventDefault()
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      ctl.submit()
    }
  }

  const onDragEnter = (event: DragEvent) => {
    if (Array.from(event.dataTransfer.types).includes('Files')) setDragging(true)
  }
  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
  }

  return (
    <div className="ed-composer" onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDropCapture={() => setDragging(false)}>
      <div className="ed-composer-box">
        <div className={hasLinks ? 'ed-composer-input has-links' : 'ed-composer-input'}>
          {hasLinks && (
            <div className="ed-composer-links" ref={mirror} aria-hidden="true">
              {segments.map((segment, i) => (segment.href ? <span className="ed-composer-link" key={i}>{segment.text}</span> : segment.text))}
              {'​'}
            </div>
          )}
          <Textarea
            ref={textarea}
            rows={5}
            value={text}
            placeholder="粘贴文章链接或正文，输入 @ 搜索飞书云文档"
            aria-label="导入内容"
            onChange={(value, event) => {
              ctl.input(value)
              // 粘贴里拿不到字（比如只有图）时浏览器照旧插进来：插完照样提交。
              if ((event?.nativeEvent as InputEvent | undefined)?.inputType === 'insertFromPaste') ctl.submit()
            }}
            onPaste={onPaste}
            onKeyDown={onKeyDown}
            onScroll={event => {
              if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop
            }}
          />
        </div>
        <div className="ed-composer-bar">
          <Upload accept={chrome.formats.join(',')} onSelect={files => ctl.uploadFiles(files)}>
            <Button size="sm" variant="filled" className="ed-composer-chip" icon={<Icons.Upload />}>
              上传文件
            </Button>
          </Upload>
          <Button size="sm" variant="filled" className="ed-composer-chip" icon={<Icons.AtSign />} onClick={ctl.openFeishu}>
            飞书云文档
          </Button>
        </div>
      </div>
      {state.feishu.panel && <FeishuResults ctl={ctl} panel={state.feishu.panel} />}
      {dragging && (
        <Upload
          className="ed-composer-drop"
          accept={chrome.formats.join(',')}
          drag={{ icon: <Icons.Upload />, title: '松开导入', description: '支持 Word、Markdown 文件' }}
          onSelect={files => {
            setDragging(false)
            ctl.uploadFiles(files)
          }}
        />
      )}
    </div>
  )
}

// 垫层与框逐像素对齐：影响折行和字位置的样式都照框的计算值抄。
const MIRRORED = [
  'boxSizing', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontKerning',
  'letterSpacing', 'wordSpacing', 'lineHeight', 'textAlign', 'textIndent', 'textTransform', 'tabSize',
  'whiteSpace', 'overflowWrap', 'wordBreak', 'lineBreak', 'direction',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
] as const

function copyLayout(input: HTMLTextAreaElement, layer: HTMLDivElement) {
  const style = getComputedStyle(input)
  for (const name of MIRRORED) layer.style[name] = style[name]
  // 框出了竖滚动条，字能用的宽度就窄一条；垫层没有滚动条，右边多留这么宽。
  const scrollbar = input.offsetWidth - input.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
  layer.style.paddingRight = `calc(${style.paddingRight} + ${Math.max(0, scrollbar)}px)`
  const box = input.getBoundingClientRect()
  const host = layer.parentElement!.getBoundingClientRect()
  layer.style.top = `${box.top - host.top}px`
  layer.style.left = `${box.left - host.left}px`
  layer.style.width = `${input.offsetWidth}px`
  layer.style.height = `${input.offsetHeight}px`
  layer.scrollTop = input.scrollTop
}

// `@` 搜飞书云文档的结果面板：上下键走、回车选（键盘由导入框转交）。
function FeishuResults({ ctl, panel }: { ctl: EditorController; panel: FeishuPanel }) {
  if (panel.kind === 'login') {
    return (
      <Notice
        className="ed-feishu-panel"
        type="info"
        title={panel.title}
        action={<Button size="sm" variant="outlined" href={panel.href}>{panel.linkText}</Button>}
      >
        {panel.detail}
      </Notice>
    )
  }
  if (panel.kind === 'message') {
    return (
      <List className="ed-feishu-panel" role="status">
        <ListEmpty>
          <div className="ed-feishu-title">{panel.title}</div>
          {panel.detail && <div className="ed-feishu-detail">{panel.detail}</div>}
        </ListEmpty>
      </List>
    )
  }
  return (
    <List className="ed-feishu-panel" role="listbox" aria-label="飞书云文档">
      {panel.documents.map((doc, i) => (
        <ListItem
          key={doc.url || i}
          role="option"
          aria-selected={i === panel.activeIndex}
          icon={<Icons.FileText />}
          title={doc.title || '未命名文档'}
          description={[doc.owner_name, doc.modified_label].filter(Boolean).join('，')}
          active={i === panel.activeIndex}
          onMouseEnter={() => ctl.feishuHighlight(i)}
          onMouseDown={event => event.preventDefault()}
          onClick={() => ctl.feishuChoose(i)}
        />
      ))}
    </List>
  )
}
