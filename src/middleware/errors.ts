import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from "express";
import { logger as baseLogger } from "../logger.js";

/**
 * Forwards a rejected async handler to Express's error middleware. Express 4
 * doesn't do this itself, so without it a single failed DB query becomes an
 * unhandled rejection, which terminates the Node process.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

/** Last-resort handler: logs the real error, returns JSON without leaking internals. Must be registered after all routes. */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  // body-parser (and other http-errors users) set a 4xx status for bad
  // requests such as malformed JSON - keep it rather than reporting a 500.
  const errStatus = (err as { status?: unknown } | null)?.status;
  const isClientError = typeof errStatus === "number" && errStatus >= 400 && errStatus < 500;
  const status = isClientError ? errStatus : 500;

  const log = req.log ?? baseLogger;
  log[isClientError ? "warn" : "error"](
    {
      event: "request_failed",
      method: req.method,
      path: req.originalUrl,
      status,
      err: err instanceof Error ? err.message : String(err),
    },
    "Request failed",
  );

  res.status(status).json({ error: isClientError ? "Bad request" : "Internal server error" });
};
