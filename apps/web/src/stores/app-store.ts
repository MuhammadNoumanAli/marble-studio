import { create } from "zustand";

interface AppState {
  lastDashboardRefreshAt: string | null;
  markDashboardRefreshed: (at: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  lastDashboardRefreshAt: null,
  markDashboardRefreshed: (at) => set({ lastDashboardRefreshAt: at }),
}));
