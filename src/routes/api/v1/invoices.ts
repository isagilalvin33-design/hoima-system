import { createFileRoute } from "@tanstack/react-router";
import { handleApiInvoices } from "@/lib/mobile-api.server";

export const Route = createFileRoute("/api/v1/invoices")({
  server: {
    handlers: {
      GET: ({ request }) => handleApiInvoices(request),
      POST: ({ request }) => handleApiInvoices(request),
    },
  },
});
