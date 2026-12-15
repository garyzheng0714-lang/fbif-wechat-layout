// 外发改稿页的数据，照 api/publish_external_edit.go 的 externalEditView 写。

export type Tone = 'green' | 'blue' | 'orange' | 'red' | 'grey'

export interface CoverImage {
  url: string
  width?: number
  height?: number
  /** 人在改稿页上传的图。 */
  uploaded?: boolean
}

export interface Platform {
  /** 多维表格「平台账号」的 record_id：提交改稿、上传封面时带回去。 */
  account: string
  name: string
  /** 平台图标的站内地址（审核卡同一张）；没有就用名字首字。 */
  icon?: string
  status: string
  tone: Tone | string
  reason?: string
  url?: string
  manage_url?: string
  draft_url?: string
  /** 提交按钮「保存并……」的后半句：「同步至头条号」。 */
  action: string
  editable: boolean
  needs_fix: boolean
  /** 排队、同步、发布、平台审核还没出结果（服务端定），页面隔一会儿再取。 */
  busy: boolean
  auto: boolean

  title: string
  title_min: number
  title_max: number
  /** 英文字母、数字两个算一个字（头条号）。 */
  title_half_width?: boolean
  title_suggested?: string
  title_issue: boolean

  summary: string
  summary_max: number
  summary_suggested?: string
  summary_issue: boolean

  cover?: CoverImage
  cover_chosen: boolean
  cover_issue?: string
  cover_min_width: number
  cover_min_height: number
  candidates: CoverImage[]
}

export interface DistributeJob {
  id: number
  title: string
  summary?: string
  site_url?: string
}

export interface DistributeView {
  job: DistributeJob
  platforms: Platform[]
}

/** 一个平台在页面上没提交的改动和进行中的事。 */
export interface Draft {
  title?: string
  summary?: string
  coverURL?: string
  uploading?: boolean
  coverError?: string
  saving?: boolean
  error?: string
}

export interface SaveBody {
  account: string
  title: string
  summary?: string
  cover_url?: string
}
