import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'

import * as jose from 'jose'
import setup, {
  client,
  endpoint,
  getResponse,
  issuer,
  setupJwks,
  teardown,
  type ContextWithAlgs,
} from './_setup.js'
import * as lib from './_lib.js'
import { mangleJwtSignature } from './_tools.js'

const context = {} as ContextWithAlgs

before(() => setup(context))
before(() => setupJwks(context))
after(() => teardown(context))

type JWTType = 'id_token' | 'userinfo' | 'introspection'

function response(type: JWTType, jwt: string) {
  if (type === 'id_token') {
    return getResponse(
      JSON.stringify({ access_token: 'token', token_type: 'Bearer', id_token: jwt }),
    )
  }
  return getResponse(jwt, {
    headers: new Headers({
      'content-type':
        type === 'userinfo' ? 'application/jwt' : 'application/token-introspection+jwt',
    }),
  })
}

function sign(type: JWTType, alg = 'ES256') {
  return new jose.SignJWT(
    type === 'introspection' ? { token_introspection: { active: true } } : { sub: 'subject' },
  )
    .setProtectedHeader({ alg, typ: type === 'introspection' ? 'token-introspection+jwt' : 'JWT' })
    .setIssuer(issuer.issuer)
    .setAudience(client.client_id)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(context[alg].privateKey)
}

function withAlgorithm(jwt: string, alg: unknown) {
  const [encodedHeader, payload, signature] = jwt.split('.')
  const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString())
  return `${Buffer.from(JSON.stringify({ ...header, alg })).toString('base64url')}.${payload}.${signature}`
}

for (const [name, type, process] of [
  ['authorization code', 'id_token', lib.processAuthorizationCodeResponse],
  ['refresh token', 'id_token', lib.processRefreshTokenResponse],
  ['device code', 'id_token', lib.processDeviceCodeResponse],
  ['CIBA', 'id_token', lib.processBackchannelAuthenticationGrantResponse],
  ['client credentials', 'id_token', lib.processClientCredentialsResponse],
  ['generic token endpoint', 'id_token', lib.processGenericTokenEndpointResponse],
  [
    'UserInfo',
    'userinfo',
    (as: lib.AuthorizationServer, client: lib.Client, response: Response) =>
      lib.processUserInfoResponse(as, client, 'subject', response),
  ],
  ['introspection', 'introspection', lib.processIntrospectionResponse],
] as const) {
  test(`${name} only enforces client algorithm pins during processing`, async () => {
    const jwt = await sign(type)
    const as = { ...issuer, [`${type}_signing_alg_values_supported`]: ['RS256'] }

    await process(issuer, client, response(type, jwt))
    await process(as, client, response(type, jwt))
    await process(as, { ...client, [`${type}_signed_response_alg`]: 'ES256' }, response(type, jwt))
    await assert.rejects(
      process(as, { ...client, [`${type}_signed_response_alg`]: 'RS256' }, response(type, jwt)),
      { code: lib.INVALID_RESPONSE, message: 'unexpected JWT "alg" header parameter' },
    )
  })

  test(`${name} enforces algorithm metadata when validating signatures`, async () => {
    const jwt = await sign(type)
    const as = {
      ...issuer,
      jwks_uri: endpoint('jwks'),
      [`${type}_signing_alg_values_supported`]: ['RS256'],
    }
    const ref = response(type, jwt)
    await process(as, client, ref)
    await assert.rejects(lib.validateApplicationLevelSignature(as, ref), {
      code: lib.INVALID_RESPONSE,
      message: 'unexpected JWT "alg" header parameter',
    })

    const supported = { ...as, [`${type}_signing_alg_values_supported`]: ['ES256'] }
    await lib.validateApplicationLevelSignature(supported, ref)

    const invalid = response(type, mangleJwtSignature(jwt))
    await process(supported, client, invalid)
    await assert.rejects(lib.validateApplicationLevelSignature(supported, invalid), {
      code: lib.INVALID_RESPONSE,
      message: 'JWT signature verification failed',
    })

    const pinned = response(type, jwt)
    await process(as, { ...client, [`${type}_signed_response_alg`]: 'ES256' }, pinned)
    await lib.validateApplicationLevelSignature(as, pinned)
  })

  test(`${name} validates signatures without algorithm metadata`, async () => {
    const as = { ...issuer, jwks_uri: endpoint('jwks') }
    for (const alg of ['ES256', 'RS256']) {
      const jwt = await sign(type, alg)
      const ref = response(type, jwt)
      await process(as, client, ref)
      await lib.validateApplicationLevelSignature(as, ref)

      const invalid = response(type, mangleJwtSignature(jwt))
      await process(as, client, invalid)
      await assert.rejects(lib.validateApplicationLevelSignature(as, invalid), {
        code: lib.INVALID_RESPONSE,
        message: 'JWT signature verification failed',
      })
    }
  })

  test(`${name} accepts unpinned algorithms and still requires a valid alg header`, async () => {
    const jwt = await sign(type)
    for (const alg of ['none', 'HS256', 'unrecognized']) {
      const as = {
        ...issuer,
        jwks_uri: endpoint('jwks'),
        [`${type}_signing_alg_values_supported`]: [alg],
      }
      const ref = response(type, withAlgorithm(jwt, alg))
      await process(as, client, ref)
      await assert.rejects(lib.validateApplicationLevelSignature(as, ref), {
        code: lib.UNSUPPORTED_OPERATION,
      })
    }

    for (const alg of [undefined, null, '', 42, [], {}]) {
      await assert.rejects(process(issuer, client, response(type, withAlgorithm(jwt, alg))), {
        code: lib.INVALID_RESPONSE,
      })
    }
  })
}
