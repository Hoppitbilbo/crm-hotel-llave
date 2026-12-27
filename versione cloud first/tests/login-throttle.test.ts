// Freno ai tentativi di accesso: limiti per utente e per IP, attesa di un minuto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/login-throttle.ts";

const NOW = 1_000_000;
const MINUTE = 60_000;

function fail(throttle: LoginThrottle, times: number, ip: string, username: (i: number) => string) {
  for (let i = 0; i < times; i++) throttle.noteFailure(ip, username(i), NOW);
}

test("cinque errori bloccano l'utente da qualsiasi IP, per un minuto", () => {
  const throttle = new LoginThrottle();
  fail(throttle, 4, "1.1.1.1", () => "rosa");
  assert.equal(throttle.isLocked("2.2.2.2", "rosa", NOW), false);
  fail(throttle, 1, "1.1.1.1", () => "rosa");
  assert.equal(throttle.isLocked("2.2.2.2", "rosa", NOW), true);
  assert.equal(throttle.isLocked("2.2.2.2", "carla", NOW), false);
  assert.equal(throttle.isLocked("2.2.2.2", "rosa", NOW + MINUTE), false);
});

test("dieci errori bloccano l'IP anche cambiando utente", () => {
  const throttle = new LoginThrottle();
  fail(throttle, 10, "1.1.1.1", (i) => `user${i}`);
  assert.equal(throttle.isLocked("1.1.1.1", "rosa", NOW), true);
  assert.equal(throttle.isLocked("2.2.2.2", "rosa", NOW), false);
});

test("un accesso riuscito azzera l'utente", () => {
  const throttle = new LoginThrottle();
  fail(throttle, 5, "1.1.1.1", () => "rosa");
  throttle.noteSuccess("rosa");
  assert.equal(throttle.isLocked("1.1.1.1", "rosa", NOW), false);
});
