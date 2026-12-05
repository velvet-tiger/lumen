import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * Seals a secret that Lumen must send again, such as a Kelpie workspace key
 * (VEL-556, ADR-0024). A hash cannot do that job, so this is encryption.
 *
 * AES-256-GCM under one 32-byte key from the environment. Each seal draws a
 * new 96-bit IV. The context, which is the workspace id, is bound as
 * additional authenticated data. A value copied to another row then fails to
 * open.
 *
 * Format: `v1:<iv>:<tag>:<ciphertext>`, each part base64. `v1` names the
 * format, so a later format can be told apart.
 */

const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const FORMAT = 'v1'
const ALGORITHM = 'aes-256-gcm'

/** A sealed value that will not open: the key or the context is wrong, or the value changed or is not in this format. */
export class SecretOpenError extends Error {
  override readonly name = 'SecretOpenError'
}

export interface SecretCipher {
  /** Seals `plaintext` for `context`. The result holds no plaintext. */
  seal(plaintext: string, context: string): string
  /** Opens a value sealed for the same `context`. Throws `SecretOpenError` for anything else. */
  open(sealed: string, context: string): string
}

/** Builds a cipher. Throws at once when the key is not 32 bytes, so a bad key never seals anything. */
export function createSecretCipher(key: Buffer): SecretCipher {
  if (key.length !== KEY_BYTES) {
    throw new Error(`A secret cipher key must be ${KEY_BYTES} bytes, got ${key.length}.`)
  }

  return {
    seal(plaintext, context) {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES })
      cipher.setAAD(Buffer.from(context, 'utf8'))
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])

      return [FORMAT, iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':')
    },

    open(sealed, context) {
      const parts = parseSealed(sealed)
      const decipher = createDecipheriv(ALGORITHM, key, parts.iv, { authTagLength: TAG_BYTES })
      decipher.setAAD(Buffer.from(context, 'utf8'))
      decipher.setAuthTag(parts.tag)

      try {
        return Buffer.concat([decipher.update(parts.body), decipher.final()]).toString('utf8')
      } catch (error: unknown) {
        // GCM reports a failed authentication as one generic error. Wrap it, so the
        // caller sees the reason in our terms and never the library's message.
        throw new SecretOpenError('A sealed secret did not open: the key or the context is wrong, or the value changed.', { cause: error })
      }
    },
  }
}

interface SealedParts {
  readonly iv: Buffer
  readonly tag: Buffer
  readonly body: Buffer
}

function parseSealed(sealed: string): SealedParts {
  const [format, iv, tag, body, ...rest] = sealed.split(':')

  if (format !== FORMAT || iv === undefined || tag === undefined || body === undefined || rest.length > 0) {
    throw new SecretOpenError('A sealed secret is not in a format this build reads.')
  }

  const parts = { iv: Buffer.from(iv, 'base64'), tag: Buffer.from(tag, 'base64'), body: Buffer.from(body, 'base64') }

  if (parts.iv.length !== IV_BYTES || parts.tag.length !== TAG_BYTES) {
    throw new SecretOpenError('A sealed secret has an IV or tag of the wrong length.')
  }

  return parts
}
