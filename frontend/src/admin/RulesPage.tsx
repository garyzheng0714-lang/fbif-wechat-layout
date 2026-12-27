import { useState } from 'react'
import { Button, Form, FormItem, Icons, Notice, Popconfirm, Radio, RadioGroup, Select, Space, Tabs, Tag } from 'lark-design'
import { accountVariantsFor } from '../editor/accounts'
import { AccountScopedPage, type AccountScope } from './AccountScopedPage'
import { AdminShellPage } from './AdminShellPage'
import { AccountSelect, SaveBar, TextField, attempt, confirmDiscard, packDisplayLabel } from './common'
import { AuthorProfiles } from './AuthorProfiles'
import { BlocksEditor } from './BlocksEditor'
import type { AdminKernel, Json, RulesDoc } from './kernel'
import { RepostRules } from './RepostRules'
import { RuleParams } from './RuleParams'
import { isSiteAccount, migrationBaselinePresets } from './rule-data'
import type { RuleSession } from './rules'

/** 排版规则：选账号、选规则，改排版参数和底部区块，存了就应用到这个账号。 */
export function RulesPage() {
  return <AccountScopedPage page={RulesEditor} />
}

function RulesEditor({ k, doc, accountID, accountName, s, switchAccount: switchScope }: AccountScope) {
  const [tab, setTab] = useState('params')
  const site = isSiteAccount(k, accountID)

  const switchAccount = async (id: string) => {
    await switchScope(id)
  }
  const switchRule = async (id: string) => {
    if (id === s.selectedID || !(await confirmDiscard(s.dirty))) return
    s.select(id)
  }
  const newRule = async () => {
    if (await confirmDiscard(s.dirty)) s.createDraft()
  }

  const tabs = [
    { key: 'params', label: '排版参数', children: <RuleParams k={k} config={s.working.config} site={site} onChange={config => s.update({ config })} /> },
    ...(site && s.working.behavior.lists?.repost_actions ? [{
      key: 'repost',
      label: '转载识别',
      children: <RepostRules k={k} behavior={s.working.behavior} onChange={behavior => s.update({ behavior })} />,
    }] : []),
    {
      key: 'blocks',
      label: site ? '底部拖尾' : '页脚默认结构',
      children: (
        <BlocksEditor
          k={k}
          sessionKey={`${accountID}::${s.selectedID}`}
          module={s.working.bottomBlocks}
          channel={site ? 'ft' : 'mp'}
          scope={site ? k.SITE_FOOTER_ASSET_SCOPE : accountID}
          assetLibrary={s.working.assets}
          ruleConfig={s.working.config}
          ruleBehavior={s.working.behavior}
          onChange={bottomBlocks => s.update({ bottomBlocks })}
          onPatchModule={updater => s.update(prev => ({ bottomBlocks: updater(prev.bottomBlocks) }))}
          onAddAsset={asset => s.update(prev => ({ assets: { ...prev.assets, assets: [asset, ...(prev.assets?.assets ?? [])] } }))}
        />
      ),
    },
    ...(!site
      ? [
          {
            key: 'author',
            label: '文章默认方案',
            children: (
              <AuthorProfiles
                k={k}
                module={s.working.articleFooterDefaults}
                bottomBlocks={s.working.bottomBlocks}
                scope={accountID}
                assetLibrary={s.working.assets}
                onChange={articleFooterDefaults => s.update({ articleFooterDefaults })}
              />
            ),
          },
        ]
      : []),
  ]

  const activeTab = tabs.some(t => t.key === tab) ? tab : 'params'

  return (
    <AdminShellPage
      extra={
        <SaveBar
          dirty={s.dirty}
          busy={s.busy}
          disabled={s.busy || !s.dirty || s.migration}
          label="保存并应用"
          onSave={() => void attempt(s.saveAndApply, `已保存并应用到「${accountName}」`)}
          onDiscard={s.discard}
        />
      }
    >
      <div className="admin-stack">
        <RuleToolbar k={k} s={s} doc={doc} accountID={accountID} accountName={accountName} onAccount={switchAccount} onRule={switchRule} onNew={newRule} />
        {/* 换一条历史规则就重新选：key 跟着规则走 */}
        {s.migration && <MigrationNotice key={s.selectedID} s={s} doc={doc} />}
        {/* 标签列宽 = 折叠面板里各表单的 200 + 面板内边距 8：整页输入框左边对成一条线 */}
        {/* 没确认基线的历史规则先锁住：改了也存不了，免得白改 */}
        <div className={s.migration ? 'admin-locked' : undefined} inert={s.migration}>
        <Form layout="horizontal" labelWidth={208} className="admin-param-form admin-rule-meta">
          <FormItem label="规则名称">
            <TextField label="规则名称" value={s.working.name} onChange={name => s.update({ name })} />
          </FormItem>
          <FormItem label="说明">
            <TextField label="说明" value={s.working.description} onChange={description => s.update({ description })} />
          </FormItem>
          <FormItem label="已应用到">
            <AppliedTags k={k} s={s} />
          </FormItem>
        </Form>
        </div>
        <Tabs activeKey={activeTab} onChange={setTab} items={s.migration ? tabs.map(t => ({ ...t, children: <div className="admin-locked" inert>{t.children}</div> })) : tabs} />
      </div>
    </AdminShellPage>
  )
}

function RuleToolbar({
  k,
  s,
  doc,
  accountID,
  accountName,
  onAccount,
  onRule,
  onNew,
}: {
  k: AdminKernel
  s: RuleSession
  doc: RulesDoc
  accountID: string
  accountName: string
  onAccount: (id: string) => void
  onRule: (id: string) => void
  onNew: () => void
}) {
  const persisted = doc.presets.some(p => p.id === s.selectedID)
  const canApply = persisted && s.selectedID !== s.activeID && !s.migration
  const packs = k.listRulePacks()
  const variants = accountVariantsFor(packs, k.RULE_PACKS[accountID])

  return (
    <div className="admin-toolbar">
      <AccountSelect packs={packs} value={accountID} onChange={onAccount} />
      {variants.length > 1 && (
        <RadioGroup type="button" value={accountID} onChange={onAccount}>
          {variants.map(variant => (
            <Radio key={variant.id} value={variant.id}>
              {variant.variantLabel || variant.accountName}
            </Radio>
          ))}
        </RadioGroup>
      )}
      <Select
        className="admin-rule-select"
        disabled={s.busy}
        value={s.selectedID}
        onChange={onRule}
        options={s.presets.map(p => ({
          value: p.id,
          text: p.name || p.id,
          label: (
            <span className="admin-inline">
              <span>{p.name || p.id}</span>
              {p.id === s.activeID && (
                <Tag size="sm" color="success">
                  正在使用
                </Tag>
              )}
              {p.migration_required && (
                <Tag size="sm" color="warning">
                  需确认基线
                </Tag>
              )}
              {!doc.presets.some(x => x.id === p.id) && <Tag size="sm">草稿</Tag>}
            </span>
          ),
        }))}
      />
      <span className="admin-toolbar__end">
        {canApply && (
          <Button icon={<Icons.Check />} disabled={s.busy || s.dirty > 0} onClick={() => void attempt(s.applySelected, `已应用到「${accountName}」`)}>
            应用到这个账号
          </Button>
        )}
        <Button icon={<Icons.Plus />} disabled={s.busy} onClick={onNew}>
          新建规则
        </Button>
        <Button icon={<Icons.Copy />} disabled={s.busy || s.isDraft || s.migration} onClick={() => void attempt(s.saveAsNew, `已复制为新规则，并应用到「${accountName}」`)}>
          复制为新规则
        </Button>
        <Popconfirm
          title={s.isDraft ? '丢掉这条新规则？' : `删除规则「${s.working.name}」？`}
          description={s.isDraft ? undefined : '删除后无法恢复，正在用它的账号会回到默认规则。'}
          okType="danger"
          okText="删除"
          onConfirm={() => attempt(s.remove, s.isDraft ? '已丢掉新规则' : '已删除')}
        >
          <Button color="danger" icon={<Icons.Trash />} disabled={s.busy || s.selectedID === 'default'}>
            删除
          </Button>
        </Popconfirm>
      </span>
    </div>
  )
}

function AppliedTags({ k, s }: { k: AdminKernel; s: RuleSession }) {
  const using = s.bindings.filter(b => b.activeID === s.selectedID)
  if (!using.length) return <Tag>还没有账号在用</Tag>
  return (
    <span className="admin-inline admin-wrap">
      {using.map(b => (
        <Tag key={b.pack.id} color="blue">
          {packDisplayLabel(b.pack, k.RULE_PACKS)}
        </Tag>
      ))}
    </span>
  )
}

function MigrationNotice({ s, doc }: { s: RuleSession; doc: RulesDoc }) {
  const options = migrationBaselinePresets(doc.presets, s.pack?.templateId)
  // 基线要人亲手从列表里选一次才能确认，不替人预选
  const [baseline, setBaseline] = useState('')
  return (
    <Notice
      type="warning"
      title="这条规则还没确认基线，确认后才能改"
      action={
        <Space size={8} align="center">
          <Select
            className="admin-rule-select"
            placeholder="选基线"
            value={baseline || undefined}
            onChange={setBaseline}
            options={options.map((p: Json) => ({ value: p.id, label: `${p.name}（${p.rule_family || p.channel || p.id}）` }))}
          />
          <Button
            variant="filled"
            color="primary"
            disabled={!baseline || s.busy}
            loading={s.busy}
            onClick={() => void attempt(() => s.confirmBaseline(baseline), '基线已确认，现在可以改了')}
          >
            确认基线
          </Button>
        </Space>
      }
    >
      {s.selected?.migration_note || '历史数据无法推断唯一基线'}
    </Notice>
  )
}
