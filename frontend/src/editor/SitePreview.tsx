import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button, Popover, Tooltip } from 'lark-design'
import { copyText } from '../lib/clipboard'
import type { EditorController } from './controller'
import { SITE_DEFAULT_TAGS, type SiteMeta } from './site'

/** 预览里摆样子的阅读数。 */
const READ_COUNT = '8888'

// FoodTalks 文章页的头：标题、作者日期阅读数、分享二维码、标签、摘要。只给人看，不进复制。
export function SitePreviewHead({ ctl, meta, date, author }: { ctl: EditorController; meta: SiteMeta; date: string; author: string }) {
  const tags = meta.tags.length ? meta.tags : SITE_DEFAULT_TAGS
  const summary = meta.summary.trim()
  return (
    <div className="ft-head">
      <h2 className="ft-title" data-preview-title>
        {meta.title}
      </h2>
      <div className="ft-info">
        <div className="ft-meta">
          <span className="ft-meta-item ft-meta-author">
            <svg viewBox="0 0 16 16" width="15" height="14" fill="currentColor" aria-hidden="true">
              <path d="M8 7.8a3.4 3.4 0 100-6.8 3.4 3.4 0 000 6.8zm0 1.35c-3.15 0-6.35 1.55-6.35 3.65V15h12.7v-2.2c0-2.1-3.2-3.65-6.35-3.65z" />
            </svg>
            <span>{meta.author || author}</span>
          </span>
          <span className="ft-meta-item">
            <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
              <circle cx="5" cy="5" r="5" fill="#C9C9C9" />
              <rect x="4.5" y="2.5" width="1" height="3" rx="0.5" fill="#FFFFFF" />
              <rect x="4.5" y="4.5" width="3" height="1" rx="0.5" fill="#FFFFFF" />
            </svg>
            <span>{date}</span>
          </span>
          <span className="ft-meta-item">
            <svg viewBox="0 0 20 16" width="20" height="16" fill="currentColor" aria-hidden="true">
              <path d="M10 2.2c4.2 0 7.2 3.25 8.1 5.8-.9 2.55-3.9 5.8-8.1 5.8S2.8 10.55 1.9 8C2.8 5.45 5.8 2.2 10 2.2zm0 1.25C6.65 3.45 4.1 5.9 3.25 8c.85 2.1 3.4 4.55 6.75 4.55S16.9 10.1 17.75 8C16.9 5.9 13.35 3.45 10 3.45zm0 1.55a3 3 0 110 6 3 3 0 010-6z" />
            </svg>
            <span>{READ_COUNT}</span>
          </span>
        </div>
        <Share ctl={ctl} />
      </div>
      <div className="ft-tags" aria-label="文章标签">
        {tags.map((tag, index) => (
          <span className="ft-tag" key={`${index}:${tag}`}>
            {tag}
          </span>
        ))}
      </div>
      {summary && <blockquote className="ft-summary">{summary}</blockquote>}
    </div>
  )
}

// 网站文章页右上角的「分享」：点开是二维码和复制链接（二维码是摆样子的）。
function Share({ ctl }: { ctl: EditorController }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async () => {
    const url = ctl.site()?.shareUrl()
    if (!url || !(await copyText(url))) return
    setCopied(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(false), 1200)
  }
  const content = (
    <div className="ed-ft-share">
      <span className="ed-ft-share-qr" aria-hidden="true">
        <svg viewBox="0 0 116 116" width="116" height="116">
          <rect width="116" height="116" fill="#FFFFFF" />
          <path
            fill="#000000"
            d="M8 8h28v28H8V8zm6 6v16h16V14H14zm66-6h28v28H80V8zm6 6v16h16V14H86zM8 80h28v28H8V80zm6 6v16h16V86H14zM44 8h8v8h-8V8zm16 0h8v8h-8V8zM44 20h8v8h-8v-8zm24 0h8v8h-8v-8zM44 32h16v8H44v-8zm24 8h8v8h-8v-8zM8 44h8v8H8v-8zm16 0h16v8H24v-8zm24 0h8v8h-8v-8zm16 0h16v8H64v-8zm32 0h12v8H96v-8zM16 56h8v8h-8v-8zm16 0h8v8h-8v-8zm24 0h16v8H56v-8zm24 0h8v8h-8v-8zm16 0h8v8h-8v-8zM8 68h24v8H8v-8zm40 0h8v8h-8v-8zm16 0h8v8h-8v-8zm24 0h20v8H88v-8zM44 80h8v8h-8v-8zm16 0h24v8H60v-8zm36 0h12v8H96v-8zM44 92h20v8H44v-8zm28 0h8v8h-8v-8zm16 0h8v8h-8v-8zM56 104h8v8h-8v-8zm16 0h20v8H72v-8zm28 0h8v8h-8v-8z"
          />
        </svg>
      </span>
      <span className="ed-ft-share-caption">微信扫一扫</span>
      <Button size="sm" icon={copied ? <Check /> : <Copy />} onClick={() => void copy()}>
        {copied ? '已复制' : '复制链接'}
      </Button>
    </div>
  )
  return (
    // 弹层在外、提示在里：弹层开着时组件库自己收起提示，不盖住弹层（真用检查 2026-12-10）
    <Popover trigger="click" placement="bottomRight" mode="loose" content={content}>
      <span className="ft-share-trigger">
        <Tooltip title="分享">
          <Button variant="icon" aria-label="分享">
            <svg width="59" height="24" viewBox="0 0 59 24" aria-hidden="true">
              <path d="M10,2 L49,2 L41,5 L37,12 L41,19.5 L49,22 L10,22 C4.48,22 0,17.52 0,12 C0,6.48 4.48,2 10,2 Z" fill="#F5F8FA" />
              <path
                d="M47,2 C41.48,2 37,6.48 37,12 C37,17.52 41.48,22 47,22 C52.52,22 57,17.52 57,12 C57,6.48 52.52,2 47,2 Z M53.1,12.11 L47.8,16.06 C47.71,16.13 47.59,16.17 47.47,16.17 C47.17,16.17 46.93,15.94 46.91,15.66 L46.91,13.71 L45.43,13.71 C43.6,13.71 41.94,14.42 40.71,15.58 C40.67,15.61 40.62,15.63 40.57,15.63 C40.44,15.63 40.33,15.53 40.33,15.4 C40.33,15.39 40.34,15.38 40.34,15.37 C40.95,12.33 43.69,10.02 46.91,9.9 L46.91,7.93 C46.93,7.65 47.17,7.42 47.47,7.42 C47.59,7.42 47.7,7.46 47.79,7.53 L53.1,11.48 C53.19,11.56 53.25,11.67 53.25,11.79 C53.25,11.92 53.19,12.04 53.1,12.11 Z"
                fill="#CACCCD"
              />
              <text x="9" y="17" fontSize="12" fill="#CACCCD">
                分享
              </text>
            </svg>
          </Button>
        </Tooltip>
      </span>
    </Popover>
  )
}
