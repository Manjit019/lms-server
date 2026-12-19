
export const isUniqueViolation = (err: unknown) =>
  (err as { code?: string }).code === "P2002";
