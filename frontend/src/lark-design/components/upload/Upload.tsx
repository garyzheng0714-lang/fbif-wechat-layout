import { AlertCircle, File as FileIcon, FileImage, FileSpreadsheet, FileText, FileZip, Plus } from '../../icons'
import { useRef, useState } from 'react'
import type { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

export interface UploadFile {
  uid: string
  name: string
  subtitle?: ReactNode
  icon?: ReactNode
  status?: 'success' | 'error'
  error?: ReactNode
  url?: string
}

export interface UploadOperation {
  key: string
  icon: ReactNode
  label: string
  onClick: (file: UploadFile) => void
}

export interface UploadFileListProps {
  type?: 'text' | 'simple-text' | 'card' | 'picture'
  files: UploadFile[]
  onItemClick?: (file: UploadFile) => void
  itemLabel?: (file: UploadFile) => string
  operations?: UploadOperation[] | ((file: UploadFile) => UploadOperation[])
  trailing?: ReactNode
  className?: string
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif)$/i
const PDF = /\.pdf$/i
const SHEET = /\.(xlsx?|csv|numbers)$/i
const DOC = /\.(docx?|txt|md|rtf|pptx?|pages|key)$/i
const ARCHIVE = /\.(zip|rar|7z|tar|gz)$/i

function defaultFileIcon(name: string): { icon: ReactNode; tone: string } {
  if (PDF.test(name)) return { icon: <FileText />, tone: 'lark-upload-file-icon--pdf' }
  if (SHEET.test(name)) return { icon: <FileSpreadsheet />, tone: 'lark-upload-file-icon--sheet' }
  if (IMAGE.test(name)) return { icon: <FileImage />, tone: 'lark-upload-file-icon--image' }
  if (DOC.test(name)) return { icon: <FileText />, tone: 'lark-upload-file-icon--doc' }
  if (ARCHIVE.test(name)) return { icon: <FileZip />, tone: 'lark-upload-file-icon--archive' }
  return { icon: <FileIcon />, tone: 'lark-upload-file-icon--default' }
}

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

export function UploadFileList({ type = 'text', files, onItemClick, itemLabel, operations, trailing, className }: UploadFileListProps) {
  return (
    <div className={cx('lark-upload-file-list', className)}>
      {files.map((file) => {
        const status = file.status ?? 'success'
        const ops = (typeof operations === 'function' ? operations(file) : operations ?? []).map((op) => <OperationIcon key={op.key} op={op} file={file} />)
        const fallback = defaultFileIcon(file.name)
        const icon = file.icon ?? fallback.icon
        const tone = file.icon ? undefined : fallback.tone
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
                <div className={cx('lark-upload-item-preview-icon', tone)}>{iconNode(icon)}</div>
              )}
              <div className="lark-upload-card-item__info">
                {status === 'error' ? iconNode(<AlertCircle />, 'lark-upload-card-item__info-icon lark-upload-item-error-icon') : iconNode(icon, cx('lark-upload-card-item__info-icon', tone))}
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
              {iconNode(icon, cx('lark-upload-item-icon', tone))}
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
      {trailing}
    </div>
  )
}

const ONE_LINE = { WebkitLineClamp: 1, WebkitBoxOrient: 'vertical' } as const

export interface UploadPasteOptions {
  placeholder?: ReactNode
  buttonText?: ReactNode
  buttonLabel?: string
  areaLabel?: string
  uploadingText?: ReactNode
}

export interface UploadProps extends Omit<UploadFileListProps, 'files' | 'className'> {
  files?: UploadFile[]
  drag?: { icon?: ReactNode; title: ReactNode; description?: ReactNode }
  paste?: boolean | UploadPasteOptions
  children?: ReactNode
  accept?: string
  multiple?: boolean
  disabled?: boolean
  onSelect: (files: File[]) => void
  onReject?: (files: File[]) => void
  className?: string
}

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

export function Upload({ drag, paste, children, accept, multiple, disabled, onSelect, onReject, files, className, ...list }: UploadProps) {
  const input = useRef<HTMLInputElement>(null)
  const focusCatcher = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [focused, setFocused] = useState(false)

  const pick = () => {
    if (!disabled) input.current?.click()
  }
  const take = (picked: File[]) => {
    const ok = picked.filter((f) => accepts(f, accept))
    const rejected = picked.filter((f) => !accepts(f, accept))
    if (ok.length) onSelect(multiple ? ok : ok.slice(0, 1))
    if (rejected.length) onReject?.(rejected)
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

  if (!drag && !children && list.type === 'picture') {
    const triggerTile = (
      <Tooltip title="上传图片">
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label="上传图片"
          aria-disabled={disabled || undefined}
          className={cx('lark-upload-picture-upload-trigger', disabled ? 'lark-upload-picture-upload-trigger--disabled' : 'lark-upload-picture-upload-trigger--active')}
          onClick={pick}
          onKeyDown={pressKeys(pick)}
        >
          {iconNode(<Plus />)}
        </div>
      </Tooltip>
    )
    return (
      <div className={cx('lark-upload', disabled && 'lark-upload--disabled', className)}>
        {fileInput}
        <UploadFileList {...list} files={files ?? []} trailing={triggerTile} />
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
