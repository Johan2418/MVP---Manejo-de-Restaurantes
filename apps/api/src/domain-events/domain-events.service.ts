import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import { DomainEvent, DomainEventName, TenantId } from '@reservas/shared';

/**
 * Bus de eventos de dominio en memoria (EventEmitter2).
 *
 * **Este bus no persiste nada.** La durabilidad vive en las transacciones que
 * mutan estado: `ReservationApplicationService.recordMutation` escribe la fila
 * de `outbox_events` con el sobre completo (`eventId`, `eventType`,
 * `aggregateId`) dentro de la misma transacción que el cambio, que es lo único
 * que garantiza que el evento y el estado no puedan divergir.
 *
 * Antes `emit()` además persistía una fila en segundo plano
 * (`persist().catch()`) con la forma antigua, sin `eventId` ni `eventType`.
 * Ningún consumidor las leía nunca — el reconciliador filtra por `eventType` —
 * y como `OutboxEvent.status` nace en `QUEUED`, cada mensaje entrante dejaba
 * una fila pendiente para siempre e inflaba el `pending` que reporta
 * `GET /health`. Se eliminó: escribir fuera de la transacción no daba
 * durabilidad real, solo ruido operativo.
 */
@Injectable()
export class DomainEventsService {
  constructor(private readonly emitter: EventEmitter2) {}

  /** Notifica a los escuchas en proceso. No deja rastro durable. */
  emit<T>(name: DomainEventName, tenantId: TenantId, payload: T): void {
    this.publish(this.event(name, tenantId, payload));
  }

  /**
   * Igual que `emit`, para eventos cuyo sobre durable ya committeó la
   * transacción del llamador. El nombre distinto documenta esa garantía en el
   * punto de llamada.
   */
  emitCommitted<T>(
    name: DomainEventName,
    tenantId: TenantId,
    payload: T,
  ): void {
    this.publish(this.event(name, tenantId, payload));
  }

  private event<T>(
    name: DomainEventName,
    tenantId: TenantId,
    payload: T,
  ): DomainEvent<T> {
    return {
      name,
      id: randomUUID(),
      tenantId,
      occurredAt: new Date().toISOString(),
      payload,
    };
  }

  private publish(event: DomainEvent): void {
    this.emitter.emit(event.name, event);
  }
}
