import * as assert from 'assert'
import * as compression from 'compression'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { createServer, get } from 'http'
import { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import * as serveStatic from 'serve-static'

import { getStaticCacheControl, shouldCompress } from '../src/utils/http-cache'

const IMMUTABLE = 'public, max-age=31536000, immutable'
const SHORT = 'public, max-age=3600'

function request(port: number, path: string): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    get({ port, path, headers: { 'accept-encoding': 'gzip' } }, res => {
      res.resume()
      res.on('end', () => resolve(res.headers))
    }).on('error', reject)
  })
}

function testOnlyHashedFilesAreKept() {
  assert.strictEqual(getStaticCacheControl('/static/index-DOEoYcyQ.js'), IMMUTABLE)
  assert.strictEqual(getStaticCacheControl('/static/Inter-Bold-wO_-xN1W.woff2'), IMMUTABLE)
  assert.strictEqual(getStaticCacheControl('/static/embed.js'), SHORT)
  assert.strictEqual(getStaticCacheControl('/static/google-sheets.png'), SHORT)
}

async function testHeadersOverHttp() {
  const dir = mkdtempSync(join(tmpdir(), 'kyndform-static-'))
  writeFileSync(join(dir, 'index-DOEoYcyQ.js'), 'a'.repeat(5000))
  writeFileSync(join(dir, 'embed.js'), 'b'.repeat(5000))

  const compress = compression({ filter: shouldCompress }) as any
  const files = serveStatic(dir, {
    setHeaders: (res, path) => {
      res.setHeader('Cache-Control', getStaticCacheControl(path))
    }
  }) as any
  const server = createServer((req, res) =>
    compress(req, res, () => {
      if (req.url === '/events') {
        res.setHeader('Content-Type', 'text/event-stream')
        return res.end('data: x\n\n'.repeat(500))
      }

      files(req, res, () => res.end())
    })
  )
  await new Promise<void>(resolve => server.listen(0, resolve))

  try {
    const { port } = server.address() as AddressInfo
    const [hashed, embed, events] = await Promise.all(
      ['/index-DOEoYcyQ.js', '/embed.js', '/events'].map(p => request(port, p))
    )

    assert.strictEqual(hashed['content-encoding'], 'gzip')
    assert.strictEqual(hashed['cache-control'], IMMUTABLE)
    assert.strictEqual(embed['content-encoding'], 'gzip')
    assert.strictEqual(embed['cache-control'], SHORT)
    assert.strictEqual(events['content-encoding'], undefined)
  } finally {
    server.close()
    rmSync(dir, { recursive: true })
  }
}

async function main() {
  testOnlyHashedFilesAreKept()
  await testHeadersOverHttp()
  console.log('http cache tests passed')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
