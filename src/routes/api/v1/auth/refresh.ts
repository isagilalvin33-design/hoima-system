import { createFileRoute } from "@tanstack/react-router";
import { handleApiRefresh } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/auth/refresh")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiRefresh(request),
    },
  },
});
