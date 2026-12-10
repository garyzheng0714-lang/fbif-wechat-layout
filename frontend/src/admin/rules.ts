import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { emitRulesChanged } from '../lib/rule-events'
import type { AdminKernel, Json, RulePack, RulePreset, RulesDoc } from './kernel'

// 规则后台的数据层：读规则总表、换账号用的规则、存规则、删规则。
// 存规则的拼法照旧版后台 savePresetWithFooter：可视化表单只覆盖公共字段，账号专属字段和模块原样往返。

export function fetchRulesDoc(): Promise<RulesDoc> {
  return api<RulesDoc>('api/rules/admin/presets', { cache: 'no-store' })
}

export function bindRule(k: AdminKernel, doc: RulesDoc, ruleID: string, accountID: string): Promise<RulesDoc> {
  return api<RulesDoc>('api/rules/admin/active', {
    method: 'PUT',
    json: { id: ruleID, account_id: accountID, base_revision: k.accountBindingRevision(doc, accountID) },
  })
}

export function deleteRule(ruleID: string): Promise<RulesDoc> {
  return api<RulesDoc>(`api/rules/admin/presets/${encodeURIComponent(ruleID)}`, { method: 'DELETE' })
}

/** 后台正在改的一条规则：表单上的每样东西。 */
export interface Working {
  name: string
  description: string
  config: Json
  behavior: Json
  assets: Json
  bottomBlocks: Json
  articleFooterDefaults: Json
  footer: Json
}

export function workingFrom(k: AdminKernel, preset: RulePreset | null, accountID: string): Working {
  return {
    name: preset?.name || '未命名规则',
    description: preset?.description || '',
    config: k.normalizeRuleConfig(preset?.config ?? {}),
    behavior: k.normalizeRuleBehaviorForRule(preset?.behavior ?? {}, { ...(preset ?? {}), rule_account_id: accountID }),
    assets: k.assetLibraryFromPreset(preset),
    bottomBlocks: k.bottomBlocksFromPreset(preset),
    articleFooterDefaults: k.articleFooterDefaultsFromPreset(preset),
    footer: k.footerFromPreset(preset),
  }
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value))

export function isSiteAccount(k: AdminKernel, accountID: string) {
  return k.RULE_PACKS[accountID]?.templateId === 'foodtalks-site'
}

interface SaveTarget {
  id: string
  name: string
  description: string
  baseline_id?: string
  migration_confirmed?: boolean
}

/** 存一条规则（新建、改、确认基线都走这里），回服务端最新的规则总表。 */
export function saveRule(
  k: AdminKernel,
  doc: RulesDoc,
  target: SaveTarget,
  source: RulePreset | null,
  working: Working,
  accountID: string,
): Promise<RulesDoc> {
  let configDoc = k.buildRuleConfigDocument(working.config, { name: target.name, description: target.description })
  const oldConfig = source?.config ?? {}
  configDoc.modules.asset_library = clone(working.assets ?? oldConfig.modules?.asset_library ?? k.defaultAssetLibraryData())
  configDoc.modules.bottom_blocks = clone(working.bottomBlocks ?? oldConfig.modules?.bottom_blocks ?? { schema_version: 2, enabled: false, presets: [] })
  const articleFooterDefaults = working.articleFooterDefaults ?? oldConfig.modules?.article_footer_defaults ?? k.articleFooterDefaultsSeedForAccount(accountID)
  if (articleFooterDefaults) configDoc.modules.article_footer_defaults = clone(articleFooterDefaults)
  configDoc = k.preserveUneditableRuleConfig(configDoc, oldConfig)
  if (isSiteAccount(k, accountID)) configDoc.modules.fbif_footer = clone(working.footer ?? k.defaultFooterData())
  const persisted = doc.presets.find(p => p.id === target.id)
  const revision = Number(persisted?.version)
  return api<RulesDoc>('api/rules/admin/presets', {
    method: 'POST',
    json: {
      id: target.id,
      name: target.name,
      description: target.description,
      baseline_id: target.baseline_id || source?.baseline_id,
      migration_confirmed: target.migration_confirmed === true,
      base_revision: Number.isInteger(revision) && revision >= 0 ? revision : 0,
      config: k.serverRuleConfigDocument(configDoc),
      behavior: working.behavior,
    },
  })
}

/** 每个账号现在用哪条规则。 */
export function accountBindings(k: AdminKernel, doc: RulesDoc) {
  const byID = new Map(doc.accounts.map(account => [account.id, account]))
  return k.listRulePacks().map(pack => ({
    pack,
    activeID: byID.get(pack.id)?.active_id || pack.defaultPresetId || 'default',
  }))
}

/** 规则总表：读一次，改完换成服务端回的新表。 */
export function useRulesDoc() {
  const [doc, setDoc] = useState<RulesDoc | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const next = await fetchRulesDoc()
      setDoc(next)
      return next
    } catch (e) {
      setError((e as Error).message || '规则没读出来')
      return null
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
  return { doc, setDoc, error, loading, reload }
}

/**
 * 一个账号的规则编辑：选哪条、正在改的内容、几处没存、存并应用、复制、应用、删、确认基线。
 * 排版规则页和素材库页共用（素材库就是这条规则里的 asset_library）。
 */
export function useRuleSession(k: AdminKernel, doc: RulesDoc, setDoc: (doc: RulesDoc) => void, accountID: string) {
  const pack: RulePack | undefined = k.RULE_PACKS[accountID]
  const [selectedID, setSelectedID] = useState(() => k.presetForAccount(doc, accountID)?.id ?? '')
  const [draft, setDraft] = useState<RulePreset | null>(null)
  const selected = useMemo<RulePreset | null>(
    () =>
      doc.presets.find(p => p.id === selectedID) ||
      (draft && draft.id === selectedID ? draft : null) ||
      k.presetForAccount(doc, accountID),
    [doc, draft, selectedID, k, accountID],
  )
  const [working, setWorking] = useState<Working>(() => workingFrom(k, selected, accountID))
  const [busy, setBusy] = useState(false)

  // 离开页面、换账号都让还没回来的保存作废（红线 25 latest-wins）：已经写进去的照旧，后面的绑定账号不再发
  const epoch = useRef(0)
  useEffect(() => () => void epoch.current++, [])

  // 换账号：回到这个账号正在用的规则
  const lastAccount = useRef(accountID)
  useEffect(() => {
    if (lastAccount.current === accountID) return
    lastAccount.current = accountID
    epoch.current++
    const next = k.presetForAccount(doc, accountID)
    setDraft(null)
    setSelectedID(next?.id ?? '')
    setWorking(workingFrom(k, next, accountID))
  }, [accountID, doc, k])

  const bindings = useMemo(() => accountBindings(k, doc), [k, doc])
  const activeID = bindings.find(b => b.pack.id === accountID)?.activeID ?? ''
  const presets = useMemo(() => {
    const list = k.compatibleRulePresets(doc.presets, pack?.templateId)
    return draft && !doc.presets.some(p => p.id === draft.id) ? [...list, draft] : list
  }, [k, doc, pack, draft])
  const isDraft = !!draft && draft.id === selectedID
  const migration = selected?.migration_required === true

  const dirty = k.adminDirtyCount({
    draftPreset: draft,
    selectedID,
    selected: selected ?? {},
    workingName: working.name,
    workingDescription: working.description,
    workingConfig: working.config,
    workingBehavior: working.behavior,
    workingAssets: working.assets,
    workingBottomBlocks: working.bottomBlocks,
    workingArticleFooterDefaults: working.articleFooterDefaults,
    workingFooter: working.footer,
    isFtDefault: isSiteAccount(k, accountID),
    accountID,
  })

  const update = useCallback((patch: Partial<Working>) => setWorking(prev => ({ ...prev, ...patch })), [])

  const adopt = (nextDoc: RulesDoc, id: string | null) => {
    const preset = id ? nextDoc.presets.find(p => p.id === id) ?? null : k.presetForAccount(nextDoc, accountID)
    setDoc(nextDoc)
    setDraft(null)
    setSelectedID(preset?.id ?? '')
    setWorking(workingFrom(k, preset, accountID))
  }

  const run = async (action: (live: () => boolean) => Promise<void>) => {
    if (busy) return
    const mine = epoch.current
    setBusy(true)
    try {
      await action(() => epoch.current === mine)
    } finally {
      setBusy(false)
    }
  }

  /** 换看另一条规则（不改账号正在用的）。 */
  const select = (id: string) => {
    const preset = doc.presets.find(p => p.id === id) || (draft && draft.id === id ? draft : null)
    setSelectedID(id)
    setWorking(workingFrom(k, preset, accountID))
  }

  /** 照当前规则的基线起一条新规则草稿，存了才算数。 */
  const createDraft = () => {
    const seed = k.baselinePresetForNewRule(doc, selected)
    const name = k.uniqueClientRuleName('新规则', doc)
    const next: RulePreset = {
      id: k.uniqueClientRuleID(name, doc),
      name,
      description: '',
      baseline_id: selected?.baseline_id,
      channel: pack?.channel,
      rule_family: pack?.templateId,
      config: seed?.config ?? {},
      behavior: k.normalizeRuleBehaviorForRule(seed?.behavior ?? {}, { ...(seed ?? {}), rule_account_id: accountID }),
    }
    const baseline = seed ?? next
    setDraft(next)
    setSelectedID(next.id)
    setWorking({
      ...workingFrom(k, baseline, accountID),
      name: next.name,
      description: '',
      config: k.normalizeRuleConfig(next.config),
      behavior: next.behavior,
    })
  }

  const finish = async (nextDoc: RulesDoc, id: string, live: () => boolean) => {
    // 规则已经存进去了，编辑器要知道；只是不再替已经离开的人绑定账号
    if (!live()) return emitRulesChanged({ accountID })
    const bound = await bindRule(k, nextDoc, id, accountID)
    emitRulesChanged({ accountID })
    const fresh = await fetchRulesDoc().catch(() => bound)
    if (live()) adopt(fresh, id)
  }

  /** 存并应用到这个账号（素材库页也走这里）。 */
  const saveAndApply = () =>
    run(async live => {
      if (!selected) throw new Error('没有可保存的规则')
      const saved = await saveRule(
        k,
        doc,
        { id: selected.id, name: working.name.trim() || selected.name || '未命名规则', description: working.description.trim(), baseline_id: selected.baseline_id },
        isDraft ? draft : doc.presets.find(p => p.id === selected.id) ?? null,
        working,
        accountID,
      )
      await finish(saved, selected.id, live)
    })

  /** 历史规则没有基线：先确认基线，确认后才能改。 */
  const confirmBaseline = (baselineID: string) =>
    run(async live => {
      if (!selected) return
      const saved = await saveRule(
        k,
        doc,
        { id: selected.id, name: selected.name, description: selected.description || '', baseline_id: baselineID, migration_confirmed: true },
        selected,
        working,
        accountID,
      )
      const fresh = await fetchRulesDoc().catch(() => saved)
      if (!live()) return
      setDoc(fresh)
      const preset = fresh.presets.find(p => p.id === selected.id) ?? null
      setWorking(workingFrom(k, preset, accountID))
    })

  /** 把正在改的内容另存成一条新规则，并让这个账号用它。 */
  const saveAsNew = () =>
    run(async live => {
      const name = k.uniqueClientRuleName(working.name.trim() || '新规则', doc)
      const id = k.uniqueClientRuleID(name, doc)
      const source = isDraft ? draft : doc.presets.find(p => p.id === selectedID) ?? null
      const saved = await saveRule(k, doc, { id, name, description: working.description.trim(), baseline_id: selected?.baseline_id }, source, working, accountID)
      await finish(saved, id, live)
    })

  /** 让这个账号改用正在看的这条规则。 */
  const applySelected = () =>
    run(async live => {
      if (isDraft) throw new Error('新规则需要先保存')
      await finish(doc, selectedID, live)
    })

  /** 删掉正在看的规则；草稿直接丢掉。 */
  const remove = () =>
    run(async live => {
      if (isDraft) {
        adopt(doc, null)
        return
      }
      const next = await deleteRule(selectedID)
      emitRulesChanged({})
      if (live()) adopt(next, null)
    })

  /** 丢掉没存的改动。 */
  const discard = () => {
    if (isDraft) adopt(doc, null)
    else setWorking(workingFrom(k, selected, accountID))
  }

  return {
    pack,
    selected,
    selectedID,
    presets,
    bindings,
    activeID,
    isDraft,
    migration,
    working,
    update,
    dirty,
    busy,
    select,
    createDraft,
    saveAndApply,
    confirmBaseline,
    saveAsNew,
    applySelected,
    remove,
    discard,
  }
}

export type RuleSession = ReturnType<typeof useRuleSession>
