import { createFileRoute } from "@tanstack/react-router";
import { handleApiBankTransfers } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/bank-transfers")({
  server: {
    handlers: {
      POST: ({ request }) => handleApiBankTransfers(request),
    },
  },
});
