const SAFE_ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;

export function logSafeError(context: string, error: unknown): void {
  const errorType =
    error instanceof Error && SAFE_ERROR_NAME.test(error.name) ? error.name : "UnknownError";
  console.error(context, { errorType });
}
