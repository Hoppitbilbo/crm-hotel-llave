/** Avviso dell'analisi: un problema del periodo o un suggerimento. */
export type Alert = { level: "critical" | "warning" | "info" | "good"; title: string; detail: string };

/** Una regola guarda gli indicatori e, se il caso c'è, produce i suoi avvisi. */
export type Rule<Input> = (input: Input) => Alert | Alert[] | null;

/** Applica le regole nell'ordine dato: è l'ordine in cui si leggono gli avvisi. */
export const applyRules = <Input>(rules: Rule<Input>[], input: Input): Alert[] =>
  rules.flatMap((rule) => rule(input) ?? []);
