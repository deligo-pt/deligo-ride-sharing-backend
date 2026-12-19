import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type Successor = string | ((req: Request) => string);

export const deprecatedRoute =
  (successor: Successor): RequestHandler =>
  (req: Request, res: Response, next: NextFunction): void => {
    markDeprecated(res, typeof successor === 'function' ? successor(req) : successor);
    next();
  };

export const markDeprecated = (res: Response, successorPath: string): void => {
  res.setHeader('Deprecation', 'true');
  res.setHeader('Link', `<${successorPath}>; rel="successor-version"`);
};
