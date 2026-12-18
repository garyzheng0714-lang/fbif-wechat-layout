import { useState } from 'react'
import { Button, Select, Table, Tag, openToast, type TableColumn } from 'lark-design'
import { AdminShellPage } from './AdminShellPage'
import { SlidersHorizontal } from 'lucide-react'
import { navigate, withAccountParam } from '../lib/route'
import { emitRulesChanged } from '../lib/rule-events'
import { errorText } from '../lib/api'
import { CONFIG_ERRORS, PackAvatar, PageState, packDisplayLabel } from './common'
import { useAdminKernel, type AdminKernel, type RulePack, type RulesDoc } from './kernel'
import { compatibleRulePresets } from './rule-data'
import { accountBindings, bindRule, useRulesDoc } from './rules'

const CHANNEL_LABEL = { mp: '公众号', ft: 'FoodTalks' } as const

/** 账号：每个排版账号用哪条规则，改了立即生效。 */
export function AssignmentsPage() {
  const { k, error: kernelError } = useAdminKernel()
  const { doc, setDoc, error, loading, reload } = useRulesDoc()
  return (
    <AdminShellPage>
      <PageState loading={!k || loading} error={kernelError || error} onRetry={reload}>
        {k && doc && <AssignmentsTable k={k} doc={doc} setDoc={setDoc} />}
      </PageState>
    </AdminShellPage>
  )
}

interface Row {
  pack: RulePack
  activeID: string
}

function AssignmentsTable({ k, doc, setDoc }: { k: AdminKernel; doc: RulesDoc; setDoc: (doc: RulesDoc) => void }) {
  const [pending, setPending] = useState('')
  const rows: Row[] = accountBindings(k, doc)

  const change = async (row: Row, ruleID: string) => {
    if (ruleID === row.activeID || pending) return
    setPending(row.pack.id)
    try {
      setDoc(await bindRule(doc, ruleID, row.pack.id))
      emitRulesChanged({ accountID: row.pack.id })
      openToast(`已更新「${packDisplayLabel(row.pack, k.RULE_PACKS)}」使用的规则`, { type: 'success' })
    } catch (e) {
      openToast(errorText(e, CONFIG_ERRORS), { type: 'error' })
    } finally {
      setPending('')
    }
  }

  const columns: TableColumn<Row>[] = [
    {
      key: 'account',
      title: '账号',
      render: (_, row) => {
        const rootName = row.pack.parentAccountId ? k.RULE_PACKS[row.pack.parentAccountId]?.accountName || row.pack.accountName : row.pack.accountName
        return (
          <span className="admin-account-cell">
            <PackAvatar size={28} pack={row.pack} />
            <span>{rootName}</span>
            {row.pack.variantLabel && <Tag size="sm">{row.pack.variantLabel}</Tag>}
          </span>
        )
      },
    },
    {
      key: 'rule',
      title: '使用的规则',
      width: 320,
      render: (_, row) => (
        <Select
          className="admin-rule-select"
          value={row.activeID}
          disabled={pending === row.pack.id}
          onChange={id => void change(row, id)}
          options={compatibleRulePresets(doc.presets, row.pack.templateId).map(preset => ({
            value: preset.id,
            label: preset.name || preset.id,
            disabled: preset.migration_required === true,
          }))}
        />
      ),
    },
    {
      key: 'edit',
      title: '',
      width: 120,
      align: 'right',
      render: (_, row) => (
        <span className="admin-row-actions">
          <Button size="sm" icon={<SlidersHorizontal />} onClick={() => navigate(withAccountParam('admin/rules', row.pack.id))}>
            改规则
          </Button>
        </span>
      ),
    },
  ]

  return (
    <Table
      columns={columns}
      data={rows}
      rowKey={row => row.pack.id}
      groupBy={row => row.pack.channel}
      groupTitle={channel => CHANNEL_LABEL[channel as keyof typeof CHANNEL_LABEL] ?? channel}
    />
  )
}
