// Testi comuni ad avvisi e fogli esportati.

export const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

export const hourLabel = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
/** Percentuale intera; 0 se il totale è zero. */
export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
/** "a, b y c" */
export const joinList = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}` : items[0] ?? "");
/** "1 limpieza", "3 limpiezas" */
export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
