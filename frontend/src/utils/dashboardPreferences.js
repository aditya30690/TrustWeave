const STORAGE_KEY = 'trustweave-dashboard-preferences';

export const DEFAULT_DASHBOARD_PREFERENCES = {
  recentVerificationsLimit: 5,
  visibleQuickActions: ['verify', 'history', 'provenance', 'security'],
};

export function getDashboardPreferences() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);

    if (!saved) return DEFAULT_DASHBOARD_PREFERENCES;

    const parsed = JSON.parse(saved);

    return {
      recentVerificationsLimit:
        [5, 10, 20].includes(parsed.recentVerificationsLimit)
          ? parsed.recentVerificationsLimit
          : DEFAULT_DASHBOARD_PREFERENCES.recentVerificationsLimit,

      visibleQuickActions: Array.isArray(parsed.visibleQuickActions)
        ? parsed.visibleQuickActions.filter((key) =>
            DEFAULT_DASHBOARD_PREFERENCES.visibleQuickActions.includes(key)
          )
        : DEFAULT_DASHBOARD_PREFERENCES.visibleQuickActions,
    };
  } catch {
    return DEFAULT_DASHBOARD_PREFERENCES;
  }
}

export function saveDashboardPreferences(preferences) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  window.dispatchEvent(new Event('trustweave-dashboard-preferences-updated'));
}