import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { TRAY_ICON } from '../src/main/trayIcon'

const PNG_SIGNATURE = '89504e470d0a1a0a'

function readPng(dataURL: string) {
  const file = Buffer.from(dataURL.split(',')[1], 'base64')
  return {
    signature: file.subarray(0, 8).toString('hex'),
    width: file.readUInt32BE(16),
    height: file.readUInt32BE(20),
    pixels: () => {
      const data: Buffer[] = []
      for (let offset = 8; offset < file.length; offset += file.readUInt32BE(offset) + 12) {
        if (file.toString('latin1', offset + 4, offset + 8) === 'IDAT') data.push(file.subarray(offset + 8, offset + 8 + file.readUInt32BE(offset)))
      }
      return inflateSync(Buffer.concat(data))
    }
  }
}

describe('tray icon', () => {
  // Electron's nativeImage reads PNG and JPEG only: any other format leaves the menu bar item blank.
  it.each([1, 2])('is a PNG with something drawn on it at scale %i', (scaleFactor) => {
    const icon = readPng(TRAY_ICON.find((image) => image.scaleFactor === scaleFactor)?.dataURL ?? '')
    expect(icon.signature).toBe(PNG_SIGNATURE)
    expect([icon.width, icon.height]).toEqual([18 * scaleFactor, 18 * scaleFactor])
    expect(icon.pixels().some((byte) => byte > 0)).toBe(true)
  })
})
