import { createFileRoute } from "@tanstack/react-router";
import { handleApiOpenApi } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/openapi")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiOpenApi(request),
    },
  },
});
