import * as assert from 'assert'

import { sanitizeRemoteImage } from '../src/config/upload/image'

const sharp = require('sharp')

async function run() {
  const source = sharp({ create: { width: 600, height: 300, channels: 3, background: 'red' } })

  for (const format of ['png', 'jpeg', 'webp', 'gif']) {
    const input = await source.clone().withMetadata().toFormat(format).toBuffer()
    const output = await sanitizeRemoteImage(input, 100)
    const metadata = await sharp(output.buffer).metadata()

    assert.strictEqual(output.contentType, `image/${format}`)
    assert.strictEqual(metadata.width, 100)
    assert.strictEqual(metadata.exif, undefined)
    await assert.rejects(
      sanitizeRemoteImage(input.subarray(0, Math.floor(input.length * 0.6))),
      `truncated ${format}`
    )
  }

  // Animated images keep all of their frames.
  const frames = Buffer.concat([Buffer.alloc(7500, 200), Buffer.alloc(7500, 20)])
  const raw = { width: 50, height: 100, channels: 3, pageHeight: 50 }
  const animated = await sanitizeRemoteImage(await sharp(frames, { raw }).gif().toBuffer())
  assert.strictEqual((await sharp(animated.buffer, { animated: true }).metadata()).pages, 2)

  await assert.rejects(
    sanitizeRemoteImage(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>')
    )
  )
  console.log('sanitize-image tests passed!')
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
