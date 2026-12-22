import { describe, expect, it } from 'vitest'
import { addDays, parseLegalDate } from './legal-date'

describe('parseLegalDate', () => {
  it('accepts real calendar days, including leap days', () => {
    expect(parseLegalDate('2024-02-29')).toEqual({ status: 'valid', day: '2024-02-29', earliestDay: '2024-02-29' })
    expect(parseLegalDate('12/25/2023')).toMatchObject({ status: 'valid', day: '2023-12-25' })
    expect(parseLegalDate('25/12/2023')).toMatchObject({ status: 'valid', day: '2023-12-25' })
  })

  it.each(['2023-02-29', '2023-02-30', '2023-04-31', '2023-00-10', '2023-01-00', '13/13/2023', 'soon', '2023-01-01Tnope'])(
    '%s is invalid rather than rolled over',
    (value) => expect(parseLegalDate(value)).toEqual({ status: 'invalid' }),
  )

  it.each(['03/04/2023', '2023', '2023-03'])('%s is ambiguous', (value) => {
    expect(parseLegalDate(value)).toEqual({ status: 'ambiguous' })
  })

  it.each([null, undefined, '', '  '])('%p is missing', (value) => {
    expect(parseLegalDate(value)).toEqual({ status: 'missing' })
  })

  it('keeps stored calendar dates on their own day', () => {
    for (const value of ['2023-03-25T00:00:00.000Z', '2023-03-25T12:00:00Z', new Date('2023-03-25T00:00:00Z')]) {
      expect(parseLegalDate(value)).toEqual({ status: 'valid', day: '2023-03-25', earliestDay: '2023-03-25' })
    }
  })

  it('reports that a real UTC time may be the previous local day', () => {
    expect(parseLegalDate('2023-03-25T03:00:00.000Z')).toEqual({
      status: 'valid',
      day: '2023-03-25',
      earliestDay: '2023-03-24',
    })
  })
})

it('addDays crosses month and year ends', () => {
  expect(addDays('2024-01-01', -1)).toBe('2023-12-31')
  expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
})