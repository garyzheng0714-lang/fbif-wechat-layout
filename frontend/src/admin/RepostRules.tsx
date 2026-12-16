import { useState } from 'react'
import { Collapse, Form, FormItem, Notice, PageSection } from 'lark-design'
import { api, useApiResource } from '../lib/api'
import { TextAreaField } from './common'
import type { AdminKernel, Json } from './kernel'

const promotion = [
  ['repost_actions', '引导动作'],
  ['repost_targets', '关注或加入的对象'],
  ['repost_captions', '推广图下的说明'],
  ['repost_recommendations', '文末推荐栏目'],
]
const protectedText = [
  ['repost_credits', '作者署名开头'],
  ['repost_sources', '资料来源开头'],
  ['repost_rights', '版权和授权用语'],
]
const typography = [
  ['repost_quote_pairs', '导语引号'],
  ['repost_decorations', '单独成行的装饰符号'],
]
const patterns = [
  ['wechat_trailer_markers', '公众号尾栏'],
  ['wechat_tip_signatures', '原号提示语'],
]

type Review = {
  recent: { title: string; notice: string; test: boolean; revision: number }[]
  week?: string
  compared?: number
  findings?: { label: string; articles: number }[]
}

function RepostReview() {
  const { data, loading, error } = useApiResource(
    () => api<Review>('api/publish/layout-review', { cache: 'no-store' }),
    { initial: null as Review | null, describe: () => '排版记录暂时读不到，请刷新重试。' },
  )
  if (loading) return <div className="admin-muted">正在读取排版记录…</div>
  if (!data || error) return <Notice type="warning" title={error || '排版记录暂时读不到'} />
  return (
    <div className="admin-stack">
      <PageSection title="最近的排版提醒" variant="card">
        <div className="admin-stack admin-stack--tight">
          {!data.recent.length && <div className="admin-muted">暂无排版提醒</div>}
          {data.recent.map((row, i) => (
            <div key={i}>
              <div>{row.title}</div>
              <div className="admin-muted">{row.test ? '测试站' : '正式站'}，规则第 {row.revision} 版，{row.notice}</div>
            </div>
          ))}
        </div>
      </PageSection>
      <PageSection title="编辑反复改了什么" variant="card">
        {data.week && <div>{data.week} 起的一周，核对了正式站 {data.compared ?? 0} 篇稿件。</div>}
        {data.findings?.length ? (
          <ul className="admin-plain-list">
            {data.findings.map(item => <li key={item.label}>{item.label}，{item.articles} 篇</li>)}
          </ul>
        ) : (
          <div className="admin-muted">{data.week ? '暂无同类改动达到 3 篇的项目' : '下一份手改周报生成后，这里会显示同类改动达到 3 篇的项目。'}</div>
        )}
      </PageSection>
    </div>
  )
}

const example = '“\n今年的新品有何变化？\n”\n正文内容。\n欢迎关注我们的公众号！\n原文作者：小林\n版权声明：未经授权不得转载。'

function RepostSample({ k, behavior }: { k: AdminKernel; behavior: Json }) {
  const [text, setText] = useState(example)
  const result = k.previewRepostWords(text, behavior)
  return (
    <PageSection title="试试识别效果" variant="card">
      <div className="admin-stack admin-stack--tight">
        <TextAreaField label="转载试排原文" value={text} rows={7} onChange={setText} />
        <div className="admin-muted">可替换为原文片段。试排只使用词表，原文不会保存。</div>
        <div aria-label="识别后保留的文字" className="admin-repost-text">
          {result.map((line, i) => <div key={i}>{line}</div>)}
        </div>
      </div>
    </PageSection>
  )
}

export function RepostRules({ k, behavior, onChange }: { k: AdminKernel; behavior: Json; onChange: (value: Json) => void }) {
  const fields = (group: string[][], regex = false) => (
    <Form layout="vertical" className="admin-param-form">
      {group.map(([key, label]) => (
        <FormItem key={key} label={label}>
          <TextAreaField
            label={label}
            code={regex}
            rows={4}
            value={(behavior.lists[key] ?? []).join('\n')}
            onChange={text => {
              const values = text.split('\n').map(line => line.trim()).filter(Boolean)
              onChange({ ...behavior, lists: { ...behavior.lists, [key]: [...new Set(values)] } })
            }}
          />
        </FormItem>
      ))}
    </Form>
  )
  return (
    <div className="admin-params">
      <div className="admin-params__form">
        <div>手动排版和自动转载共用。每行填一个词，保存后对下次排版生效。</div>
        <Collapse
          defaultActiveKeys={['promotion']}
          items={[
            {
              key: 'promotion', header: '去掉原号推广',
              content: <div className="admin-stack"><div className="admin-muted">结合文末位置、动作、对象和相邻配图判断。推荐栏目后面还有内容时会保留。</div>{fields(promotion)}</div>,
            },
            {
              key: 'protected', header: '保留署名、资料和版权',
              content: <div className="admin-stack"><div className="admin-muted">作者移到开头。资料和版权说明保留在原处，避免把它们排成标题。</div>{fields(protectedText)}</div>,
            },
            {
              key: 'typography', header: '导语和小标题',
              content: <div className="admin-stack"><div className="admin-muted">引号每行一对，只有中间夹一段导语时才合并。装饰符号保留原样，不计入小标题。</div>{fields(typography)}</div>,
            },
            {
              key: 'patterns', header: '高级设置',
              content: <div className="admin-stack"><div className="admin-muted">下面两项是公众号尾栏的正则表达式，也影响原创稿。每行一条，清空后使用默认规则。</div>{fields(patterns, true)}</div>,
            },
          ]}
        />
        <RepostReview />
      </div>
      <aside className="admin-params__preview">
        <RepostSample k={k} behavior={behavior} />
      </aside>
    </div>
  )
}
