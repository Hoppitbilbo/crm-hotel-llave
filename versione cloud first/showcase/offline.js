import { forbidden } from "../src/errors.ts";
export function probe() { throw forbidden("Servicio externo desactivado en la demo"); }
export const preview = probe;
