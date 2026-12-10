import { useCallback, useEffect, useState } from 'react'
import { Button, Select, Table, Tag, openToast } from 'lark-design'
import { AdminShellPage } from './AdminShellPage'
import { RotateCw } from 'lucide-react'
import { api } from '../lib/api'
import { EmptyState, NameAvatar, PageState, errorText } from './common'

// 权限管理：登录过本工具的账号，超级管理员给别人开或收回管理员。

interface AccessUser {
  id: string
  name?: string
  avatar_url?: string
  auth_mode?: string
  role?: string
}

const ROLE_OPTIONS = [
  { value: 'user', label: '普通成员' },
  { value: 'admin', label: '管理员' },
]

export function AccessPage() {
  const [users, setUsers] = useState<AccessUser[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [savingID, setSavingID] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const payload = await api<{ users?: AccessUser[] }>('api/rules/admin/access-users', { cache: 'no-store' })
      setUsers(Array.isArray(payload?.users) ? payload.users : [])
      setError('')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const updateRole = async (user: AccessUser, role: string) => {
    setSavingID(user.id)
    try {
      const payload = await api<{ user?: AccessUser }>(`api/rules/admin/access-users/${encodeURIComponent(user.id)}`, { method: 'PUT', json: { role } })
      setUsers(prev => prev.map(u => (u.id === user.id ? payload?.user || { ...u, role } : u)))
      openToast(`${user.name || '这个账号'}现在是${role === 'admin' ? '管理员' : '普通成员'}`, { type: 'success' })
    } catch (e) {
      openToast(errorText(e), { type: 'error' })
    } finally {
      setSavingID('')
    }
  }

  return (
    <AdminShellPage
      extra={
        <Button icon={<RotateCw />} loading={loading && users.length > 0} onClick={() => void load()}>
          刷新账号
        </Button>
      }
    >
      <PageState loading={loading && !users.length} error={error} onRetry={() => void load()}>
        {users.length ? (
          <Table<AccessUser>
            rowKey="id"
            data={users}
            columns={[
              {
                key: 'name',
                title: '账号',
                render: (_, user) => (
                  <span className="admin-account-cell">
                    <NameAvatar size={28} src={user.avatar_url} name={user.name} />
                    <span>{user.name || '未命名用户'}</span>
                  </span>
                ),
              },
              {
                key: 'mode',
                title: '登录方式',
                width: 160,
                render: (_, user) => (user.auth_mode === 'feishu' ? <Tag color="blue">飞书登录</Tag> : <Tag color="neutral">账号登录</Tag>),
              },
              {
                key: 'role',
                title: '后台角色',
                width: 200,
                render: (_, user) =>
                  user.role === 'super_admin' ? (
                    <Tag color="violet">超级管理员</Tag>
                  ) : (
                    <Select
                      className="admin-role-select"
                      value={user.role === 'admin' ? 'admin' : 'user'}
                      disabled={savingID !== ''}
                      options={ROLE_OPTIONS}
                      onChange={role => void updateRole(user, role)}
                    />
                  ),
              },
            ]}
          />
        ) : (
          <EmptyState description="还没有其他账号登录过。让对方先登录一次，就会出现在这里。" />
        )}
      </PageState>
    </AdminShellPage>
  )
}
