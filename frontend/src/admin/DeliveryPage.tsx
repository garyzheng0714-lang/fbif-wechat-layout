import { useCallback, useEffect, useState } from 'react'
import { Button, EntityPicker, Form, FormItem, Notice, PageSection, Select, Space, Switch, Tag, openToast, type EntityItem } from 'lark-design'
import { AdminShellPage } from './AdminShellPage'
import { RefreshCw, RotateCw, Save } from 'lucide-react'
import { api, ApiError } from '../lib/api'
import { PageState, errorText, useLeaveGuard } from './common'

// 发布链路：新任务的审核卡用哪个飞书应用发、发到哪些群、是否自动上线，以及三类负责人（都从审核群成员里选）。

interface Settings {
  app_profile_id: string
  chat_ids: string[]
  auto_publish: boolean
}

interface Chat {
  chat_id: string
  name?: string
  avatar?: string
  description?: string
  external?: boolean
}

interface Member {
  open_id: string
  name?: string
  avatar?: string
  department?: string
  job_title?: string
}

interface OwnerList {
  owners?: { open_id: string }[]
  stale?: boolean
}

const ROLES = [
  { key: 'distribution', title: '分发负责人', path: 'api/publish/delivery-settings/distribution-owners', read: (p: Json) => ({ owners: p.owners, stale: p.stale }), saved: (p: Json) => p.distribution_owners?.owners },
  { key: 'proofread', title: '校对负责人', path: 'api/publish/delivery-settings/proofread-owners', read: (p: Json) => p.proofread ?? {}, saved: (p: Json) => p.proofread_owners?.owners },
  { key: 'edit_report', title: '手改周报接收人', path: 'api/publish/delivery-settings/edit-report-owners', read: (p: Json) => p.edit_report ?? {}, saved: (p: Json) => p.edit_report_owners?.owners },
] as const
type RoleKey = (typeof ROLES)[number]['key']
type Owners = Record<RoleKey, string[]>
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any

const MAX_OWNERS = 10
const emptyOwners = (): Owners => ({ distribution: [], proofread: [], edit_report: [] })

function normalizeSettings(value?: Partial<Settings>): Settings {
  const ids = Array.isArray(value?.chat_ids) ? value.chat_ids : []
  return {
    app_profile_id: String(value?.app_profile_id || '').trim(),
    chat_ids: [...new Set(ids.map(id => String(id || '').trim()).filter(Boolean))],
    auto_publish: value?.auto_publish === true,
  }
}

const sameIDs = (a: string[], b: string[]) => a.length === b.length && a.every(id => b.includes(id))
const sameSettings = (a: Settings, b: Settings) => a.app_profile_id === b.app_profile_id && a.auto_publish === b.auto_publish && sameIDs(a.chat_ids, b.chat_ids)
const ownerIDs = (list: unknown): string[] => [...new Set((Array.isArray(list) ? list : []).map(o => String(o?.open_id || o || '').trim()).filter(Boolean))]

function chatsError(error: unknown) {
  if (error instanceof ApiError && error.status === 403) return '要用飞书账号登录才能读群列表'
  return errorText(error, '当前账号没有配置权限')
}

export function DeliveryPage() {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [settingsIssue, setSettingsIssue] = useState('')
  const [chatsIssue, setChatsIssue] = useState('')
  const [ownersIssue, setOwnersIssue] = useState('')
  const [apps, setApps] = useState<{ id: string; name?: string }[]>([])
  const [chats, setChats] = useState<Chat[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [settings, setSettings] = useState(normalizeSettings())
  const [savedSettings, setSavedSettings] = useState(normalizeSettings())
  const [owners, setOwners] = useState<Owners>(emptyOwners)
  const [savedOwners, setSavedOwners] = useState<Owners>(emptyOwners)
  const [stale, setStale] = useState<Partial<Record<RoleKey, boolean>>>({})

  const load = useCallback(async () => {
    setLoading(true)
    const [delivery, chatList, ownerPayload] = await Promise.allSettled([
      api<{ apps?: { id: string; name?: string }[]; settings?: Settings }>('api/publish/delivery-settings', { cache: 'no-store' }),
      api<{ chats?: Chat[] }>('api/feishu/chats', { cache: 'no-store' }),
      api<Json>('api/publish/delivery-settings/distribution-owners', { cache: 'no-store' }),
    ])
    if (delivery.status === 'fulfilled') {
      setApps(delivery.value?.apps ?? [])
      setSettings(normalizeSettings(delivery.value?.settings))
      setSavedSettings(normalizeSettings(delivery.value?.settings))
      setSettingsIssue('')
    } else setSettingsIssue(errorText(delivery.reason, '当前账号没有配置权限'))
    if (chatList.status === 'fulfilled') {
      setChats(chatList.value?.chats ?? [])
      setChatsIssue('')
    } else setChatsIssue(chatsError(chatList.reason))
    if (ownerPayload.status === 'fulfilled') {
      const p = ownerPayload.value ?? {}
      const nextSaved = emptyOwners()
      const nextStale: Partial<Record<RoleKey, boolean>> = {}
      for (const role of ROLES) {
        const current = role.read(p) as OwnerList
        nextStale[role.key] = current.stale === true
        nextSaved[role.key] = current.stale === true ? [] : ownerIDs(current.owners)
      }
      setMembers(Array.isArray(p.candidates) ? p.candidates : [])
      setStale(nextStale)
      setSavedOwners(nextSaved)
      setOwners(nextSaved)
      setOwnersIssue(p.candidates_error ? `读不到审核群成员：${p.candidates_error}` : '')
    } else setOwnersIssue(errorText(ownerPayload.reason, '当前账号没有配置权限'))
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const roleDirty = (key: RoleKey) => !ownersIssue && !sameIDs(owners[key], savedOwners[key])
  const settingsDirty = !sameSettings(settings, savedSettings)
  const dirtyCount = (settingsDirty ? 1 : 0) + ROLES.filter(r => roleDirty(r.key)).length
  useLeaveGuard(dirtyCount)

  const appAvailable = apps.some(app => String(app.id || '').trim() === settings.app_profile_id)
  const chatIDs = new Set(chats.map(c => String(c.chat_id || '').trim()))
  const reuseSavedChats = !!chatsIssue && savedSettings.chat_ids.length > 0 && sameIDs(settings.chat_ids, savedSettings.chat_ids)
  const selectedChats = reuseSavedChats ? savedSettings.chat_ids : settings.chat_ids.filter(id => chatIDs.has(id))
  const canSave = !loading && !saving && !settingsIssue && !(chatsIssue && !reuseSavedChats) && appAvailable && selectedChats.length > 0 && dirtyCount > 0

  const save = async () => {
    if (!canSave) return
    setSaving(true)
    try {
      if (settingsDirty) {
        const payload = await api<{ settings?: Settings }>('api/publish/delivery-settings', { method: 'PUT', json: settings })
        const next = normalizeSettings(payload?.settings || settings)
        setSettings(next)
        setSavedSettings(next)
      }
      for (const role of ROLES) {
        if (!roleDirty(role.key)) continue
        const payload = await api<Json>(role.path, { method: 'PUT', json: { open_ids: owners[role.key] } })
        const ids = ownerIDs(role.saved(payload))
        setSavedOwners(prev => ({ ...prev, [role.key]: ids }))
        setOwners(prev => ({ ...prev, [role.key]: ids }))
        setStale(prev => ({ ...prev, [role.key]: false }))
      }
      openToast('已保存，新任务按现在的设置走', { type: 'success' })
    } catch (e) {
      openToast(errorText(e, '当前账号没有配置权限'), { type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const chatItems: EntityItem[] = chats.map(c => ({
    value: c.chat_id,
    name: c.name || c.chat_id || '未命名群',
    avatar: c.avatar,
    description: c.description,
    tag: c.external ? { label: '外部群', color: 'orange' } : undefined,
  }))
  for (const id of settings.chat_ids) if (!chatIDs.has(id)) chatItems.push({ value: id, name: id, description: '群列表里没有这个群' })

  const memberItems: EntityItem[] = members.map(m => ({
    value: m.open_id,
    name: m.name || '未命名成员',
    avatar: m.avatar,
    description: [m.department, m.job_title].filter(Boolean).join(' / ') || undefined,
  }))

  const pickOwners = (key: RoleKey, ids: string[]) => {
    if (ids.length > MAX_OWNERS) openToast(`最多选 ${MAX_OWNERS} 人`, { type: 'warning' })
    setOwners(prev => ({ ...prev, [key]: ids.slice(0, MAX_OWNERS) }))
  }

  const retry = (
    <Button size="sm" icon={<RotateCw />} onClick={() => void load()}>
      重新读取
    </Button>
  )

  return (
    <AdminShellPage
      extra={
        <Space size={8} align="center">
          {dirtyCount > 0 && <Tag color="warning">{dirtyCount} 处没保存</Tag>}
          <Button variant="filled" color="primary" icon={<Save />} loading={saving} disabled={!canSave} onClick={() => void save()}>
            保存
          </Button>
        </Space>
      }
    >
      <PageState loading={loading && !apps.length && !settingsIssue} error={settingsIssue} onRetry={() => void load()}>
        <div className="admin-stack admin-column">
          <PageSection title="审核卡" variant="plain">
            <Form layout="horizontal" labelWidth={128} className="admin-param-form">
              <FormItem label="推送应用" help={!apps.length ? '服务器未配置推送应用' : !appAvailable ? '请选择推送应用' : undefined}>
                <Select
                  placeholder="选择推送应用"
                  disabled={saving || !apps.length}
                  value={appAvailable ? settings.app_profile_id : undefined}
                  onChange={id => setSettings(prev => normalizeSettings({ ...prev, app_profile_id: id }))}
                  options={apps.map(app => ({ value: app.id, label: app.name || app.id }))}
                />
              </FormItem>
              <FormItem label="审核群" help={!chatsIssue && chats.length > 0 && !selectedChats.length ? '至少选一个审核群' : undefined}>
                <div className="admin-stack admin-stack--tight">
                  <div className="admin-inline admin-inline--grow">
                    <EntityPicker
                      kind="chat"
                      multiple
                      placeholder="搜索或选择审核群"
                      disabled={saving || (!!chatsIssue && !reuseSavedChats)}
                      loading={loading}
                      items={chatItems}
                      value={settings.chat_ids}
                      onChange={ids => setSettings(prev => normalizeSettings({ ...prev, chat_ids: ids }))}
                    />
                    <Button icon={<RefreshCw />} loading={loading} onClick={() => void load()}>
                      更新群列表
                    </Button>
                  </div>
                  {chatsIssue && (
                    <Notice type={reuseSavedChats ? 'warning' : 'error'} title={chatsIssue}>
                      {reuseSavedChats ? '保存后仍用已保存的审核群' : undefined}
                    </Notice>
                  )}
                  {!chatsIssue && !chats.length && <Notice type="info" title="没有可选的审核群，先让当前飞书账号加入目标群" />}
                </div>
              </FormItem>
              <FormItem label="自动发布" help="打开后新同步过来的文章直接上线，群里照样发卡片，也能从卡片下线">
                <Switch aria-label="自动发布" disabled={saving} checked={settings.auto_publish} onChange={on => setSettings(prev => ({ ...prev, auto_publish: on }))} />
              </FormItem>
            </Form>
          </PageSection>
          <PageSection title="负责人" variant="plain">
            <Form layout="horizontal" labelWidth={128} className="admin-param-form">
              {/* 空标签占住标签那一列：提示和上面审核群的提示、下面的选人框同一条左边线 */}
              {ownersIssue && (
                <FormItem label="">
                  <Notice type="error" title={ownersIssue} action={retry} />
                </FormItem>
              )}
              {ROLES.map(role => (
                <FormItem key={role.key} label={role.title} help={stale[role.key] ? '换了推送应用，原来选的人收不到提醒，请重新选' : undefined}>
                  <EntityPicker
                    kind="person"
                    multiple
                    disabled={saving || !!ownersIssue}
                    loading={loading}
                    items={memberItems}
                    value={owners[role.key]}
                    onChange={ids => pickOwners(role.key, ids)}
                  />
                </FormItem>
              ))}
            </Form>
          </PageSection>
        </div>
      </PageState>
    </AdminShellPage>
  )
}
