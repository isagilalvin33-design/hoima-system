import { createFileRoute } from "@tanstack/react-router";
import { handleApiLogout } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/auth/logout")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiLogout(request),
    },
  },
});
