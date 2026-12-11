import { describe, expect, it } from 'vitest'
import { detectLines, snapToLine } from './pdfLines'

/** A white RGBA image with the given dark rectangles. */
function image(width: number, height: number, rects: Array<[x: number, y: number, w: number, h: number]>) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const [rx, ry, rw, rh] of rects) {
    for (let y = ry; y < ry + rh; y++) {
      for (let x = rx; x < rx + rw; x++) {
        const i = (y * width + x) * 4
        data[i] = data[i + 1] = data[i + 2] = 0
      }
    }
  }
  return data
}

describe('detectLines', () => {
  it('finds thin horizontal rules and ignores short marks and thick boxes', () => {
    const lines = detectLines(
      image(200, 400, [
        [20, 100, 80, 1], // signature line
        [120, 300, 60, 2], // a 2px rule
        [20, 200, 5, 1], // too short
        [20, 250, 100, 40], // filled box
      ]),
      200,
      400,
    )
    expect(lines).toHaveLength(2)
    expect(lines[0]).toEqual({ x: 0.1, y: 100.5 / 400, width: 0.4 })
    expect(lines[1].x).toBeCloseTo(0.6)
    expect(lines[1].y).toBeCloseTo(301 / 400)
  })
})

describe('snapToLine', () => {
  const line = { x: 0.1, y: 0.5, width: 0.4 }
  const field = { x: 0.15, y: 0.46, width: 0.3, height: 0.045, type: 'signature' as const }

  it('sets a nearby field on the line, inside its ends', () => {
    const snapped = snapToLine({ ...field, x: 0.3 }, [line])
    expect(snapped?.y).toBeCloseTo(0.455)
    expect(snapped?.x).toBeCloseTo(0.2)
  })

  it('leaves fields far from any line, and checkboxes, alone', () => {
    expect(snapToLine({ ...field, y: 0.3 }, [line])).toBeNull()
    expect(snapToLine({ ...field, x: 0.7 }, [line])).toBeNull()
    expect(snapToLine({ ...field, type: 'checkbox' }, [line])).toBeNull()
  })
})
