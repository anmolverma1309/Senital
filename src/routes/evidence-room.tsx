import { createFileRoute } from "@tanstack/react-router";
import { GridEvidenceRoom } from "@/components/grid/grid-evidence-room";

export const Route = createFileRoute("/evidence-room")({
  head: () => ({
    meta: [
      { title: "Evidence Room · Grid Sentinel AI" },
      {
        name: "description",
        content:
          "Inspect weather inputs, model estimates, seeded scenarios, recommendations, and their provenance limits.",
      },
    ],
  }),
  component: GridEvidenceRoom,
});
