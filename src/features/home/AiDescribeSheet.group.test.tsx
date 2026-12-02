import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addFriend, createGroup, expensesStore, friendsStore, updateProfile } from '../../data'
import { ME_ID } from '../../domain/types'
import { renderAt } from '../pro/testing'
import { AiDescribeSheet } from './AiDescribeSheet'
import { atTime, currentUrl, described, resetHome, serveDescribe, serveHealth, testSigner } from './testKit'

vi.mock('./voice.enabled', () => ({ VOICE_ENABLED: true }))

const SLOW = { timeout: 20_000 }
let nikhil: string
let pooja: string
let sana: string
let groupId: string

beforeEach(async () => {
  resetHome()
  atTime(new Date(2026, 11, 2, 12))
  await testSigner()
  serveHealth()
  updateProfile({ name: 'Ayush', currency: 'INR', onboarded: true })
  nikhil = addFriend({ name: 'Nikhil Rao' }).id
  pooja = addFriend({ name: 'Pooja' }).id
  sana = addFriend({ name: 'Sana' }).id
  // A friend who is not in the flat.
  addFriend({ name: 'Priyanka' })
  groupId = createGroup({ name: 'Flat 4B', emoji: '🏠', kind: 'home', currency: 'INR', memberIds: [ME_ID, nikhil, pooja, sana] }).id
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetHome()
})

async function sayInGroup(text: string) {
  const view = renderAt(`/app/groups/${groupId}`, <AiDescribeSheet open onClose={() => undefined} groupId={groupId} />)
  const sheet = await screen.findByRole('dialog', { name: 'Just say it' })
  await view.user.type(within(sheet).getByRole('textbox', { name: 'Describe the expense' }), text)
  await view.user.click(within(sheet).getByRole('button', { name: 'Read it' }))
  await within(sheet).findByRole('heading', { name: 'Who’s in this split' })
  return { ...view, sheet }
}

describe('AiDescribeSheet — a split said in a group', SLOW, () => {
  it('only the group’s members are offered to the AI', async () => {
    const calls = serveDescribe(described({ people: [{ name: 'Me', value: null }, { name: 'Nikhil Rao', value: null }] }))
    await sayInGroup('Dinner 2400 with Nikhil')
    expect(calls[0]?.body).toMatchObject({ people: ['Nikhil Rao', 'Pooja', 'Sana'] })
  })

  it('shows what was read, the closest member for each name, then asks who paid — and saves it in the group', async () => {
    serveDescribe(described({ people: [{ name: 'Me', value: null }, { name: 'Nickel', value: null }, { name: 'Pooja', value: null }] }))
    const { sheet, user } = await sayInGroup('Dinner 2400 with Nickel and Pooja')

    expect(within(sheet).getByText('“Dinner 2400 with Nickel and Pooja”')).toBeInTheDocument()
    expect(within(sheet).getByRole('textbox', { name: 'Amount' })).toHaveValue('2,400.00')
    // "Nickel" → the closest member, flagged to check; the dropdown is the group and nobody else.
    const nickel = within(sheet).getByRole('combobox', { name: /Heard “Nickel”/ })
    expect(nickel).toHaveValue(nikhil)
    expect(within(sheet).getByText('Closest match — is this right?')).toBeInTheDocument()
    expect(within(nickel).getAllByRole('option').map((o) => o.textContent)).toEqual(['Not in this split', 'You', 'Nikhil Rao', 'Pooja', 'Sana'])
    expect(within(sheet).getByRole('checkbox', { name: 'Nikhil Rao' })).toBeChecked()
    expect(within(sheet).getByRole('checkbox', { name: 'Sana' })).not.toBeChecked()
    expect(within(sheet).getByText('₹800.00 each · 3 people')).toBeInTheDocument()

    // It was Sana, not Nikhil.
    await user.selectOptions(nickel, sana)
    expect(within(sheet).getByRole('checkbox', { name: 'Nikhil Rao' })).not.toBeChecked()
    expect(within(sheet).getByRole('checkbox', { name: 'Sana' })).toBeChecked()

    await user.click(within(sheet).getByRole('button', { name: 'Next: who paid' }))
    expect(within(sheet).getByRole('group', { name: 'Who paid the ₹2,400.00?' })).toBeInTheDocument()
    // Nobody said who paid: it has to be picked.
    expect(within(sheet).queryByRole('radio', { checked: true })).not.toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Save split' }))
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Pick who paid first.')
    expect(expensesStore.get()).toHaveLength(0)

    await user.click(within(sheet).getByRole('radio', { name: 'Pooja' }))
    await user.click(within(sheet).getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(expensesStore.get()).toHaveLength(1))
    const saved = expensesStore.get()[0]
    expect(saved).toMatchObject({ groupId, payerId: pooja, total: 240000 })
    expect(saved?.participants.map((p) => p.friendId).sort()).toEqual([ME_ID, pooja, sana].sort())
    expect(currentUrl()).toBe(`/app/expense/${saved?.id}`)
  })

  it('never adds someone from outside the group, even a saved friend', async () => {
    const before = friendsStore.get().length
    serveDescribe(described({ payer: 'Priyanka', people: [{ name: 'Me', value: null }, { name: 'Priyanka', value: null }, { name: 'Zubin', value: null }, { name: 'Sana', value: null }] }))
    const { sheet, user } = await sayInGroup('Groceries 2400, Priyanka paid, me Priyanka Zubin and Sana')

    expect(within(sheet).getByRole('combobox', { name: /Heard “Priyanka”/ })).toHaveValue('')
    expect(within(sheet).getByRole('combobox', { name: /Heard “Zubin”/ })).toHaveValue('')
    expect(within(sheet).getAllByText('Nobody in this group sounds like that — pick who')).toHaveLength(2)
    expect(within(sheet).queryByRole('checkbox', { name: 'Priyanka' })).not.toBeInTheDocument()

    await user.click(within(sheet).getByRole('button', { name: 'Next: who paid' }))
    expect(within(sheet).queryByRole('radio', { name: 'Priyanka' })).not.toBeInTheDocument()
    await user.click(within(sheet).getByRole('radio', { name: 'You' }))
    await user.click(within(sheet).getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(expensesStore.get()).toHaveLength(1))
    expect(expensesStore.get()[0]?.participants.map((p) => p.friendId).sort()).toEqual([ME_ID, sana].sort())
    expect(friendsStore.get()).toHaveLength(before)
  })

  it('takes who paid from the sentence, and lets the amount be corrected', async () => {
    serveDescribe(described({ amount: 200400, payer: 'Me', people: [{ name: 'Me', value: null }, { name: 'Pooja', value: null }] }))
    const { sheet, user } = await sayInGroup('Dinner 200400 with Pooja, I paid')
    const amount = within(sheet).getByRole('textbox', { name: 'Amount' })
    await user.clear(amount)
    await user.type(amount, '2400')
    await user.click(within(sheet).getByRole('button', { name: 'Next: who paid' }))
    expect(within(sheet).getByRole('radio', { name: 'You' })).toBeChecked()
    expect(within(sheet).getByText('We heard that you paid — change it if that’s wrong.')).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Save split' }))
    await waitFor(() => expect(expensesStore.get()).toHaveLength(1))
    expect(expensesStore.get()[0]).toMatchObject({ total: 240000, payerId: ME_ID, groupId })
  })

  it('needs an amount and someone ticked before asking who paid', async () => {
    serveDescribe(described({ amount: null, people: [{ name: 'Me', value: null }, { name: 'Pooja', value: null }] }))
    const { sheet, user } = await sayInGroup('Dinner with Pooja')
    await user.click(within(sheet).getByRole('button', { name: 'Next: who paid' }))
    expect(within(sheet).getByText('Enter the amount.')).toBeInTheDocument()
    expect(within(sheet).queryByRole('group', { name: /Who paid/ })).not.toBeInTheDocument()
  })
})

describe('AiDescribeSheet — a count said in a group', SLOW, () => {
  it('“for 2” in a group of four ticks only who was named, and says how many were meant', async () => {
    // The AI counted two people but could only name the speaker.
    serveDescribe(described({ title: 'Netflix', amount: 649, people: [{ name: 'Me', value: null }], headcount: 2 }))
    const { sheet, user } = await sayInGroup('Netflix 649 for 2')
    expect(within(sheet).getByRole('checkbox', { name: 'You' })).toBeChecked()
    expect(within(sheet).getByRole('checkbox', { name: 'Pooja' })).not.toBeChecked()
    expect(within(sheet).getByText('You said 2 people — 1 is ticked. Tick who was in.')).toBeInTheDocument()
    await user.click(within(sheet).getByRole('checkbox', { name: 'Pooja' }))
    expect(within(sheet).queryByText(/You said 2 people/)).not.toBeInTheDocument()
  })
})
