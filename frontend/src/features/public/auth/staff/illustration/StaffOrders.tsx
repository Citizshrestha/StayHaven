import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { BedDouble, Receipt, UtensilsCrossed, Armchair } from 'lucide-react'
import { Badge, Bar, Collapse, Count, Spinner, Stage, Window, type Act } from '../../../../../shared/animated-scenes'
import './orders.css'

// StayHaven staff login, left panel: a hotel's live orders. A room-service
// order lands at the top and pushes the list down, Preparing with a spinner;
// its minutes roll; the pill turns to Ready on the same pill. After a hold
// the row closes the way it opened and resets while closed.
//
// Copied from examples/dark-hero: depth from surface steps on a dark ground,
// one lit color (the brand teal, once, on the new row), the status changing
// on its own pill. The ground is the panel's own, so the stage is clear.
//
// Real strings: the board title, the station, the new order with its room,
// ticket, status and time, and the order before it.

type S = { open: boolean; ready: boolean; t: number }

const initial: S = { open: false, ready: false, t: 0 }

async function script(a: Act<S>) {
  await a.wait(900)
  a.mark('order')
  a.put({ open: true })
  for (let t = 1; t <= 3; t++) {
    await a.wait(700)
    a.put({ t: t * 3 })
  }
  await a.wait(400)
  a.mark('ready')
  a.put({ ready: true, t: 9 })
  await a.wait(2600)
  // The row leaves the way it came; status and timer reset while it's closed
  a.put({ open: false })
  await a.wait(700)
  await a.snap({ ready: false, t: 0 })
}

const FILLER = [180, 150, 200]

export function StaffOrders() {
  return (
    <Stage<S> width={760} height={440} theme="dark" initial={initial} poster={{ open: true, ready: true, t: 9 }} script={script} className="so">
      {s => (
        <Window url="stay-haven-eight.vercel.app/kitchen-dashboard" className="so-win" sidebarWidth={168} sidebar={<Side />}>
          <div className="so-body">
            <div className="so-head">
              <div className="so-title">Live orders</div>
              <span className="so-station">
                <UtensilsCrossed size={12} strokeWidth={2} />
                Kitchen
              </span>
            </div>
            <div className="so-list">
              <Collapse open={s.open} reveal="drop">
                <Row
                  lead
                  item="Chicken momo ×2"
                  place={<><BedDouble size={12} strokeWidth={2} />Room 204</>}
                  ticket="#1042"
                  when="Just now"
                  status={
                    <Badge tone={s.ready ? 'success' : 'neutral'} className="so-badge" icon={<Mark ready={s.ready} />}>
                      <Label ready={s.ready} />
                    </Badge>
                  }
                  time={<Count value={s.t} format={n => `${Math.round(n)}m`} />}
                />
              </Collapse>
              <Row
                item="Dal bhat thali"
                place={<><Armchair size={12} strokeWidth={2} />Table 6</>}
                ticket="#1041"
                when="8 min ago"
                status={<Badge tone="neutral" className="so-badge so-badge--old" icon={<Mark ready />}>Served</Badge>}
                time="14m"
              />
              {FILLER.map((w, i) => (
                <div key={i} className="so-row so-row--filler">
                  <span className="so-lines">
                    <Bar w={w} h={8} r={4} tone={2} />
                    <Bar w={110} h={7} r={3.5} tone={1} />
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
function Mark({ ready }: { ready: boolean }) {
  return (
    <span className="so-mark" data-ready={ready || undefined}>
      <Spinner size={8} />
      <i className="so-dot" />
    </span>
  )
}

// The pill keeps its left edge; only its right edge eases to the word showing.
// Getting shorter, the old word fades before the edge reaches it.
function Label({ ready }: { ready: boolean }) {
  const words = useRef<HTMLSpanElement[]>([])
  const [w, setW] = useState<number[]>([])
  useLayoutEffect(() => setW(words.current.map(e => e.offsetWidth)), [])
  const on = ready ? 1 : 0
  const shrink = w.length === 2 && w[on]! < w[1 - on]!
  return (
    <span className="so-label" data-shrink={shrink || undefined} style={w.length ? { width: w[on] } : undefined}>
      {['Preparing', 'Ready'].map((t, i) => (
        <span key={t} ref={e => { if (e) words.current[i] = e }} className="so-word" data-on={i === on || undefined}>{t}</span>
      ))}
    </span>
  )
}

function Row({ lead, item, place, ticket, when, status, time }: { lead?: boolean; item: string; place: ReactNode; ticket: string; when: string; status: ReactNode; time: ReactNode }) {
  return (
    <div className="so-row" data-lead={lead || undefined}>
      <span className="so-lines">
        <span className="so-item">{item}</span>
        <span className="so-meta">
          <span className="so-meta__item">{place}</span>
          <span className="so-meta__item"><Receipt size={12} strokeWidth={2} />{ticket}</span>
          <span className="so-when">{when}</span>
        </span>
      </span>
      {status}
      <span className="so-time">{time}</span>
    </div>
  )
}

function Side() {
  return (
    <nav className="so-side">
      {[64, 88, 52, 76, 60].map((w, i) => (
        <span key={i} className="so-nav" data-active={i === 1 || undefined}>
          <Bar w={12} h={12} r={3} tone={i === 1 ? 4 : 2} />
          <Bar w={w} h={6} tone={i === 1 ? 4 : 2} />
        </span>
      ))}
    </nav>
  )
}
