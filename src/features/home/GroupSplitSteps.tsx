import { useId, useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, AudioLines, Check, CircleHelp, PenLine, Users } from 'lucide-react'
import { AmountInput, Avatar, Button, CategoryIcon } from '../../components'
import type { SplitPrefill } from '../../data/handoff'
import type { DescribedSplit, Friend } from '../../domain/types'
import { useT } from '../../i18n'
import { cx } from '../../lib/cx'
import { haptic } from '../../lib/haptics'
import { isKnownCurrency } from '../../lib/currencies'
import { formatMoney, fromMinor, parseMoneyInput, toInputString, toMinor } from '../../lib/money'
import {
  assignHeard,
  groupSplitPrefill,
  keepsValues,
  namesToCheck,
  paidIssue,
  setEveryone,
  startGroupSplit,
  toggleMember,
  whoIssue,
  type GroupSplitState,
} from './groupSplit'
import type { Nicknames } from './nicknames'
import styles from './GroupSplitSteps.module.css'

export interface GroupSplitStepsProps {
  /** What the AI read. */
  draft: DescribedSplit
  /** The words it read: what was said (or typed). */
  text: string
  spoken: boolean
  groupId: string
  groupName: string
  /** The group's currency (used when the sentence named none). */
  currency: string
  /** The group's members, the user included, in the group's order. */
  members: readonly Friend[]
  meId: string
  nicknames: Nicknames
  /** "Save split": the checked split, members only. */
  onSave: (prefill: SplitPrefill) => void
  /** "Edit details": the same, opened in the split screen. */
  onEdit: (prefill: SplitPrefill) => void
  /** "Change what I said". */
  onRewrite: () => void
}

/**
 * A split said in a group, checked before it's saved. Step 1: the words as heard, the amount
 * (it can be corrected), each name heard with the closest member picked — a dropdown of the
 * group's members to put it right — and a tick list of who's in. Step 2: who paid. Nobody from
 * outside the group can be in the split.
 */
export function GroupSplitSteps({ draft, text, spoken, groupId, groupName, currency: groupCurrency, members, meId, nicknames, onSave, onEdit, onRewrite }: GroupSplitStepsProps) {
  const t = useT()
  const id = useId()
  const ctx = useMemo(() => ({ members, meId, nicknames }), [members, meId, nicknames])
  const currency = draft.currency && isKnownCurrency(draft.currency) ? draft.currency : groupCurrency
  const [state, setState] = useState<GroupSplitState>(() => startGroupSplit(draft, ctx))
  const [amountText, setAmountText] = useState(() => (state.amount === null ? '' : toInputString(toMinor(state.amount, currency), currency)))
  const [step, setStep] = useState<'who' | 'paid'>('who')
  const [nudged, setNudged] = useState(false)

  const label = (member: Friend): string => (member.id === meId ? t('voice.group.you') : member.name)
  const byId = (memberId: string | null): Friend | undefined => (memberId === null ? undefined : members.find((m) => m.id === memberId))
  const total = state.amount === null ? null : toMinor(state.amount, currency)
  const keeps = keepsValues(draft, state, ctx)
  const toCheck = namesToCheck(state)
  const everyone = state.included.length === members.length
  const issueWho = whoIssue(state)
  // "for 4" was said, and a different number is ticked: worth a look before going on.
  const counted = typeof draft.headcount === 'number' && draft.headcount !== state.included.length ? draft.headcount : null
  const issuePaid = paidIssue(state)
  // Who paid: the people sharing it first (it's nearly always one of them), then the rest of the group.
  const payers = [...members.filter((m) => state.included.includes(m.id)), ...members.filter((m) => !state.included.includes(m.id))]

  const changeAmount = (value: string): void => {
    setAmountText(value)
    const minor = parseMoneyInput(value, currency)
    setState((s) => ({ ...s, amount: minor !== null && minor > 0 ? fromMinor(minor, currency) : null }))
  }

  const prefill = (): SplitPrefill => groupSplitPrefill(draft, state, { ...ctx, currency, groupId })

  const next = (): void => {
    if (issueWho) {
      setNudged(true)
      haptic('warning')
      return
    }
    haptic('tap')
    setNudged(false)
    setStep('paid')
  }

  const save = (): void => {
    if (issuePaid) {
      setNudged(true)
      haptic('warning')
      return
    }
    onSave(prefill())
  }

  const shareLine =
    total === null || state.included.length === 0
      ? null
      : keeps
        ? t(`voice.group.asSaid.${draft.mode === 'percent' ? 'percent' : draft.mode === 'exact' ? 'exact' : 'shares'}`)
        : t('voice.group.each', { amount: formatMoney(Math.round(total / state.included.length), currency), count: state.included.length })

  return (
    <section className={styles.steps} aria-labelledby={`${id}-title`}>
      <header className={styles.head}>
        <CategoryIcon category={draft.category} size="md" />
        <div className={styles.headText}>
          <h3 id={`${id}-title`} className={styles.title}>
            {draft.title || t('home.describe.savedUntitled')}
          </h3>
          <p className={styles.meta}>{t('voice.group.in', { group: groupName })}</p>
        </div>
        <ol className={styles.dots} aria-label={t('voice.group.step', { step: step === 'who' ? 1 : 2 })}>
          <li className={cx(styles.dot, styles.dotOn)} />
          <li className={cx(styles.dot, step === 'paid' && styles.dotOn)} />
        </ol>
      </header>

      {step === 'who' ? (
        <>
          <div className={styles.said}>
            <p className={styles.saidLabel}>
              <AudioLines aria-hidden="true" />
              {spoken ? t('voice.group.youSaid') : t('voice.group.youWrote')}
            </p>
            <blockquote className={styles.saidText}>“{text}”</blockquote>
            <button type="button" className={styles.link} onClick={onRewrite}>
              <PenLine aria-hidden="true" />
              {spoken ? t('voice.group.sayAgain') : t('voice.group.rewrite')}
            </button>
          </div>

          <AmountInput
            size="field"
            label={t('voice.group.amount')}
            hideLabel={false}
            currency={currency}
            value={amountText}
            onChange={changeAmount}
            error={nudged && issueWho === 'amount' ? t('voice.group.need.amount') : undefined}
            hint={state.amount === null && !nudged ? t('voice.group.amount.none') : undefined}
          />

          {state.heard.length > 0 && (
            <div className={styles.block}>
              <div className={styles.blockHead}>
                <h4 className={styles.blockTitle}>{t('voice.group.heard.title')}</h4>
                <p className={cx(styles.blockNote, toCheck > 0 && styles.blockCheck)}>
                  {toCheck > 0 ? t('voice.who.toCheck', { count: toCheck }) : t('voice.group.heard.allSure')}
                </p>
              </div>
              <ul role="list" className={styles.rows}>
                {state.heard.map((row) => {
                  const member = byId(row.memberId)
                  const selectId = `${id}-heard-${row.said}`
                  const tone = member === undefined ? styles.rowNone : row.sure ? styles.rowSure : styles.rowGuess
                  return (
                    <li key={row.said} className={cx(styles.row, tone)}>
                      <span className={styles.rowState} aria-hidden="true">
                        {member === undefined ? <CircleHelp /> : row.sure ? <Check strokeWidth={2.5} /> : <CircleHelp />}
                      </span>
                      <label htmlFor={selectId} className={styles.rowLabel}>
                        <span className={styles.rowSaid}>
                          {t('voice.group.heard.as', { said: row.said })}
                          {row.paid && <span className={styles.role}>{t('voice.who.paid')}</span>}
                        </span>
                        <span className={styles.rowHint}>
                          {member === undefined
                            ? t('voice.group.heard.none')
                            : row.sure
                              ? t('voice.group.heard.matched')
                              : t('voice.group.heard.closest')}
                        </span>
                      </label>
                      <select
                        id={selectId}
                        className={styles.select}
                        value={row.memberId ?? ''}
                        onChange={(event) => {
                          haptic('tap')
                          setState((s) => assignHeard(s, row.said, event.target.value === '' ? null : event.target.value, ctx))
                        }}
                      >
                        <option value="">{t('voice.group.heard.leaveOut')}</option>
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            {label(m)}
                          </option>
                        ))}
                      </select>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          <div className={styles.block}>
            <div className={styles.blockHead}>
              <h4 className={styles.blockTitle}>{t('voice.group.who.title')}</h4>
              <button type="button" className={styles.link} onClick={() => setState((s) => setEveryone(s, !everyone, ctx))}>
                <Users aria-hidden="true" />
                {everyone ? t('voice.group.who.none') : t('voice.group.who.all')}
              </button>
            </div>
            <ul role="list" className={styles.members}>
              {members.map((m) => {
                const on = state.included.includes(m.id)
                return (
                  <li key={m.id}>
                    <label className={cx(styles.member, on && styles.memberOn)}>
                      <input
                        type="checkbox"
                        className={styles.box}
                        checked={on}
                        onChange={() => {
                          haptic('tap')
                          setState((s) => toggleMember(s, m.id, ctx))
                        }}
                      />
                      <Avatar name={m.name} color={m.color} size="sm" />
                      <span className={styles.memberName}>{label(m)}</span>
                      <span className={styles.tick} aria-hidden="true">
                        {on && <Check strokeWidth={3} />}
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
            <p className={cx(styles.blockNote, nudged && issueWho === 'people' && styles.blockCheck)} role={nudged && issueWho === 'people' ? 'alert' : undefined}>
              {nudged && issueWho === 'people' ? t('voice.group.need.people') : (shareLine ?? t('voice.group.who.onlyMembers', { group: groupName }))}
            </p>
            {counted !== null && (
              <p className={cx(styles.blockNote, styles.blockCheck)}>{t('voice.group.who.counted', { said: counted, count: state.included.length })}</p>
            )}
          </div>

          <div className={styles.actions}>
            <Button block onClick={next} iconEnd={<ArrowRight strokeWidth={2.5} />}>
              {t('voice.group.next')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <fieldset className={styles.block}>
            <legend className={styles.question}>
              {total === null ? t('voice.group.paid.title') : t('voice.group.paid.titleAmount', { amount: formatMoney(total, currency) })}
            </legend>
            <p className={cx(styles.blockNote, nudged && issuePaid !== null && styles.blockCheck)} role={nudged && issuePaid !== null ? 'alert' : undefined}>
              {nudged && issuePaid === 'payer'
                ? t('voice.group.need.payer')
                : nudged && issuePaid === 'alone'
                  ? t('voice.group.need.alone')
                  : state.payerSaid && state.payerId === meId
                    ? t('voice.group.paid.heardYou')
                    : state.payerSaid && byId(state.payerId)
                      ? t('voice.group.paid.heard', { name: label(byId(state.payerId) as Friend) })
                    : t('voice.group.paid.pick')}
            </p>
            <ul role="list" className={styles.members}>
              {payers.map((m) => {
                const on = state.payerId === m.id
                return (
                  <li key={m.id}>
                    <label className={cx(styles.member, on && styles.memberOn)}>
                      <input
                        type="radio"
                        name={`${id}-payer`}
                        className={styles.box}
                        checked={on}
                        onChange={() => {
                          haptic('tap')
                          setNudged(false)
                          setState((s) => ({ ...s, payerId: m.id }))
                        }}
                      />
                      <Avatar name={m.name} color={m.color} size="sm" />
                      <span className={styles.memberName}>
                        {label(m)}
                        {!state.included.includes(m.id) && <span className={styles.notIn}>{t('voice.group.paid.notIn')}</span>}
                      </span>
                      <span className={cx(styles.tick, styles.tickRound)} aria-hidden="true">
                        {on && <Check strokeWidth={3} />}
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
          </fieldset>

          <p className={styles.summary}>
            {t('voice.group.summary', { count: state.included.length })}
            {shareLine ? ` · ${shareLine}` : ''}
          </p>

          <div className={styles.actions}>
            <Button block onClick={save} iconStart={<Check strokeWidth={2.5} />}>
              {t('home.describe.saveNow')}
            </Button>
            <Button block variant="tonal" onClick={() => onEdit(prefill())} iconEnd={<ArrowRight strokeWidth={2.5} />}>
              {t('home.describe.looksRight')}
            </Button>
            <Button
              block
              variant="ghost"
              iconStart={<ArrowLeft />}
              onClick={() => {
                setNudged(false)
                setStep('who')
              }}
            >
              {t('voice.group.back')}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
