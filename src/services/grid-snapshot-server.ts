import { createServerFn } from "@tanstack/react-start";

export const loadNationalGridSnapshot = createServerFn({ method: "GET" }).handler(async () => {
  const { getNationalGridSnapshot } = await import("./grid-snapshot");
  return getNationalGridSnapshot();
});
