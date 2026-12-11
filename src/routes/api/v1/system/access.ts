import { createFileRoute } from "@tanstack/react-router";
import { handleApiSystemAccess } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/system/access")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiSystemAccess(request),
    },
  },
});
