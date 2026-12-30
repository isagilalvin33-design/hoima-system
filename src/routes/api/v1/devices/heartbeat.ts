import { createFileRoute } from "@tanstack/react-router";
import { handleApiHeartbeat } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/devices/heartbeat")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiHeartbeat(request),
    },
  },
});
