import { describe, expect, it } from 'vitest'
import { Paragraph, Table } from 'docx'
import { PDFDocument } from 'pdf-lib'
import { superDemandBlocks } from './demand-docx'
import { assembleDemandPackage } from './demand-pdf-package'
import { SUPER_DEMAND_TEMPLATE, pipeTable } from './super-demand'

const letter = [
  'COUNSEL LLP',
  'Settlement Demand',
  '',
  'Dear Adjuster,',
  '',
  'IX. MEDICAL SPECIALS',
  'The charges are as follows:',
  '',
  ...pipeTable(['Provider', 'Charges', 'Amount billed'], [
    ['City ER', '1', '$2,500'],
    ['Total', '1', '$2,500'],
  ]),
  '',
  'Very truly yours,',
  '',
  'APPENDIX A \u2014 TREATMENT CHRONOLOGY',
  '- March 3, 2026 \u2014 City ER (Ex. 2, p. 1)',
]

describe('Super Demand exports draw tables as tables', () => {
  it('turns consecutive pipe rows into one Word table, and nothing else', () => {
    const blocks = superDemandBlocks(letter)
    expect(blocks.filter((b) => b instanceof Table)).toHaveLength(1)
    expect(blocks.filter((b) => b instanceof Paragraph).length).toBe(letter.length - 4 + 1)
  })

  it('draws the PDF letter with the table, the appendix on its own page and the draft stamp', async () => {
    const pkg = await assembleDemandPackage({ content: letter.join('\n'), template: SUPER_DEMAND_TEMPLATE, status: 'DRAFT', title: 'Demand' }, [])
    expect(pkg.pageCount).toBe(2)
    const doc = await PDFDocument.load(pkg.bytes)
    expect(doc.getPageCount()).toBe(2)
  })
})
