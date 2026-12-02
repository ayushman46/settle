import { useState } from 'react'
import { BottomSheet, Button, describePeople, useToast } from '../../components'
import { updateGroup, useFriendsById, useGroupBalances } from '../../data'
import { ME_ID, type Group } from '../../domain/types'
import { useT } from '../../i18n'
import { FriendAvatar, friendLabel, PeoplePicker } from '../../kit/index-a'
import { haptic } from '../../lib/haptics'
import { formatMoney } from '../../lib/money'
import styles from './MembersSheets.module.css'

export interface GroupMembersSheetProps {
  group: Group
  open: boolean
  onClose: () => void
}

/**
 * Who's in the group — its members and nobody else, each with where they stand in it. Someone
 * who's all square can be taken out here (with an Undo); bringing someone in is its own option,
 * "Add people", so this list is only ever the group.
 */
export function GroupMembersSheet({ group, open, onClose }: GroupMembersSheetProps) {
  const t = useT()
  const toast = useToast()
  const friendsById = useFriendsById()
  const balances = useGroupBalances(group.id)

  const remove = (id: string): void => {
    const before = group.memberIds
    const name = friendLabel(id, friendsById[id] ?? null)
    try {
      const saved = updateGroup(group.id, { memberIds: before.filter((m) => m !== id) })
      if (saved.memberIds.includes(id)) {
        // Money still to settle (it changed since the row was drawn): they stay in.
        haptic('warning')
        toast(t('groups.edit.members.kept.toast', { names: name, count: 1 }), { tone: 'info' })
        return
      }
      haptic('success')
      toast(t('groups.members.removed.toast', { name, group: group.name }), {
        tone: 'success',
        action: { label: t('common.action.undo'), onAction: () => void updateGroup(group.id, { memberIds: before }) },
      })
    } catch {
      haptic('error')
      toast(t('groups.edit.error'), { tone: 'error' })
    }
  }

  const standing = (id: string): { text: string; tone: 'owed' | 'owes' | 'square' } => {
    const net = balances[id] ?? 0
    const amount = formatMoney(Math.abs(net), group.currency, { trimZeros: true })
    if (net === 0) return { text: t('groups.members.square'), tone: 'square' }
    if (id === ME_ID) return net > 0 ? { text: t('groups.members.youGetBack', { amount }), tone: 'owed' } : { text: t('groups.members.youOwe', { amount }), tone: 'owes' }
    return net > 0 ? { text: t('groups.members.getsBack', { amount }), tone: 'owed' } : { text: t('groups.members.owes', { amount }), tone: 'owes' }
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      eyebrow={group.name}
      title={t('groups.members.title')}
      description={t('groups.members.description', { count: group.memberIds.length })}
    >
      <ul role="list" className={styles.list} aria-label={t('groups.members.list.aria', { group: group.name })}>
        {group.memberIds.map((id) => {
          const friend = friendsById[id] ?? null
          const name = friendLabel(id, friend)
          const where = standing(id)
          return (
            <li key={id} className={styles.row}>
              {friend ? <FriendAvatar friend={friend} size="md" /> : <span className={styles.blank} aria-hidden="true" />}
              <span className={styles.text}>
                <span className={styles.name}>{name}</span>
                <span className={styles[where.tone]}>{where.text}</span>
              </span>
              {id !== ME_ID &&
                (where.tone === 'square' ? (
                  <Button size="sm" variant="ghost" onClick={() => remove(id)} aria-label={t('groups.members.remove.aria', { name })}>
                    {t('groups.members.remove')}
                  </Button>
                ) : (
                  <span className={styles.locked}>{t('groups.members.locked')}</span>
                ))}
            </li>
          )
        })}
      </ul>
    </BottomSheet>
  )
}

export interface AddPeopleSheetProps {
  group: Group
  open: boolean
  onClose: () => void
}

/**
 * Brings people into the group: your people who aren't in it yet, or a new name. Its own option,
 * apart from the members list.
 */
export function AddPeopleSheet({ group, open, onClose }: AddPeopleSheetProps) {
  const t = useT()
  const toast = useToast()
  const friendsById = useFriendsById()
  const [picked, setPicked] = useState<string[]>([])
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setPicked([])
  }

  const change = (ids: string[]): void => {
    // A typed name that's someone already in the group: say so, rather than "adding" them again.
    const already = ids.filter((id) => group.memberIds.includes(id))
    if (already.length > 0) {
      haptic('warning')
      toast(t('groups.add.already', { name: describePeople(already.map((id) => friendLabel(id, friendsById[id] ?? null))) }), { tone: 'info' })
    }
    setPicked(ids.filter((id) => !group.memberIds.includes(id)))
  }

  const save = (): void => {
    if (picked.length === 0) return
    try {
      updateGroup(group.id, { memberIds: [...group.memberIds, ...picked] })
      haptic('success')
      const names = describePeople(picked.map((id) => friendLabel(id, friendsById[id] ?? null)))
      toast(t('groups.add.toast', { names, group: group.name, count: picked.length }), { tone: 'success' })
    } catch {
      haptic('error')
      toast(t('groups.edit.error'), { tone: 'error' })
    }
    onClose()
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      size="tall"
      eyebrow={group.name}
      title={t('groups.add.title')}
      description={t('groups.add.description')}
      footer={
        <Button block disabled={picked.length === 0} onClick={save}>
          {t('groups.add.cta', { count: picked.length })}
        </Button>
      }
    >
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <PeoplePicker
          selectedIds={picked}
          onChange={change}
          includeMe={false}
          excludeIds={group.memberIds}
          listLabel={t('groups.add.list')}
          label={t('groups.add.picker.aria')}
        />
      </form>
    </BottomSheet>
  )
}
