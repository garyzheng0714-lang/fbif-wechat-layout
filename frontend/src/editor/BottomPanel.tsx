import { Card, Radio, RadioGroup, SettingsRow, Switch, Tag } from 'lark-design'
import { AssetSelect } from '../app/AssetSelect'
import type { EditorController } from './controller'
import type { FooterPanelView } from './kernel'
import { MoreArticles } from './MoreArticles'

// 左栏「底部区域」：只做本篇例外（红线 22）。结构、排序、样式归规则后台；
// 这里开关本篇显不显示、切作者规则、给后台放开的图片换图；「更多文章」开着时下挂卡片编辑。
export function BottomPanel({ ctl, view }: { ctl: EditorController; view: FooterPanelView }) {
  const act = ctl.bottom
  const auto = view.rules?.options.find(option => option.value === '')
  return (
    <Card className="ed-bottom" role="region" aria-label="底部区域">
      <div className="ed-card-head">
        <span className="ed-card-title">底部区域</span>
        {view.footer && (
          <span className="ed-bottom-master">
            <span id="ed-bottom-master-label">本文显示</span>
            <Switch size="sm" aria-labelledby="ed-bottom-master-label" checked={view.footer.enabled} onChange={act.setFooterEnabled} />
          </span>
        )}
      </div>
      <div className="ed-bottom-rows">
        {view.rules && (
          <SettingsRow label="规则" description={view.rules.value === '' && auto ? auto.hint : undefined} stacked>
            <RadioGroup type="button" value={view.rules.value} onChange={act.setProfile}>
              {view.rules.options.map(option => (
                <Radio key={option.value || 'auto'} value={option.value}>
                  {option.label}
                </Radio>
              ))}
            </RadioGroup>
          </SettingsRow>
        )}
        {view.rows.map(row => (
          <SettingsRow key={`${row.kind}:${row.id}`} label={row.label} detail={row.moreArticles ? <MoreArticles ctl={ctl} /> : undefined}>
            {row.exception && (
              <Tag size="sm" color="warning">
                本篇例外
              </Tag>
            )}
            <Switch
              size="sm"
              aria-label={row.label}
              checked={row.checked}
              onChange={checked => (row.kind === 'artifact' ? act.setArtifactEnabled(row.id, checked) : act.setBlockEnabled(row.id, checked))}
            />
          </SettingsRow>
        ))}
        {view.images.flatMap(image =>
          image.fields.map(field => (
            <SettingsRow key={`${image.id}:${field.key}`} label={image.label} stacked>
              <AssetSelect
                value={field.value}
                thumb={field.thumb}
                assets={view.assets}
                onChange={value => act.setImage(image.id, field.key, value, field.default)}
              />
            </SettingsRow>
          )),
        )}
      </div>
      {view.offNote && <div className="ed-bottom-note">本篇不带提示、名片和更多文章，预览和复制都没有。</div>}
    </Card>
  )
}
