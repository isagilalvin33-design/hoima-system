import { createFileRoute } from "@tanstack/react-router";
import { handleApiHandovers } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/handovers")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiHandovers(request),
    },
  },
});
