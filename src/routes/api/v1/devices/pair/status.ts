import { createFileRoute } from "@tanstack/react-router";
import { handleApiPairStatus } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/devices/pair/status")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiPairStatus(request),
    },
  },
});
