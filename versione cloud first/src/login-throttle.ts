// Freno a chi prova a indovinare le password: troppi errori, poi un minuto di attesa.
// Conta separatamente per indirizzo IP e per nome utente.

import { MIN } from "./time.ts";

const MAX_FAILS_PER_IP = 10;
const MAX_FAILS_PER_USER = 5;
const LOCK_MS = MIN;
/** Oltre questa dimensione si eliminano i conteggi scaduti. */
const MAX_TRACKED = 5000;

type Failures = { count: number; lastAt: number };

export class LoginThrottle {
  private failures = new Map<string, Failures>();

  isLocked(ip: string, username: string, now: number): boolean {
    return this.reached(ipKey(ip), MAX_FAILS_PER_IP, now) || this.reached(userKey(username), MAX_FAILS_PER_USER, now);
  }

  noteFailure(ip: string, username: string, now: number) {
    this.increment(ipKey(ip), now);
    this.increment(userKey(username), now);
    if (this.failures.size > MAX_TRACKED) this.dropExpired(now);
  }

  /** Dopo un accesso riuscito si azzera l'utente, non l'IP: da lì potrebbero provare altri utenti. */
  noteSuccess(username: string) {
    this.failures.delete(userKey(username));
  }

  private reached(key: string, max: number, now: number): boolean {
    const failures = this.failures.get(key);
    return !!failures && failures.count >= max && now - failures.lastAt < LOCK_MS;
  }

  private increment(key: string, now: number) {
    const previous = this.failures.get(key);
    const count = previous && now - previous.lastAt <= LOCK_MS ? previous.count : 0;
    this.failures.set(key, { count: count + 1, lastAt: now });
  }

  private dropExpired(now: number) {
    for (const [key, failures] of this.failures) if (now - failures.lastAt > LOCK_MS) this.failures.delete(key);
  }
}

const ipKey = (ip: string) => `ip:${ip}`;
const userKey = (username: string) => `u:${username}`;
