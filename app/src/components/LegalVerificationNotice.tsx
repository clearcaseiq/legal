import { AlertTriangle } from 'lucide-react'
import {
  LEGAL_VERIFICATION_UNAVAILABLE,
  PLAINTIFF_VERIFICATION_NOTICE,
  type LegalVerification,
} from '../lib/legalVerification'

/**
 * The only filing-deadline verification warning in the web app. Render it once
 * per screen. A missing `verification` is treated as unverified.
 */
export default function LegalVerificationNotice({
  verification,
  audience,
  message,
  detail,
  compact = false,
  className = '',
}: {
  verification: LegalVerification | null | undefined
  audience: 'plaintiff' | 'attorney'
  /** Translated plaintiff notice; defaults to the API's English text. */
  message?: string
  /** Extra plaintiff-facing sentence, such as the government claim notice. */
  detail?: string | null
  compact?: boolean
  className?: string
}) {
  const { required, plaintiffNotice, reasons } = verification ?? LEGAL_VERIFICATION_UNAVAILABLE
  if (!required) return null

  return (
    <div
      role="status"
      data-testid="legal-verification-notice"
      className={`flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-950 ${
        compact ? 'px-2.5 py-2 text-[11px] leading-4' : 'px-3 py-2.5 text-sm'
      } ${className}`}
    >
      <AlertTriangle className={`mt-0.5 shrink-0 ${compact ? 'h-3 w-3' : 'h-4 w-4'}`} aria-hidden />
      {audience === 'plaintiff' ? (
        <div>
          <p className="font-semibold">{message || plaintiffNotice || PLAINTIFF_VERIFICATION_NOTICE}</p>
          {detail ? <p className="mt-0.5">{detail}</p> : null}
        </div>
      ) : (
        <div>
          <p className="font-semibold">Attorney must verify this filing deadline</p>
          <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
            {reasons.map((reason) => (
              <li key={reason.code}>{reason.text}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
