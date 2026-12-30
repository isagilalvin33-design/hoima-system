import { createFileRoute } from "@tanstack/react-router";
import { handleApiLogin } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/auth/login")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiLogin(request),
    },
  },
});
