import { describe, expect, it } from 'vitest'
import type { DescribedSplit, Friend } from '../../domain/types'
import { ME_ID } from '../../domain/types'
import { assignHeard, groupSplitPrefill, keepsValues, namesToCheck, paidIssue, setEveryone, startGroupSplit, toggleMember, whoIssue } from './groupSplit'

const friend = (id: string, name: string): Friend => ({ id, name, color: 0, createdAt: 0 }) as unknown as Friend
const members = [friend(ME_ID, 'Ayush'), friend('f-nikhil', 'Nikhil Rao'), friend('f-pooja', 'Pooja'), friend('f-sana', 'Sana'), friend('f-rahul', 'Rahul')]
const ctx = { members, meId: ME_ID }
const full = { ...ctx, currency: 'INR', groupId: 'g1' }

const draft = (over: Partial<DescribedSplit> = {}): DescribedSplit => ({
  title: 'Dinner',
  category: 'food',
  amount: 2400,
  currency: null,
  mode: 'equal',
  payer: null,
  people: [
    { name: 'Me', value: null },
    { name: 'Nikhil', value: null },
    { name: 'Pooja', value: null },
  ],
  ...over,
})

describe('startGroupSplit', () => {
  it('matches the names heard to members, and leaves who paid open when it was not said', () => {
    const state = startGroupSplit(draft(), ctx)
    expect(state.included).toEqual([ME_ID, 'f-nikhil', 'f-pooja'])
    expect(state.heard.map((h) => [h.said, h.memberId, h.sure])).toEqual([
      ['Nikhil', 'f-nikhil', true],
      ['Pooja', 'f-pooja', true],
    ])
    expect(state).toMatchObject({ payerId: null, payerSaid: false, amount: 2400 })
    expect(namesToCheck(state)).toBe(0)
    expect(whoIssue(state)).toBeNull()
    expect(paidIssue(state)).toBe('payer')
  })

  it('offers the closest member for a misheard name, as a guess to check', () => {
    const state = startGroupSplit(draft({ people: [{ name: 'Me', value: null }, { name: 'Nickel', value: null }, { name: 'Puja', value: null }] }), ctx)
    expect(state.heard.map((h) => [h.said, h.memberId, h.sure])).toEqual([
      ['Nickel', 'f-nikhil', false],
      ['Puja', 'f-pooja', false],
    ])
    expect(state.included).toEqual([ME_ID, 'f-nikhil', 'f-pooja'])
    expect(namesToCheck(state)).toBe(2)
  })

  it('never brings in someone from outside the group', () => {
    const state = startGroupSplit(draft({ people: [{ name: 'Me', value: null }, { name: 'Zubin', value: null }], payer: 'Zubin' }), ctx)
    expect(state.heard).toEqual([{ said: 'Zubin', memberId: null, kind: null, sure: false, paid: true, paidOnly: false }])
    expect(state.included).toEqual([ME_ID])
    expect(state.payerId).toBeNull()
    const prefill = groupSplitPrefill(draft({ people: [{ name: 'Me', value: null }, { name: 'Zubin', value: null }], payer: 'Zubin' }), { ...state, payerId: ME_ID }, full)
    expect(prefill.participants?.map((p) => p.friendId)).toEqual([ME_ID])
  })

  it('takes who paid from the sentence, the speaker included', () => {
    expect(startGroupSplit(draft({ payer: 'Me' }), ctx)).toMatchObject({ payerId: ME_ID, payerSaid: true })
    const other = startGroupSplit(draft({ payer: 'Sana' }), ctx)
    expect(other).toMatchObject({ payerId: 'f-sana', payerSaid: true })
    // Sana paid but isn't sharing it.
    expect(other.included).toEqual([ME_ID, 'f-nikhil', 'f-pooja'])
    expect(other.heard.at(-1)).toMatchObject({ said: 'Sana', paid: true, paidOnly: true })
  })

  it("doesn't give two heard names the same member", () => {
    const state = startGroupSplit(draft({ people: [{ name: 'Nikhil', value: null }, { name: 'Nickel', value: null }] }), ctx)
    expect(state.heard.map((h) => h.memberId)).toEqual(['f-nikhil', null])
  })
})

describe('checking who is in', () => {
  it('a corrected name moves the old member out and the picked one in', () => {
    const start = startGroupSplit(draft({ people: [{ name: 'Me', value: null }, { name: 'Nickel', value: null }] }), ctx)
    const state = assignHeard(start, 'Nickel', 'f-rahul', ctx)
    expect(state.included).toEqual([ME_ID, 'f-rahul'])
    expect(state.heard[0]).toMatchObject({ memberId: 'f-rahul', sure: true })
    expect(assignHeard(state, 'Nickel', null, ctx).included).toEqual([ME_ID])
  })

  it('a corrected payer name changes who paid', () => {
    const start = startGroupSplit(draft({ payer: 'Nickel', people: [{ name: 'Me', value: null }, { name: 'Nickel', value: null }] }), ctx)
    expect(start.payerId).toBe('f-nikhil')
    expect(assignHeard(start, 'Nickel', 'f-sana', ctx)).toMatchObject({ payerId: 'f-sana', included: [ME_ID, 'f-sana'] })
  })

  it('members can be ticked in and out, or all at once', () => {
    const start = startGroupSplit(draft(), ctx)
    expect(toggleMember(start, 'f-sana', ctx).included).toEqual([ME_ID, 'f-nikhil', 'f-pooja', 'f-sana'])
    expect(toggleMember(start, ME_ID, ctx).included).toEqual(['f-nikhil', 'f-pooja'])
    expect(setEveryone(start, true, ctx).included).toHaveLength(5)
    expect(whoIssue(setEveryone(start, false, ctx))).toBe('people')
  })

  it('needs an amount, and two different people in all', () => {
    const start = startGroupSplit(draft({ amount: null }), ctx)
    expect(whoIssue(start)).toBe('amount')
    const alone = { ...startGroupSplit(draft({ people: [{ name: 'Me', value: null }] }), ctx), payerId: ME_ID }
    expect(paidIssue(alone)).toBe('alone')
    expect(paidIssue({ ...alone, payerId: 'f-sana' })).toBeNull()
  })
})

describe('groupSplitPrefill', () => {
  it('hands on members by id, the corrected amount and the picked payer', () => {
    const state = { ...startGroupSplit(draft(), ctx), amount: 2500, payerId: 'f-pooja' }
    const prefill = groupSplitPrefill(draft(), state, full)
    expect(prefill).toMatchObject({ title: 'Dinner', total: 250000, mode: 'equal', payerId: 'f-pooja', groupId: 'g1' })
    expect(prefill.participants).toEqual([
      { friendId: ME_ID, input: null },
      { friendId: 'f-nikhil', input: null },
      { friendId: 'f-pooja', input: null },
    ])
  })

  it('keeps the percentages that were said while the people are the ones named', () => {
    const d = draft({ mode: 'percent', amount: 30000, people: [{ name: 'Me', value: 40 }, { name: 'Nickel', value: 30 }, { name: 'Pooja', value: 30 }] })
    const start = startGroupSplit(d, ctx)
    expect(keepsValues(d, start, ctx)).toBe(true)
    // Correcting who "Nickel" is keeps the 30% with them.
    const fixed = { ...assignHeard(start, 'Nickel', 'f-rahul', ctx), payerId: ME_ID }
    const prefill = groupSplitPrefill(d, fixed, full)
    expect(prefill.mode).toBe('percent')
    expect(prefill.participants).toEqual([
      { friendId: ME_ID, input: 4000 },
      { friendId: 'f-pooja', input: 3000 },
      { friendId: 'f-rahul', input: 3000 },
    ])
    // Ticking someone else in makes it an equal split.
    const more = toggleMember(fixed, 'f-sana', ctx)
    expect(keepsValues(d, more, ctx)).toBe(false)
    expect(groupSplitPrefill(d, more, full)).toMatchObject({ mode: 'equal' })
  })

  it('tells two members with the same name apart', () => {
    const twins = [friend(ME_ID, 'Ayush'), friend('r1', 'Rahul'), friend('r2', 'Rahul')]
    const c = { members: twins, meId: ME_ID }
    const d = draft({ people: [{ name: 'Me', value: null }, { name: 'Rahul', value: null }] })
    const start = startGroupSplit(d, c)
    expect(start.heard[0]).toMatchObject({ sure: false })
    const state = { ...assignHeard(start, 'Rahul', 'r2', c), payerId: 'r1' }
    const prefill = groupSplitPrefill(d, state, { ...c, currency: 'INR', groupId: 'g1' })
    expect(prefill.participants?.map((p) => p.friendId)).toEqual([ME_ID, 'r2'])
    expect(prefill.payerId).toBe('r1')
  })
})
