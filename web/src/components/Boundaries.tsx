import type { Boundaries as BoundariesData } from '../generated/heft-export'
import { REASON_TEXT, VERDICT_TEXT, boundarySet, outsideGroups, spread } from '../lib/boundaries'
import { dateShort, plain } from '../lib/format'

const CODES = ['cmc100', 'cmc20'] as const
const LABEL = { cmc100: 'CMC100', cmc20: 'CMC20' }
const share = (v: number | null) => (v == null ? 'n/a' : `${plain(100 * v, 0)}%`)
const SIDE: Record<string, string> = { published_only: 'in the index, not selected', replica_only: 'selected, not in the index' }

export function Boundaries({ data }: { data: BoundariesData }) {
  const sets = CODES.map((c) => ({ code: c, set: boundarySet(data, c) }))
  const audit = boundarySet(data, 'cmc100', 'audit').summary.bands[0]!
  const observed = boundarySet(data, 'cmc20', 'replica', 'observed').summary.bands[0]!
  return (
    <div className="boundaries" id="boundaries">
      <h3 className="sub-head">How close to the cutoff are the selection misses?</h3>
      <p className="small variant-note">
        {sets.map(({ code, set }, i) => {
          const m = set.summary.bands[0]!
          return (
            <span key={code}>
              {i > 0 && ' '}
              <strong>
                {LABEL[code]}: {m.within} of {m.misses} within {m.band} places of the cut
              </strong>{' '}
              ({share(m.chance_share)} expected by chance), {VERDICT_TEXT[set.summary.verdict]}.
            </span>
          )
        })}
      </p>
      <p className="small variant-note">
        A miss is a name the replica&rsquo;s documented rule selects and the published index leaves out, or the reverse, at
        each of {sets[0]!.set.dates.length} rebalances. Its distance counts places from the cut among eligible names: the
        last name in and the first name beyond the cutoff are 1 away. The band is a tenth of the index size, fixed before
        the misses were measured. &ldquo;Chance&rdquo; is the share expected if each miss were any name that could have
        been one. The same names recur month after month, so no significance is claimed.
      </p>
      <div className="day-table-wrap">
        <table className="day-table boundary-table" aria-label="Selection misses by distance from the cutoff">
          <thead>
            <tr className="micro">
              <th scope="col">Index and distance in places</th>
              <th scope="col">Misses</th>
            </tr>
          </thead>
          <tbody>
            {sets.flatMap(({ code, set }) =>
              set.summary.histogram.map((b) => (
                <tr key={`${code}-${b.label}`}>
                  <td>
                    {LABEL[code]} &middot; {b.label}
                  </td>
                  <td className="strong">{b.count}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      {sets.map(({ code, set }) => {
        const held = set.summary.by_direction.published_only!
        const left = set.summary.by_direction.replica_only!
        return (
          <p className="small variant-note" key={code}>
            <strong>{LABEL[code]} by side:</strong> {held.within} of {held.misses} names the index holds and the rule does
            not select are inside the band, and {left.within} of {left.misses} names the rule selects and the index leaves
            out.
          </p>
        )
      })}
      <h4 className="micro boundary-head">Outside the band</h4>
      <div className="day-table-wrap">
        <table className="day-table boundary-table" aria-label="Selection misses outside the band">
          <thead>
            <tr className="micro">
              <th scope="col">Name, and what the data shows</th>
              <th scope="col">Places from the cut</th>
            </tr>
          </thead>
          <tbody>
            {sets.flatMap(({ code, set }) =>
              outsideGroups(set).map((g) => (
                <tr key={`${code}-${g.assetId}-${g.direction}`}>
                  <td>
                    <details>
                      <summary>
                        {LABEL[code]} &middot; <strong>{g.symbol}</strong> (id {g.assetId}), {SIDE[g.direction]}
                      </summary>
                      <ul className="gap-list">
                        {g.misses.map((m) => (
                          <li key={m.date}>
                            {dateShort(m.date)}: {m.distance ?? 'no rank'} places, {m.cap_ratio == null ? 'no market cap' : `${plain(m.cap_ratio, 2)} times the cap`}
                          </li>
                        ))}
                      </ul>
                    </details>
                    <div className="small">
                      {g.misses.length === 1 ? 'Once' : `${g.misses.length} times`}; market cap{' '}
                      {spread(g.misses.flatMap((m) => (m.cap_ratio == null ? [] : [m.cap_ratio])), (v) => plain(v, 2))} times the
                      cutoff name&rsquo;s; {g.reasons.map((r) => REASON_TEXT[r] ?? r).join('; ')}.
                      {g.reasons.includes('observed_exclusion') && (
                        <>
                          {' '}
                          <a href="#replica">See section 06</a>.
                        </>
                      )}
                    </div>
                  </td>
                  <td className="strong">{spread(g.misses.flatMap((m) => (m.distance == null ? [] : [m.distance])), String)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      <p className="small budget-caption">
        On the rule audit that the matrix above grades (it drops stablecoin tags only and passes over no name), CMC100 has{' '}
        {audit.within} of {audit.misses} misses inside the band. With LEO and XMR removed, a variant that is an observation
        and not the method, CMC20 has {observed.within} of {observed.misses}. The export does not carry the full ranked
        listings, so the checks here cannot recalculate a miss&rsquo;s ranking position, only constrain it. They recalculate
        the distances, shares, chance figures and verdicts that follow from it. A few other fields are covered only in part
        or by the file hash, among them the replica&rsquo;s day-later flags.
      </p>
    </div>
  )
}
