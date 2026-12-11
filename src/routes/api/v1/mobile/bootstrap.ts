import { createFileRoute } from "@tanstack/react-router";
import { handleApiBootstrap } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/mobile/bootstrap")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiBootstrap(request),
    },
  },
});
