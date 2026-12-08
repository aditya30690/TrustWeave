// Detects devices that benefit from a lighter page: the visitor asked the browser to save data, or the device
// reports very little memory or very few processor cores. Such devices get the `tw-lite` class on <html> (see
// index.css): glass blur effects are switched off and purely decorative looping animations are paused. Content,
// features, loading spinners and results are unchanged.
export function isLowPowerDevice(nav = typeof navigator !== 'undefined' ? navigator : undefined) {
  if (!nav) return false;
  const saveData = Boolean(nav.connection && nav.connection.saveData);
  const memory = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 8;
  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 8;
  return saveData || memory <= 2 || cores <= 2;
}

export function applyDeviceProfile() {
  if (typeof document === 'undefined') return false;
  const lite = isLowPowerDevice();
  document.documentElement.classList.toggle('tw-lite', lite);
  return lite;
}
