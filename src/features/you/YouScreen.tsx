import { ACCOUNTS_ENABLED } from '../account/enabled'
import { useMemo, useState } from 'react'
import { BadgeIndianRupee, BanknoteArrowDown, Building2, Landmark, ChartPie, CircleCheck, ClipboardPaste, Coins, FileText, HandCoins, KeyRound, Languages, LayoutGrid, Repeat, ShieldCheck, Users, ReceiptText, Fingerprint } from 'lucide-react'
import { navigate } from '../../app/router'
import { Badge, Card, List, ListRow, Screen, SuccessBurst, Switch, useToast } from '../../components'
import { updateProfile, useDueRecurring, useFriends, usePools, useProfile, useRecurring, useStore, useSummary } from '../../data'
import { stuckStore } from '../../data/stores'
import { today } from '../../engine/dates'
import type { License } from '../../domain/types'
import { currencyName } from '../../lib/currencies'
import { currencySymbol, formatMoney } from '../../lib/money'
import { languageInfo, useLang, useT } from '../../i18n'
import { useHasFeature } from '../../pro'
import { COLLECT_PATH } from '../collect/paths'
import { useFeesLine } from '../fees/useFeesLine'
import { FEES_PATH } from '../fees/paths'
import { PastePaidReplySheet } from '../expense/PastePaidReplySheet'
import { POOLS_ENABLED } from '../pools/enabled'
import { InstallRow } from '../install'
import { ACCOUNT_PATH, useAccountPeek } from '../account'
import { REPORT_PATH } from '../report/paths'
import { ScoreCard } from '../score/ScoreCard'
import { ShagunHomeRow } from '../shagun/ShagunHomeRow'
import { PROOF_ENABLED, PROOF_PATH } from '../proof/enabled'
import { RENT_ENABLED, RENT_PATH } from '../rent/enabled'
import { STUCK_PATH } from '../stuck/paths'
import { summarize } from '../stuck/rules'
import { CurrencySheet } from '../bill/CurrencySheet'
import { BrandMark } from '../landing/BrandMark'
import { PaywallHost } from '../pro/PaywallSheet'
import { passSummary } from '../pro/plans'
import { RedeemSheet } from '../pro/RedeemSheet'
import { AppearanceSettings } from './AppearanceSettings'
import { DataSettings } from './DataSettings'
import { LanguageSheet } from './LanguageSheet'
import { ProCard } from './ProCard'
import { ProfileCard } from './ProfileCard'
import { SettingIcon } from './SettingIcon'
import { peopleLine, recurringLine } from './youLabels'
import settings from './Settings.module.css'
import styles from './YouScreen.module.css'

/**
 * `/app/you` — you and your settings: profile and UPI ID, Settle Pro, money owed to you (by
 * friends, and stuck with banks and shops), shortcuts (your people, recurring splits and
 * insights), currency and appearance, backups and exports, a Pro code to redeem, the legal pages,
 * and clearing everything off the phone.
 */
export function YouScreen() {
  const [redeemOpen, setRedeemOpen] = useState(false)
  const [celebrate, setCelebrate] = useState<License | null>(null)
  const t = useT()

  return (
    <Screen contentClassName={styles.content}>
      <ProfileCard />
      <ScoreCard />
      <ProCard />
      <Shortcuts />
      <Preferences />
      <DataSettings />
      <About onRedeem={() => setRedeemOpen(true)} />
      <Footer />

      <RedeemSheet
        open={redeemOpen}
        onClose={() => setRedeemOpen(false)}
        onRedeemed={(license) => {
          setRedeemOpen(false)
          setCelebrate(license)
        }}
      />
      {celebrate && <SuccessBurst title={t('you.celebrate.title')} subtitle={passSummary(celebrate)} onDone={() => setCelebrate(null)} />}
      <PaywallHost />
    </Screen>
  )
}

/** Money owed to you (friends', then what banks and shops hold), then the other shortcuts. */
function Shortcuts() {
  const friends = useFriends()
  const summary = useSummary()
  const owing = Object.values(summary.byFriend).filter((amount) => amount > 0).length
  const recurring = useRecurring()
  const due = useDueRecurring()
  const recurringOn = useHasFeature('recurring')
  const insightsOn = useHasFeature('insights')
  const t = useT()
  const [pasting, setPasting] = useState(false)
  const account = useAccountPeek()

  return (
    <>
      <section className={settings.section} aria-labelledby="you-owed">
        <h2 id="you-owed" className={settings.sectionTitle}>
          {t('you.owed.label')}
        </h2>
        <Card padding="none">
          <List aria-label={t('you.owed.label')}>
            <ListRow
              leading={
                <SettingIcon>
                  <BadgeIndianRupee />
                </SettingIcon>
              }
              title={t('collect.title')}
              subtitle={owing > 0 ? t('collect.line', { amount: formatMoney(summary.owedToMe, summary.currency, { trimZeros: true }), count: owing }) : t('collect.line.none')}
              onClick={() => navigate(COLLECT_PATH)}
              chevron
            />
            <StuckRow />
            <FeesRow />
          </List>
        </Card>
      </section>
      <section className={settings.section} aria-labelledby="you-shortcuts">
        <h2 id="you-shortcuts" className={settings.sectionTitle}>
          {t('you.shortcuts.label')}
        </h2>
        <Card padding="none">
          <List aria-label={t('you.shortcuts.label')}>
            <ListRow
              leading={
                <SettingIcon>
                  <Users />
                </SettingIcon>
              }
              title={t('you.shortcuts.people.title')}
              subtitle={peopleLine(friends)}
              onClick={() => navigate('/app/friends')}
              chevron
            />
            {ACCOUNTS_ENABLED && (
              <ListRow
                leading={
                  <SettingIcon>
                    <Fingerprint />
                  </SettingIcon>
                }
                title={t('account.you.row.title')}
                subtitle={account.status === 'signedIn' && account.me ? t('account.you.row.signedIn', { name: account.me.displayName }) : t('account.you.row.signedOut')}
                onClick={() => navigate(ACCOUNT_PATH)}
                chevron
              />
            )}
            {POOLS_ENABLED && <CollectionsRow />}
            <ListRow
              leading={
                <SettingIcon>
                  <Repeat />
                </SettingIcon>
              }
              title={t('you.shortcuts.recurring.title')}
              subtitle={recurringLine(recurring, due.length, recurringOn)}
              trailing={recurringOn ? undefined : <Badge tone="pro">Pro</Badge>}
              onClick={() => navigate('/app/recurring')}
              chevron
            />
            <ListRow
              leading={
                <SettingIcon>
                  <ChartPie />
                </SettingIcon>
              }
              title={t('you.shortcuts.insights.title')}
              subtitle={t('you.shortcuts.insights.subtitle')}
              trailing={insightsOn ? undefined : <Badge tone="pro">Pro</Badge>}
              onClick={() => navigate('/app/insights')}
              chevron
            />
            {PROOF_ENABLED && (
              <ListRow
                leading={
                  <SettingIcon>
                    <CircleCheck />
                  </SettingIcon>
                }
                title={t('proof.more.title')}
                subtitle={t('proof.more.subtitle')}
                onClick={() => navigate(PROOF_PATH)}
                chevron
              />
            )}
            {RENT_ENABLED && (
              <ListRow
                leading={
                  <SettingIcon>
                    <Building2 />
                  </SettingIcon>
                }
                title={t('rent.more.title')}
                subtitle={t('rent.more.subtitle')}
                onClick={() => navigate(RENT_PATH)}
                chevron
              />
            )}
            <ListRow
              leading={
                <SettingIcon>
                  <LayoutGrid />
                </SettingIcon>
              }
              title={t('tools.you.title')}
              subtitle={t('tools.you.subtitle')}
              onClick={() => navigate('/app/tools')}
              chevron
            />
            <ShagunHomeRow />
            <ListRow
              leading={
                <SettingIcon>
                  <ReceiptText />
                </SettingIcon>
              }
              title={t('report.title')}
              subtitle={t('report.you.subtitle')}
              onClick={() => navigate(REPORT_PATH)}
              chevron
            />
            <ListRow
              leading={
                <SettingIcon>
                  <ClipboardPaste />
                </SettingIcon>
              }
              title={t('expense.paidReply.paste.row')}
              subtitle={t('expense.paidReply.paste.rowSub')}
              aria-haspopup="dialog"
              onClick={() => setPasting(true)}
            />
          </List>
          <InstallRow />
          <PastePaidReplySheet open={pasting} onClose={() => setPasting(false)} />
        </Card>
      </section>
    </>
  )
}

/** "Stuck money · ₹4,700 with banks and shops" (or what it's for, while nothing is stuck). */
function StuckRow() {
  const t = useT()
  const list = useStore(stuckStore, (all) => all)
  const day = today()
  const summary = useMemo(() => summarize(list, day), [list, day])
  return (
    <ListRow
      leading={
        <SettingIcon>
          <BanknoteArrowDown />
        </SettingIcon>
      }
      title={t('stuck.title')}
      subtitle={summary.stuck > 0 ? t('stuck.you.line', { amount: formatMoney(summary.stuck, 'INR', { trimZeros: true }) }) : t('stuck.you.none')}
      onClick={() => navigate(STUCK_PATH)}
      chevron
    />
  )
}

/** Bank charges: what the bank owes you, or what it's for. */
function FeesRow() {
  const t = useT()
  const lines = useFeesLine()
  return (
    <ListRow
      leading={
        <SettingIcon>
          <Landmark />
        </SettingIcon>
      }
      title={t('fees.title')}
      subtitle={lines ? `${lines.title}. ${lines.line}` : t('fees.you.none')}
      onClick={() => navigate(FEES_PATH)}
      chevron
    />
  )
}

/** "Collections · 2 open" (or what they're for, before the first one). */
function CollectionsRow() {
  const t = useT()
  const open = usePools().filter((p) => p.closedAt === null).length
  return (
    <ListRow
      leading={
        <SettingIcon>
          <HandCoins />
        </SettingIcon>
      }
      title={t('you.shortcuts.collections.title')}
      subtitle={open > 0 ? t('you.shortcuts.collections.subtitle.open', { count: open }) : t('you.shortcuts.collections.subtitle.none')}
      onClick={() => navigate('/app/pools')}
      chevron
    />
  )
}

function Preferences() {
  const profile = useProfile()
  const toast = useToast()
  const [currencyOpen, setCurrencyOpen] = useState(false)
  const [languageOpen, setLanguageOpen] = useState(false)
  const t = useT()
  const lang = useLang()
  const code = profile.currency
  const symbol = currencySymbol(code)

  return (
    <section className={settings.section} aria-labelledby="you-preferences">
      <h2 id="you-preferences" className={settings.sectionTitle}>
        {t('you.pref.title')}
      </h2>
      <Card padding="none">
        <List>
          <ListRow
            leading={
              <SettingIcon>
                <Languages />
              </SettingIcon>
            }
            title={t('common.language.label')}
            subtitle={languageInfo(lang).native}
            onClick={() => setLanguageOpen(true)}
            chevron
          />
          <ListRow
            leading={
              <SettingIcon>
                <Coins />
              </SettingIcon>
            }
            title={t('you.pref.currency.title')}
            subtitle={`${currencyName(code)} · ${code}`}
            trailing={
              symbol !== code ? (
                <span className={settings.symbol} aria-hidden="true">
                  {symbol}
                </span>
              ) : undefined
            }
            onClick={() => setCurrencyOpen(true)}
            chevron
          />
        </List>
        <div className={settings.divided}>
          <AppearanceSettings />
        </div>
        <div className={settings.divided}>
          <Switch
            className={settings.switch}
            checked={profile.haptics}
            onChange={(haptics) => updateProfile({ haptics })}
            label={t('you.pref.haptics.title')}
            description={t('you.pref.haptics.description')}
          />
        </div>
      </Card>
      <LanguageSheet open={languageOpen} saved={profile.language ?? null} onClose={() => setLanguageOpen(false)} />
      <CurrencySheet
        open={currencyOpen}
        currency={code}
        title={t('you.pref.currency.title')}
        description={t('you.pref.currency.description')}
        onClose={() => setCurrencyOpen(false)}
        onSelect={(next) => {
          setCurrencyOpen(false)
          if (next === code) return
          updateProfile({ currency: next })
          toast(t('you.pref.currency.toast', { currency: currencyName(next) }), { tone: 'success' })
        }}
      />
    </section>
  )
}

function About({ onRedeem }: { onRedeem: () => void }) {
  const t = useT()
  return (
    <section className={settings.section} aria-labelledby="you-about">
      <h2 id="you-about" className={settings.sectionTitle}>
        {t('you.about.title')}
      </h2>
      <Card padding="none">
        <List>
          <ListRow
            leading={
              <SettingIcon>
                <KeyRound />
              </SettingIcon>
            }
            title={t('you.about.redeem.title')}
            subtitle={t('you.about.redeem.subtitle')}
            onClick={onRedeem}
            chevron
          />
          <ListRow
            leading={
              <SettingIcon>
                <ShieldCheck />
              </SettingIcon>
            }
            title={t('you.about.privacy.title')}
            subtitle={t('you.about.privacy.subtitle')}
            onClick={() => navigate('/privacy')}
            chevron
          />
          <ListRow
            leading={
              <SettingIcon>
                <FileText />
              </SettingIcon>
            }
            title={t('you.about.terms.title')}
            subtitle={t('you.about.terms.subtitle')}
            onClick={() => navigate('/terms')}
            chevron
          />
        </List>
      </Card>
    </section>
  )
}

function Footer() {
  const t = useT()
  return (
    <footer className={styles.footer}>
      <BrandMark size="sm" />
      <p className={styles.tagline}>{t('app.tagline')}</p>
      <p className={styles.small}>{t('you.footer.small')}</p>
    </footer>
  )
}
