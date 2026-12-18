import { useState, type ComponentType } from 'react'
import { accountParam, setAccountParam } from '../lib/route'
import { AdminShellPage } from './AdminShellPage'
import { PageState, confirmDiscard, packDisplayLabel, useLeaveGuard } from './common'
import { useAdminKernel, type AdminKernel, type RulesDoc } from './kernel'
import { useRuleSession, useRulesDoc, type RuleSession } from './rules'

// 排版规则页、素材库页的外层：排版内核和规则总表都读到了才画页面；正在看哪个账号记在地址 ?account= 里（刷新不丢），
// 换账号前有没存的改动先问一句，关页面、站内换页也拦着。

export interface AccountScope {
  k: AdminKernel
  doc: RulesDoc
  accountID: string
  accountName: string
  /** 这个账号的规则编辑（rules.ts useRuleSession）。 */
  s: RuleSession
  /** 换账号：有没存的先问，换成了回 true。 */
  switchAccount: (id: string) => Promise<boolean>
}

function readAccountParam(fallback: string, valid: (id: string) => boolean): string {
  const id = accountParam()
  return id && valid(id) ? id : fallback
}

function writeAccountParam(id: string) {
  const url = new URL(location.href)
  setAccountParam(url, id)
  history.replaceState(history.state, '', url)
}

export function AccountScopedPage({ page }: { page: ComponentType<AccountScope> }) {
  const { k, error: kernelError } = useAdminKernel()
  const { doc, setDoc, error, loading, reload } = useRulesDoc()
  if (!k || !doc) {
    return (
      <AdminShellPage>
        <PageState loading={!k || loading} error={kernelError || error} onRetry={reload} />
      </AdminShellPage>
    )
  }
  return <Scoped k={k} doc={doc} setDoc={setDoc} page={page} />
}

function Scoped({ k, doc, setDoc, page: Page }: { k: AdminKernel; doc: RulesDoc; setDoc: (doc: RulesDoc) => void; page: ComponentType<AccountScope> }) {
  const [accountID, setAccountID] = useState(() => readAccountParam(k.listRulePacks()[0]?.id ?? 'fbif', id => !!k.RULE_PACKS[id]))
  const s = useRuleSession(k, doc, setDoc, accountID)
  useLeaveGuard(s.dirty)
  const switchAccount = async (id: string) => {
    if (id === accountID || !(await confirmDiscard(s.dirty))) return false
    setAccountID(id)
    writeAccountParam(id)
    return true
  }
  return (
    <Page
      k={k}
      doc={doc}
      accountID={accountID}
      accountName={s.pack ? packDisplayLabel(s.pack, k.RULE_PACKS) : accountID}
      s={s}
      switchAccount={switchAccount}
    />
  )
}
