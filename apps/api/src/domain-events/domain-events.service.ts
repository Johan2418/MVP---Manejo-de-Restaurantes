import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DomainEvent, DomainEventName, TenantId } from '@reservas/shared';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Bus de eventos de dominio (en memoria con EventEmitter2 + outbox persistido).
 *
 * Principio del plan: todos los canales emiten eventos a este bus; los futuros
 * agentes de IA serán consumidores adicionales. Cada evento también se persiste
 * en `outbox_events` (Fase 3) de forma no bloqueante para garantizar
 * trazabilidad y permitir reprocesar sin perder eventos si el proceso se
 * reinicia.
 */
@Injectable()
export class DomainEventsService {
  private readonly logger = new Logger(DomainEventsService.name);

  constructor(
    private readonly emitter: EventEmitter2,
    private readonly prisma: PrismaService,
  ) {}

  emit<T>(name: DomainEventName, tenantId: TenantId, payload: T): void {
    const event = this.event(name, tenantId, payload);
    this.publish(event);

    // Outbox: persistencia no bloqueante (fire-and-forget) del evento.
    this.persist(event).catch((err) => {
      this.logger.error(
        `[outbox] no se pudo persistir ${event.name}: ${(err as Error).message}`,
      );
    });
  }

  /**
   * Publishes an event whose durable outbox envelope was committed by the
   * caller's transaction. This keeps in-process listeners compatible without
   * persisting a duplicate outbox row.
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

  private async persist(event: DomainEvent): Promise<void> {
    await this.prisma.outboxEvent.create({
      data: {
        name: event.name,
        tenantId: event.tenantId,
        payload: event.payload as Prisma.InputJsonValue,
      },
    });
  }
}
