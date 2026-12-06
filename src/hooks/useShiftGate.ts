import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useBranch } from "@/contexts/BranchContext";
import { useUserRole } from "@/hooks/useUserRole";
import { supabase } from "@/integrations/supabase/client";

export const SHIFT_GATE_STATE_KEY = "zmedicoShiftGate";

type TillGateRow = { has_custody: boolean | null; has_open: boolean | null };

/**
 * A custodian with a cash drawer must open their shift before creating an
 * invoice or recording a payment. The preferred action is the till desk, so a
 * blocked attempt is redirected there instead of only failing on save.
 *
 * Fails open when the gate read itself fails: an unavailable check must not
 * lock the clinic out of invoicing, and the cash collection RPC still refuses
 * without an open shift.
 */
export function useShiftGate() {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentBranchId, branchSelectionReady } = useBranch();
  const { isSystemOwner } = useUserRole();

  return useCallback(async (): Promise<boolean> => {
    if (isSystemOwner) return true;
    if (!branchSelectionReady || !currentBranchId) return true;
    const { data, error } = await (supabase as any).rpc("fn_my_till_gate", {
      _branch_id: currentBranchId,
    });
    if (error) return true;
    const row = (Array.isArray(data) ? data[0] : data) as TillGateRow | null | undefined;
    if (!row?.has_custody || row.has_open) return true;
    navigate("/treasury/shift", {
      state: { [SHIFT_GATE_STATE_KEY]: true, from: location.pathname },
    });
    return false;
  }, [branchSelectionReady, currentBranchId, isSystemOwner, location.pathname, navigate]);
}
