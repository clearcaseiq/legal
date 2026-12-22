import { describe, expect, it } from 'vitest'
import * as publicCaSol from './publicCaSol'

describe('publicCaSol', () => {
  it('holds labels only and does not calculate deadlines in the browser', () => {
    expect(Object.keys(publicCaSol).filter((name) => /compute|calculate/i.test(name))).toEqual([])
  })
})
