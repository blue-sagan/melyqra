export type ActivationStepState = 'complete' | 'action' | 'waiting' | 'blocked'

export interface ActivationChecklistStep {
  id: 'workspace' | 'destination' | 'connection' | 'sandbox' | 'live'
  title: string
  state: ActivationStepState
  detail: string
}

export function buildActivationChecklist(input?: {
  destinationCount?: number
  connectionReport?: { ok: boolean; environment: string } | null
  sandboxPaymentCompleted?: boolean
}): ActivationChecklistStep[]
