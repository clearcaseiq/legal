import { useState } from 'react'
import { Mail } from 'lucide-react'
import { useLanguage } from '../contexts/LanguageContext'
import { saveResultsContact } from '../lib/api-plaintiff'
import { isValidEmail } from '../lib/email'
import { formatPhoneInput, validatePhoneField } from '../lib/phone'
import { SMS_CONSENT_VERSION } from '../lib/smsConsent'

/**
 * Asks for an email or phone on the results page, for a claimant who skipped
 * them at intake. Without one there is no way to send their report or reach
 * them about the case.
 */
export default function ResultsContactPrompt({ assessmentId, onSaved }: { assessmentId: string; onSaved?: () => void }) {
  const { t, language } = useLanguage()
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  if (saved) {
    return (
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800" role="status">
        {t('results.contactPrompt.saved')}
      </div>
    )
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedEmail = email.trim()
    const trimmedPhone = phone.trim()
    if (!trimmedEmail && !trimmedPhone) return setError(t('results.contactPrompt.needOne'))
    if (trimmedEmail && !isValidEmail(trimmedEmail)) return setError(t('intake.contact_emailError'))
    if (trimmedPhone && validatePhoneField(trimmedPhone)) return setError(t('intake.contact_phoneError'))
    setError(null)
    setSaving(true)
    try {
      await saveResultsContact(assessmentId, {
        email: trimmedEmail || undefined,
        phone: trimmedPhone || undefined,
        smsConsent: trimmedPhone ? { version: SMS_CONSENT_VERSION, locale: language } : undefined,
      })
      setSaved(true)
      onSaved?.()
    } catch {
      setError(t('results.contactPrompt.failed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} className="rounded-2xl border border-brand-200 bg-brand-50/50 p-5 shadow-sm" data-testid="results-contact-prompt">
      <p className="flex items-center gap-1.5 font-display text-base font-semibold text-slate-900">
        <Mail className="h-4 w-4 text-brand-600" aria-hidden /> {t('results.contactPrompt.title')}
      </p>
      <p className="mt-1 text-sm text-slate-600">{t('results.contactPrompt.body')}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <input
          type="email"
          inputMode="email"
          autoComplete="email"
          aria-label={t('intake.contact_emailShort')}
          placeholder={t('intake.contact_emailShort')}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="input"
        />
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          aria-label={t('results.contactPrompt.phone')}
          placeholder={t('results.contactPrompt.phone')}
          value={phone}
          onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
          className="input"
        />
      </div>
      {/* Same disclosure, and version, as the intake phone field. */}
      <p className="mt-2 whitespace-pre-line text-[11px] leading-snug text-slate-500">
        {t('intake.contact_smsConsent')}{' '}
        <a href="/terms-of-service" target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">{t('intake.contact_smsConsentTerms')}</a>
        {' '}&{' '}
        <a href="/privacy-policy" target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">{t('intake.contact_smsConsentPrivacy')}</a>.
      </p>
      {error && <p className="mt-2 text-xs text-red-600" role="alert">{error}</p>}
      <button type="submit" disabled={saving} className="btn-primary mt-3 disabled:opacity-50">
        {saving ? t('results.contactPrompt.saving') : t('results.contactPrompt.save')}
      </button>
    </form>
  )
}
