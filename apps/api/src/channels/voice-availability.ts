/**
 * Interruptor unico del canal de voz.
 *
 * Los webhooks de voz de Twilio (`/channels/twilio/voice*`) responden 404 en
 * este piloto, asi que una llamada saliente de recordatorio se realiza pero su
 * `<Gather>` y su status callback no tienen a donde volver: el cliente marca 1
 * para confirmar y no pasa nada, mientras la reserva ya quedo marcada como
 * recordada.
 *
 * Mientras esto sea `false`, la seleccion de canal de recordatorio nunca elige
 * PHONE. Al volver a cablear la voz (ver `voice-ai.service.ts`, cuyo
 * `attach(server)` tampoco se invoca hoy) hay que reactivar las rutas del
 * controlador y poner esto en `true` a la vez.
 */
export const TWILIO_VOICE_ENABLED = false;
