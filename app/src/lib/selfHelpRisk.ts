/**
 * Reasons a self-help demand may be a poor fit, read from the answers that
 * carry them.
 *
 * The check used to search the case JSON for words, so field names
 * (`"fracture": false`, `surgeryStatus`) and unrelated answers (a "minor"
 * injury, "minor" car damage) raised the minors / serious-injury warning on
 * every case.
 */
export interface SelfHelpRisk {
  level: 'Attorney review strongly recommended' | 'Use caution' | 'Potential DIY fit'
  tone: 'red' | 'amber' | 'emerald'
  flags: string[]
}

const SURGERY_DISCUSSED = new Set(['recommended', 'scheduled', 'completed'])

export function selfHelpRisk(facts: any): SelfHelpRisk {
  const damages = facts?.damages || {}
  const injuries: any[] = Array.isArray(facts?.injuries) ? facts.injuries.filter((i: any) => i && typeof i === 'object') : []
  const treatment = Array.isArray(facts?.treatment) ? facts.treatment : []
  const intake = facts?.intakeData || {}
  const defendantType = facts?.liability?.defendantType ?? intake?.branch?.defendantType
  const diagnoses = injuries.flatMap((i) => (Array.isArray(i.diagnoses) ? i.diagnoses : []))
  const surgeryStatus = intake?.injuryDetails?.surgeryStatus

  const seriousInjury =
    injuries.some((i) => i.fracture === true || i.tbi === true || ['serious', 'surgery'].includes(i.description)) ||
    diagnoses.some((d) => d === 'fracture' || d === 'tbi') ||
    SURGERY_DISCUSSED.has(surgeryStatus)

  const flags = [
    Number(damages.med_charges || 0) >= 25000 && 'Medical bills are high enough that attorney review may materially change strategy.',
    Number(damages.wage_loss || 0) >= 10000 && 'Wage loss appears significant and may need stronger proof or expert support.',
    treatment.length >= 4 && 'There may be ongoing treatment or a more complex medical timeline.',
    intake.injuredParty === 'child' && 'The injured person is a child; settlements for minors usually need court approval.',
    (intake.injuredParty === 'deceased' || facts?.claimType === 'wrongful_death') &&
      'This involves a death, which is handled as a wrongful death claim.',
    seriousInjury && 'Your answers describe a serious injury, such as a fracture, head injury or surgery.',
    (defendantType === 'government' || facts?.incident?.publicEntity === true) &&
      'A government agency is involved, which has a much shorter written-claim deadline.',
  ].filter(Boolean) as string[]

  if (flags.length >= 2) return { level: 'Attorney review strongly recommended', tone: 'red', flags }
  if (flags.length === 1) return { level: 'Use caution', tone: 'amber', flags }
  return {
    level: 'Potential DIY fit',
    tone: 'emerald',
    flags: ['This appears more suitable for a self-help demand package, but review any release before signing.'],
  }
}
