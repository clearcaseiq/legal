export const LIEN_NEGOTIATION_KINDS = ['reduction_request', 'counter', 'approval', 'payoff', 'document'] as const
export type LienNegotiationKind = (typeof LIEN_NEGOTIATION_KINDS)[number]

export function applyLienNegotiation(
  current: { status: string; finalAmount: number | null },
  event: { kind: string; amount: number | null },
) {
  if (event.kind === 'payoff') return { status: 'resolved', finalAmount: event.amount ?? current.finalAmount }
  if (event.kind === 'approval') return { status: 'reduced', finalAmount: event.amount ?? current.finalAmount }
  if (event.kind === 'reduction_request' || event.kind === 'counter') return { status: 'negotiating', finalAmount: current.finalAmount }
  return { status: current.status, finalAmount: current.finalAmount }
}
