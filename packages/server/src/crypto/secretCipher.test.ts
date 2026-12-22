import { describe, expect, it } from 'vitest'

import { createSecretCipher, SecretOpenError } from './secretCipher.ts'

const KEY = Buffer.alloc(32, 0x07)
const OTHER_KEY = Buffer.alloc(32, 0x08)
const PLAINTEXT = 'kp_live_example_key_1234'

describe('sealing a secret', () => {
  const cipher = createSecretCipher(KEY)

  it('opens what it sealed, for the same context', () => {
    expect(cipher.open(cipher.seal(PLAINTEXT, 'workspace-1'), 'workspace-1')).toBe(PLAINTEXT)
  })

  it('round-trips text outside ASCII', () => {
    const text = 'ключ-🔑-kp_live_12345678'

    expect(cipher.open(cipher.seal(text, 'workspace-1'), 'workspace-1')).toBe(text)
  })

  it('holds no plaintext and uses the v1 format', () => {
    const sealed = cipher.seal(PLAINTEXT, 'workspace-1')

    expect(sealed).not.toContain(PLAINTEXT)
    expect(sealed.split(':')).toHaveLength(4)
    expect(sealed.startsWith('v1:')).toBe(true)
  })

  it('seals the same plaintext differently each time, because each seal draws a new IV', () => {
    expect(cipher.seal(PLAINTEXT, 'workspace-1')).not.toBe(cipher.seal(PLAINTEXT, 'workspace-1'))
  })

  it('refuses to open for another context, so a value copied to another workspace does not open', () => {
    const sealed = cipher.seal(PLAINTEXT, 'workspace-1')

    expect(() => cipher.open(sealed, 'workspace-2')).toThrow(SecretOpenError)
  })

  it('refuses a value whose ciphertext was changed', () => {
    const [format = '', iv = '', tag = '', body = ''] = cipher.seal(PLAINTEXT, 'workspace-1').split(':')
    const changed = Buffer.from(body, 'base64')
    changed.writeUInt8(changed.readUInt8(0) ^ 0xff, 0)

    expect(() => cipher.open([format, iv, tag, changed.toString('base64')].join(':'), 'workspace-1')).toThrow(SecretOpenError)
  })

  it('refuses a value sealed under another key', () => {
    const sealed = createSecretCipher(OTHER_KEY).seal(PLAINTEXT, 'workspace-1')

    expect(() => cipher.open(sealed, 'workspace-1')).toThrow(SecretOpenError)
  })

  it('refuses a value that is not in the v1 format', () => {
    expect(() => cipher.open('not-a-sealed-value', 'workspace-1')).toThrow(SecretOpenError)
    expect(() => cipher.open(`${cipher.seal(PLAINTEXT, 'workspace-1')}:extra`, 'workspace-1')).toThrow(SecretOpenError)
    expect(() => cipher.open(cipher.seal(PLAINTEXT, 'workspace-1').replace('v1:', 'v2:'), 'workspace-1')).toThrow(SecretOpenError)
  })

  it('refuses an IV or tag of the wrong length before it tries to open', () => {
    const shortIv = ['v1', Buffer.alloc(8).toString('base64'), Buffer.alloc(16).toString('base64'), 'AAAA'].join(':')
    const shortTag = ['v1', Buffer.alloc(12).toString('base64'), Buffer.alloc(8).toString('base64'), 'AAAA'].join(':')

    expect(() => cipher.open(shortIv, 'workspace-1')).toThrow(/IV or tag of the wrong length/u)
    expect(() => cipher.open(shortTag, 'workspace-1')).toThrow(/IV or tag of the wrong length/u)
  })
})

describe('creating a cipher', () => {
  it('refuses a key that is not 32 bytes, so a bad key never seals anything', () => {
    expect(() => createSecretCipher(Buffer.alloc(16))).toThrow(/must be 32 bytes, got 16/u)
    expect(() => createSecretCipher(Buffer.alloc(33))).toThrow(/must be 32 bytes, got 33/u)
  })
})
