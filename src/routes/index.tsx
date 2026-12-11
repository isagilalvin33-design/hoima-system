import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { pageHead } from "@/lib/page-head";

export const Route = createFileRoute("/")({
  ssr: false,
  head: () => pageHead("Sign in", "Sign in to the Hoima City Council revenue management system."),
  component: StartPage,
});

/**
 * Entry point. Everyone who is not signed in lands on the sign-in page;
 * only a validated session is allowed through to the dashboard.
 */
function StartPage() {
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;

    const go = (to: "/auth" | "/dashboard") => {
      if (!cancelled) navigate({ to, replace: true });
    };

    supabase.auth
      .getUser()
      .then(({ data, error }) => go(error || !data.user ? "/auth" : "/dashboard"))
      .catch(() => go("/auth"));

    return () => {
      cancelled = true;
    };
  }, [navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="text-sm text-muted-foreground">Loading…</div>
    </div>
  );
}
