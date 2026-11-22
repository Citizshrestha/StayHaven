import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Mail, KeyRound, Clock, UserRound, CalendarDays } from 'lucide-react'
import { Badge, Bar, Collapse, Spinner, Stage, Window, type Act } from '../../../../../shared/animated-scenes'
import './orders.css'

// StayHaven staff password pages, left panel: the work inbox. The reset email
// lands at the top and pushes the list down, Sending with a spinner; the pill
// turns to Delivered on the same pill. After a hold the row closes the way it
// opened and resets while closed.
//
// Same ground, window and row grammar as the staff login's live orders, so the
// three staff pages read as one place. Real strings: the subject StayHaven
// sends, the one-hour life of the link.

type S = { open: boolean; sent: boolean }

const initial: S = { open: false, sent: false }

async function script(a: Act<S>) {
  await a.wait(900)
  a.mark('arrive')
  a.put({ open: true })
  await a.wait(1600)
  a.mark('delivered')
  a.put({ sent: true })
  await a.wait(3000)
  a.put({ open: false })
  await a.wait(700)
  await a.snap({ sent: false })
}

const FILLER = [170, 210, 150]

export function StaffRecovery() {
  return (
    <Stage<S> width={760} height={440} theme="dark" initial={initial} poster={{ open: true, sent: true }} script={script} className="so">
      {s => (
        <Window url="Work email · Inbox" className="so-win" sidebarWidth={168} sidebar={<Side />}>
          <div className="so-body">
            <div className="so-head">
              <div className="so-title">Inbox</div>
              <span className="so-station">
                <Mail size={12} strokeWidth={2} />
                Work email
              </span>
            </div>
            <div className="so-list">
              <Collapse open={s.open} reveal="drop">
                <Row
                  lead
                  item="Reset your StayHaven password"
                  from={<><KeyRound size={12} strokeWidth={2} />StayHaven</>}
                  detail={<><Clock size={12} strokeWidth={2} />Link works for 1 hour</>}
                  when="Just now"
                  status={
                    <Badge tone={s.sent ? 'success' : 'neutral'} className="so-badge" icon={<Mark done={s.sent} />}>
                      <Label done={s.sent} />
                    </Badge>
                  }
                />
              </Collapse>
              <Row
                item="Tonight's shift: front desk"
                from={<><UserRound size={12} strokeWidth={2} />Hotel admin</>}
                detail={<><CalendarDays size={12} strokeWidth={2} />Schedule</>}
                when="2 h ago"
                status={<Badge tone="neutral" className="so-badge so-badge--old" icon={<Mark done />}>Read</Badge>}
              />
              {FILLER.map((w, i) => (
                <div key={i} className="so-row so-row--filler">
                  <span className="so-lines">
                    <Bar w={w} h={8} r={4} tone={2} />
                    <Bar w={120} h={7} r={3.5} tone={1} />
                  </span>
                  <Bar w={60} h={18} r={9} tone={1} />
                  <Bar w={24} h={7} r={3.5} tone={1} />
                </div>
              ))}
            </div>
          </div>
        </Window>
      )}
    </Stage>
  )
}

// Spinner and dot share one 8px cell and crossfade, so the word never moves
function Mark({ done }: { done: boolean }) {
  return (
    <span className="so-mark" data-ready={done || undefined}>
      <Spinner size={8} />
      <i className="so-dot" />
    </span>
  )
}

// The pill keeps its left edge; only its right edge eases to the word showing
function Label({ done }: { done: boolean }) {
  const words = useRef<HTMLSpanElement[]>([])
  const [w, setW] = useState<number[]>([])
  useLayoutEffect(() => setW(words.current.map(e => e.offsetWidth)), [])
  const on = done ? 1 : 0
  const shrink = w.length === 2 && w[on]! < w[1 - on]!
  return (
    <span className="so-label" data-shrink={shrink || undefined} style={w.length ? { width: w[on] } : undefined}>
      {['Sending', 'Delivered'].map((t, i) => (
        <span key={t} ref={e => { if (e) words.current[i] = e }} className="so-word" data-on={i === on || undefined}>{t}</span>
      ))}
    </span>
  )
}

function Row({ lead, item, from, detail, when, status }: { lead?: boolean; item: string; from: ReactNode; detail: ReactNode; when: string; status: ReactNode }) {
  return (
    <div className="so-row" data-lead={lead || undefined}>
      <span className="so-lines">
        <span className="so-item">{item}</span>
        <span className="so-meta">
          <span className="so-meta__item">{from}</span>
          <span className="so-meta__item">{detail}</span>
          <span className="so-when">{when}</span>
        </span>
      </span>
      {status}
      <span className="so-time" />
    </div>
  )
}

function Side() {
  return (
    <nav className="so-side">
      {[56, 84, 60, 72, 48].map((w, i) => (
        <span key={i} className="so-nav" data-active={i === 0 || undefined}>
          <Bar w={12} h={12} r={3} tone={i === 0 ? 4 : 2} />
          <Bar w={w} h={6} tone={i === 0 ? 4 : 2} />
        </span>
      ))}
    </nav>
  )
}
