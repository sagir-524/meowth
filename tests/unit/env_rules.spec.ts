import { test } from '@japa/runner'
import { defineConfig } from '@adonisjs/core/http'
import { proxyList, serverAddress, wholeNumberFrom } from '#services/env_rules'

test.group('Environment rules | whole numbers', () => {
  test('reads a whole number from the minimum up', ({ assert }) => {
    assert.equal(wholeNumberFrom(0)('REDIS_DB', '0'), 0)
    assert.equal(wholeNumberFrom(0)('REDIS_DB', '15'), 15)
    assert.equal(wholeNumberFrom(1)('DB_POOL_MAX', '1'), 1)
  })

  test('takes an empty value as a missing one', ({ assert }) => {
    assert.isUndefined(wholeNumberFrom(1)('DB_POOL_MAX', ''))
    assert.isUndefined(wholeNumberFrom(1)('DB_POOL_MAX'))
  })

  test('refuses {value} where {min} is the least')
    .with([
      { value: '0', min: 1 },
      { value: '-1', min: 0 },
      { value: '1.5', min: 0 },
      { value: '1e2', min: 0 },
      { value: '0x10', min: 0 },
      { value: 'five', min: 0 },
      { value: '99999999999999999999', min: 0 },
    ])
    .run(({ assert }, { value, min }) => {
      assert.throws(() => wholeNumberFrom(min)('SOME_NUMBER', value), /SOME_NUMBER/)
    })
})

test.group('Environment rules | trusted proxies', () => {
  test('takes an empty value as a missing one', ({ assert }) => {
    assert.isUndefined(proxyList('TRUST_PROXY', ''))
    assert.isUndefined(proxyList('TRUST_PROXY'))
  })

  test('takes {value}, which the server can read')
    .with([
      'loopback',
      'linklocal',
      'uniquelocal',
      '172.18.0.1',
      '2001:db8::1',
      '::ffff:10.0.0.1',
      '10.0.0.0/8',
      '10.0.0.0/255.0.0.0',
      '192.168.1.0/32',
      'fd00::/64',
      'loopback, 172.18.0.0/16 ,fd00::1',
    ])
    .run(({ assert }, value) => {
      const proxies = proxyList('TRUST_PROXY', value)!

      assert.deepEqual(
        proxies,
        value.split(',').map((proxy) => proxy.trim())
      )
      assert.doesNotThrow(() => defineConfig({ trustProxy: proxies }))
    })

  test('refuses "{$self}"')
    .with([
      'true',
      'false',
      '1',
      '2',
      '0',
      '*',
      'all',
      'Loopback',
      'localhost',
      'loopback,',
      ',loopback',
      'loopback,,10.0.0.1',
      ' ',
      'loopback,true',
      '10.0.0',
      '010.0.0.1',
      '10.0.0.256',
      '0.0.0.0/0',
      '::/0',
      '10.0.0.0/0',
      '10.0.0.0/33',
      'fd00::/129',
      '10.0.0.0/',
      '10.0.0.0/8/8',
      '10.0.0.0/0.0.0.0',
      '10.0.0.0/255.0.255.0',
      'fe80::1%eth0',
      '10.0.0.1 10.0.0.2',
    ])
    .run(({ assert }, value) => {
      assert.throws(() => proxyList('TRUST_PROXY', value), /TRUST_PROXY/)
    })
})

test.group('Environment rules | address of a server', () => {
  const address = serverAddress(() => true)

  test('takes HTTP and HTTPS, and can read again what it returns', ({ assert }) => {
    for (const [value, read] of [
      ['http://127.0.0.1:8333', 'http://127.0.0.1:8333'],
      ['http://seaweedfs:8333/', 'http://seaweedfs:8333'],
      ['https://s3.example.com', 'https://s3.example.com'],
    ]) {
      assert.equal(address('S3_ENDPOINT', value), read)
      assert.equal(address('S3_ENDPOINT', read), read)
    }
  })

  test('is only missed where it is needed', ({ assert }) => {
    assert.isUndefined(serverAddress(() => false)('S3_ENDPOINT', ''))
    assert.throws(() => address('S3_ENDPOINT', ''), /S3_ENDPOINT/)
  })

  test('refuses "{$self}" without showing it')
    .with([
      '10.0.0.9:8333',
      'localhost',
      'ftp://example.com',
      'http://user:hush@example.com',
      'https://example.com/bucket',
      'https://example.com?a=1',
      'https://example.com#a',
    ])
    .run(({ assert }, value) => {
      const error = (() => {
        try {
          address('S3_ENDPOINT', value)
        } catch (thrown) {
          return thrown as Error
        }
      })()
      assert.include(error?.message, 'S3_ENDPOINT')
      assert.notInclude(error?.message, value)
    })
})
