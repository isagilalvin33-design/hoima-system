import { createFileRoute } from "@tanstack/react-router";
import { handleApiHealth } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/health")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiHealth(request),
    },
  },
});
