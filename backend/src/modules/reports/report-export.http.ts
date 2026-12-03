import type { Request, RequestHandler } from 'express';

export function respondWithReportFile(
  generate: (req: Request) => Promise<{ buffer: Buffer; mime: string; fileName: string }>
): RequestHandler {
  return async (req, res, next) => {
    try {
      const file = await generate(req);
      res.set({
        'Cache-Control': 'private, no-store',
        'Content-Type': file.mime,
        'Content-Disposition': `attachment; filename="${file.fileName}"`,
        'X-Content-Type-Options': 'nosniff'
      }).send(file.buffer);
    } catch (error) {
      next(error);
    }
  };
}
