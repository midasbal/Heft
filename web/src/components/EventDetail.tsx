import type { Headlines, RebalanceMarker, SupplyEventRow } from '../generated/heft-export'
import { type RecurringStory, type Selection, eventKey, rebalanceKey } from '../lib/events'
import { bp, dateShort, daysBetween, pct, plain } from '../lib/format'
import { INDEX_LABEL } from '../lib/headline'

interface Props {
  selection: Selection
  indexCode: string
  notable: SupplyEventRow[]
  recurring: RecurringStory[]
  rebalances: RebalanceMarker[]
  headlines: Headlines
  reversalDays: number
  onOpenDay?: (date: string) => void
  onClose: () => void
}

const Fact = ({ label, value, tone }: { label: string; value: string; tone?: string }) => (
  <div>
    <div className="micro">{label}</div>
    <div className={`v ${tone ?? ''}`}>{value}</div>
  </div>
)

function Frame({ kicker, title, onClose, children }: { kicker: string; title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <section className="detail" aria-live="polite">
      <div className="detail-head">
        <div>
          <div className="micro">{kicker}</div>
          <h3>{title}</h3>
        </div>
        <button className="link-button" onClick={onClose}>
          Close
        </button>
      </div>
      {children}
    </section>
  )
}

export function EventDetail({
  selection,
  indexCode,
  notable,
  recurring,
  rebalances,
  headlines,
  reversalDays,
  onOpenDay,
  onClose,
}: Props) {
  const label = INDEX_LABEL[indexCode] ?? indexCode

  if (selection.type === 'event') {
    const e = notable.find((x) => eventKey(x) === selection.key)
    if (!e) return null
    const symbol = e.symbol ?? String(e.asset_id)
    return (
      <Frame kicker="Supply event" title={`${symbol} · ${dateShort(e.as_of_date)}`} onClose={onClose}>
        <p>
          Circulating supply {e.supply_change_pct < 0 ? 'fell' : 'rose'} {plain(Math.abs(e.supply_change_pct), 1)}%. At a{' '}
          {plain(e.prior_weight_pct, 2)}% weight in {label}, that moved the index by{' '}
          <strong className="c-supply">{bp(e.modelled_bp)}</strong>.
        </p>
        {e.observed_gap_bp != null && (
          <p>
            On the day, the published index moved {bp(e.observed_gap_bp)} more than price alone would explain
            {e.events_same_day > 1
              ? `; ${e.events_same_day - 1} other supply event${e.events_same_day > 2 ? 's' : ''} share this day, so that figure covers all of them`
              : ''}
            . {e.residual_bp != null && <>Our rebuild is {bp(e.residual_bp)} from the published move.</>}
          </p>
        )}
        <p>
          {e.reverses_within_14d && e.reversal_date
            ? `Supply returned to within 20% of its prior level on ${dateShort(e.reversal_date)}, ${daysBetween(e.as_of_date, e.reversal_date)} day${daysBetween(e.as_of_date, e.reversal_date) === 1 ? '' : 's'} later.`
            : `Supply did not return to its prior level within ${reversalDays} days.`}
        </p>
        <div className="facts">
          <Fact label="Supply change" value={pct(e.supply_change_pct, 1)} />
          <Fact label="Weight, prior day" value={`${plain(e.prior_weight_pct, 2)}%`} />
          <Fact label="Modelled impact" value={bp(e.modelled_bp)} tone="c-supply" />
          <Fact label="Observed, whole day" value={e.observed_gap_bp == null ? 'n/a' : bp(e.observed_gap_bp)} />
          <Fact label="Rebuild residual" value={e.residual_bp == null ? 'n/a' : bp(e.residual_bp)} tone="c-residual" />
        </div>
        {onOpenDay && (
          <p style={{ marginTop: 18 }}>
            <button className="link-button strong" onClick={() => onOpenDay(e.as_of_date)}>
              See everything that moved the index on this day &darr;
            </button>
          </p>
        )}
      </Frame>
    )
  }

  if (selection.type === 'story') {
    const s = recurring.find((x) => x.assetId === selection.assetId)
    if (!s) return null
    return (
      <Frame kicker="Recurring supply story" title={`${s.symbol} · supply flip-flop`} onClose={onClose}>
        <p>
          Since {dateShort(s.first)}, the circulating supply CoinMarketCap reports for {s.symbol} has alternated between two
          values about {plain(s.medianAbsSupplyPct, 0)}% apart: {s.count} events in {label}. Each moves the index by about{' '}
          {plain(s.meanAbsBp, 0)} bp, but they largely cancel, leaving a net modelled effect of{' '}
          <strong className="c-supply">{bp(s.netBp, 0)}</strong>.
        </p>
        <p>We do not know why. It is shown as one story rather than {s.count} markers.</p>
        <div className="facts">
          <Fact label="Events" value={String(s.count)} />
          <Fact label="First" value={dateShort(s.first)} />
          <Fact label="Latest" value={dateShort(s.last)} />
          <Fact label="Typical size" value={`${bp(s.meanAbsBp, 1).replace('+', '')} each`} />
          <Fact label="Net modelled" value={bp(s.netBp, 0)} tone="c-supply" />
        </div>
      </Frame>
    )
  }

  const r = rebalances.find((x) => rebalanceKey(x) === selection.key)
  if (!r) return null
  const monthly = r.kind === 'monthly'
  const summary = headlines.rebalance.find((x) => x.index_code === indexCode)
  return (
    <Frame kicker={monthly ? 'Monthly rebalance' : 'Membership change'} title={dateShort(r.effective_date)} onClose={onClose}>
      <p>
        {r.entries.length} {r.entries.length === 1 ? 'name' : 'names'} entered and {r.exits.length} left{' '}
        {label}
        {r.turnover_weight_pct != null ? `; the names that left held ${plain(r.turnover_weight_pct, 2)}% of the index` : ''}.{' '}
        {monthly && r.effect_bp != null && (
          <>
            By the next rebalance, the new basket's path differs from holding the old one by{' '}
            <strong>{bp(r.effect_bp)}</strong>
            {summary ? `; across all ${summary.monthly_rebalances} rebalances the typical gap is ${plain(summary.mean_abs_effect_bp, 1)} bp` : ''}.
          </>
        )}
      </p>
      <div className="two-col">
        <div>
          <div className="micro">Entered, weight after</div>
          <ul className="member-list">
            {r.entries.length === 0 && <li>None</li>}
            {r.entries.map((m) => (
              <li key={m.asset_id}>
                <span>{m.symbol ?? m.asset_id}</span>
                <span>{plain(m.weight_pct, 2)}%</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <div className="micro">Left, weight before</div>
          <ul className="member-list">
            {r.exits.length === 0 && <li>None</li>}
            {r.exits.map((m) => (
              <li key={m.asset_id}>
                <span>{m.symbol ?? m.asset_id}</span>
                <span>{plain(m.weight_pct, 2)}%</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Frame>
  )
}
