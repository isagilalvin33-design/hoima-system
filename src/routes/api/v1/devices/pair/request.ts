import { createFileRoute } from "@tanstack/react-router";
import { handleApiPairRequest } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/devices/pair/request")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiPairRequest(request),
    },
  },
});
