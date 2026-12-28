import type { IncomingMessage, ServerResponse } from 'node:http'
export function serveTrenchAsset(req: IncomingMessage, res: ServerResponse, root: string, encoded: string): void
