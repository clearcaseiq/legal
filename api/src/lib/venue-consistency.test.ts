import { describe, expect, it } from 'vitest'
import { incidentPlace, venueConflicts, venueLabel } from './venue-consistency'

describe('incidentPlace', () => {
  it('resolves a California city to its county', () => {
    expect(incidentPlace('Telegraph Ave at 40th St, Oakland, CA')).toEqual({ city: 'Oakland', county: 'Alameda', state: 'CA', countyVia: 'city' })
  })

  it('takes a stated county over any city lookup', () => {
    expect(incidentPlace('Interstate 5 northbound near Templin Highway, Los Angeles County, CA')).toMatchObject({ county: 'Los Angeles', countyVia: 'stated' })
  })

  it('reads a state name and a ZIP code', () => {
    expect(incidentPlace('1880 W Olive Ave, Burbank, California 91506')).toMatchObject({ city: 'Burbank', county: 'Los Angeles', state: 'CA' })
  })

  it('does not guess a county for a city outside California', () => {
    expect(incidentPlace('Main St, Reno, NV')).toMatchObject({ city: 'Reno', county: null, state: 'NV', countyVia: 'none' })
  })

  it('returns nothing from an empty or unstructured location', () => {
    expect(incidentPlace(null)).toEqual({ city: null, county: null, state: null, countyVia: 'none' })
    expect(incidentPlace('the parking lot')).toMatchObject({ county: null, state: null })
  })
})

describe('venueConflicts', () => {
  it('flags the synthetic surgery case: Oakland incident venued in San Francisco County', () => {
    const [c, ...rest] = venueConflicts({ incidentLocation: 'Telegraph Ave at 40th St, Oakland, CA', venueState: 'CA', venueCounty: 'San Francisco' })
    expect(rest).toEqual([])
    expect(c.key).toBe('venue-county:alameda-san francisco')
    expect(c.title).toBe('The incident was in Alameda County but the case is venued in San Francisco County')
    expect(c.detail).toContain('Oakland is in Alameda County')
  })

  it('accepts a venue that matches the incident county, with or without the County suffix', () => {
    expect(venueConflicts({ incidentLocation: 'Telegraph Ave at 40th St, Oakland, CA', venueState: 'CA', venueCounty: 'Alameda County' })).toEqual([])
    expect(venueConflicts({ incidentLocation: 'Figueroa St at W 7th St, Los Angeles, CA', venueState: 'CA', venueCounty: 'los angeles' })).toEqual([])
  })

  it('flags an incident in another state, and stops there', () => {
    const found = venueConflicts({ incidentLocation: 'Main St, Reno, Nevada', venueState: 'CA', venueCounty: 'Placer' })
    expect(found.map((c) => c.key)).toEqual(['venue-state:NV-CA'])
  })

  it('stays silent when either side is unknown rather than inferring venue', () => {
    expect(venueConflicts({ incidentLocation: 'Telegraph Ave at 40th St, Oakland, CA', venueState: 'CA', venueCounty: null })).toEqual([])
    expect(venueConflicts({ incidentLocation: 'the parking lot', venueState: 'CA', venueCounty: 'Alameda' })).toEqual([])
    expect(venueConflicts({ incidentLocation: null, venueState: 'CA', venueCounty: 'Alameda' })).toEqual([])
  })
})

describe('venueLabel', () => {
  it('names the county as a county so it cannot be read as a city', () => {
    expect(venueLabel('San Francisco', 'CA')).toBe('San Francisco County, CA')
    expect(venueLabel('Alameda County', 'CA')).toBe('Alameda County, CA')
    expect(venueLabel(null, 'CA')).toBe('CA')
    expect(venueLabel(null, null)).toBeNull()
  })
})
