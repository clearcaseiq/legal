/**
 * Whether medical bills and wage-loss proof are on file for the claimant
 * Results page.
 *
 * Only an upload, or an amount read from one (`extracted_*`), counts. A bill
 * range the claimant picked, a typed amount, or the $5,000 placeholder written
 * when a claimant answers "yes, I missed work" is a reported figure: it is
 * shown as reported, and the prompt to upload the document stays.
 */
export interface EvidenceFileLike {
  category?: string | null
  originalName?: string | null
  aiClassification?: string | null
  aiSummary?: string | null
}

export function isLostWageEvidence(file: EvidenceFileLike): boolean {
  const text = `${file?.category ?? ''} ${file?.originalName ?? ''} ${file?.aiClassification ?? ''} ${file?.aiSummary ?? ''}`.toLowerCase()
  return /\b(wage|wages|lost wages|payroll|pay stub|employer|income|earnings)\b/.test(text)
}

export function evidenceOnFile(
  files: EvidenceFileLike[],
  damages: Record<string, unknown> | null | undefined,
): { hasMedicalBills: boolean; hasWageLossProof: boolean } {
  const d = damages || {}
  return {
    hasMedicalBills:
      files.some((f) => f.category === 'bills' && !isLostWageEvidence(f)) || Number(d.extracted_med_charges || 0) > 0,
    hasWageLossProof:
      files.some((f) =>
        f.category === 'wage_loss' || f.category === 'wage_verification' || (f.category === 'bills' && isLostWageEvidence(f))) ||
      Number(d.extracted_wage_loss || 0) > 0,
  }
}
