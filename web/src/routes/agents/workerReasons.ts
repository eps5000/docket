/** DKT-452: the one place that turns a raw reason into something an owner reads. */
export const say = (raw: string): { text: string | null; detail: string | null } => ({
  text: raw,
  detail: null,
});
