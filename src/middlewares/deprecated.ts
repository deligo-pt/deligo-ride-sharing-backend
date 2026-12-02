import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Where a deprecated route now lives, either fixed or derived from the request. */
export type Successor = string | ((req: Request) => string);

/**
 * Marks a route as deprecated for its callers (RFC 9745 `Deprecation` and RFC 8288 `Link` headers).
 * It changes nothing else: authentication, validation and behaviour are those of the route it
 * decorates.
 */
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
