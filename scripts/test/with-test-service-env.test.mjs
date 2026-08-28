import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTestServiceEnvironment,
  parseComposePort,
} from "../with-test-service-env.mjs";

test("buildTestServiceEnvironment overrides ambient service URLs with Compose ports", () => {
  const environment = buildTestServiceEnvironment(
    {
      DATABASE_URL: "postgresql://ambient:ambient@localhost:5432/ambient",
      REDIS_URL: "redis://localhost:6379",
    },
    {
      postgres: "127.0.0.1:49153",
      redis: "127.0.0.1:49154",
    },
  );

  assert.equal(
    environment.DATABASE_URL,
    "postgresql://reservas:reservas@127.0.0.1:49153/reservas_test?schema=public",
  );
  assert.equal(environment.REDIS_URL, "redis://127.0.0.1:49154");
  assert.equal(
    environment.SESSION_SECRET,
    "test-session-secret-with-at-least-thirty-two-characters",
  );
  assert.equal(environment.TWILIO_ENABLED, "false");
});

test("parseComposePort rejects malformed Compose output instead of using an ambient port", () => {
  assert.throws(() => parseComposePort("not-a-host-port", "postgres-test"), {
    message: /postgres-test/,
  });
});
