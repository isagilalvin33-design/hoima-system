import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export function useAccessRoles() {
  return useQuery({
    queryKey: ["current-access-roles"],
    queryFn: async () => {
      const { data: auth, error: authError } = await supabase.auth.getUser();
      if (authError) throw authError;
      if (!auth.user) return [];
      const { data, error } = await supabase.from("user_roles").select("role").eq("user_id", auth.user.id);
      if (error) throw error;
      return (data ?? []).map((row) => row.role);
    },
  });
}