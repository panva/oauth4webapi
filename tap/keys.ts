import * as lib from '../src/index.js'

export const algs = [
  'PS256',
  'PS384',
  'PS512',
  'RS256',
  'RS384',
  'RS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
  'Ed25519',
]
export const fails: string[] = []

for (const alg of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87']) {
  // @ts-ignore
  if (SubtleCrypto.supports?.('generateKey', alg)) {
    algs.push(alg)
  } else {
    fails.push(alg)
  }
}

export const keys = algs.reduce(
  (acc, alg) => {
    acc[alg] = lib.generateKeyPair(alg)
    return acc
  },
  {} as Record<string, Promise<CryptoKeyPair>>,
)
