import type { NextFunction, Request, Response } from 'express';
import { ZodType } from 'zod';

export interface ValidationTargets {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

type Schemas = ValidationTargets | ((req: Request) => ValidationTargets);

const schemasByHandler = new WeakMap<object, Schemas>();

/** What a `validateRequest` handler checks. The OpenAPI document is generated from it. */
export const schemasOf = (handler: object): Schemas | undefined => schemasByHandler.get(handler);

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

export function validateRequest(schemas: Schemas): AsyncHandler {
  const handler = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const targets = typeof schemas === 'function' ? schemas(req) : schemas;
      if (targets.body) {
        req.body = await targets.body.parseAsync(req.body);
      }
      if (targets.params) {
        Object.defineProperty(req, 'params', {
          value: await targets.params.parseAsync(req.params),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      if (targets.query) {
        Object.defineProperty(req, 'query', {
          value: await targets.query.parseAsync(req.query),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
  schemasByHandler.set(handler, schemas);
  return handler;
}
