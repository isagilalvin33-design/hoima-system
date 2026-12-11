import { createFileRoute } from "@tanstack/react-router";
import { handleApiVerify } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/verify")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiVerify(request),
    },
  },
});
