export interface SecretCodec {
  available: boolean
  encrypt: (plain: string) => string
  decrypt: (cipher: string) => string
}

const PREFIX = 'enc:'

/** Encrypt at rest when the OS keychain is available; leave legacy plain values readable. */
export function sealKey(key: string | undefined, codec: SecretCodec): string | undefined {
  if (!key) return key
  if (key.startsWith(PREFIX) || !codec.available) return key
  return `${PREFIX}${codec.encrypt(key)}`
}

export function openKey(value: string | undefined, codec: SecretCodec): string | undefined {
  if (!value || !value.startsWith(PREFIX)) return value
  if (!codec.available) return undefined
  try {
    return codec.decrypt(value.slice(PREFIX.length))
  } catch {
    return undefined
  }
}
