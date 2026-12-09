import type { UnseenData } from '../generated/heft-export'
import { More } from './More'
import { dateLong, dateShort } from '../lib/format'
import {
  REGISTRATION_COMMIT,
  REGISTRATION_COMMIT_URL,
  STAGE_TITLE,
  STATUS_GLYPH,
  STATUS_LABEL,
  type HashState,
  type UnseenCheck,
  checkTitle,
  dailyErrorCaveat,
  hashText,
  isDailyErrorCheck,
  isDryRun,
  measuredText,
  scheduleText,
  skipped,
  stageChecks,
  standingText,
  statusText,
  thresholdText,
} from '../lib/unseen'

const STAGES = ['rebalance', 'month'] as const

function Badge({ status, text }: { status: string; text: string }) {
  return (
    <span className={`u-badge u-${status}`}>
      <span aria-hidden="true">{STATUS_GLYPH[status]}</span> {text}
    </span>
  )
}

function Check({ check, dry, caveat }: { check: UnseenCheck; dry: boolean; caveat: string | null }) {
  const mark = dry ? ' · dry run' : ''
  return (
    <li className="u-check" data-check={check.id}>
      <div className="u-head">
        <span className="u-title">{checkTitle(check)}</span>
        {check.outcomes.length === 0 && <Badge status="pending" text={STATUS_LABEL.pending!} />}
      </div>
      <div className="small">
        {thresholdText(check)} Can be scored from {dateShort(check.scorable_from)}.
      </div>
      {caveat && isDailyErrorCheck(check) && (
        <figure className="u-caveat small">
          <figcaption>The registration&rsquo;s own text, fixed before any result:</figcaption>
          <blockquote>{caveat}</blockquote>
        </figure>
      )}
      {check.outcomes.length > 0 && (
        <ul className="u-outcomes">
          {check.outcomes.map((o) => (
            <li key={o.file}>
              <Badge status={o.result} text={`${statusText(check, o)}${mark}`} />
              <span className="small">
                {' '}
                Rebalance of {dateShort(o.rebalance)}. {measuredText(check, o)}
                {o.counts ? '' : ' A later scoring of the same rebalance: shown, but the first one counts.'} From{' '}
                <span className="u-file">{o.file}</span>.
              </span>
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary className="small">How it is measured</summary>
        <p className="small">
          {check.metric}.{check.bound != null && check.kind === 'level' ? ` Registered threshold, unrounded: ${check.bound}.` : ''}
        </p>
      </details>
    </li>
  )
}

/** Section 08 as a function of its data and of the hash the browser worked out. */
export function UnseenView({ data, hash, expected }: { data: UnseenData; hash: HashState; expected: string }) {
  const reg = data.registration
  const dry = isDryRun(data)
  const missing = skipped(data)
  const caveat = dailyErrorCaveat(data)
  const written = `${dateLong(reg.written_utc.slice(0, 10))}, ${reg.written_utc.slice(11, 16)} UTC`
  return (
    <>
      {dry && (
        <aside className="u-dry" role="alert">
          <strong>DRY RUN, NOT A RESULT.</strong> The values below come from an in-sample dry run on a past month and are
          shown to test this layout. They judge nothing, and the published data cannot hold them.
        </aside>
      )}
      <div className="statement">
        <h2 className="display sm">{data.checks.length} registered checks for rebalances from {dateLong(reg.first_eligible_rebalance)}.</h2>
        <p className="lead">
          The analyses above use data the method was built and judged on. These checks are for later rebalances. The method is
          frozen, each check&rsquo;s threshold is in the registration, and results are copied here from the result files.
        </p>
      </div>

      <More label="when it was registered, the method under test, the thresholds and the fingerprint">
      <dl className="u-reg small">
        <dt>Registered</dt>
        <dd>
          Written {written}. It counts as a pre-registration only if {reg.condition} This page cannot show when it was
          pushed.
          <span className="u-note">
            The repository was private until this project was submitted, so this condition was not
            met. The commit that added the registration is signed, but its date is the author&rsquo;s own: it is not
            independent proof of when the test was written.
          </span>
          <span className="u-commit">
            The commit that added the registration:{' '}
            <a href={REGISTRATION_COMMIT_URL} rel="noreferrer">
              {REGISTRATION_COMMIT.slice(0, 7)} on GitHub
            </a>
            .
          </span>
        </dd>
        <dt>Method under test</dt>
        <dd>
          {reg.method_version}, pairing k={reg.pairing_k}: {reg.method_description}. {reg.change_policy}
        </dd>
        <dt>Thresholds set on</dt>
        <dd>
          {reg.in_sample_data}, dataset fingerprint <span className="u-file">{reg.in_sample_fingerprint}</span> (the format in
          use when it was registered).
        </dd>
        <dt>Fingerprint</dt>
        <dd>
          sha256 of <span className="u-file">{reg.file}</span>: <span className="u-file">{expected}</span>
          <span className={`u-hash u-hash-${hash.state}`} role="status">
            {hashText(hash, expected)}
          </span>
        </dd>
      </dl>
      </More>

      <p className="u-standing">
        <strong>{standingText(data)}</strong>
        {dry ? ' (dry run)' : ''}
      </p>
      {missing.length > 0 && (
        <p className="small variant-note">
          Eligible rebalances with no result recorded: {missing.map((r) => dateShort(r)).join(', ')}.
        </p>
      )}

      {STAGES.map((stage) => {
        const checks = stageChecks(data, stage)
        const note = scheduleText(data, stage)
        return (
          <div key={stage}>
            <h3 className="sub-head">
              {STAGE_TITLE[stage]}: {checks.length} checks
            </h3>
            {note && <p className="small variant-note u-schedule">{note}</p>}
            <ul className="u-checks">
              {checks.map((c) => (
                <Check key={c.id} check={c} dry={dry} caveat={caveat} />
              ))}
            </ul>
          </div>
        )
      })}

      <p className="small budget-caption">
        Each check compares the frozen method with CoinMarketCap&rsquo;s own data; it is not independent verification. By
        the registration&rsquo;s rule, the first scored result of a rebalance and stage is the one that counts; a later
        scoring is shown beside it. How each threshold was derived, and what it can and cannot catch, is in the
        repository&rsquo;s README. The browser checks in
        section 05 re-hash the registration and recalculate each outcome from the result files carried here; only{' '}
        <code>heft verify</code> in a checkout can confirm that no result file has been left out.
      </p>
    </>
  )
}
