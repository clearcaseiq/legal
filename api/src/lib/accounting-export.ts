export type AccountingRow = {
  date: string
  type: string
  description: string
  amount: number
  account: string
  assessmentId: string
}

function cell(value: string | number) {
  const text = String(value ?? '')
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/** QuickBooks-style CSV. This is a download, not a live posting to an accounting system. */
export function toAccountingCsv(rows: AccountingRow[]): string {
  const header = ['Date', 'Type', 'Description', 'Amount', 'Account', 'AssessmentId']
  const lines = rows.map((row) =>
    [row.date, row.type, row.description, row.amount.toFixed(2), row.account, row.assessmentId].map(cell).join(','),
  )
  return [header.join(','), ...lines].join('\n')
}
