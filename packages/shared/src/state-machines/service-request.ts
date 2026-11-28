import { z } from 'zod';
import { fail, ok, type TransitionResult } from './types.js';

export const ServiceRequestStatusSchema = z.enum([
  'open',
  'acknowledged',
  'resolved',
  'cancelled',
  'escalated',
]);
export type ServiceRequestStatus = z.infer<typeof ServiceRequestStatusSchema>;

export type ServiceRequestEvent =
  | { type: 'ACKNOWLEDGE' }
  | { type: 'RESOLVE' }
  | { type: 'CANCEL_BY_GUEST' }
  | { type: 'ESCALATE_SLA' };

export function transitionServiceRequest(
  state: ServiceRequestStatus,
  event: ServiceRequestEvent,
): TransitionResult<ServiceRequestStatus> {
  switch (event.type) {
    case 'ACKNOWLEDGE':
      if (state === 'open' || state === 'escalated') {
        return ok('acknowledged');
      }
      return fail('service_request', state, event.type, 'Can only acknowledge open/escalated request');

    case 'RESOLVE':
      if (state === 'acknowledged' || state === 'open' || state === 'escalated') {
        return ok('resolved');
      }
      return fail('service_request', state, event.type, 'Cannot resolve closed request');

    case 'CANCEL_BY_GUEST':
      if (state === 'open' || state === 'acknowledged' || state === 'escalated') {
        return ok('cancelled');
      }
      return fail('service_request', state, event.type, 'Cannot cancel resolved or cancelled request');

    case 'ESCALATE_SLA':
      if (state === 'open') {
        return ok('escalated');
      }
      return fail('service_request', state, event.type, 'Only open requests can escalate on SLA breach');
  }
}
