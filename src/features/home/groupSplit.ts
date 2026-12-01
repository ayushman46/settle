/**
 * A split said (or typed) from a group's page, checked in two steps before it is saved: who is in
 * it, then who paid. Only the group's members can be in it. Every name that was heard is matched
 * to the closest member ("Nickel" → Nikhil) for the user to confirm or change; a name that
 * matches nobody is never added as a new person — the user picks a member for it, or leaves it out.
 */
import { fold, rankNameCandidates, sureMatch, type MatchKind } from '../../../shared/nameMatch'
import { describedToPrefill } from '../../ai/prefill'
import type { SplitPrefill } from '../../data/handoff'
import type { DescribedSplit, Friend } from '../../domain/types'
import type { Nicknames } from './nicknames'

/** How the speaker refers to themself (the server already writes "Me"; this is a safety net). */
const SELF: ReadonlySet<string> = new Set(['me', 'i', 'myself', 'mine', 'my', 'self', 'you'])

export interface HeardName {
  /** The name as it was heard. */
  said: string
  /** The member it's taken to mean; null: nobody yet (left out until the user picks). */
  memberId: string | null
  /** How it matched; null when nothing in the group is close. */
  kind: MatchKind | null
  /** One clear match (the same name, a first name, a nickname): nothing to check. */
  sure: boolean
  /** Said to be the one who paid. */
  paid: boolean
  /** …and not among the people sharing. */
  paidOnly: boolean
}

export interface GroupSplitState {
  /** Names heard, other than the speaker. */
  heard: HeardName[]
  /** Members in the split, in the group's order. */
  included: string[]
  /** Who paid; null until it's said or picked. */
  payerId: string | null
  /** True when the sentence itself said who paid. */
  payerSaid: boolean
  /** The amount in major units, as heard (the user can correct it). */
  amount: number | null
  /** Nobody has been ticked in or out by hand (see `keepsValues`). */
  asSaid: boolean
}

interface Context {
  /** The group's members, the user included, in the group's order. */
  members: readonly Friend[]
  meId: string
  nicknames?: Nicknames
}

function isSelf(name: string, ctx: Context): boolean {
  const key = fold(name)
  if (SELF.has(key)) return true
  const me = ctx.members.find((m) => m.id === ctx.meId)
  // The user's own name, unless another member has exactly that name too.
  return me !== undefined && fold(me.name) === key && !ctx.members.some((m) => m.id !== ctx.meId && fold(m.name) === key)
}

/** The member a heard name most likely means, and how sure that is. */
export function matchMember(said: string, ctx: Context): Pick<HeardName, 'memberId' | 'kind' | 'sure'> {
  const others = ctx.members.filter((m) => m.id !== ctx.meId)
  const ranked = rankNameCandidates(said, others, ctx.nicknames ?? {})
  const top = ranked[0]
  if (!top) return { memberId: null, kind: null, sure: false }
  return { memberId: top.person.id, kind: top.kind, sure: sureMatch(ranked) !== null }
}

function inOrder(ids: Iterable<string>, ctx: Context): string[] {
  const set = new Set(ids)
  return ctx.members.filter((m) => set.has(m.id)).map((m) => m.id)
}

/** The first reading of a draft against the group: closest members picked, ready to be checked. */
export function startGroupSplit(draft: DescribedSplit, ctx: Context): GroupSplitState {
  const heard: HeardName[] = []
  const included = new Set<string>()
  const taken = new Set<string>()
  let meIn = false
  const place = (said: string, paidOnly: boolean): string | null => {
    if (isSelf(said, ctx)) return ctx.meId
    const existing = heard.find((h) => fold(h.said) === fold(said))
    if (existing) return existing.memberId
    let match = matchMember(said, ctx)
    // Two heard names can't both be the same member: the later one waits for a pick.
    if (match.memberId !== null && taken.has(match.memberId)) match = { memberId: null, kind: null, sure: false }
    if (match.memberId !== null) taken.add(match.memberId)
    heard.push({ said, ...match, paid: false, paidOnly })
    return match.memberId
  }

  for (const person of draft.people) {
    const said = person.name.trim()
    if (!said) continue
    const id = place(said, false)
    if (id === ctx.meId) meIn = true
    if (id !== null) included.add(id)
  }
  if (meIn) included.add(ctx.meId)

  let payerId: string | null = null
  const payer = draft.payer?.trim() ?? ''
  if (payer) {
    payerId = place(payer, !draft.people.some((p) => fold(p.name) === fold(payer)))
    const row = heard.find((h) => fold(h.said) === fold(payer))
    if (row) row.paid = true
  }

  const amount = typeof draft.amount === 'number' && Number.isFinite(draft.amount) && draft.amount > 0 ? draft.amount : null
  return { heard, included: inOrder(included, ctx), payerId, payerSaid: payer !== '' && payerId !== null, amount, asSaid: true }
}

/** A heard name is someone else (or nobody: `null`). The member it was moves out unless still named. */
export function assignHeard(state: GroupSplitState, said: string, memberId: string | null, ctx: Context): GroupSplitState {
  const key = fold(said)
  const row = state.heard.find((h) => fold(h.said) === key)
  if (!row || row.memberId === memberId) return state
  const was = row.memberId
  // Picked by the user: nothing left to check on this row. Another row holding that member lets go.
  const heard = state.heard.map((h) =>
    h === row ? { ...h, memberId, kind: null, sure: true } : memberId !== null && h.memberId === memberId ? { ...h, memberId: null, kind: null, sure: false } : h,
  )
  const included = new Set(state.included)
  let payerId = state.payerId
  // The member this name now means was the payer under another name: that name let go of them.
  if (memberId !== null && state.heard.some((h) => h !== row && h.paid && h.memberId === memberId)) payerId = null
  if (was !== null && !heard.some((h) => h.memberId === was && !h.paidOnly)) included.delete(was)
  if (memberId !== null && !row.paidOnly) included.add(memberId)
  if (row.paid) payerId = memberId
  return { ...state, heard, included: inOrder(included, ctx), payerId }
}

/** A member is ticked in or out of the split. */
export function toggleMember(state: GroupSplitState, memberId: string, ctx: Context): GroupSplitState {
  const included = new Set(state.included)
  if (included.has(memberId)) included.delete(memberId)
  else included.add(memberId)
  return { ...state, included: inOrder(included, ctx), asSaid: false }
}

/** Everyone in the group, or nobody. */
export function setEveryone(state: GroupSplitState, everyone: boolean, ctx: Context): GroupSplitState {
  return { ...state, included: everyone ? ctx.members.map((m) => m.id) : [], asSaid: false }
}

/** Names that still need a look: no member picked, or only a guess. */
export function namesToCheck(state: GroupSplitState): number {
  return state.heard.filter((h) => h.memberId === null || !h.sure).length
}

/** Why step one can't go on yet, or null. */
export function whoIssue(state: GroupSplitState): 'amount' | 'people' | null {
  if (state.amount === null || !(state.amount > 0)) return 'amount'
  if (state.included.length === 0) return 'people'
  return null
}

/** Why it can't be saved yet, or null: a split needs two different people in all. */
export function paidIssue(state: GroupSplitState): 'amount' | 'people' | 'payer' | 'alone' | null {
  const who = whoIssue(state)
  if (who) return who
  if (state.payerId === null) return 'payer'
  if (state.included.length === 1 && state.included[0] === state.payerId) return 'alone'
  return null
}

/** The member each person in the sentence means (the speaker included); null: nobody picked. */
function memberOf(name: string, state: GroupSplitState, ctx: Context): string | null {
  if (isSelf(name, ctx)) return ctx.meId
  return state.heard.find((h) => fold(h.said) === fold(name))?.memberId ?? null
}

/**
 * Whether the sentence's own percentages, amounts or shares still apply: an unequal split, nobody
 * ticked by hand, and the people in it are exactly the ones it named (each matched to a member).
 */
export function keepsValues(draft: DescribedSplit, state: GroupSplitState, ctx: Context): boolean {
  if (draft.mode === 'equal' || !state.asSaid) return false
  const ids = draft.people.map((p) => memberOf(p.name, state, ctx))
  if (ids.some((id) => id === null)) return false
  const named = new Set(ids)
  return named.size === state.included.length && state.included.every((id) => named.has(id))
}

/**
 * The checked split as a new-split prefill: only members, the amount as corrected, the payer as
 * picked. Percentages, exact amounts and shares from the sentence are kept while the people are
 * still the ones it named; once they change, it's an equal split.
 */
export function groupSplitPrefill(draft: DescribedSplit, state: GroupSplitState, ctx: Context & { currency: string; groupId: string }): SplitPrefill {
  const keep = keepsValues(draft, state, ctx)
  // What each member was given in the sentence, by the heard name that means them.
  const values = new Map<string, number | null>()
  if (keep) {
    for (const person of draft.people) {
      const id = memberOf(person.name, state, ctx)
      if (id === null) continue
      const value = typeof person.value === 'number' && Number.isFinite(person.value) ? person.value : null
      const had = values.get(id)
      values.set(id, had === undefined || had === null ? value : value === null ? had : had + value)
    }
  }
  // Members are handed on by id (a stand-in name pinned to the id), so two members with the same
  // name can never be mixed up and nobody new can be created.
  // The stand-ins go by position: a name is cut at 40 characters, and real ids are longer.
  const token = (id: string): string => `settle member ${ctx.members.findIndex((m) => m.id === id) + 1}`
  const pins: Record<string, string> = {}
  for (const member of ctx.members) pins[fold(token(member.id))] = member.id
  const synthetic: DescribedSplit = {
    ...draft,
    amount: state.amount,
    mode: keep ? draft.mode : 'equal',
    people: state.included.map((id) => ({ name: token(id), value: keep ? (values.get(id) ?? null) : null })),
    payer: state.payerId === null ? null : token(state.payerId),
    headcount: null,
  }
  const prefill = describedToPrefill(synthetic, {
    friends: ctx.members,
    meId: ctx.meId,
    currency: ctx.currency,
    pins,
    addFriend: () => {
      throw new Error('Only members of the group can be in its splits.')
    },
  })
  // Whatever happened above, nothing outside the group goes through.
  const ids = new Set(ctx.members.map((m) => m.id))
  const participants = (prefill.participants ?? []).filter((p) => ids.has(p.friendId))
  const out: SplitPrefill = { ...prefill, participants, groupId: ctx.groupId }
  if (out.payerId !== undefined && !ids.has(out.payerId)) delete out.payerId
  return out
}
