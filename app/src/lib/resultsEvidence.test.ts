import { describe, expect, it } from 'vitest'
import { evidenceOnFile } from './resultsEvidence'

describe('evidenceOnFile', () => {
  it('does not count a picked bill range or typed amount as bills on file', () => {
    expect(evidenceOnFile([], { med_charges: 7500, med_charges_source: 'self_reported' }).hasMedicalBills).toBe(false)
    expect(evidenceOnFile([], { estimated_med_charges: 30000 }).hasMedicalBills).toBe(false)
  })

  it('does not count the $5,000 missed-work placeholder as wage proof', () => {
    expect(evidenceOnFile([], { wage_loss: 5000 }).hasWageLossProof).toBe(false)
    expect(evidenceOnFile([], { estimated_wage_loss: 5000 }).hasWageLossProof).toBe(false)
  })

  it('counts an uploaded bill and an amount read from one', () => {
    expect(evidenceOnFile([{ category: 'bills', originalName: 'er-bill.pdf' }], {}).hasMedicalBills).toBe(true)
    expect(evidenceOnFile([], { extracted_med_charges: 1840 }).hasMedicalBills).toBe(true)
  })

  it('counts wage documents, including a pay stub filed under bills, as wage proof and not as medical bills', () => {
    const payStub = [{ category: 'bills', originalName: 'pay stub march.pdf' }]
    expect(evidenceOnFile(payStub, {})).toEqual({ hasMedicalBills: false, hasWageLossProof: true })
    expect(evidenceOnFile([{ category: 'wage_loss' }], {}).hasWageLossProof).toBe(true)
    expect(evidenceOnFile([], { extracted_wage_loss: 2200 }).hasWageLossProof).toBe(true)
  })

  it('does not take a medical record that mentions an employer as wage proof', () => {
    const record = [{ category: 'medical_records', aiSummary: 'Patient injured at employer premises' }]
    expect(evidenceOnFile(record, {}).hasWageLossProof).toBe(false)
  })
})
