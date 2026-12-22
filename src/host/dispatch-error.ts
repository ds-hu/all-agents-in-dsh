/** Stable wire failure raised inside dispatch; mapped to an RPC error envelope. */
import type { AaidErrorCode } from '../shared/protocol.js'

/** Error carrying one protocol error code out of the RPC router. */
export class AaidDispatchError extends Error {
  constructor(readonly code: AaidErrorCode, message: string) { super(message); this.name = 'AaidDispatchError' }
}
