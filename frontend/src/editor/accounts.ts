import { sitePath } from '../lib/kernel'
import type { RulePack } from '../lib/kernel-bridge'
import { accountParam } from '../lib/route'
import type { Channel, EditorKernel } from './kernel'

// 编辑器的账号：开页先用哪个账号、账号开错了编辑器去哪、导入卡第一行的账号菜单（红线 2：单层）。
// 账号本身只在内核 rule-packs/registry.js（Go 的 account_catalog.go 生成）。

/** 本机记住上次用的账号。 */
export const ACCOUNT_STORAGE_KEY = 'active_rule_pack'

type AccountKernel = Pick<EditorKernel, 'parsePath' | 'buildPath' | 'getRulePack' | 'getRulePackByPath'>

function readStoredAccountID(storage: Storage | null | undefined): string {
  try {
    return (storage && storage.getItem(ACCOUNT_STORAGE_KEY)) || ''
  } catch {
    return ''
  }
}

/** 开页用哪个账号：地址里写了就用地址的，FoodTalks 编辑器认不出的账号回落渠道默认；地址没写看 ?account=（更老的 ?rule_pack=），再看本机记的；都认不出用默认账号。 */
export function resolveInitialRulePackID({
  k,
  locationLike,
  storage,
  useChannelDefaultPath = false,
}: {
  k: AccountKernel
  locationLike?: { pathname?: string; search?: string }
  storage?: Storage | null
  useChannelDefaultPath?: boolean
}): string {
  const loc = locationLike || globalThis.location || { pathname: '', search: '' }
  const parsed = k.parsePath(loc.pathname || '')
  if (parsed && parsed.packId) {
    return useChannelDefaultPath ? k.getRulePackByPath(loc.pathname || '').id : parsed.packId
  }
  if (parsed && parsed.channel && useChannelDefaultPath) {
    return k.getRulePackByPath(loc.pathname || '').id
  }
  const search = loc.search || ''
  const id = search ? accountParam(search) || new URLSearchParams(search).get('rule_pack') : readStoredAccountID(storage)
  return k.getRulePack(id || undefined).id
}

// 账号不属于本页渠道时（如 /mp/ft-default）返回它自己的编辑器地址：公众号页挂网站
// 账号没有网站样式、顶部信息和提示声明，看起来就是网站排版失效。
export function foreignChannelEditorPath(k: AccountKernel, pack: RulePack, pageChannel: Channel): string {
  if (pack.channel === pageChannel) return ''
  return k.buildPath(pack.channel, pack.id)
}

export interface AccountGroup {
  channel: Channel
  label: string
  items: { id: string; name: string; avatarUrl: string; active: boolean }[]
}

const CHANNEL_LABEL: Record<Channel, string> = { mp: '公众号', ft: 'FoodTalks' }
const CHANNEL_ORDER: Channel[] = ['mp', 'ft']

/** 账号菜单：只列顶层账号，按渠道分组（公众号在前、空组不出），组内照账号表的顺序；当前若在子版式上，把所属根账号标为 active；没头像的用 FBIF 头像。 */
export function buildAccountGroups(packs: RulePack[], activeId: string): AccountGroup[] {
  const list = packs || []
  const activePack = list.find(p => p.id === activeId)
  const rootActiveId = activePack?.parentAccountId || activeId
  return CHANNEL_ORDER.map(channel => ({
    channel,
    label: CHANNEL_LABEL[channel],
    items: list
      .filter(p => p.channel === channel && !p.parentAccountId)
      .map(p => ({ id: p.id, name: p.accountName, avatarUrl: p.avatarUrl || sitePath('fbif-avatar.webp'), active: p.id === rootActiveId })),
  })).filter(group => group.items.length)
}

/** 当前账号所在账号族的版式列表（根账号 + 其子版式）；单版式账号返回空数组。 */
export function accountVariantsFor(packs: RulePack[], current: RulePack | null | undefined): RulePack[] {
  if (!current) return []
  const list = packs || []
  const rootId = current.parentAccountId || current.id
  const root = list.find(p => p.id === rootId)
  const children = list.filter(p => p.parentAccountId === rootId)
  if (!root || children.length === 0) return []
  return [root, ...children]
}

// 微信公众号 logo（绿色对话气泡，#08A128）的 path。公众号渠道（mp）的账号头像统一用它，替代各账号
// 的 FB!F 占位图；FoodTalks 渠道仍用各自 avatarUrl。账号名已去掉「公众号」字样。
export const WECHAT_MP_PATH =
  'M512 0a512 512 0 0 1 512 512l-0.256 16A512 512 0 0 1 0 512l0.256-16A512 512 0 0 1 512 0z m132.224 429.184c-111.168 0-198.656 75.136-198.656 167.232 0 92.48 87.488 167.36 198.656 167.36 23.296 0 46.848-5.888 70.144-11.52l64.192 34.752-17.6-57.728c46.72-34.752 81.664-80.96 81.664-132.864 0-92.16-93.376-167.232-198.4-167.232zM416.448 256c-128.384 0-233.6 86.336-233.6 196.16 0 63.36 34.88 115.456 93.376 155.84l-23.36 69.44 81.728-40.64c29.184 5.632 52.736 11.52 81.728 11.52l10.88-0.256 10.88-0.768a164.736 164.736 0 0 1-7.168-48.192c0-100.736 87.552-182.464 198.656-182.464 7.488 0 14.912 0.64 22.464 1.28C631.936 324.928 531.264 256 416.512 256z m163.456 265.664c17.6 0 29.184 11.52 29.184 22.976 0 11.52-11.712 22.976-29.184 22.976-11.712 0-23.296-11.52-23.296-23.04 0-11.456 11.584-22.912 23.296-22.912z m128.576 0c17.472 0 29.184 11.52 29.184 22.976 0 11.52-11.968 22.976-29.184 22.976h-0.064c-11.648 0-23.232-11.52-23.232-23.04 0-11.456 11.584-22.912 23.296-22.912zM340.288 354.176c17.536 0 29.184 11.456 29.184 28.8 0 17.088-11.52 28.8-29.184 28.8-17.6 0-35.2-11.52-35.2-28.8 0-17.344 17.6-28.8 35.2-28.8z m163.52-0.128c17.536 0 29.184 11.52 29.184 28.8s-11.648 28.8-29.184 28.8c-17.664 0-35.2-11.52-35.2-28.8 0.32-17.28 17.856-28.8 35.2-28.8z'
