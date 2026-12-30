import { createFileRoute } from "@tanstack/react-router";
import { handleApiBusinesses } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/businesses")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiBusinesses(request),
      POST: ({ request }) => handleApiBusinesses(request),
    },
  },
});
