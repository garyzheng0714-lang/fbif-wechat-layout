import { useRef, useState } from 'react'
import { Button, Collapse, ColorPicker, Form, FormItem, Notice, PageSection, Popconfirm, Switch, Tooltip } from 'lark-design'
import { ArrowDown, ArrowUp, Download, Plus, Trash2 } from 'lucide-react'
import { EmptyState, NumberField, TextAreaField, TextField } from './common'
import type { AdminKernel, Json, RuleField } from './kernel'

/** 排版参数：左边分组表单，右边样张跟着变。 */
export function RuleParams({ k, config, onChange }: { k: AdminKernel; config: Json; onChange: (config: Json) => void }) {
  // 抓取这类晚回的改动要叠在最新的参数上，不能拿发起时的那份把中间的改动盖掉
  const latest = useRef(config)
  latest.current = config
  const set = (patch: Json) => onChange(k.normalizeRuleConfig({ ...latest.current, ...patch }))
  const warnings = k.validateRuleConfig(config)
  const items = k.RULE_SCHEMA.map(group => {
    const fields = group.fields.filter(field => !(group.id === 'more_articles' && field.key === 'more_articles_enabled'))
    return {
      key: group.id,
      header: group.label,
      content: (
        <>
          <Form layout="horizontal" labelWidth={200} className="admin-param-form">
            {group.id === 'more_articles' && (
              <FormItem label="启用底部更多文章">
                <Switch aria-label="启用底部更多文章" checked={config.more_articles_enabled !== false} onChange={on => set({ more_articles_enabled: on })} />
              </FormItem>
            )}
            {fields.map(field => (
              <FormItem key={field.key} label={field.label}>
                <FieldControl field={field} value={config[field.key]} onChange={value => set({ [field.key]: value })} />
              </FormItem>
            ))}
          </Form>
          {group.id === 'more_articles' && (
            <MoreArticleCards k={k} cards={config.more_articles_default_cards ?? []} onChange={cards => set({ more_articles_default_cards: cards })} />
          )}
        </>
      ),
    }
  })
  return (
    <div className="admin-params">
      <div className="admin-params__form">
        {warnings.length > 0 && (
          <Notice type="warning" title="这几处可能不对">
            <ul className="admin-plain-list">
              {warnings.map(w => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Notice>
        )}
        <Collapse items={items} defaultActiveKeys={[k.RULE_SCHEMA[0]?.id ?? '']} />
      </div>
      <aside className="admin-params__preview">
        <SamplePaper config={config} />
      </aside>
    </div>
  )
}

function FieldControl({ field, value, onChange }: { field: RuleField; value: Json; onChange: (value: Json) => void }) {
  if (field.type === 'boolean') return <Switch aria-label={field.label} checked={value === true} onChange={onChange} />
  if (field.type === 'color') return <ColorPicker value={String(value || '')} onChange={onChange} />
  if (field.type === 'text') return <TextField label={field.label} value={String(value ?? '')} onChange={onChange} />
  return <NumberField label={field.label} value={value} min={field.min} max={field.max} step={field.step} onChange={onChange} />
}

/** 样张：只读排版参数，和旧版后台的样例一样。 */
function SamplePaper({ config: c }: { config: Json }) {
  const paragraph = {
    fontSize: `${c.font_size}px`,
    lineHeight: c.line_height,
    letterSpacing: `${c.letter_spacing}em`,
    color: c.text_color,
    margin: `0 ${c.paragraph_margin_x}px ${c.paragraph_gap}px`,
    textAlign: c.justify_paragraphs === false ? 'left' : 'justify',
  } as const
  return (
    <PageSection title="样张" variant="card">
      <div className="admin-sample" aria-label="排版样张">
        <div className="admin-sample__title" style={{ fontSize: `${c.heading_size}px`, fontFamily: c.font_family }}>
          食品创新，正在从概念走向日常
        </div>
        <p style={{ ...paragraph, fontFamily: c.font_family }}>新技术只有进入真实消费场景，才能形成稳定价值。排版规则需要让读者更轻松地理解内容。</p>
        <p style={{ ...paragraph, fontFamily: c.font_family }}>
          这段样例包含<strong style={{ color: c.text_color }}>加粗重点</strong>与<span style={{ color: c.link_color }}>内容链接</span>
          ，用于核对强调层级和颜色。
        </p>
        <div className="admin-sample__figure">产品应用场景</div>
        <p className="admin-sample__caption" style={{ fontSize: `${c.caption_font_size}px`, color: c.muted_color }}>
          图：产品应用场景示例
        </p>
        <p className="admin-sample__attr" style={{ fontSize: `${c.attribution_font_size}px`, color: c.link_color }}>
          来源：FoodTalks　作者：编辑部
        </p>
      </div>
    </PageSection>
  )
}

interface Card {
  href: string
  title: string
  imgurl: string
  image_urls: string[]
  [key: string]: Json
}

/** 默认推荐文章：新文章底部默认带的几篇，可以抓标题和封面。 */
function MoreArticleCards({ k, cards, onChange }: { k: AdminKernel; cards: Card[]; onChange: (cards: Card[]) => void }) {
  const [fetching, setFetching] = useState(-1)
  const [errors, setErrors] = useState<Record<number, string>>({})
  const latest = useRef(cards)
  latest.current = cards
  const replace = (index: number, patch: Partial<Card>) =>
    onChange(latest.current.map((card, i) => (i === index ? k.normalizeMoreArticleDefaultCard({ ...card, ...patch }) : card)))
  const setError = (index: number, message: string) => setErrors(prev => ({ ...prev, [index]: message }))

  const fetchMeta = async (index: number) => {
    const card = cards[index]
    const href = k.normalizeMoreArticleDefaultCard({ href: card.href }).href
    if (!k.isValidMoreArticleUrl(href)) {
      setError(index, '请粘贴完整的微信公众号文章链接')
      return
    }
    setError(index, '')
    setFetching(index)
    try {
      const meta = await k.fetchMoreArticleMetaCached(href)
      // 抓的途中这张卡被删、挪走或换了链接就不填；编辑手改过的字段留编辑的
      const now = latest.current[index]
      if (!now || k.normalizeMoreArticleDefaultCard({ href: now.href }).href !== href) return
      const fill = <K extends keyof Card>(key: K, fetched: Card[K] | undefined) => (now[key] === card[key] && fetched ? fetched : now[key])
      replace(index, {
        href,
        title: fill('title', meta.title),
        imgurl: fill('imgurl', meta.cover_url || meta.imgurl),
        image_urls: fill('image_urls', meta.image_urls),
      })
    } catch (e) {
      setError(index, (e as Error).message || '抓取失败，请检查链接')
    } finally {
      setFetching(-1)
    }
  }

  return (
    <PageSection
      title="默认推荐文章"
      variant="subtle"
      extra={
        <Button size="sm" icon={<Plus />} onClick={() => onChange([...cards, k.normalizeMoreArticleDefaultCard({ title: '未命名文章' })])}>
          添加文章
        </Button>
      }
    >
      {cards.length === 0 ? (
        <EmptyState description="还没有默认文章" />
      ) : (
        <div className="admin-card-list">
          {cards.map((card, index) => (
            <div className="admin-card-item" key={index}>
              <div className="admin-card-item__head">
                <span className="admin-card-item__title">{card.title || card.href || '未命名文章'}</span>
                <span className="admin-row-actions">
                  <Tooltip title="上移">
                    <Button variant="icon" size="sm" icon={<ArrowUp />} aria-label="上移" disabled={index === 0} onClick={() => onChange(k.moveMoreArticleDefaultCard(cards, index, -1))} />
                  </Tooltip>
                  <Tooltip title="下移">
                    <Button variant="icon" size="sm" icon={<ArrowDown />} aria-label="下移" disabled={index === cards.length - 1} onClick={() => onChange(k.moveMoreArticleDefaultCard(cards, index, 1))} />
                  </Tooltip>
                  {/* 弹层在外、提示在里：弹层开着时组件库自己收起提示，不盖住弹层（真用检查 2026-12-10） */}
                  <Popconfirm title="删除这篇默认文章？" okType="danger" okText="删除" onConfirm={() => onChange(cards.filter((_, i) => i !== index))}>
                    <span className="admin-tip-anchor">
                      <Tooltip title="删除">
                        <Button variant="icon" size="sm" icon={<Trash2 />} aria-label="删除这篇" />
                      </Tooltip>
                    </span>
                  </Popconfirm>
                </span>
              </div>
              {/* 卡片比外面的表单往里缩了 37（小节 20、卡片边框 1、内边距 16），标签列 200 - 37：输入框和整页对在一条线上 */}
              <Form layout="horizontal" labelWidth={163} className="admin-param-form">
                <FormItem label="文章链接" help={errors[index]}>
                  <div className="admin-inline">
                    <TextField label="文章链接" placeholder="https://mp.weixin.qq.com/s/..." value={card.href} onChange={href => replace(index, { href })} />
                    <Button icon={<Download />} loading={fetching === index} onClick={() => void fetchMeta(index)}>
                      抓取标题和图片
                    </Button>
                  </div>
                </FormItem>
                <FormItem label="标题">
                  <TextField label="标题" value={card.title} onChange={title => replace(index, { title })} />
                </FormItem>
                <FormItem label="封面图">
                  <TextField label="封面图" value={card.imgurl} onChange={imgurl => replace(index, { imgurl })} />
                </FormItem>
                <FormItem label="候选图片">
                  <TextAreaField
                    label="候选图片"
                    placeholder="一行一个图片链接"
                    rows={3}
                    value={(card.image_urls || []).join('\n')}
                    onChange={text => replace(index, { image_urls: text.split('\n').map(s => s.trim()).filter(Boolean) })}
                  />
                </FormItem>
              </Form>
            </div>
          ))}
        </div>
      )}
    </PageSection>
  )
}

