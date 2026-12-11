import { createFileRoute } from "@tanstack/react-router";
import { handleApiPayments } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/payments")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiPayments(request),
      POST: ({ request }) => handleApiPayments(request),
    },
  },
});
