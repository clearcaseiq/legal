import { describe, expect, it } from 'vitest'
import { shouldRegisterPushDevice } from './pushRegistration'

describe('push device registration', () => {
  it('registers authenticated attorney and plaintiff devices', () => {
    expect(shouldRegisterPushDevice(true, 'attorney')).toBe(true)
    expect(shouldRegisterPushDevice(true, 'plaintiff')).toBe(true)
  })

  it('does not register before authentication', () => {
    expect(shouldRegisterPushDevice(false, 'plaintiff')).toBe(false)
    expect(shouldRegisterPushDevice(true, null)).toBe(false)
  })
})
