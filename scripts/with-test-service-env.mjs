import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const composeProject =
  process.env.TEST_COMPOSE_PROJECT ?? "reservas-pilot-test";
const testDefaults = {
  NODE_ENV: "test",
  SESSION_SECRET: "test-session-secret-with-at-least-thirty-two-characters",
  CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  PUBLIC_APP_URL: "http://localhost:3000",
  API_PUBLIC_URL: "http://localhost:3001",
  TWILIO_ENABLED: "false",
  GOOGLE_CALENDAR_ENABLED: "false",
  HUBSPOT_ENABLED: "false",
};

export function parseComposePort(output, service) {
  const address = output.trim().split(/\r?\n/).filter(Boolean).at(-1);
  const match = address?.match(/:(\d+)$/);

  if (!match) {
    throw new Error(
      `Docker Compose did not report a host port for ${service}: ${output.trim() || "(empty output)"}`,
    );
  }

  return match[1];
}

export function buildTestServiceEnvironment(environment, ports) {
  return {
    ...testDefaults,
    ...environment,
    DATABASE_URL: `postgresql://reservas:reservas@127.0.0.1:${parseComposePort(ports.postgres, "postgres-test")}/reservas_test?schema=public`,
    REDIS_URL: `redis://127.0.0.1:${parseComposePort(ports.redis, "redis-test")}`,
  };
}

function composePort(service, containerPort) {
  try {
    return execFileSync(
      "docker",
      ["compose", "-p", composeProject, "port", service, containerPort],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to resolve the Docker Compose port for ${service}. Start the test services first with npm run test:services:up. ${message}`,
    );
  }
}

function commandArguments(argumentsList) {
  const separator = argumentsList.indexOf("--");
  const command =
    separator === -1 ? argumentsList : argumentsList.slice(separator + 1);

  if (command.length === 0) {
    throw new Error(
      "Usage: node scripts/with-test-service-env.mjs -- <command> [arguments...]",
    );
  }

  return command;
}

export async function runWithTestServiceEnvironment(argumentsList) {
  const [command, ...commandArgs] = commandArguments(argumentsList);
  const environment = buildTestServiceEnvironment(process.env, {
    postgres: composePort("postgres-test", "5432"),
    redis: composePort("redis-test", "6379"),
  });

  await new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      env: environment,
      shell: process.platform === "win32",
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `Test command failed${signal ? ` with signal ${signal}` : ` with exit code ${code ?? 1}`}`,
          ),
        );
      }
    });
  });
}

const isDirectExecution =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectExecution) {
  runWithTestServiceEnvironment(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
