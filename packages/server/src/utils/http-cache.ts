import * as compression from 'compression'
import type { Request, Response } from 'express'

// Vite adds a hash of the content to the name, for example "index-DOEoYcyQ.js".
const HASHED_FILE = /-[\w-]{8}\.[a-z\d]+$/i

/**
 * Files with a content hash never change, so browsers may keep them. Others, such as embed.js, keep
 * their name between releases and must not stay outdated on customer websites for long.
 */
export function getStaticCacheControl(path: string): string {
  return HASHED_FILE.test(path) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'
}

/** Compression would hold back event streams until they end. */
export function shouldCompress(req: Request, res: Response): boolean {
  if (String(res.getHeader('Content-Type')).includes('text/event-stream')) {
    return false
  }

  return compression.filter(req, res)
}
