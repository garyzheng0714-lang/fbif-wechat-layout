import { useState } from 'react'
import { Button, Card, Collapse, Icons, ListItem, Loading, Notice, Tag } from 'lark-design'
import type { CheckIssue, CheckState } from './kernel'

export interface CheckCardActions {
  retry(): void
  fixAll(): void
  fix(index: number): void
  undo(index: number): void
  show(kind: 'fixes' | 'issues' | 'notes', index: number): void
  setNotesOpen(open: boolean): void
}

// 「AI 校对」卡（红线 49）：公众号与 FoodTalks 网站编辑器共用。排好自动查，点整行滚动高亮正文对应句，点右侧「改正」一键改掉并支持「撤销」。
export function CheckCard({
  actions,
  check,
  blockNotice,
  hideWhenClean = false,
  hideTitle = false,
}: {
  actions: CheckCardActions
  check: CheckState
  blockNotice?: string
  /** FoodTalks 编辑器按需出现：无错字、无风险、无待核且不在检查/报错态时直接隐藏，不占左栏空间。 */
  hideWhenClean?: boolean
  /** 手机端底部抽屉已自带「AI 校对」标题，卡片内部不再重复输出同一行标题。 */
  hideTitle?: boolean
}) {
  const [notesOpen, setNotesOpen] = useState(false)
  const working = check.status === 'checking' || check.status === 'verifying'
  const hasFindings = check.fixes.length > 0 || check.issues.length > 0 || check.notes.length > 0 || !!blockNotice
  if (hideWhenClean && !working && check.status !== 'failed' && !hasFindings) {
    return null
  }
  const clean = check.status === 'done' && !check.fixes.length && !check.issues.length
  const showHead = !hideTitle || working || check.status === 'failed' || clean || (!working && check.openCount > 1)
  return (
    <Card className="ed-check" role="region" aria-label="AI 校对" aria-live="polite">
      {showHead && (
        <div className="ed-card-head">
          {!hideTitle && <span className="ed-card-title">AI 校对</span>}
          {working && <Loading size="sm" direction="horizontal" tip={check.status === 'verifying' ? '正在复核改法' : '正在通读全文，约 3 分钟'} />}
          {check.status === 'failed' && (
            <Button size="sm" variant="outlined" onClick={actions.retry}>
              重试
            </Button>
          )}
          {clean && (
            <Tag color="success" icon={<Icons.CircleCheck />}>
              没发现错误
            </Tag>
          )}
          {!working && check.openCount > 1 && (
            <Button size="sm" variant="filled" color="primary" disabled={check.busy} onClick={actions.fixAll}>
              全部改正
            </Button>
          )}
        </div>
      )}
      {blockNotice && <Notice type="error" title={blockNotice} />}
      {check.status === 'failed' && <div className="ed-check-error">{check.error}</div>}
      {check.fixes.map((fix, i) => (
        <div className={fix.done ? 'ed-check-row is-done' : 'ed-check-row'} key={`f${i}`}>
          <ListItem
            title={
              <span className="ed-check-fix">
                <span className="ed-check-wrong">{fix.wrong}</span>
                <Icons.ArrowRight className="ed-check-arrow" aria-label="应为" />
                {fix.correct}
              </span>
            }
            description={<Evidence text={fix.evidence} mark={fix.wrong} />}
            onClick={() => actions.show('fixes', i)}
          />
          {fix.done ? (
            <Button size="sm" variant="outlined" disabled={check.busy} onClick={() => actions.undo(i)}>
              撤销
            </Button>
          ) : (
            fix.fixable && (
              <Button size="sm" variant="outlined" color="primary" disabled={check.busy} onClick={() => actions.fix(i)}>
                改正
              </Button>
            )
          )}
        </div>
      ))}
      {check.issues.map((issue, i) => (
        <IssueRow key={`i${i}`} issue={issue} onShow={() => actions.show('issues', i)} />
      ))}
      {check.notes.length > 0 && (
        <Collapse
          className="ed-check-notes"
          activeKeys={notesOpen ? ['notes'] : []}
          onChange={keys => {
            const open = keys.includes('notes')
            setNotesOpen(open)
            actions.setNotesOpen(open)
          }}
          items={[
            {
              key: 'notes',
              header: `待核 ${check.notes.length} 条`,
              content: check.notes.map((note, i) => <IssueRow key={`n${i}`} issue={note} onShow={() => actions.show('notes', i)} />),
            },
          ]}
        />
      )}
    </Card>
  )
}

function IssueRow({ issue, onShow }: { issue: CheckIssue; onShow: () => void }) {
  return (
    <div className="ed-check-row">
      <ListItem
        title={
          <span className="ed-check-fix">
            {issue.block && (
              <Tag color="error" size="sm">
                阻断
              </Tag>
            )}
            {issue.reason}
          </span>
        }
        description={issue.evidence}
        onClick={onShow}
      />
    </div>
  )
}

// 原文那句里把错的字标出来。
function Evidence({ text, mark }: { text: string; mark: string }) {
  const at = mark ? text.indexOf(mark) : -1
  if (at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <mark className="ed-check-mark">{mark}</mark>
      {text.slice(at + mark.length)}
    </>
  )
}
