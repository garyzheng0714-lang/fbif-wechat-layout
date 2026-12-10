import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Crop as CropIcon, Image as ImageIcon, ImagePlus, ImageUp, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { Button, Card, Empty, Input, Modal, Popconfirm, RadioCardGroup, Slider, Tag, Tooltip, Upload } from 'lark-design'
import type { EditorController } from './controller'
import type { Crop, MoreArticleCardView, MoreArticlesEditor } from './kernel'
import { DragGrip, followPointer, useDragSort } from './drag'

const NOOP_SUBSCRIBE = () => () => {}

const NO_CARDS: MoreArticleCardView[] = []

// 「更多文章」卡片编辑：贴公众号链接自动抓标题和头图，换封面、调裁剪，拖动排序（红线 14、15）。
// 逻辑都在内核（more-articles-editor.js），这里只照它画。
export function MoreArticles({ ctl }: { ctl: EditorController }) {
  const editor = ctl.moreArticles()
  const cards = useSyncExternalStore(editor?.subscribe ?? NOOP_SUBSCRIBE, editor?.view ?? (() => NO_CARDS))
  const [cover, setCover] = useState<{ key: string; sources: { src: string; thumb: string }[] } | null>(null)
  const [crop, setCrop] = useState<{ key: string; src: string; title: string; crop: Crop } | null>(null)
  // 点了添加，新卡（排在最后）一出来光标就进它的链接框，直接粘（真用检查 2026-12-10）
  const [added, setAdded] = useState(false)
  const drag = useDragSort((key, to) => editor?.move(key, to))
  if (!editor) return null

  const openCover = async (key: string) => {
    const sources = await editor.coverSources(key)
    if (sources) setCover({ key, sources })
  }
  const openCrop = (key: string) => {
    const target = editor.cropTarget(key)
    if (target) setCrop({ key, ...target })
  }

  return (
    <div className="ed-ma">
      <div className="ed-ma-list" ref={drag.listRef}>
        {cards.map(card => (
          <CardEditor
            key={card.key}
            card={card}
            editor={editor}
            sortClass={drag.itemClass(card.key, card.index, cards.length)}
            autoFocus={added && card.index === cards.length - 1}
            onGrip={event => drag.start(card.key, card.index, event)}
            onCover={() => void openCover(card.key)}
            onCrop={() => openCrop(card.key)}
          />
        ))}
      </div>
      <div className="ed-ma-actions">
        <Button
          variant="outlined"
          icon={<Plus />}
          onClick={() => {
            editor.add()
            setAdded(true)
          }}
        >
          添加更多文章
        </Button>
        <Popconfirm title="换回规则里默认的几篇？" okType="danger" okText="恢复默认" onConfirm={editor.reset}>
          <Button variant="outlined" icon={<RotateCcw />}>恢复默认</Button>
        </Popconfirm>
      </div>
      {cover && (
        <CoverPicker
          sources={cover.sources}
          onClose={() => setCover(null)}
          onPick={src => {
            setCover(null)
            void editor.applyCoverUrl(cover.key, src)
          }}
          onUpload={file => {
            setCover(null)
            void editor.applyCoverFile(cover.key, file)
          }}
        />
      )}
      {crop && (
        <CropDialog
          src={crop.src}
          title={crop.title}
          initial={crop.crop}
          overlay={ctl.cropTitleOverlay}
          onClose={() => setCrop(null)}
          onDone={result => {
            setCrop(null)
            editor.setCrop(crop.key, result)
          }}
        />
      )}
    </div>
  )
}

function CardEditor({
  card,
  editor,
  sortClass,
  autoFocus,
  onGrip,
  onCover,
  onCrop,
}: {
  card: MoreArticleCardView
  editor: MoreArticlesEditor
  sortClass: string
  autoFocus: boolean
  onGrip: (event: React.PointerEvent) => void
  onCover: () => void
  onCrop: () => void
}) {
  return (
    <Card bordered className={`ed-ma-card ${sortClass}`} data-drag-key={card.key}>
      <div className="ed-ma-head">
        <DragGrip onPointerDown={onGrip} />
        <span className="ed-ma-num">第 {card.index + 1} 篇</span>
        {card.status && <StatusTag status={card.status} />}
        {/* 弹层在外、提示在里：弹层开着时组件库自己收起提示，不盖住弹层（真用检查 2026-12-10） */}
        <Popconfirm title={`删除第 ${card.index + 1} 张卡片？`} okType="danger" okText="删除" onConfirm={() => editor.remove(card.key)}>
          <span className="ed-ma-remove">
            <Tooltip title="删除">
              <Button size="sm" variant="icon" icon={<Trash2 />} aria-label="删除这张卡片" />
            </Tooltip>
          </span>
        </Popconfirm>
      </div>
      <Input
        value={card.url}
        placeholder="粘贴公众号链接自动抓取"
        autoFocus={autoFocus}
        spellCheck={false}
        onChange={value => editor.setUrl(card.key, value)}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void editor.fetchNow(card.key)
          }
        }}
        // 粘贴的字要等浏览器放进框里（下一个任务）才读得到
        onPaste={() => setTimeout(() => void editor.fetchNow(card.key, { quiet: true }), 0)}
      />
      <Thumb thumb={card.thumb} />
      <div className="ed-ma-tools">
        <Button size="sm" variant="outlined" icon={<ImagePlus />} onClick={onCover}>
          替换图片
        </Button>
        <Button size="sm" variant="outlined" icon={<CropIcon />} disabled={!card.canCrop} onClick={onCrop}>
          调整裁剪
        </Button>
      </div>
    </Card>
  )
}

function StatusTag({ status }: { status: NonNullable<MoreArticleCardView['status']> }) {
  const color = status.tone === 'error' ? 'error' : status.tone === 'success' ? 'success' : 'info'
  return (
    <Tag size="sm" color={color} className="ed-ma-status">
      {status.text}
    </Tag>
  )
}

// 还没贴链接：链接框里已经说了贴什么，这里只放个图的记号，不把同一句话再写一遍
const THUMB_TEXT: Record<string, string> = { none: '暂无头图', failed: '加载失败' }

function Thumb({ thumb }: { thumb: MoreArticleCardView['thumb'] }) {
  if (thumb.kind === 'image') {
    return (
      <span className="ed-ma-thumb">
        <img src={thumb.url} alt="" />
      </span>
    )
  }
  return <span className="ed-ma-thumb is-empty">{thumb.kind === 'empty' ? <ImageIcon aria-hidden /> : THUMB_TEXT[thumb.kind] ?? ''}</span>
}

// 选封面：这张卡那篇文章的图在前，本文的图兜底；也能传本机的图。
function CoverPicker({
  sources,
  onClose,
  onPick,
  onUpload,
}: {
  sources: { src: string; thumb: string }[]
  onClose: () => void
  onPick: (src: string) => void
  onUpload: (file: File) => void
}) {
  return (
    <Modal
      open
      title="选择封面图"
      width={560}
      onClose={onClose}
      footer={
        <div className="ed-cover-foot">
          <Upload accept="image/*" onSelect={files => files[0] && onUpload(files[0])}>
            <Button variant="outlined" icon={<ImageUp />}>
              上传本地图片
            </Button>
          </Upload>
          <Button variant="outlined" onClick={onClose}>
            取消
          </Button>
        </div>
      }
    >
      {sources.length ? (
        <RadioCardGroup
          className="ed-cover-grid"
          columns={3}
          options={sources.map((source, i) => ({ value: String(i), title: <img src={source.thumb} alt="" loading="lazy" /> }))}
          onChange={(value: string) => onPick(sources[Number(value)].src)}
        />
      ) : (
        <Empty description="没有可选的图片" />
      )}
    </Modal>
  )
}

const DEFAULT_CROP: Crop = { x: 0.5, y: 0.5, scale: 1 }
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

// 调裁剪：框是合成封面的 10:3，图盖满框；拖图挪位置，滚轮或滑块缩放；标题叠在上面看效果。
function CropDialog({
  src,
  title,
  initial,
  overlay,
  onClose,
  onDone,
}: {
  src: string
  title: string
  initial: Crop
  overlay: EditorController['cropTitleOverlay']
  onClose: () => void
  onDone: (crop: Crop) => void
}) {
  // 弹窗正文比弹窗晚挂上：框一出现（回调 ref）再量宽、挂滚轮
  const [stage, setStage] = useState<HTMLDivElement | null>(null)
  const [crop, setCrop] = useState<Crop>(initial)
  const [img, setImg] = useState<{ w: number; h: number } | null>(null)
  const [stageW, setStageW] = useState(0)

  useLayoutEffect(() => {
    if (!stage) return
    // 量布局宽度：弹窗打开有放大动画，getBoundingClientRect 量到的是动画途中缩小的样子
    const observer = new ResizeObserver(() => setStageW(stage.offsetWidth))
    observer.observe(stage)
    return () => observer.disconnect()
  }, [stage])

  // 图盖满框后的尺寸和位置；挪到边了就停，回算出真实的焦点（交出去的就是看到的）。
  const stageH = (stageW * 3) / 10
  const iw = img?.w || 1000
  const ih = img?.h || 400
  const drawScale = Math.max(stageW / iw, stageH / ih) * clamp(crop.scale || 1, 0.5, 3)
  const drawW = iw * drawScale
  const drawH = ih * drawScale
  const dx = Math.min(0, Math.max(stageW - drawW, stageW / 2 - drawW * clamp(crop.x, 0, 1)))
  const dy = Math.min(0, Math.max(stageH - drawH, stageH / 2 - drawH * clamp(crop.y, 0, 1)))
  const shown: Crop = {
    x: drawW > 0 ? (stageW / 2 - dx) / drawW : 0.5,
    y: drawH > 0 ? (stageH / 2 - dy) / drawH : 0.5,
    scale: crop.scale,
  }
  const done = () => onDone({ ...shown })
  const doneRef = useRef(done)
  doneRef.current = done

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) doneRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // 滚轮缩放要拦住页面滚动，React 的滚轮事件是被动的，只能自己挂。
  useEffect(() => {
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      setCrop(c => ({ ...c, scale: clamp((c.scale || 1) - event.deltaY * 0.0015, 0.5, 3) }))
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [stage])

  const pan = (event: React.PointerEvent) => {
    if (!img || event.button !== 0) return
    event.preventDefault()
    let lastX = event.clientX
    let lastY = event.clientY
    followPointer(event.pointerId, move => {
      const ddx = move.clientX - lastX
      const ddy = move.clientY - lastY
      lastX = move.clientX
      lastY = move.clientY
      setCrop(c => {
        const s = Math.max(stageW / iw, stageH / ih) * clamp(c.scale || 1, 0.5, 3)
        return { ...c, x: clamp(c.x - ddx / (iw * s), 0, 1), y: clamp(c.y - ddy / (ih * s), 0, 1) }
      })
    })
  }

  const text = stageW > 0 && title.trim() ? overlay(title, stageW) : null
  return (
    <Modal open title="调整裁剪" width={720} okText="完成" onOk={done} onClose={onClose}>
      <div className="ed-crop-stage" ref={setStage} onPointerDown={pan}>
        <img
          className="ed-crop-img"
          src={src}
          alt=""
          draggable={false}
          onLoad={event => setImg({ w: event.currentTarget.naturalWidth || 1000, h: event.currentTarget.naturalHeight || 400 })}
          onError={() => setImg({ w: 1000, h: 400 })}
          style={{ width: drawW, height: drawH, transform: `translate(${dx}px, ${dy}px)` }}
        />
        {text && (
          <>
            <span className="ed-crop-tint" style={{ opacity: text.overlayAlpha }} />
            <span
              className="ed-crop-title"
              aria-hidden
              style={{
                left: text.x,
                top: text.y,
                width: text.maxWidth,
                fontSize: text.fontSize,
                lineHeight: text.lineHeight / text.fontSize,
                fontWeight: text.fontWeight as number,
                fontFamily: text.fontFamily,
              }}
            >
              {text.lines.map((line, i) => (
                <span key={i}>{line}</span>
              ))}
            </span>
          </>
        )}
      </div>
      <div className="ed-crop-controls">
        <span className="ed-crop-label">缩放</span>
        <Slider aria-label="缩放" min={0.5} max={3} step={0.02} value={crop.scale} tooltip={false} onChange={scale => setCrop(c => ({ ...c, scale }))} />
        <Button variant="outlined" icon={<RotateCcw />} onClick={() => setCrop({ ...DEFAULT_CROP })}>
          重置
        </Button>
      </div>
    </Modal>
  )
}
