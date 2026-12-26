import { Injectable, NestMiddleware } from '@nestjs/common'
import * as bodyParser from 'body-parser'
import { Request, Response } from 'express'

import { toBodyParserException } from './body-parser-error'

@Injectable()
export class FormBodyMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: (err?: any) => any) {
    bodyParser.urlencoded({
      limit: '1mb',
      extended: true
    })(req, res, (err?: any) => (err ? next(toBodyParserException(err)) : next()))
  }
}
