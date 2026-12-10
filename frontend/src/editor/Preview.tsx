import type { RefObject } from 'react'
import { Upload as UploadIcon } from 'lucide-react'
import { Button, Empty, Upload } from 'lark-design'
import type { EditorController, EditorState } from './controller'
import { SitePreviewHead } from './SitePreview'

// 预览区：公众号是微信文章原样（红线 1 全白、6 微信式底栏、7 标题、11 不套手机框），FoodTalks 是网站文章页原样。
// #contentArea 由排版内核直接写，React 不给它子节点；标题、账号、日期、底栏照页面状态画。
export function Preview({
  state,
  channel,
  contentRef,
  scrollRef,
  ctl,
}: {
  state: EditorState
  channel: 'mp' | 'ft'
  contentRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
  ctl: EditorController | null
}) {
  const chrome = state.chrome
  const pack = state.account
  const showArticle = chrome?.view === 'article'
  const bodyOnly = !!chrome?.bodyOnly
  const name = pack ? pack.previewAccountName || pack.accountName : ''
  return (
    // 预览是一张白纸（红线 1），深色模式下里面的空状态、按钮也照浅色画。
    <div className="ed-preview" data-lark-theme="light" ref={scrollRef}>
      {!showArticle && chrome && ctl && (
        <Empty
          className="ed-preview-empty"
          title="暂无内容"
          description={<>上传 Word、Markdown 文件<br />{channel === 'ft' ? '或粘贴文章链接、正文' : '或粘贴公众号链接、正文'}</>}
          footer={
            <Upload accept={chrome.formats.join(',')} onSelect={files => ctl.uploadFiles(files)}>
              <Button variant="outlined" icon={<UploadIcon />}>
                选择文件
              </Button>
            </Upload>
          }
        />
      )}
      {channel === 'ft' ? (
        <div className="ft-article" hidden={!showArticle}>
          {!bodyOnly && chrome && state.site && ctl && <SitePreviewHead ctl={ctl} meta={state.site.meta} date={chrome.date} author={name} />}
          <div id="contentArea" ref={contentRef} />
        </div>
      ) : (
        <div className={bodyOnly ? 'ed-article ed-article--body' : 'ed-article'} hidden={!showArticle}>
          {!bodyOnly && (
            <div className="wx-header">
              <h2 className="wx-title" data-preview-title>
                {chrome?.title}
              </h2>
              <div className="wx-meta">
                <span className="wx-meta-account">{name}</span>
                <span className="wx-meta-gray">{chrome?.date}</span>
                <span className="wx-meta-gray">{pack?.location || '上海'}</span>
              </div>
            </div>
          )}
          <div id="contentArea" ref={contentRef} />
        </div>
      )}
      {channel === 'mp' && showArticle && !bodyOnly && pack && <WechatFooter name={name} avatar={pack.avatarUrl || 'fbif-avatar.webp'} />}
    </div>
  )
}

// 微信文章底部那一栏（点赞、分享、在看、留言），数字是摆样子的。
function WechatFooter({ name, avatar }: { name: string; avatar: string }) {
  return (
    <div className="wx-footer">
      <div className="wx-footer-inner">
        <div className="wx-footer-left">
          <img className="wx-avatar" src={avatar} alt={name} />
          <span className="wx-footer-name">{name}</span>
          <svg className="wx-verified" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="8" cy="8" r="7" fill="#576b95" />
            <path d="M5 8.2l2.2 2.2L11.5 6" stroke="#fff" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div className="wx-footer-actions">
          {WX_ACTIONS.map(action => (
            <span className="wx-action" key={action.count}>
              <svg viewBox="0 0 1024 1024" width="20" height="20" aria-hidden="true">
                <path d={action.path} fill="#7F7F7F" />
              </svg>
              <span className="wx-count">{action.count}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

const WX_ACTIONS = [
  {
    count: 59,
    path: 'M832 364.8h-147.2s19.2-64 32-179.2c6.4-57.6-38.4-115.2-102.4-121.6h-12.8c-51.2 0-83.2 32-102.4 76.8l-38.4 96c-32 64-57.6 102.4-76.8 115.2-25.6 12.8-121.6 12.8-128 12.8H128c-38.4 0-64 25.6-64 57.6v480c0 32 25.6 57.6 64 57.6h646.4c96 0 121.6-64 134.4-153.6l51.2-307.2c6.4-70.4-6.4-134.4-128-134.4z m-576 537.6H128V422.4h128v480z m640-409.6l-51.2 307.2c-12.8 57.6-12.8 102.4-76.8 102.4H320V422.4c44.8 0 70.4-6.4 89.6-19.2 32-12.8 64-64 108.8-147.2 25.6-64 38.4-96 44.8-102.4 6.4-19.2 19.2-32 44.8-32h6.4c32 0 44.8 32 44.8 51.2-12.8 102.4-32 166.4-32 166.4l-25.6 83.2h243.2c19.2 0 32 0 44.8 12.8 12.8 12.8 6.4 38.4 6.4 57.6z',
  },
  {
    count: 117,
    path: 'M922.026667 439.04l-267.221334-282.368v185.258667h-85.333333c-250.325333 0-455.253333 181.504-481.322667 413.44 115.157333-133.674667 291.925333-218.922667 480.682667-218.922667h85.077333l0.554667 185.173333 267.52-282.581333z m-438.528 189.44C268.8 662.570667 87.04 821.76 47.232 1024A529.664 529.664 0 0 1 0 805.461333C0 502.272 254.976 256.597333 569.472 256.597333V40.96a35.242667 35.242667 0 0 1 10.368-30.208 39.68 39.68 0 0 1 54.4 0l378.794667 400.298667a35.413333 35.413333 0 0 1 10.88 27.861333 35.498667 35.498667 0 0 1-10.88 27.904l-376.704 398.08a37.973333 37.973333 0 0 1-56.448 2.133333 35.114667 35.114667 0 0 1-10.410667-30.208l-0.64-215.082666c-26.88 0-53.546667 2.005333-79.701333 5.845333l-5.632 0.853333z',
  },
  {
    count: 17,
    path: 'M692.524005 125.502365c-67.141166 0-131.468241 23.717168-180.524516 65.896826-49.056276-42.179658-113.437585-65.896826-180.524516-65.896826-145.924487 0-264.61368 107.859543-264.61368 240.411465 0 236.403175 415.087786 516.232394 432.794054 528.036231 4.547573 3.032056 9.854439 4.547573 15.052834 4.547573 5.360078 0 10.721179-1.569752 15.268752-4.656043 17.435091-11.859096 427.161776-292.662503 427.161776-527.927761C957.137685 233.361909 838.449515 125.502365 692.524005 125.502365zM514.598686 838.123592c-74.18049-52.252061-393.320017-287.896966-393.320017-472.210785 0-102.553701 94.269014-186.048323 210.196303-186.048323 61.619406 0 120.205733 24.691355 160.707169 67.73673 10.288321 10.937097 29.348422 10.937097 39.634696 0 40.501436-43.045375 99.088786-67.73673 160.707169-67.73673 115.927289 0 210.196303 83.494623 210.196303 186.048323C902.720308 549.306674 588.021929 785.547143 514.598686 838.123592z',
  },
  {
    count: 13,
    path: 'M337.36192 914.688c-3.5584 0-7.13728-0.75776-10.496-2.304-8.89856-4.096-14.61248-12.99968-14.61248-22.8096L312.25344 782.5408c0-13.29152-10.81344-24.09984-24.12544-24.09984l-122.88 0c-41.00096 0-74.35264-33.3568-74.35264-74.33216L90.89536 235.6992c0-40.9856 33.35168-74.33728 74.35264-74.33728l708.80768 0c40.97536 0 74.32704 33.35168 74.32704 74.33728l0 448.41472c0 40.97536-33.35168 74.33216-74.32704 74.33216l-336.19968 0c-5.76 0-11.35104 2.048-15.73888 5.8368l-168.41728 144.3584C349.06112 912.62464 343.24992 914.688 337.36192 914.688zM179.7888 222.72c-12.86656 0-23.31648 10.1632-23.31648 22.67136l0 421.5552c0 12.48768 10.44992 22.656 23.31648 22.656l118.72256 0c39.61344 0 71.83872 31.36 71.83872 69.87264l0 49.29536 122.7008-102.33856c13.05088-10.8544 29.63968-16.82944 46.7456-16.82944l324.82816 0c12.84096 0 23.28576-10.1632 23.28576-22.656L887.9104 245.39136c0-12.50304-10.4448-22.67136-23.28576-22.67136L179.7888 222.72z',
  },
]
