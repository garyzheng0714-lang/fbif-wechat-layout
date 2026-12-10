import { useState } from 'react'
import { ArrowRight, CircleCheck } from 'lucide-react'
import { Button, Card, Collapse, ListItem, Loading, Tag } from 'lark-design'
import type { EditorController } from './controller'
import type { CheckIssue, CheckState } from './kernel'

// 「AI 校对」卡（红线 49）：排好自动查，点一条在预览里标出来；改法要人点，不自动套用。
export function CheckCard({ ctl, check }: { ctl: EditorController; check: CheckState }) {
  const [notesOpen, setNotesOpen] = useState(false)
  const working = check.status === 'checking' || check.status === 'verifying'
  const clean = check.status === 'done' && !check.fixes.length && !check.issues.length
  return (
    <Card className="ed-check" role="region" aria-label="AI 校对" aria-live="polite">
      <div className="ed-card-head">
        <span className="ed-card-title">AI 校对</span>
        {working && <Loading size="sm" direction="horizontal" tip={check.status === 'verifying' ? '正在复核改法' : '正在通读全文，约 3 分钟'} />}
        {check.status === 'failed' && (
          <Button size="sm" variant="outlined" onClick={ctl.check.retry}>
            重试
          </Button>
        )}
        {clean && (
          <Tag color="success" icon={<CircleCheck />}>
            没发现错误
          </Tag>
        )}
        {!working && check.openCount > 1 && (
          <Button size="sm" variant="filled" color="primary" disabled={check.busy} onClick={ctl.check.fixAll}>
            全部改正
          </Button>
        )}
      </div>
      {check.status === 'failed' && <div className="ed-check-error">{check.error}</div>}
      {check.fixes.map((fix, i) => (
        <div className={fix.done ? 'ed-check-row is-done' : 'ed-check-row'} key={`f${i}`}>
          <ListItem
            title={
              <span className="ed-check-fix">
                <span className="ed-check-wrong">{fix.wrong}</span>
                <ArrowRight className="ed-check-arrow" aria-label="应为" />
                {fix.correct}
              </span>
            }
            description={<Evidence text={fix.evidence} mark={fix.wrong} />}
            onClick={() => ctl.check.show('fixes', i)}
          />
          {fix.done ? (
            <Button size="sm" variant="outlined" disabled={check.busy} onClick={() => ctl.check.undo(i)}>
              撤销
            </Button>
          ) : (
            fix.fixable && (
              <Button size="sm" variant="outlined" color="primary" disabled={check.busy} onClick={() => ctl.check.fix(i)}>
                改正
              </Button>
            )
          )}
        </div>
      ))}
      {check.issues.map((issue, i) => (
        <IssueRow key={`i${i}`} issue={issue} onShow={() => ctl.check.show('issues', i)} />
      ))}
      {check.notes.length > 0 && (
        <Collapse
          className="ed-check-notes"
          activeKeys={notesOpen ? ['notes'] : []}
          onChange={keys => {
            const open = keys.includes('notes')
            setNotesOpen(open)
            ctl.check.setNotesOpen(open)
          }}
          items={[
            {
              key: 'notes',
              header: `待核 ${check.notes.length} 条`,
              content: check.notes.map((note, i) => <IssueRow key={`n${i}`} issue={note} onShow={() => ctl.check.show('notes', i)} />),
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
