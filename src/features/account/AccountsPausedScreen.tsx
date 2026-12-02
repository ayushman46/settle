import { HardDriveDownload } from 'lucide-react'
import { goBack, navigate } from '../../app/router'
import { Button, EmptyState, Screen, TopBar } from '../../components'
import { useT } from '../../i18n'

/**
 * What the account pages show while accounts are paused (`ACCOUNTS_ENABLED` is false): there's
 * no sign-in for now, everything is kept on this phone, and accounts made earlier are kept safe.
 */
export function AccountsPausedScreen() {
  const t = useT()
  return (
    <Screen header={<TopBar onBack={() => goBack('/app')} />}>
      <EmptyState
        icon={<HardDriveDownload />}
        title={t('account.paused.title')}
        text={t('account.paused.text')}
        action={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--s-2)', justifyContent: 'center' }}>
            <Button onClick={() => navigate('/app', { replace: true })}>{t('account.paused.home')}</Button>
            <Button variant="tonal" onClick={() => navigate('/app/you')}>
              {t('account.paused.backup')}
            </Button>
          </div>
        }
      />
    </Screen>
  )
}
