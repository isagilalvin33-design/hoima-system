import { createFileRoute } from "@tanstack/react-router";
import { handleApiSyncBatch } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/sync/batch")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiSyncBatch(request),
    },
  },
});
