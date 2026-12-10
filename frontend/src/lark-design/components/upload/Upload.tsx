import { CircleAlert, File as FileIcon, FileImage, FileText, Plus } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

// 飞书后台量过的页面上没出现过上传，结构是照飞书样式表的选择器推的（谁套在谁里面），量到真实实例后照着改：
//   文件列表 div.file-list > 每条 div.item.item--<型>.item--<状态>
//   text、simple-text：item > container > [文件图标 item-icon, info > (info-name, info-subtitle | info-error), operations > operation-icon…]
//   card：item > (preview-img > img | preview-icon > 图标) + card-item__info > [info-icon, info-name, info-operations > operation-icon…]
//   picture：item > img + picture-mask + picture-operations > operation-icon…
//   选文件：div.upload[.upload-drag][.upload--disabled] > div.upload-trigger > (调用方的按钮 | drag-area > [drag-area-icon > 图标, drag-area-title, drag-area-description])，下面接文件列表
//   表单附件框（paste，照飞书多维表格表单附件题 bitable-attach-editor 1 比 1 复刻）：
//     白底圆角外框（点击聚焦变蓝框接住 Cmd+V / Ctrl+V 粘贴，不弹系统选文件窗）+ 上半区虚线浅灰粘贴拖拽区（有文件后显示 UploadFileList）+ 底部「+ 上传本地文件」整宽按钮。
// 文件名、出错说明只显示一行是我们写在元素上的（飞书样式表给了 -webkit-box 和超出隐藏，行数应该是写在元素上的，没量到）。
// 上传进度等进度条组件做了再加；图片型右上角的删除叉、图片型的加号触发框这次没做，用到再加。

export interface UploadFile {
  uid: string
  name: string
  /** text 型文件名下面一行灰字（大小、上传人这类）。 */
  subtitle?: ReactNode
  /** 文件类型图标，不给就按文件名后缀配：图片、PDF 或文档、其他。 */
  icon?: ReactNode
  /** 默认 success。出错时边框变红，text、simple-text 型在文件名下面显示 error。 */
  status?: 'success' | 'error'
  /** 出错说明。 */
  error?: ReactNode
  /** card、picture 型的缩略图地址。 */
  url?: string
}

export interface UploadOperation {
  key: string
  icon: ReactNode
  /** 悬停提示的文字，也拼进读屏念的名字：「预览 合同.pdf」。 */
  label: string
  onClick: (file: UploadFile) => void
}

export interface UploadFileListProps {
  /** 样子：带说明的文件条、单行文件条、卡片、图片方块。默认 text。 */
  type?: 'text' | 'simple-text' | 'card' | 'picture'
  files: UploadFile[]
  /** 给了就整条能点（手型、能用键盘走到、回车空格触发）。 */
  onItemClick?: (file: UploadFile) => void
  /** 整条能点时读屏念的名字，不给就念文件名。 */
  itemLabel?: (file: UploadFile) => string
  /** 每条右边的操作图标，可以按文件给不同的。 */
  operations?: UploadOperation[] | ((file: UploadFile) => UploadOperation[])
  className?: string
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif)$/i
const DOC = /\.(pdf|docx?|txt|md|rtf|xlsx?|csv|pptx?|pages|numbers|key)$/i
const defaultIcon = (name: string) => (IMAGE.test(name) ? <FileImage /> : DOC.test(name) ? <FileText /> : <FileIcon />)

// 回车、空格当点击（div 不是按钮，浏览器不会替它做）
const pressKeys = (run: () => void) => (e: KeyboardEvent) => {
  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
  e.preventDefault()
  run()
}

function OperationIcon({ op, file }: { op: UploadOperation; file: UploadFile }) {
  const run = () => op.onClick(file)
  return (
    <Tooltip title={op.label}>
      <span
        role="button"
        tabIndex={0}
        aria-label={`${op.label} ${file.name}`}
        className="lark-upload-item-operation-icon"
        // 操作图标在整条可点的条目里面，自己的点击不往上传，免得连带打开整条
        onClick={(e) => {
          e.stopPropagation()
          run()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          e.stopPropagation()
          run()
        }}
      >
        {iconNode(op.icon)}
      </span>
    </Tooltip>
  )
}

/** 文件列表：四种样子，每条可以整条点、右边可以放操作图标。只展示，不管上传。 */
export function UploadFileList({ type = 'text', files, onItemClick, itemLabel, operations, className }: UploadFileListProps) {
  return (
    <div className={cx('lark-upload-file-list', className)}>
      {files.map((file) => {
        const status = file.status ?? 'success'
        const ops = (typeof operations === 'function' ? operations(file) : operations ?? []).map((op) => <OperationIcon key={op.key} op={op} file={file} />)
        const icon = file.icon ?? defaultIcon(file.name)
        const clickable = onItemClick
          ? {
              role: 'button',
              tabIndex: 0,
              'aria-label': itemLabel?.(file) ?? file.name,
              onClick: () => onItemClick(file),
              onKeyDown: pressKeys(() => onItemClick(file)),
            }
          : null
        const cls = cx('lark-upload-item', `lark-upload-item--${type}`, `lark-upload-item--${status}`)
        if (type === 'card')
          return (
            <div key={file.uid} {...clickable} className={cls}>
              {file.url ? (
                <div className="lark-upload-item-preview-img">
                  <img src={file.url} alt="" />
                </div>
              ) : (
                <div className="lark-upload-item-preview-icon">{iconNode(icon)}</div>
              )}
              <div className="lark-upload-card-item__info">
                {status === 'error' ? iconNode(<CircleAlert />, 'lark-upload-card-item__info-icon lark-upload-item-error-icon') : iconNode(icon, 'lark-upload-card-item__info-icon')}
                <span className="lark-upload-card-item__info-name" title={file.name}>
                  {file.name}
                </span>
                {ops.length > 0 && <div className="lark-upload-card-item__info-operations">{ops}</div>}
              </div>
            </div>
          )
        if (type === 'picture')
          return (
            <div key={file.uid} {...clickable} className={cls}>
              {file.url && <img src={file.url} alt={file.name} />}
              <div className="lark-upload-item--picture-mask" />
              {ops.length > 0 && <div className="lark-upload-item--picture-operations">{ops}</div>}
            </div>
          )
        return (
          <div key={file.uid} {...clickable} className={cls}>
            <div className="lark-upload-item-container">
              {iconNode(icon, 'lark-upload-item-icon')}
              <div className="lark-upload-item-info">
                <div className="lark-upload-item-info-name" style={ONE_LINE} title={file.name}>
                  {file.name}
                </div>
                {status === 'error' && file.error != null ? (
                  <div className="lark-upload-item-info-error" style={ONE_LINE}>
                    {file.error}
                  </div>
                ) : (
                  type === 'text' && file.subtitle != null && <div className="lark-upload-item-info-subtitle">{file.subtitle}</div>
                )}
              </div>
              {ops.length > 0 && <div className="lark-upload-item-operations">{ops}</div>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

const ONE_LINE = { WebkitLineClamp: 1, WebkitBoxOrient: 'vertical' } as const

export interface UploadPasteOptions {
  /** 空态虚线区提示，默认「粘贴或拖拽文件到这里」。 */
  placeholder?: ReactNode
  /** 底部按钮文字，默认「上传本地文件」。 */
  buttonText?: ReactNode
  /** 底部按钮的读屏名称，多个附件框并排时用来区分（如「上传简历」）。 */
  buttonLabel?: string
  /** 粘贴区读屏名称（如「简历粘贴上传区」）。 */
  areaLabel?: string
  /** 正在上传时的提示文字，显示在底部按钮里。 */
  uploadingText?: ReactNode
}

export interface UploadProps extends Omit<UploadFileListProps, 'files' | 'className'> {
  /** 下面列出来的文件，不给就不出列表。 */
  files?: UploadFile[]
  /** 给了就是一块虚线拖拽区（点了也能选，聚焦也能粘贴），不用 children。 */
  drag?: { icon?: ReactNode; title: ReactNode; description?: ReactNode }
  /** 照飞书多维表格表单附件题：白底圆角框内上区点击聚焦粘贴/拖拽（有文件时展文件列表）、下区「+ 上传本地文件」。 */
  paste?: boolean | UploadPasteOptions
  /** 触发按钮，点了弹出选文件。 */
  children?: ReactNode
  /** 能选的文件类型，写法同 input 的 accept（.pdf、image/*）；拖进来和粘贴进来的也按它筛。 */
  accept?: string
  multiple?: boolean
  disabled?: boolean
  /** 选好（或拖进来、粘贴进来）的文件。 */
  onSelect: (files: File[]) => void
  className?: string
}

// 拖进来和粘贴进来的文件不经过选文件窗口，accept 要自己筛
function accepts(file: File, accept?: string) {
  if (!accept) return true
  const name = file.name.toLowerCase()
  const mime = file.type.toLowerCase()
  return accept
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .some((rule) => (rule.startsWith('.') ? name.endsWith(rule) : rule.endsWith('/*') ? mime.startsWith(rule.slice(0, -1)) : mime === rule))
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
}

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

// 微信/飞书/系统截图粘贴进来往往没有文件名或统一叫 image.png，给个带时间的可读文件名免得连贴几张全重名
function normalizePastedFile(file: File, index: number): File {
  const generic = !file.name || /^image\.(png|jpe?g|webp|gif)$/i.test(file.name)
  if (!generic) return file
  const now = new Date()
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  const ext = MIME_EXT[file.type.toLowerCase()] || file.name.split('.').pop() || 'png'
  const suffix = index > 0 ? `-${index + 1}` : ''
  const nextName = `截图-${stamp}${suffix}.${ext}`
  try {
    return new File([file], nextName, { type: file.type, lastModified: file.lastModified || Date.now() })
  } catch {
    return file
  }
}

function clipboardFiles(e: ClipboardEvent): File[] {
  const dt = e.clipboardData
  if (!dt) return []
  const raw: File[] = []
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) raw.push(f)
      }
    }
  }
  if (raw.length === 0 && dt.files && dt.files.length > 0) {
    raw.push(...Array.from(dt.files))
  }
  return raw.map((f, i) => normalizePastedFile(f, i))
}

/** 选文件：一个触发按钮、一块拖拽区，或飞书多维表格表单同款粘贴拖拽附件框。只管选和展示，不管真的传。 */
export function Upload({ drag, paste, children, accept, multiple, disabled, onSelect, files, className, ...list }: UploadProps) {
  const input = useRef<HTMLInputElement>(null)
  const focusCatcher = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [focused, setFocused] = useState(false)

  const pick = () => {
    if (!disabled) input.current?.click()
  }
  const take = (picked: File[]) => {
    const ok = picked.filter((f) => accepts(f, accept))
    if (ok.length) onSelect(multiple ? ok : ok.slice(0, 1))
  }
  const handlePaste = (e: ClipboardEvent) => {
    if (disabled) return
    const pasted = clipboardFiles(e)
    if (!pasted.length) return
    e.preventDefault()
    take(pasted)
  }
  const dragHandlers = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      if (!disabled) setOver(true)
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
      setOver(false)
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      setOver(false)
      if (!disabled) take([...(e.dataTransfer?.files ?? [])])
    },
  }

  const fileInput = (
    <input
      ref={input}
      type="file"
      hidden
      accept={accept}
      multiple={multiple}
      disabled={disabled}
      onChange={(e) => {
        take([...(e.target.files ?? [])])
        // 清掉，同一个文件删了再选还能触发
        e.target.value = ''
      }}
    />
  )

  if (paste) {
    const opts: UploadPasteOptions = typeof paste === 'object' ? paste : {}
    const hasFiles = Boolean(files && files.length > 0)
    const focusBox = () => {
      if (disabled) return
      focusCatcher.current?.focus({ preventScroll: true })
      setFocused(true)
    }
    return (
      <div className={cx('lark-upload', 'lark-attach-field', disabled && 'lark-upload--disabled', className)}>
        <div
          className={cx(
            'lark-attach-field__box',
            focused && !disabled && 'lark-attach-field__box--focused',
            over && !disabled && 'lark-attach-field__box--over',
            disabled && 'lark-attach-field__box--disabled',
          )}
          onPaste={handlePaste}
          onFocus={() => {
            if (!disabled) setFocused(true)
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
          }}
          {...dragHandlers}
        >
          {fileInput}
          <input
            ref={focusCatcher}
            type="text"
            readOnly
            inputMode="none"
            tabIndex={disabled ? -1 : 0}
            aria-label={opts.areaLabel ?? '粘贴或拖拽文件区域'}
            className="lark-attach-field__focus"
            onChange={() => {}}
          />
          {hasFiles ? (
            <div
              className="lark-attach-field__list"
              onClick={(e) => {
                if (e.target === e.currentTarget) focusBox()
              }}
            >
              <UploadFileList {...list} files={files!} />
            </div>
          ) : (
            <div className="lark-attach-field__drop" onClick={focusBox}>
              <span className="lark-attach-field__hint">{opts.placeholder ?? '粘贴或拖拽文件到这里'}</span>
            </div>
          )}
          <button
            type="button"
            disabled={disabled}
            aria-label={opts.buttonLabel}
            className="lark-attach-field__btn"
            onClick={pick}
          >
            {opts.uploadingText ? (
              <span>{opts.uploadingText}</span>
            ) : (
              <>
                {iconNode(<Plus />, 'lark-attach-field__btn-icon')}
                <span>{opts.buttonText ?? '上传本地文件'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={cx('lark-upload', drag && 'lark-upload-drag', disabled && 'lark-upload--disabled', className)}>
      <div className="lark-upload-trigger" onClick={drag ? undefined : pick}>
        {fileInput}
        {drag ? (
          <div
            role="button"
            tabIndex={disabled ? -1 : 0}
            aria-disabled={disabled || undefined}
            className={cx('lark-upload-drag-area', over && 'lark-upload-drag-area--active', disabled && 'lark-upload-drag-area--disabled')}
            onClick={pick}
            onKeyDown={pressKeys(pick)}
            onPaste={handlePaste}
            {...dragHandlers}
          >
            {drag.icon != null && <div className="lark-upload-drag-area-icon">{iconNode(drag.icon)}</div>}
            <p className="lark-upload-drag-area-title">{drag.title}</p>
            {drag.description != null && <p className="lark-upload-drag-area-description">{drag.description}</p>}
          </div>
        ) : (
          children
        )}
      </div>
      {files && files.length > 0 && <UploadFileList {...list} files={files} />}
    </div>
  )
}
